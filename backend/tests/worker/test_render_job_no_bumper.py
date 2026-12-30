"""V23: a clip without an intro or outro is rendered exactly as before bumpers existed."""
from sqlmodel import Session

from app.core.config import Settings
from app.db.engine import get_engine, init_db
from app.db.tables import Clip
from app.worker import queue
from app.worker.render_job import run_render_job
from tests.cover_world import add_cover_clip, change_row, install_ffmpeg, probe


def test_clip_without_bumpers_is_rendered_once_straight_into_its_folder(tmp_path, monkeypatch):
    install_ffmpeg(monkeypatch)
    settings = Settings(_env_file=None, data_dir=tmp_path)
    engine = get_engine(settings)
    init_db(engine)
    add_cover_clip(engine, settings)
    change_row(engine, status="approved")
    calls = []

    def fake_render(spec, out_dir, **options):
        calls.append((out_dir, sorted(options)))
        final = out_dir / "final.mp4"
        final.parent.mkdir(parents=True, exist_ok=True)
        final.write_bytes(b"dari render")
        return final

    with Session(engine) as s:
        queue.enqueue(s, "render", "p1", "c1")
        job_id = queue.claim_next(s).id
    run_render_job(engine, job_id, render=fake_render, settings=settings, probe=probe)

    folder = tmp_path / "projects" / "p1" / "clips" / "c1"
    assert calls == [(folder, ["on_progress"])]
    assert (folder / "final.mp4").read_bytes() == b"dari render"
    with Session(engine) as s:
        clip = s.get(Clip, "c1")
        assert (clip.status, clip.output_path) == ("rendered", str(folder / "final.mp4"))
