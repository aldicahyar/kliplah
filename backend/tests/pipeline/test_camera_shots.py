"""V25b: where the camera changes, and which camera pictures look the same."""
import logging
from pathlib import Path

import cv2
import numpy as np
import pytest

from app.pipeline import camera_shots
from app.pipeline.camera_shots import SAME_CAMERA_MIN, Shot, find_shots, likeness, middle_frame, picture_sign, similar_shots

BLUE, GREEN, RED = (200, 40, 40), (40, 200, 40), (40, 40, 200)


def room(*boxes: tuple[int, int, int, int, tuple[int, int, int]]) -> np.ndarray:
    picture = np.full((360, 640, 3), 90, np.uint8)
    for x, y, w, h, color in boxes:
        picture[y:y + h, x:x + w] = color
    return picture


WIDE = room((40, 60, 160, 300, BLUE), (420, 80, 180, 280, RED), (260, 200, 100, 160, GREEN))
CLOSE = room((180, 20, 300, 340, GREEN), (0, 0, 120, 200, BLUE))


def write_video(path: Path, pictures: list[np.ndarray], fps: int = 10) -> Path:
    writer = cv2.VideoWriter(str(path), cv2.VideoWriter_fourcc(*"mp4v"), fps, (640, 360))
    assert writer.isOpened()
    for picture in pictures:
        writer.write(picture)
    writer.release()
    return path


def test_shots_cover_the_whole_range_in_file_seconds(monkeypatch):
    # The detector leaves out a scene of 0.04 s and stops a little early; neither may leave a hole.
    monkeypatch.setattr(camera_shots, "detect_scenes", lambda *_args: [(0.0, 3.0), (3.04, 7.5), (7.5, 9.9)])
    assert find_shots(Path("v.mp4"), 20.0, 30.0) == [Shot(20.0, 23.04), Shot(23.04, 27.5), Shot(27.5, 30.0)]


def test_one_shot_when_the_camera_never_changes(monkeypatch):
    monkeypatch.setattr(camera_shots, "detect_scenes", lambda *_args: [(0.0, 10.0)])
    assert find_shots(Path("v.mp4"), 5.0, 15.0) == [Shot(5.0, 15.0)]


def test_camera_change_in_a_real_file_is_found(tmp_path):
    video = write_video(tmp_path / "v.mp4", [WIDE] * 40 + [CLOSE] * 40)
    first, second = find_shots(video, 0.0, 8.0)
    assert first.end == second.start == pytest.approx(4.0, abs=0.11)


def test_middle_frame_is_read_and_the_file_is_closed(tmp_path):
    video = write_video(tmp_path / "v.mp4", [WIDE] * 20 + [CLOSE] * 20)
    picture = middle_frame(video, Shot(2.0, 4.0))
    assert likeness(picture_sign(picture), picture_sign(CLOSE)) > 0.95
    video.unlink()  # Windows refuses while the reader is still open


def test_unreadable_frame_gives_nothing_and_closes_the_file(tmp_path, caplog):
    video = write_video(tmp_path / "v.mp4", [WIDE] * 5)
    with caplog.at_level(logging.WARNING):
        assert middle_frame(video, Shot(50.0, 60.0)) is None
    assert "v.mp4" in caplog.text
    video.unlink()


def test_same_camera_with_something_moved_is_still_the_same():
    moved = WIDE.copy()
    moved[200:240, 220:250] = GREEN
    assert likeness(picture_sign(WIDE), picture_sign(moved)) >= SAME_CAMERA_MIN


def test_other_composition_is_not_the_same():
    assert likeness(picture_sign(WIDE), picture_sign(CLOSE)) < SAME_CAMERA_MIN


def test_plain_picture_is_like_nothing():
    plain = picture_sign(np.full((360, 640, 3), 120, np.uint8))
    assert likeness(plain, plain) == 0.0
    assert likeness(plain, picture_sign(WIDE)) == 0.0


def test_neighbours_are_sorted_by_likeness_and_leave_out_the_picture_itself():
    a_little, more = WIDE.copy(), WIDE.copy()
    a_little[200:220, 220:240] = GREEN
    more[140:260, 205:255] = GREEN
    signs = [picture_sign(WIDE), picture_sign(more), None, picture_sign(CLOSE), picture_sign(a_little)]
    neighbours = similar_shots(signs)
    assert neighbours[0] == [4, 1]
    assert neighbours[2] == neighbours[3] == []
    assert 0 in neighbours[1] and 0 in neighbours[4]
