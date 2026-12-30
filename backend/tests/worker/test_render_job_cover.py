"""V22: the render job puts the cover next to the video and, when asked, in its first frames."""
import logging
import subprocess
from functools import partial

import pytest
from sqlmodel import Session

from app.core.config import Settings
from app.db.engine import get_engine, init_db
from app.db.tables import Asset, Clip, Job
from app.domain.cover import normalize_cover
from app.pipeline import cover_image
from app.services.projects import update_project
from app.worker import queue
from app.worker.render_job import run_render_job
from tests.cover_world import FRAME, add_cover_clip, change_row, install_ffmpeg, probe

OLD_COVER = b"sampul lama"


class World:
    """A clip with a cover and a claimed render job; ``render`` runs the job without rendering a video."""

    def __init__(self, settings: Settings):
        self.engine, self.settings = get_engine(settings), settings
        init_db(self.engine)
        add_cover_clip(self.engine, settings)
        self.change = partial(change_row, self.engine)
        self.specs = []
        self.while_rendering = lambda: None
        self.folder = settings.data_dir / "projects" / "p1" / "clips" / "c1"
        self.cover_file = self.folder / "cover.jpg"
        self.folder.mkdir(parents=True)

    def set_cover(self, **values) -> None:
        self.change(cover=normalize_cover({"base": FRAME, "text": "PIKIR TIGA KALI", **values}))

    def render(self) -> tuple[Clip, Job]:
        def fake_render(spec, out_dir, on_progress=None):
            self.specs.append(spec)
            self.while_rendering()
            final = out_dir / "final.mp4"
            final.write_bytes(b"mp4")
            return final

        with Session(self.engine) as s:
            queue.enqueue(s, "render", "p1", "c1")
            job_id = queue.claim_next(s).id
        run_render_job(self.engine, job_id, render=fake_render, settings=self.settings, probe=probe)
        with Session(self.engine) as s:
            return s.get(Clip, "c1"), s.get(Job, job_id)


@pytest.fixture
def world(tmp_path, monkeypatch):
    install_ffmpeg(monkeypatch)
    world = World(Settings(_env_file=None, data_dir=tmp_path))
    world.change(status="approved")
    return world


@pytest.fixture
def broken_ffmpeg(world, monkeypatch):
    def run(command, **_options):
        raise subprocess.TimeoutExpired(command, 60)

    monkeypatch.setattr(cover_image.subprocess, "run", run)


@pytest.mark.parametrize("in_video", [True, False])
def test_cover_is_written_next_to_the_video(world, in_video):
    world.set_cover(first_frame=in_video)
    world.cover_file.write_bytes(OLD_COVER)
    clip, _job = world.render()
    assert clip.status == "rendered"
    (made,) = (world.folder / "cover").glob("final_*.jpg")
    assert world.cover_file.read_bytes() == made.read_bytes() != OLD_COVER
    assert world.specs[0].cover_path == (made if in_video else None)
    assert list(world.folder.glob("*.tmp")) == []


@pytest.mark.parametrize("columns", [
    {"cover": None},
    {"pieces": [{"project_id": "p1", "start": 14.0, "end": 20.0}],
     "layout_segments": [{"start": 0.0, "end": 6.0, "layout": "fit_blur", "params": {}, "piece_index": 0}]},
])
def test_stale_cover_file_is_removed(world, columns):
    world.set_cover(first_frame=True)
    world.change(**columns)
    world.cover_file.write_bytes(OLD_COVER)
    clip, _job = world.render()
    assert (clip.status, world.specs[0].cover_path, world.cover_file.exists()) == ("rendered", None, False)


def test_failed_cover_stops_a_video_that_starts_with_it(world, broken_ffmpeg):
    world.set_cover(first_frame=True)
    world.cover_file.write_bytes(OLD_COVER)
    clip, job = world.render()
    assert (clip.status, job.status, job.error_message) == (
        "render_failed", "failed", "Sampul gagal dibuat. Coba lagi.")
    assert world.specs == [] and world.cover_file.read_bytes() == OLD_COVER  # still belongs to the old video


def test_failed_cover_file_does_not_cost_the_video(world, broken_ffmpeg, caplog):
    world.set_cover(first_frame=False)
    world.cover_file.write_bytes(OLD_COVER)
    with caplog.at_level(logging.WARNING):
        clip, _job = world.render()
    assert (clip.status, world.cover_file.exists()) == ("rendered", False)
    assert "c1" in caplog.text and "Sampul gagal dibuat" in caplog.text


@pytest.mark.parametrize("cover", [True, False])
def test_locked_cover_file_does_not_cost_the_video(world, caplog, cover):
    if not cover:
        world.change(cover=None)
    (world.cover_file / "isi").mkdir(parents=True)  # a folder can be neither replaced nor unlinked, like a file in use
    clip, job = world.render()
    assert (clip.status, job.status) == ("rendered", "succeeded")
    assert "cover.jpg" in caplog.text
    assert list(world.folder.glob("*.tmp")) == []


@pytest.mark.parametrize("in_video, on_cover, flagged", [(True, True, True), (True, False, False), (False, True, False)])
def test_renaming_the_source_during_a_render(world, in_video, on_cover, flagged):
    """The video label is off, but the cover at the start of the video shows the name."""
    world.set_cover(first_frame=in_video, show_source_label=on_cover)
    world.while_rendering = lambda: update_project(world.engine, "p1", {"source_name": "Baru"})
    clip, _job = world.render()
    assert (clip.status, clip.source_label_on, clip.needs_rerender) == ("rendered", False, flagged)


def test_missing_picture_stops_a_video_that_starts_with_it(world):
    world.set_cover(base={"kind": "asset", "asset_id": "g1"}, first_frame=True)
    with Session(world.engine) as s:
        (world.settings.data_dir / s.get(Asset, "g1").path).unlink()
    clip, job = world.render()
    assert (clip.status, job.error_message) == ("render_failed", "Gambar sampul tidak ditemukan; unggah ulang.")
