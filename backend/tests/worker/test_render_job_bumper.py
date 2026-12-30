"""V23: the render job of a clip with an intro or outro."""
import shutil
import subprocess

import pytest
from sqlmodel import Session

from app.core.config import Settings
from app.db.engine import get_engine, init_db
from app.db.tables import Asset, Clip, Job, Project
from app.domain.bumper import normalize_bumpers
from app.domain.cover import normalize_cover
from app.pipeline.bumper_join import JoinPart
from app.pipeline.bumper_segment import DEFAULT_TAGS
from app.pipeline.person_cutout import NoPersonFound
from app.pipeline.video_import import import_video
from app.services import bumper as bumper_svc
from app.services import bumper_render
from app.services.bumper import MOMENT_GONE
from app.worker import queue
from app.worker.render_job import run_render_job
from tests.bumper_world import CARD, PLAIN, TEASER, VIDEO, install
from tests.cover_world import FRAME, change_row, probe

COVER = {"base": FRAME, "text": "PIKIR", "first_frame": True}


@pytest.fixture
def world(tmp_path, monkeypatch):
    settings = Settings(_env_file=None, data_dir=tmp_path)
    engine = get_engine(settings)
    init_db(engine)
    tools = install(monkeypatch, engine, settings)
    monkeypatch.setattr(bumper_render, "read_color_tags", lambda _path: DEFAULT_TAGS)
    monkeypatch.setattr(bumper_render, "clip_part", lambda path, fade_out_s: JoinPart(path, 450, fade_out_s))
    monkeypatch.setattr(bumper_render, "join_parts", lambda parts, _work, final: final.write_text(
        " + ".join(part.path.read_text(encoding="utf-8") for part in parts), encoding="utf-8"))
    final = tmp_path / "projects" / "p1" / "clips" / "c1" / "final.mp4"
    final.parent.mkdir(parents=True, exist_ok=True)
    final.write_bytes(b"lama")
    calls = []

    def run(bumpers, during=lambda: None, **clip):
        def fake_render(spec, out_dir, on_progress=None):
            calls.append(spec)
            during()
            out_dir.mkdir(parents=True, exist_ok=True)
            (out_dir / "final.mp4").write_text("KLIP", encoding="utf-8")
            return out_dir / "final.mp4"

        change_row(engine, status="approved", bumpers=normalize_bumpers(bumpers), **clip)
        with Session(engine) as s:
            queue.enqueue(s, "render", "p1", "c1")
            job_id = queue.claim_next(s).id
        run_render_job(engine, job_id, render=fake_render, settings=settings, probe=probe)
        with Session(engine, expire_on_commit=False) as s:
            return s.get(Clip, "c1"), s.get(Job, job_id)

    return run, final, calls, engine, tools


@pytest.mark.parametrize("intro", [CARD, VIDEO, TEASER])
def test_the_cover_moves_into_the_intro(world, intro):
    run, final, calls, _engine, _tools = world
    clip, job = run({"intro": intro, "outro": PLAIN}, cover=normalize_cover(COVER))
    assert (clip.status, clip.output_path, job.progress) == ("rendered", str(final), 1.0), job.error_message
    first, middle, last = final.read_text(encoding="utf-8").split(" + ")
    assert middle == "KLIP" and "lt(n,3)" in first and "lt(n,3)" not in last
    assert calls[0].cover_path is None and (final.parent / "cover.jpg").is_file()
    assert not (final.parent / "parts").exists()


def test_without_an_intro_the_cover_stays_on_the_clip(world):
    run, _final, calls, _engine, _tools = world
    run({"outro": PLAIN}, cover=normalize_cover(COVER))
    assert calls[0].cover_path is not None


def test_a_teaser_without_its_moment_stops_before_the_render(world):
    run, final, calls, _engine, _tools = world
    clip, job = run({"intro": {**TEASER, "source_t": 30.0}})
    assert clip.status == "render_failed" and calls == [] and final.read_bytes() == b"lama"
    assert MOMENT_GONE in job.error_message


def test_a_card_without_a_person_stops_before_the_render(world, monkeypatch):
    def nobody(*_args):
        raise NoPersonFound

    monkeypatch.setattr(bumper_svc, "person_alpha", nobody)
    run, final, calls, _engine, _tools = world
    clip, job = run({"intro": {**CARD, "preset": "stiker_orang"}})
    assert clip.status == "render_failed" and calls == [] and final.read_bytes() == b"lama"
    assert "Tidak ada orang yang terlihat" in job.error_message


def test_changes_during_the_render_ask_for_a_new_one(world):
    run, _final, _calls, engine, _tools = world
    assert not run({"intro": PLAIN})[0].needs_rerender
    clip, _job = run({"intro": PLAIN}, during=lambda: change_row(
        engine, bumpers=normalize_bumpers({"intro": {**PLAIN, "text": "Lain"}})))
    assert clip.needs_rerender
    labelled = {"source_label_on": True, "style_override": {"source_label": {"timing": "outro"}}}
    clip, _job = run({"outro": PLAIN}, during=lambda: change_row(engine, Project, source_name="Baru"), **labelled)
    assert clip.needs_rerender


@pytest.mark.slow
def test_a_real_render_with_cover_intro_and_outro(tmp_path, synthetic_video):
    settings = Settings(_env_file=None, data_dir=tmp_path)
    engine = get_engine(settings)
    init_db(engine)
    folder = tmp_path / "projects" / "p1"
    folder.mkdir(parents=True)
    (tmp_path / "assets").mkdir()
    shutil.copy(synthetic_video, folder / "source.mp4")
    made = import_video(synthetic_video, tmp_path / "assets" / "v1.mp4")
    base = {**FRAME, "source_t": 3.0}
    outro = {"kind": "video", "duration": 1.0, "asset_id": "v1"}
    with Session(engine) as s:
        s.add_all([Project(id="p1", status="ready", channel="Budi"),
                   Asset(id="v1", type="video", path="assets/v1.mp4", duration_sec=made.duration_s)])
        s.commit()
        s.add(Clip(id="c1", project_id="p1", origin="ai", rank=1, score=1, status="approved",
                   pieces=[{"project_id": "p1", "start": 2.0, "end": 4.0}],
                   layout_segments=[{"start": 0.0, "end": 2.0, "layout": "fit_blur"}],
                   cover=normalize_cover({**COVER, "base": base}),
                   bumpers=normalize_bumpers({"intro": {**CARD, "pictures": [base]}, "outro": outro})))
        s.commit()
        queue.enqueue(s, "render", "p1", "c1")
        job_id = queue.claim_next(s).id
    run_render_job(engine, job_id, settings=settings)
    with Session(engine) as s:
        job, clip = s.get(Job, job_id), s.get(Clip, "c1")
        assert job.status == "succeeded", job.error_message
        counted = subprocess.run(["ffprobe", "-v", "error", "-count_packets", "-select_streams", "v", "-show_entries",
                                  "stream=nb_read_packets,width,height", "-of", "csv=p=0", clip.output_path],
                                 capture_output=True, text=True, check=True).stdout.strip()
    assert counted == "1080,1920,150"
    assert sorted(path.name for path in (folder / "clips" / "c1").iterdir()) == [
        "bumper", "captions.txt", "cover", "cover.jpg", "final.mp4", "subs.ass"]
