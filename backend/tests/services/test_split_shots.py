"""V25b: the camera pictures of one clip, searched in the background and kept in the clip's folder."""
from functools import partial
from pathlib import Path

import numpy as np
import pytest
from sqlmodel import Session

from app.core.errors import AppError
from app.db.tables import Clip, Project
from app.domain.render_spec import clip_output_dir, split_dir
from app.domain.style import default_style
from app.pipeline.camera_shots import Shot
from app.pipeline.cover_image import picture_size
from app.services import split_shots
from app.services.clip_delete import delete_version
from app.services.cover_jobs import CoverJobs, start_job
from app.services.split_shots import find_clip_shots, shot_picture, shots_key, stored_shots
from tests.cover_world import add_cover_clip, change_row, probe

PIECES = [{"project_id": "p1", "start": 10.0, "end": 20.0}, {"project_id": "p2", "start": 40.0, "end": 45.0}]


def room(left: int, size: tuple[int, int]) -> np.ndarray:
    width, height = size
    picture = np.full((height, width, 3), 90, np.uint8)
    picture[height // 4:, left * width // 10:(left + 3) * width // 10] = (30, 40, 220)
    return picture


class Cameras:
    """p1 (wide) changes camera at 13 and 16 s and returns to the first one; p2 (tall) has one camera."""

    def __init__(self) -> None:
        self.read: list[tuple[str, float, float]] = []
        self.unreadable: set[float] = set()
        self.on_read = lambda: None

    def find_shots(self, video: Path, start: float, end: float) -> list[Shot]:
        self.read.append((f"{video.parent.name}/{video.name}", start, end))
        self.on_read()
        edges = [start, *(t for t in (13.0, 16.0) if start < t < end), end]
        return [Shot(a, b) for a, b in zip(edges, edges[1:], strict=False)]

    def middle_frame(self, video: Path, shot: Shot) -> np.ndarray | None:
        if shot.start in self.unreadable:
            return None
        if video.parent.name == "p2":
            return room(6, (1080, 1920))
        return room(5 if shot.start == 13.0 else 1, (1280, 720))


@pytest.fixture
def cameras(monkeypatch, engine, settings) -> Cameras:
    fake = Cameras()
    monkeypatch.setattr(split_shots, "find_shots", fake.find_shots)
    monkeypatch.setattr(split_shots, "middle_frame", fake.middle_frame)
    monkeypatch.setattr(split_shots, "_probe", probe)
    add_cover_clip(engine, settings)
    folder = settings.data_dir / "projects" / "p2"
    folder.mkdir()
    (folder / "source.mp4").write_bytes(b"video")
    with Session(engine) as s:
        s.add(Project(id="p2", status="ready", duration_sec=60.0, style=default_style()))
        s.commit()
    change_row(engine, pieces=PIECES)
    return fake


@pytest.fixture
def clip(engine):
    def load() -> Clip:
        with Session(engine) as s:
            return s.get(Clip, "c1")

    return load


@pytest.fixture
def search(engine, settings, cameras, clip):
    def run():
        find_clip_shots(engine, settings, "c1")
        return stored_shots(clip(), settings)

    return run


def test_shots_follow_each_other_and_stay_inside_their_piece(cameras, search):
    shots = search()
    assert [(shot.id, shot.start, shot.end) for shot in shots] == [
        (0, 0.0, 3.0), (1, 3.0, 6.0), (2, 6.0, 10.0), (3, 10.0, 15.0)]
    assert cameras.read == [("p1/source.mp4", 10.0, 20.0), ("p2/source.mp4", 40.0, 45.0)]


def test_first_and_last_shot_touch_the_ends_of_an_uneven_clip(engine, search):
    change_row(engine, pieces=[{"project_id": "p1", "start": 10.1234, "end": 17.3331}])
    shots = search()
    assert (shots[0].start, shots[-1].end) == (0.0, 7.21)
    assert [a.end for a in shots[:-1]] == [b.start for b in shots[1:]]


def test_the_same_camera_is_recognised(search):
    assert [shot.similar for shot in search()] == [(2,), (), (0,), ()]


def test_the_small_copy_is_read_when_there_is_one(settings, cameras, search):
    (settings.data_dir / "projects" / "p1" / "proxy.mp4").write_bytes(b"kecil")
    search()
    assert [name for name, _, _ in cameras.read] == ["p1/proxy.mp4", "p2/source.mp4"]


def test_every_shot_gets_a_small_picture(settings, search, clip):
    search()
    assert picture_size(shot_picture(clip(), settings, 0)) == (240, 135)
    assert picture_size(shot_picture(clip(), settings, 3)) == (240, 427)
    assert shot_picture(clip(), settings, 4) is None


def test_nothing_is_stored_before_the_first_search(settings, cameras, clip):
    assert stored_shots(clip(), settings) is None


def test_trimming_makes_the_result_outdated(engine, settings, search, clip):
    search()
    key = shots_key(clip())
    change_row(engine, pieces=[{"project_id": "p1", "start": 10.0, "end": 18.0}])
    assert shots_key(clip()) != key
    assert stored_shots(clip(), settings) is None and shot_picture(clip(), settings, 0) is None


def test_a_new_search_removes_the_old_pictures(engine, settings, search, clip):
    search()
    change_row(engine, pieces=[{"project_id": "p1", "start": 10.0, "end": 12.0}])
    search()
    names = {path.name for path in split_dir(clip(), settings).iterdir()}
    assert names == {"shots.json", f"shot_{shots_key(clip())}_0.jpg"}


@pytest.mark.parametrize("text", ["{", '{"key": "KEY"}', '{"key": "KEY", "shots": [{"id": 0}]}', "[]"])
def test_a_damaged_file_counts_as_no_result(settings, search, clip, caplog, text):
    search()
    path = split_dir(clip(), settings) / "shots.json"
    path.write_text(text.replace("KEY", shots_key(clip())), encoding="utf-8")
    assert stored_shots(clip(), settings) is None
    assert "shots.json" in caplog.text


def test_an_unreadable_shot_is_kept_without_picture_or_neighbours(settings, cameras, search, clip):
    cameras.unreadable = {10.0}
    shots = search()
    assert len(shots) == 4 and [shot.similar for shot in shots] == [(), (), (), ()]
    assert shot_picture(clip(), settings, 0) is None and shot_picture(clip(), settings, 2) is not None


def test_the_clip_itself_does_not_change(engine, search, clip):
    before = clip().updated_at
    search()
    assert clip().updated_at == before


def test_deleting_the_clip_meanwhile_leaves_no_folder(engine, settings, cameras, clip):
    with Session(engine) as s:
        s.add(Clip(id="c0", project_id="p1", origin="ai", rank=1, score=80, status="ready"))
        s.commit()
    change_row(engine, version_of="c0")
    folder = clip_output_dir(clip(), settings)
    cameras.on_read = partial(_delete_once, [], partial(delete_version, engine, "c1", settings=settings))
    start_job(CoverJobs(runner=lambda work: work()), engine, settings, "c1", "camera_shots")
    assert not folder.exists()
    find_clip_shots(engine, settings, "c1")  # already gone when it starts
    assert not folder.exists()


def _delete_once(done: list[bool], delete) -> None:
    if not done:
        done.append(True)
        delete()


def test_failure_message(engine, settings, cameras, monkeypatch):
    def broken(*_args):
        raise OSError("rincian teknis")

    monkeypatch.setattr(split_shots, "find_shots", broken)
    jobs = CoverJobs(runner=lambda work: work())
    start_job(jobs, engine, settings, "c1", "camera_shots")
    assert jobs.status("camera_shots", "c1").message == "Pergantian kamera gagal dicari. Coba lagi."


def test_a_clip_that_is_being_rendered_is_refused(engine, settings, cameras):
    change_row(engine, status="rendering")
    with pytest.raises(AppError):
        start_job(CoverJobs(runner=lambda work: work()), engine, settings, "c1", "camera_shots")
