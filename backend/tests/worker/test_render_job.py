import json
import os
import shutil
import subprocess
from pathlib import Path

import pytest
from sqlmodel import Session

from app.core.config import Settings
from app.core.errors import AppError
from app.db.engine import get_engine, init_db
from app.db.tables import Clip, Job, Project
from app.pipeline.render import RenderError
from app.services import clip_sound
from app.services.projects import update_project
from app.worker import queue
from app.worker import render_job as render_job_mod
from app.worker.render_job import FONTS_DIR, run_render_job


@pytest.fixture
def settings(tmp_path):
    return Settings(_env_file=None, data_dir=tmp_path)


@pytest.fixture
def engine(settings):
    eng = get_engine(settings)
    init_db(eng)
    return eng


def _setup(engine, settings, *, status="approved", pieces=None, source: Path | None = None) -> tuple[str, str, str]:
    """Project + clip + claimed render job; returns (project_id, clip_id, job_id)."""
    with Session(engine) as s:
        p = Project(youtube_url="https://youtu.be/dQw4w9WgXcQ")
        s.add(p)
        s.commit()
        pid = p.id
        clip = Clip(project_id=pid, origin="ai", rank=1, score=80, hook_text="Hook keren",
                    pieces=pieces or [{"project_id": pid, "start": 2.0, "end": 8.0}],
                    layout_segments=[{"start": 0.0, "end": 6.0, "layout": "fit_blur"}],
                    subtitles=[{"id": 0, "start": 0.5, "end": 2.0, "text": "halo semua",
                                "words": [{"w": "halo", "start": 0.5, "end": 1.0},
                                          {"w": "semua", "start": 1.1, "end": 2.0}]}],
                    status=status, needs_rerender=True)
        s.add(clip)
        s.commit()
        cid = clip.id
        queue.enqueue(s, "render", pid, cid)
        job = queue.claim_next(s)
        jid = job.id
    d = Path(settings.data_dir) / "projects" / pid
    d.mkdir(parents=True, exist_ok=True)
    if source is None:
        (d / "source.mp4").write_bytes(b"v")
    else:
        shutil.copy(source, d / "source.mp4")
    return pid, cid, jid


def _get(engine, model, id_):
    with Session(engine) as s:
        return s.get(model, id_)


def _fake_probe(_path: Path) -> dict:
    return {"streams": [{"codec_type": "video", "width": 1920, "height": 1080}, {"codec_type": "audio"}]}


class FakeRender:
    def __init__(self, error: Exception | None = None):
        self.error = error
        self.calls = []

    def __call__(self, spec, out_dir, on_progress=None):
        self.calls.append((spec, out_dir))
        if on_progress is not None:
            on_progress(3.0)
        if self.error:
            raise self.error
        out_dir.mkdir(parents=True, exist_ok=True)
        final = out_dir / "final.mp4"
        final.write_bytes(b"mp4")
        return final


def test_render_job_sets_rendered_and_output_path(engine, settings):
    pid, cid, jid = _setup(engine, settings)
    fake = FakeRender()
    run_render_job(engine, jid, render=fake, settings=settings, probe=_fake_probe)

    pdir = Path(settings.data_dir) / "projects" / pid
    spec, out_dir = fake.calls[0]
    assert out_dir == pdir / "clips" / cid
    assert spec.fonts_dir == FONTS_DIR
    assert len(spec.pieces) == 1
    assert spec.pieces[0].path == pdir / "source.mp4"
    assert (spec.pieces[0].start, spec.pieces[0].end) == (2.0, 8.0)
    assert spec.ass_path == out_dir / "subs.ass"
    ass = spec.ass_path.read_text(encoding="utf-8")
    assert "Hook keren" in ass
    assert "Style: Sub,Montserrat ExtraBold,104," in ass
    assert (out_dir / "captions.txt").is_file()

    clip = _get(engine, Clip, cid)
    assert clip.status == "rendered"
    assert clip.output_path == str(pdir / "clips" / cid / "final.mp4")
    assert clip.needs_rerender is False
    job = _get(engine, Job, jid)
    assert job.status == "succeeded" and job.stage == "render" and job.progress == 1.0


def test_captions_file_has_the_credit_line(engine, settings):
    pid, cid, jid = _setup(engine, settings)
    with Session(engine) as s:
        project, clip = s.get(Project, pid), s.get(Clip, cid)
        project.channel, clip.source_credit_on = "Budi", True
        s.add_all([project, clip])
        s.commit()
    run_render_job(engine, jid, render=FakeRender(), settings=settings, probe=_fake_probe)
    text = (Path(settings.data_dir) / "projects" / pid / "clips" / cid / "captions.txt").read_text(encoding="utf-8")
    assert text.count("Sumber: YouTube - Budi") == 3


@pytest.mark.parametrize("label_on, new_name, flagged", [(True, "Baru", True), (True, "Lama", False), (False, "Baru", False)])
def test_renaming_the_source_during_a_render_flags_the_clip(engine, settings, label_on, new_name, flagged):
    """V21: the video keeps the name it started with, so it must ask for a new render."""
    pid, cid, jid = _setup(engine, settings)
    with Session(engine) as s:
        project, clip = s.get(Project, pid), s.get(Clip, cid)
        project.channel, clip.source_label_on = "Lama", label_on
        s.add_all([project, clip])
        s.commit()
    fake = FakeRender()

    def rename_then_finish(spec, out_dir, on_progress=None):
        update_project(engine, pid, {"source_name": new_name})
        return fake(spec, out_dir, on_progress)

    run_render_job(engine, jid, render=rename_then_finish, settings=settings, probe=_fake_probe)
    clip = _get(engine, Clip, cid)
    assert (clip.status, clip.needs_rerender) == ("rendered", flagged)
    assert _get(engine, Job, jid).status == "succeeded"


def test_rerender_from_rendered_clears_needs_rerender(engine, settings):
    _, cid, jid = _setup(engine, settings, status="rendered")  # _setup marks needs_rerender=True
    run_render_job(engine, jid, render=FakeRender(), settings=settings, probe=_fake_probe)

    clip = _get(engine, Clip, cid)
    assert clip.status == "rendered" and clip.needs_rerender is False
    assert _get(engine, Job, jid).status == "succeeded"


def test_render_job_reports_fractional_progress(engine, settings):
    _, _, jid = _setup(engine, settings)
    seen = []

    def render(spec, out_dir, on_progress=None):
        on_progress(3.0)  # 3 s of a 6 s clip
        with Session(engine) as s:
            seen.append(s.get(Job, jid).progress)
        raise RenderError("RENDER_FAILED", "boom")

    run_render_job(engine, jid, render=render, settings=settings, probe=_fake_probe)
    assert seen == [0.5]


def test_render_failure_marks_render_failed(engine, settings):
    _, cid, jid = _setup(engine, settings)
    run_render_job(
        engine,
        jid,
        render=FakeRender(RenderError("RENDER_FAILED", "Render gagal: x")),
        settings=settings,
        probe=_fake_probe,
    )

    assert _get(engine, Clip, cid).status == "render_failed"
    job = _get(engine, Job, jid)
    assert job.status == "failed" and job.error_code == "RENDER_FAILED"


def test_retryable_render_error_returns_clip_to_approved(engine, settings):
    _, cid, jid = _setup(engine, settings)
    err = AppError("DISK_FULL", "Disk penuh", retryable=True)
    run_render_job(engine, jid, render=FakeRender(err), settings=settings, probe=_fake_probe)

    assert _get(engine, Job, jid).status == "queued"
    assert _get(engine, Clip, cid).status == "approved"


def test_render_multi_piece_succeeds_in_v2(engine, settings):
    with Session(engine) as s:
        p = Project()
        s.add(p)
        s.commit()
        other = p.id
    other_dir = Path(settings.data_dir) / "projects" / other
    other_dir.mkdir(parents=True, exist_ok=True)
    (other_dir / "source.mp4").write_bytes(b"v")

    pieces = [{"project_id": other, "start": 0.0, "end": 3.0}, {"project_id": other, "start": 5.0, "end": 8.0}]
    _, cid, jid = _setup(engine, settings, pieces=pieces)
    fake = FakeRender()
    run_render_job(engine, jid, render=fake, settings=settings, probe=_fake_probe)

    assert len(fake.calls) == 1
    spec, out_dir = fake.calls[0]
    assert [(p.start, p.end) for p in spec.pieces] == [(0.0, 3.0), (5.0, 8.0)]
    assert [(s.start, s.end, s.piece_index) for s in spec.segments] == [(0.0, 3.0, 0), (3.0, 6.0, 1)]
    assert _get(engine, Clip, cid).status == "rendered"
    assert _get(engine, Job, jid).status == "succeeded"
    assert (out_dir / "captions.txt").is_file()


def test_render_missing_source_fails_invalid_state(engine, settings, monkeypatch):
    pid, cid, jid = _setup(engine, settings)
    (Path(settings.data_dir) / "projects" / pid / "source.mp4").unlink()
    recorded: list[AppError] = []
    real_fail_job = queue.fail_job

    def spy_fail_job(session, job_id, err):
        recorded.append(err)
        return real_fail_job(session, job_id, err)

    monkeypatch.setattr(queue, "fail_job", spy_fail_job)
    run_render_job(engine, jid, render=FakeRender(), settings=settings, probe=_fake_probe)

    job = _get(engine, Job, jid)
    assert job.status == "failed" and job.error_code == "INVALID_STATE"
    assert job.error_message == "Video sumber sudah dihapus"
    assert _get(engine, Clip, cid).status == "render_failed"
    assert len(recorded) == 1 and (recorded[0].code, recorded[0].status) == ("INVALID_STATE", 409)


def test_render_rejects_unapproved_clip(engine, settings, monkeypatch):
    _, cid, jid = _setup(engine, settings, status="proposed")
    fake = FakeRender()
    recorded: list[AppError] = []
    real_fail_job = queue.fail_job

    def spy_fail_job(session, job_id, err):
        recorded.append(err)
        return real_fail_job(session, job_id, err)

    monkeypatch.setattr(queue, "fail_job", spy_fail_job)
    run_render_job(engine, jid, render=fake, settings=settings, probe=_fake_probe)

    assert fake.calls == []
    assert _get(engine, Job, jid).error_code == "INVALID_STATE"
    assert _get(engine, Clip, cid).status == "proposed"
    assert len(recorded) == 1 and (recorded[0].code, recorded[0].status) == ("INVALID_STATE", 409)


def test_wrapped_render_with_default_probe_fails_invalid_state_409_on_invalid_source(engine, settings, monkeypatch):
    _, cid, jid = _setup(engine, settings)
    fake = FakeRender()

    def wrapped_render(spec, out_dir, on_progress=None):
        return fake(spec, out_dir, on_progress=on_progress)

    monkeypatch.setattr(render_job_mod, "_probe", lambda _path: {"streams": []})
    recorded: list[AppError] = []
    real_fail_job = queue.fail_job

    def spy_fail_job(session, job_id, err):
        recorded.append(err)
        return real_fail_job(session, job_id, err)

    monkeypatch.setattr(queue, "fail_job", spy_fail_job)
    run_render_job(engine, jid, render=wrapped_render, settings=settings)

    assert fake.calls == []
    job = _get(engine, Job, jid)
    assert job.status == "failed" and job.error_code == "INVALID_STATE"
    assert _get(engine, Clip, cid).status == "render_failed"
    assert len(recorded) == 1 and (recorded[0].code, recorded[0].status) == ("INVALID_STATE", 409)


def test_render_job_writes_subs_and_captions_atomically(engine, settings, monkeypatch):
    pid, cid, jid = _setup(engine, settings)
    fsync_count = 0
    replaced_targets: list[Path] = []
    real_fsync = os.fsync
    real_replace = os.replace

    def spy_fsync(fd: int) -> None:
        nonlocal fsync_count
        fsync_count += 1
        real_fsync(fd)

    def spy_replace(src, dst) -> None:
        replaced_targets.append(Path(dst))
        real_replace(src, dst)

    monkeypatch.setattr(os, "fsync", spy_fsync)
    monkeypatch.setattr(os, "replace", spy_replace)

    run_render_job(engine, jid, render=FakeRender(), settings=settings, probe=_fake_probe)

    out_dir = Path(settings.data_dir) / "projects" / pid / "clips" / cid
    assert out_dir / "subs.ass" in replaced_targets
    assert out_dir / "captions.txt" in replaced_targets
    assert fsync_count >= 2
    assert not (out_dir / "subs.ass.tmp").exists()
    assert not (out_dir / "captions.txt.tmp").exists()


@pytest.mark.slow
def test_render_job_real_ffmpeg(engine, settings, synthetic_video):
    pid, cid, jid = _setup(engine, settings, source=synthetic_video)
    run_render_job(engine, jid, settings=settings)

    job = _get(engine, Job, jid)
    assert job.status == "succeeded", job.error_message
    final = Path(settings.data_dir) / "projects" / pid / "clips" / cid / "final.mp4"
    assert _get(engine, Clip, cid).output_path == str(final)
    out = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                          "stream=width,height", "-of", "json", str(final)], capture_output=True, text=True)
    stream = json.loads(out.stdout)["streams"][0]
    assert (stream["width"], stream["height"]) == (1080, 1920)


def test_render_uses_range_file_and_local_times(engine, settings):
    from app.core.models import VideoMeta

    pid, cid, jid = _setup(engine, settings, pieces=[{"project_id": "placeholder", "start": 1805.0, "end": 1812.0}])
    with Session(engine) as s:
        clip = s.get(Clip, cid)
        clip.pieces = [{"project_id": pid, "start": 1805.0, "end": 1812.0}]
        clip.layout_segments = [{"start": 0.0, "end": 7.0, "layout": "fit_blur"}]
        s.add(clip)
        s.commit()
    pdir = Path(settings.data_dir) / "projects" / pid
    (pdir / "source_r1.mp4").write_bytes(b"v1")
    meta = VideoMeta(
        source_type="youtube", project_id=pid, title="T", duration=3600.0,
        ranges=[{"index": 0, "start": 0.0, "end": 100.0, "file": "source_r0.mp4"},
                {"index": 1, "start": 1800.0, "end": 1900.0, "file": "source_r1.mp4"}],
    )
    (pdir / "meta.json").write_text(meta.model_dump_json(), encoding="utf-8")

    fake = FakeRender()
    run_render_job(engine, jid, render=fake, settings=settings, probe=_fake_probe)
    spec, out_dir = fake.calls[0]
    assert spec.pieces[0].path == pdir / "source_r1.mp4"
    assert (spec.pieces[0].start, spec.pieces[0].end) == (5.0, 12.0)
    ass = (out_dir / "subs.ass").read_text(encoding="utf-8")
    assert "0:00:00.50,0:00:02.00" in ass


def test_render_legacy_project_still_works(engine, settings):
    from app.core.models import VideoMeta

    pid, cid, jid = _setup(engine, settings)
    pdir = Path(settings.data_dir) / "projects" / pid
    (pdir / "meta.json").write_text(
        VideoMeta(source_type="youtube", project_id=pid, title="T", duration=120.0).model_dump_json(),
        encoding="utf-8",
    )
    fake = FakeRender()
    run_render_job(engine, jid, render=fake, settings=settings, probe=_fake_probe)
    spec, _ = fake.calls[0]
    assert spec.pieces[0].path == pdir / "source.mp4"
    assert (spec.pieces[0].start, spec.pieces[0].end) == (2.0, 8.0)
    assert _get(engine, Clip, cid).status == "rendered"


@pytest.mark.slow
def test_render_range_project_real_ffmpeg(engine, settings, synthetic_video):
    from app.core.models import VideoMeta

    pid, cid, jid = _setup(engine, settings)
    with Session(engine) as s:
        clip = s.get(Clip, cid)
        clip.pieces = [{"project_id": pid, "start": 105.0, "end": 112.0}]
        clip.layout_segments = [{"start": 0.0, "end": 7.0, "layout": "fit_blur"}]
        s.add(clip)
        s.commit()
    pdir = Path(settings.data_dir) / "projects" / pid
    shutil.copy(synthetic_video, pdir / "source_r0.mp4")
    shutil.copy(synthetic_video, pdir / "source_r1.mp4")
    meta = VideoMeta(
        source_type="youtube", project_id=pid, title="T", duration=300.0,
        ranges=[{"index": 0, "start": 0.0, "end": 20.0, "file": "source_r0.mp4"},
                {"index": 1, "start": 100.0, "end": 120.0, "file": "source_r1.mp4"}],
    )
    (pdir / "meta.json").write_text(meta.model_dump_json(), encoding="utf-8")

    run_render_job(engine, jid, settings=settings)
    job = _get(engine, Job, jid)
    assert job.status == "succeeded", job.error_message
    final = pdir / "clips" / cid / "final.mp4"
    out = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "stream=width,height:format=duration",
                          "-of", "json", str(final)], capture_output=True, text=True, check=True)
    info = json.loads(out.stdout)
    stream = next(s for s in info["streams"] if s.get("width"))
    assert (stream["width"], stream["height"]) == (1080, 1920)
    assert float(info["format"]["duration"]) == pytest.approx(7.0, abs=1.0)


def test_render_job_uses_v2_for_single_and_compilation_clips(engine, settings):
    pid, cid, jid = _setup(engine, settings)
    with Session(engine) as s:
        p = s.get(Project, pid)
        p.style = {"font_family": "Rubik Bold"}
        s.add(p)
        p2 = Project()
        s.add(p2)
        s.commit()
        pid2 = p2.id
        comp = Clip(
            project_id=None,
            kind="compilation",
            origin="manual",
            rank=1,
            score=0,
            hook_text="Hook kompilasi",
            pieces=[{"project_id": pid, "start": 0.0, "end": 3.0}, {"project_id": pid2, "start": 1.0, "end": 4.0}],
            layout_segments=[{"start": 0.0, "end": 6.0, "layout": "fit_solid", "params": {"color": "#123456"}}],
            style={"font_family": "Anton"},
            captions={"tiktok": {"title": "TT", "caption": "cap", "hashtags": ["#k"]}},
            status="approved",
        )
        s.add(comp)
        s.commit()
        comp_id = comp.id
        queue.enqueue(s, "render", None, comp_id)
        comp_jid = queue.claim_next(s).id

    p2_dir = Path(settings.data_dir) / "projects" / pid2
    p2_dir.mkdir(parents=True, exist_ok=True)
    (p2_dir / "source.mp4").write_bytes(b"v2")

    fake_single = FakeRender()
    run_render_job(engine, jid, render=fake_single, settings=settings, probe=_fake_probe)
    s_spec, s_out = fake_single.calls[0]
    assert s_out == Path(settings.data_dir) / "projects" / pid / "clips" / cid
    assert "Style: Sub,Rubik," in (s_out / "subs.ass").read_text(encoding="utf-8")
    assert (s_out / "captions.txt").is_file()

    fake_comp = FakeRender()
    run_render_job(engine, comp_jid, render=fake_comp, settings=settings, probe=_fake_probe)
    c_spec, c_out = fake_comp.calls[0]
    expected_comp_dir = Path(settings.data_dir) / "compilations" / comp_id
    assert c_out == expected_comp_dir
    assert len(c_spec.pieces) == 2
    comp_ass = (expected_comp_dir / "subs.ass").read_text(encoding="utf-8")
    assert "Style: Sub,Anton," in comp_ass
    assert "Rubik" not in comp_ass
    assert (expected_comp_dir / "captions.txt").is_file()
    assert "TT" in (expected_comp_dir / "captions.txt").read_text(encoding="utf-8")

    comp_db = _get(engine, Clip, comp_id)
    assert comp_db.status == "rendered"
    assert comp_db.output_path == str(expected_comp_dir / "final.mp4")
    assert _get(engine, Job, comp_jid).status == "succeeded"


@pytest.mark.slow
def test_render_job_real_ffmpeg_with_new_layout(engine, settings, synthetic_video):
    pid, cid, jid = _setup(engine, settings, source=synthetic_video)
    with Session(engine) as s:
        p = s.get(Project, pid)
        p.style = {
            "font_family": "Anton",
            "subtitle": {"box": {"enabled": True, "color": "#000000", "opacity": 0.7, "padding": 16}},
        }
        s.add(p)
        clip = s.get(Clip, cid)
        clip.layout_segments = [{"start": 0.0, "end": 6.0, "layout": "fit_solid", "params": {"color": "#112233"}}]
        clip.captions = {"tiktok": {"title": "Solid", "caption": "kotak", "hashtags": ["#s4"]}}
        s.add(clip)
        s.commit()

    run_render_job(engine, jid, settings=settings)
    job = _get(engine, Job, jid)
    assert job.status == "succeeded", job.error_message
    out_dir = Path(settings.data_dir) / "projects" / pid / "clips" / cid
    final = out_dir / "final.mp4"
    assert final.is_file()
    assert (out_dir / "subs.ass").is_file()
    assert "#s4" in (out_dir / "captions.txt").read_text(encoding="utf-8")
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "stream=codec_type,width,height:format=duration", "-of", "json", str(final)],
        capture_output=True,
        text=True,
        check=True,
    )
    info = json.loads(out.stdout)
    vstream = next(s for s in info["streams"] if s.get("codec_type") == "video")
    assert (vstream["width"], vstream["height"]) == (1080, 1920)
    assert any(s.get("codec_type") == "audio" for s in info["streams"])
    assert float(info["format"]["duration"]) == pytest.approx(6.0, abs=1.0)


def test_render_job_from_ready_and_retry_restores_prev_status(engine, settings):
    for orig_status in ("ready", "rendered"):
        _, cid, jid = _setup(engine, settings, status=orig_status)
        with Session(engine) as s:
            j = s.get(Job, jid)
            j.resume_cursor = {"existing": "keep"}
            s.add(j)
            s.commit()

        err = AppError("DISK_FULL", "Disk penuh", retryable=True)
        run_render_job(engine, jid, render=FakeRender(err), settings=settings, probe=_fake_probe)

        job = _get(engine, Job, jid)
        assert job.status == "queued"
        assert job.resume_cursor["prev_clip_status"] == orig_status
        assert job.resume_cursor["existing"] == "keep"
        assert _get(engine, Clip, cid).status == orig_status


def test_render_job_from_ready_permanent_failure_marks_render_failed(engine, settings):
    _, cid, jid = _setup(engine, settings, status="ready")
    run_render_job(
        engine,
        jid,
        render=FakeRender(RenderError("RENDER_FAILED", "Render gagal: x")),
        settings=settings,
        probe=_fake_probe,
    )
    assert _get(engine, Job, jid).status == "failed"
    assert _get(engine, Clip, cid).status == "render_failed"


def test_render_uses_patched_pieces_and_subtitles(engine, settings):
    from app.services import clips as clips_svc
    from app.worker.process import transcript_dir
    from tests.helpers import make_transcript

    transcript = make_transcript(n=5, each=6.0)
    with Session(engine) as s:
        p = Project(status="ready", duration_sec=30.0, youtube_url="https://youtu.be/dQw4w9WgXcQ")
        s.add(p)
        s.commit()
        pid = p.id
        clip = Clip(
            project_id=pid,
            origin="ai",
            rank=1,
            score=80,
            hook_text="Hook awal",
            pieces=[{"project_id": pid, "start": 6.0, "end": 12.0}],
            layout_segments=[{"start": 0.0, "end": 6.0, "layout": "fit_blur"}],
            subtitles=[{"id": 0, "start": 0.0, "end": 2.0, "text": "lama", "words": []}],
            status="proposed",
        )
        s.add(clip)
        s.commit()
        cid = clip.id
        tdir = transcript_dir(settings, p)

    pdir = Path(settings.data_dir) / "projects" / pid
    pdir.mkdir(parents=True, exist_ok=True)
    (pdir / "source.mp4").write_bytes(b"v")
    tdir.mkdir(parents=True, exist_ok=True)
    (tdir / "transcript.json").write_text(transcript.model_dump_json(), encoding="utf-8")

    patched = clips_svc.patch_clip(
        engine,
        cid,
        {"pieces": [{"project_id": pid, "start": 0.0, "end": 12.0}]},
        settings=settings,
    )
    assert len(patched.subtitles) > 1

    approved = clips_svc.approve(engine, cid)
    assert approved.status == "approved"

    with Session(engine) as s:
        job = queue.claim_next(s)
        assert job is not None
        jid = job.id

    fake = FakeRender()
    run_render_job(engine, jid, render=fake, settings=settings, probe=_fake_probe)

    spec, out_dir = fake.calls[0]
    assert len(spec.pieces) == 1
    assert spec.pieces[0].start == 0.0
    assert spec.pieces[0].end == 12.0
    ass_text = (out_dir / "subs.ass").read_text(encoding="utf-8")
    assert transcript.words[0].w in ass_text


def _set_audio(engine, clip_id: str, audio: dict) -> None:
    with Session(engine) as s:
        clip = s.get(Clip, clip_id)
        clip.audio = audio
        s.add(clip)
        s.commit()


def test_render_job_passes_audio_mix(engine, settings, monkeypatch):
    monkeypatch.setattr(clip_sound, "measure_voice_lufs", lambda pieces: -20.0)
    _, cid, jid = _setup(engine, settings)
    _set_audio(engine, cid, {"sfx": [{"id": "a", "source": "builtin", "sound_id": "pop", "start": 1.0}]})
    fake = FakeRender()
    run_render_job(engine, jid, render=fake, settings=settings, probe=_fake_probe)
    mix = fake.calls[0][0].audio_mix
    assert mix is not None and [f.name for f in mix.files] == ["pop.flac"]


def test_render_job_without_audio_does_not_measure(engine, settings, monkeypatch):
    monkeypatch.setattr(clip_sound, "measure_voice_lufs", lambda pieces: pytest.fail("tidak perlu diukur"))
    _, _, jid = _setup(engine, settings)
    fake = FakeRender()
    run_render_job(engine, jid, render=fake, settings=settings, probe=_fake_probe)
    assert fake.calls[0][0].audio_mix is None


def test_render_job_missing_sound_fails_with_a_clear_message(engine, settings):
    _, cid, jid = _setup(engine, settings)
    _set_audio(engine, cid, {"music": {"asset_id": "hilang"}})
    run_render_job(engine, jid, render=FakeRender(), settings=settings, probe=_fake_probe)
    assert _get(engine, Clip, cid).status == "render_failed"
    assert _get(engine, Job, jid).error_message == "Berkas suara tidak ditemukan; hapus atau ganti musik/efeknya."
