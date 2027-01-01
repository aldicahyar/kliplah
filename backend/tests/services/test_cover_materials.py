"""V22: frames that are suggested for a cover, and the frame at the playhead."""
from functools import partial

import pytest
from sqlmodel import Session

from app.core.config import Settings
from app.core.errors import AppError
from app.core.fs import read_json
from app.db.engine import get_engine, init_db
from app.db.tables import Clip, Project
from app.domain.cover import CropRect, FrameBase, layout_crop_rect
from app.domain.canvas import canvas_for
from app.domain.render_spec import bumper_dir, cover_dir
from app.pipeline.cover_image import picture_size
from app.services import cover, cover_materials
from app.services.cover import CoverUnavailable, cover_inputs, ensure_base, frame_name
from app.services.cover_materials import (
    Candidate,
    candidate_picture,
    candidates,
    ensure_source,
    find_frames,
    frame_at,
    pin_frame,
    save_frame,
    source_picture,
    write_candidates,
)
from tests.cover_world import FRAME, LAYOUT, FakeVideo, change_row, install_ffmpeg, install_video, write_picture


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
    result = frame_at(engine, settings, "c1", 11.0)
    base = result.base
    assert (base.project_id, base.source_t, base.x, base.zoom, base.crop) == ("p1", 41.0, None, 1.0, None)
    assert (base.face.x0, base.face.x1) == (0.65, 0.75)
    assert (len(result.source.key), result.source.width, result.source.height) == (16, 1920, 1080)
    assert ffmpeg.seeks == [("source.mp4", "41")] and video.reads == []


@pytest.mark.parametrize("at, source_t", [(0.0, 10.0), (10.0, 40.0), (14.99, 44.9), (99.0, 44.9)])
def test_playhead_at_the_edges(engine, settings, video, at, source_t):
    assert frame_at(engine, settings, "c1", at).base.source_t == source_t


def test_frame_at_initializes_crop_from_active_layout_segment(engine, settings, video, change):
    crop_seg = {"start": 10.0, "end": 15.0, "piece_index": 1, "layout": "face_crop",
                "params": {"x": 0.2, "zoom": 1.5}, "user_override": True}
    change(layout_segments=[{"start": 0.0, "end": 10.0, "piece_index": 0, **LAYOUT}, crop_seg])
    uncropped = frame_at(engine, settings, "c1", 1.0)
    cropped = frame_at(engine, settings, "c1", 11.0)
    assert uncropped.base.crop is None
    assert cropped.base.crop == layout_crop_rect(crop_seg, 1920, 1080, canvas_for("9:16"))
    assert cropped.base.crop is not None


def test_legacy_frames_json_without_pinned_defaults_to_false(engine, settings, video, folder):
    from app.core.fs import atomic_write_json

    cid = "0123456789abcdef"
    folder.mkdir(parents=True, exist_ok=True)
    atomic_write_json(folder / "frames.json", {"items": [{"id": cid, "base": FRAME, "size": [1920, 1080]}]})
    write_picture(candidate_picture(folder, cid), (480, 270))
    with Session(engine) as s:
        found = candidates(s.get(Clip, "c1"), settings)
    assert [(item.id, item.pinned) for item in found] == [(cid, False)]


def test_pinned_candidates_survive_limit_gap_and_cleanup(engine, settings, video, folder, change):
    change(pieces=[{"project_id": "p1", "start": 0.0, "end": 60.0}])
    folder.mkdir(parents=True, exist_ok=True)
    pinned_same_id = Candidate(
        cover_materials.candidate_id_for(FrameBase(kind="frame", project_id="p1", source_t=2.0)),
        FrameBase(kind="frame", project_id="p1", source_t=2.0),
        (1920, 1080),
        pinned=True,
    )
    crop_a = CropRect(x0=0.25, y0=0.0, x1=0.75, y1=1.0)
    cropped_base = FrameBase(kind="frame", project_id="p1", source_t=12.0, crop=crop_a)
    cropped = Candidate(cover_materials.candidate_id_for(cropped_base), cropped_base, (1920, 1080), pinned=True)
    unpinned_old = [
        Candidate(
            cover_materials.candidate_id_for(FrameBase(kind="frame", project_id="p1", source_t=16.0 + i * 3.0)),
            FrameBase(kind="frame", project_id="p1", source_t=16.0 + i * 3.0),
            (1920, 1080),
        )
        for i in range(12)
    ]
    initial = [pinned_same_id, cropped, *unpinned_old]
    write_candidates(folder, initial)
    for item in initial:
        write_picture(candidate_picture(folder, item.id), (480, 270))

    dup_base = FrameBase(kind="frame", project_id="p1", source_t=2.0)
    near_base = FrameBase(kind="frame", project_id="p1", source_t=12.0)  # 0s from cropped pinned item
    extra_bases = [FrameBase(kind="frame", project_id="p1", source_t=55.0),
                   FrameBase(kind="frame", project_id="p1", source_t=59.0)]
    new_items = [
        Candidate(cover_materials.candidate_id_for(base), base, (1920, 1080))
        for base in (dup_base, near_base, *extra_bases)
    ]
    for item in new_items:
        write_picture(candidate_picture(folder, item.id), (480, 270))

    cover_materials._store_candidates(engine, settings, "c1", new_items, gap=5.0)

    with Session(engine) as s:
        after = candidates(s.get(Clip, "c1"), settings)
    pinned_after = [item for item in after if item.pinned]
    unpinned_after = [item for item in after if not item.pinned]
    assert [item.id for item in pinned_after] == [pinned_same_id.id, cropped.id]
    assert after[:2] == pinned_after
    assert len(unpinned_after) == 12
    assert len({item.id for item in after}) == len(after)
    assert new_items[1].id in {item.id for item in unpinned_after}
    assert candidate_picture(folder, pinned_same_id.id).is_file()
    assert candidate_picture(folder, cropped.id).is_file()
    assert not candidate_picture(folder, unpinned_old[-1].id).exists()


def test_save_frame_distinct_crops_preserve_unpinned_and_reject_trimmed(engine, settings, video, folder):
    existing = [
        Candidate(f"{i:016x}", FrameBase(kind="frame", project_id="p1", source_t=10.5 + i * 0.5), (1920, 1080))
        for i in range(12)
    ]
    folder.mkdir(parents=True, exist_ok=True)
    write_candidates(folder, existing)
    for item in existing:
        write_picture(candidate_picture(folder, item.id), (480, 270))

    crop_square = CropRect(x0=0.25, y0=0.0, x1=0.75, y1=1.0)  # 960x1080
    crop_tall = CropRect(x0=0.35, y0=0.0, x1=0.65, y1=1.0)
    saved_a = save_frame(engine, settings, "c1", FrameBase(kind="frame", project_id="p1", source_t=12.0, crop=crop_square))
    saved_b = save_frame(engine, settings, "c1", FrameBase(kind="frame", project_id="p1", source_t=12.0, crop=crop_tall))
    assert saved_a.id != saved_b.id
    assert saved_a.pinned is False and saved_b.pinned is False
    assert picture_size(candidate_picture(folder, saved_a.id)) == (480, 540)
    assert picture_size(candidate_picture(folder, saved_b.id)) == (480, 900)

    with Session(engine) as s:
        after = candidates(s.get(Clip, "c1"), settings)
    assert len(after) == 14
    assert {item.id for item in existing}.issubset({item.id for item in after})

    pin_frame(engine, settings, "c1", saved_a.id, True)
    resaved_a = save_frame(engine, settings, "c1", FrameBase(kind="frame", project_id="p1", source_t=12.0, crop=crop_square))
    assert resaved_a.id == saved_a.id and resaved_a.pinned is True

    with pytest.raises(CoverUnavailable):
        save_frame(engine, settings, "c1", FrameBase(kind="frame", project_id="p1", source_t=30.0))


def test_pin_frame_toggles_and_unknown_raises_404(engine, settings, video, search):
    search()
    with Session(engine) as s:
        target = candidates(s.get(Clip, "c1"), settings)[-1]
    pinned = pin_frame(engine, settings, "c1", target.id, True)
    assert pinned.pinned is True
    with Session(engine) as s:
        assert candidates(s.get(Clip, "c1"), settings)[0].id == target.id
    unpinned = pin_frame(engine, settings, "c1", target.id, False)
    assert unpinned.pinned is False
    with pytest.raises(AppError) as exc:
        pin_frame(engine, settings, "c1", "ffffffffffffffff", True)
    assert (exc.value.code, exc.value.status) == ("NOT_FOUND", 404)


def test_pinned_candidate_base_png_survives_pruning(engine, settings, video, folder):
    saved = save_frame(engine, settings, "c1", FrameBase(kind="frame", project_id="p1", source_t=12.0))
    pin_frame(engine, settings, "c1", saved.id, True)
    pinned_base = frame_name("p1", 12.0, None)
    assert (folder / pinned_base).is_file()

    from app.domain.cover import ClassicCoverSpec

    for i in range(8):
        with Session(engine) as s:
            clip = s.get(Clip, "c1")
            spec = ClassicCoverSpec(base=FrameBase(kind="frame", project_id="p1", source_t=13.0 + i * 0.5))
            inputs = cover_inputs(s, settings, clip, spec)
        ensure_base(inputs)
    assert (folder / pinned_base).is_file()


def test_pruning_ignores_corrupt_frames_json(engine, settings, video, folder):
    from app.domain.cover import ClassicCoverSpec

    folder.mkdir(parents=True, exist_ok=True)
    (folder / "frames.json").write_text("{rusak", encoding="utf-8")
    with Session(engine) as s:
        clip = s.get(Clip, "c1")
        inputs = cover_inputs(s, settings, clip, ClassicCoverSpec(base=FrameBase(**FRAME)))
    assert ensure_base(inputs).is_file()


def test_ensure_source_supports_in_clip_and_trimmed_bumper_frame(engine, settings, video, folder):
    in_clip = ensure_source(engine, settings, "c1", FrameBase(**FRAME))
    trimmed = ensure_source(engine, settings, "c1", FrameBase(kind="frame", project_id="p1", source_t=30.0))
    with Session(engine) as s:
        clip = s.get(Clip, "c1")
        in_clip_path = source_picture(clip, settings, in_clip.key)
        trimmed_path = source_picture(clip, settings, trimmed.key)
        assert in_clip_path is not None and in_clip_path.parent == folder
        assert trimmed_path is not None and trimmed_path.parent == bumper_dir(clip, settings)
    assert (in_clip.width, in_clip.height) == (1920, 1080)
    assert (trimmed.width, trimmed.height) == (1920, 1080)
    (settings.data_dir / "projects" / "p1" / "source.mp4").unlink()
    assert ensure_source(engine, settings, "c1", FrameBase(kind="frame", project_id="p1", source_t=30.0)) == trimmed


def test_save_frame_writes_thumbnail_inside_lock(engine, settings, video, monkeypatch):
    lock_depth = 0
    original_hold = cover_materials._LOCKS.hold
    original_replace = cover_materials.os.replace
    thumb_lock_depths: list[int] = []

    from contextlib import contextmanager

    @contextmanager
    def tracked_hold(name: str):
        nonlocal lock_depth
        with original_hold(name):
            lock_depth += 1
            try:
                yield
            finally:
                lock_depth -= 1

    def tracked_replace(src, dst):
        if str(dst).endswith(".jpg"):
            thumb_lock_depths.append(lock_depth)
        return original_replace(src, dst)

    monkeypatch.setattr(cover_materials._LOCKS, "hold", tracked_hold)
    monkeypatch.setattr(cover_materials.os, "replace", tracked_replace)

    saved = save_frame(engine, settings, "c1", FrameBase(**FRAME))
    assert saved.id
    assert thumb_lock_depths == [1]


def test_ensure_source_falls_through_when_cached_file_vanishes(engine, settings, video, folder, monkeypatch):
    first = ensure_source(engine, settings, "c1", FrameBase(**FRAME))
    original_size = cover_materials.picture_size
    calls = 0

    def vanishing_size(path):
        nonlocal calls
        calls += 1
        if calls == 1:
            raise FileNotFoundError(path)
        return original_size(path)

    monkeypatch.setattr(cover_materials, "picture_size", vanishing_size)
    second = ensure_source(engine, settings, "c1", FrameBase(**FRAME))
    assert second == first and calls == 2


def test_ensure_source_checks_and_measures_bumper_cache_under_lock(engine, settings, video, monkeypatch):
    from contextlib import contextmanager

    from app.services import bumper

    with Session(engine) as s:
        bfolder = str(bumper_dir(s.get(Clip, "c1"), settings))
    held = False
    original_hold = bumper.hold_lock
    original_size = cover_materials.picture_size
    observed: list[tuple[str, bool]] = []

    @contextmanager
    def tracked_hold(name: str):
        nonlocal held
        with original_hold(name):
            was_held = held
            if name == bfolder:
                held = True
            try:
                yield
            finally:
                held = was_held

    def tracked_size(path):
        observed.append((str(path.parent), held))
        return original_size(path)

    monkeypatch.setattr(bumper, "hold_lock", tracked_hold)
    monkeypatch.setattr(cover_materials, "picture_size", tracked_size)
    assert callable(bumper.saved_names) and callable(bumper.frame_for)

    trimmed = FrameBase(kind="frame", project_id="p1", source_t=30.0)
    ensure_source(engine, settings, "c1", trimmed)  # cache miss in bumper_dir
    ensure_source(engine, settings, "c1", trimmed)  # cache hit in bumper_dir
    assert observed == [(bfolder, True), (bfolder, True)]


@pytest.mark.parametrize("items", [["bad"], [None]])
def test_corrupt_non_dict_candidate_in_frames_json_recovers_empty(engine, settings, video, folder, items):
    from app.core.fs import atomic_write_json

    folder.mkdir(parents=True, exist_ok=True)
    atomic_write_json(folder / "frames.json", {"items": items})
    with Session(engine) as s:
        assert candidates(s.get(Clip, "c1"), settings) == []


def test_ensure_source_rejects_foreign_project_outside_pieces(engine, settings, video, change):
    from app.services.bumper_refs import OTHER_PROJECT

    foreign = FrameBase(kind="frame", project_id="other-project", source_t=30.0)
    with pytest.raises(AppError) as exc:
        ensure_source(engine, settings, "c1", foreign)
    assert (exc.value.code, exc.value.status, exc.value.message) == ("VALIDATION", 422, OTHER_PROJECT)

    change(project_id=None)
    with pytest.raises(AppError) as exc:
        ensure_source(engine, settings, "c1", FrameBase(kind="frame", project_id="p1", source_t=30.0))
    assert (exc.value.code, exc.value.status, exc.value.message) == ("VALIDATION", 422, OTHER_PROJECT)
