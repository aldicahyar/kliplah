"""V22: frames that are suggested for a cover, and the frame at the playhead."""
from functools import partial

import pytest
from sqlmodel import Session

from app.core.config import Settings
from app.core.errors import AppError
from app.core.fs import read_json
from app.db.engine import get_engine, init_db
from app.db.tables import Clip, Project
from app.domain.render_spec import cover_dir
from app.pipeline.cover_image import picture_size
from app.services import cover_materials
from app.services.cover_materials import candidates, find_frames, frame_at
from tests.cover_world import FakeVideo, change_row, install_ffmpeg, install_video


@pytest.fixture
def ffmpeg(monkeypatch):
    return install_ffmpeg(monkeypatch)


@pytest.fixture
def video(monkeypatch, engine, settings, ffmpeg) -> FakeVideo:
    return install_video(monkeypatch, engine, settings)


@pytest.fixture
def change(engine, video):
    return partial(change_row, engine)


@pytest.fixture
def search(engine, settings, video):
    """Search once and return the source times on offer."""
    def run() -> list[float]:
        find_frames(engine, settings, "c1")
        return offered()

    def offered() -> list[float]:
        with Session(engine) as s:
            return [candidate.base.source_t for candidate in candidates(s.get(Clip, "c1"), settings)]

    run.offered = offered
    return run


@pytest.fixture
def folder(engine, settings, video):
    with Session(engine) as s:
        return cover_dir(s.get(Clip, "c1"), settings)


def test_best_moments_become_candidates(engine, settings, video, search, folder):
    video.faces = {11.0: 0.1, 14.0: 0.3, 18.0: 0.2, 41.0: 0.4}
    assert search() == [41.0, 14.0, 18.0, 11.0]
    with Session(engine) as s:
        found = candidates(s.get(Clip, "c1"), settings)
    assert all(len(candidate.id) == 16 for candidate in found) and len({candidate.id for candidate in found}) == 4
    assert (found[0].base.x, found[0].base.focus_y, found[0].base.zoom) == (None, None, 1.0)
    assert picture_size(folder / f"cand_{found[0].id}.jpg") == (480, 270)


def test_every_piece_is_sampled(video, search):
    search()
    assert [(name, start) for name, start, _ in video.reads] == [("source.mp4", 10.0), ("source.mp4", 40.0)]
    assert sum(count for _, _, count in video.reads) == 30


def test_the_small_copy_is_read_when_there_is_one(settings, video, search, ffmpeg):
    (settings.data_dir / "projects" / "p1" / "proxy.mp4").write_bytes(b"kecil")
    search()
    assert {name for name, _, _ in video.reads} == {"proxy.mp4"}
    assert {name for name, _ in ffmpeg.seeks} == {"source.mp4"}


@pytest.mark.parametrize("final, centre", [
    ((), 0.4),  # nothing found on the final picture: the face of the sample
    ((0.8, 0.45), 0.45),  # the one the sample was scored on
    ((0.8, 0.6), 0.6),  # none there: closest to where the face usually is
])
def test_face_comes_from_the_final_picture(engine, settings, video, search, final, centre):
    video.faces, video.final_faces = {14.0: 0.5}, final
    search()
    with Session(engine) as s:
        face = candidates(s.get(Clip, "c1"), settings)[0].base.face
    assert (face.x0 + face.x1) / 2 == pytest.approx(centre)


def test_searching_again_puts_new_moments_first(video, search, folder):
    video.faces = {10.0 + i * 0.5: 0.5 - i / 100 for i in range(20)}
    first = search()
    assert first == [10.0, 11.5, 13.0, 14.5]
    second = search()
    assert second[:4] == [16.0, 17.5, 19.0, 40.5] and second[4:] == first
    assert len(read_json(folder / "frames.json")["items"]) == 8


def test_no_more_than_twelve_are_kept(video, search, folder, change):
    change(pieces=[{"project_id": "p1", "start": 0.0, "end": 60.0}])
    seen = [search() for _ in range(4)]
    assert [len(times) for times in seen] == [4, 8, 12, 12]
    assert seen[3][4:] != seen[2] and len(set(seen[3])) == 12
    assert len(list(folder.glob("cand_*.jpg"))) == 12


def test_old_moments_return_without_doubles_when_nothing_is_new(video, search, change):
    change(pieces=[{"project_id": "p1", "start": 10.0, "end": 14.0}])
    video.faces = {10.0: 0.1, 12.0: 0.5}
    first = search()
    assert sorted(search()) == sorted(first) and len(set(first)) == len(first)


def test_empty_result_is_written_too(video, search, folder, monkeypatch):
    monkeypatch.setattr(cover_materials, "read_frames", lambda *_args: (picture for picture in ()))
    assert search() == [] and read_json(folder / "frames.json") == {"items": []}


def test_trimmed_moments_are_hidden_until_they_return(video, search, change, engine):
    video.faces = {11.0: 0.4, 18.0: 0.5}
    with Session(engine) as s:
        whole = s.get(Clip, "c1").pieces
    everything = search()
    change(pieces=[{"project_id": "p1", "start": 15.0, "end": 20.0}])
    assert set(search.offered()) == {t for t in everything if 15 <= t <= 20}
    change(pieces=whole)
    assert search.offered() == everything


def test_missing_picture_is_not_offered(video, search, folder):
    search()
    next(folder.glob("cand_*.jpg")).unlink()
    assert len(search.offered()) == 3


def test_deleted_source(engine, settings, video):
    (settings.data_dir / "projects" / "p1" / "source.mp4").unlink()
    with pytest.raises(AppError) as exc:
        find_frames(engine, settings, "c1")
    assert exc.value.message == "Video sumber sudah dihapus"


def test_non_ascii_data_dir(tmp_path, monkeypatch, ffmpeg):
    settings = Settings(_env_file=None, data_dir=tmp_path / "データ")
    settings.data_dir.mkdir()
    engine = get_engine(settings)
    init_db(engine)
    install_video(monkeypatch, engine, settings).faces = {12.0: 0.5}
    find_frames(engine, settings, "c1")
    with Session(engine) as s:
        clip = s.get(Clip, "c1")
        found = candidates(clip, settings)
        assert picture_size(cover_dir(clip, settings) / f"cand_{found[0].id}.jpg") == (480, 270)


def test_ranged_project_and_two_pieces(engine, settings, video, change, search):
    folder = settings.data_dir / "projects" / "p1"
    for name in ("source_r0.mp4", "source_r1.mp4"):
        (folder / name).write_bytes(b"video")
    change(Project, ranges=[[0.0, 25.0], [35.0, 50.0]])
    video.faces = {6.0: 0.5}  # second 6 of the second file is 41.0 in the source
    assert search()[0] == 41.0
    assert [(name, start) for name, start, _ in video.reads] == [("source_r0.mp4", 10.0), ("source_r1.mp4", 5.0)]


def test_frame_at_the_playhead(engine, settings, video, ffmpeg):
    video.final_faces = (0.7,)
    base = frame_at(engine, settings, "c1", 11.0)
    assert (base.project_id, base.source_t, base.x, base.zoom) == ("p1", 41.0, None, 1.0)
    assert (base.face.x0, base.face.x1) == (0.65, 0.75)
    assert ffmpeg.seeks == [("source.mp4", "41")] and video.reads == []


@pytest.mark.parametrize("at, source_t", [(0.0, 10.0), (10.0, 40.0), (14.99, 44.9), (99.0, 44.9)])
def test_playhead_at_the_edges(engine, settings, video, at, source_t):
    assert frame_at(engine, settings, "c1", at).source_t == source_t
