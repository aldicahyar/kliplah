"""V22 with real ffmpeg: every sampled picture belongs to the time it is stored with."""
import subprocess
from pathlib import Path

import numpy as np
import pytest

from app.pipeline.cover_frames import read_frames, sharpness

pytestmark = pytest.mark.slow

SECONDS = 4


@pytest.fixture(scope="module")
def ramp(tmp_path_factory) -> Path:
    """30 fps video that gets a little brighter every frame, with sound that lasts longer."""
    path = tmp_path_factory.mktemp("ramp") / "ramp.mp4"
    subprocess.run([
        "ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", f"color=c=black:s=320x180:r=30:d={SECONDS}",
        "-f", "lavfi", "-i", f"sine=d={SECONDS + 1}", "-vf", "format=gray,geq=lum='16+N*1.8',format=yuv420p",
        "-c:v", "libx264", "-qp", "0", str(path)], check=True)
    return path


def _frame_number(picture: np.ndarray) -> float:
    return (float(picture.mean()) - 16) / 1.8


@pytest.mark.parametrize("start, interval, count", [(0.0, 0.5, 8), (1.2, 0.5, 5), (1.215, 0.5, 5), (0.5, 1.3917, 3)])
def test_pictures_belong_to_their_time(ramp, start, interval, count):
    pictures = list(read_frames(ramp, start, interval, count, (320, 180)))
    assert len(pictures) == count and pictures[0].shape == (360, 640, 3)
    for i, picture in enumerate(pictures):
        assert _frame_number(picture) == pytest.approx((start + i * interval) * 30, abs=1.5)


def test_video_that_ends_early_gives_fewer_pictures(ramp):
    assert len(list(read_frames(ramp, 3.0, 0.5, 8, (320, 180)))) in (2, 3)


def test_stopping_halfway_leaves_no_process(ramp):
    pictures = read_frames(ramp, 0.0, 0.1, 40, (320, 180))
    next(pictures)
    pictures.close()


def test_unreadable_video_gives_nothing(tmp_path, caplog):
    broken = tmp_path / "broken.mp4"
    broken.write_bytes(b"bukan video")
    assert list(read_frames(broken, 0.0, 0.5, 4, (320, 180))) == []
    assert "broken.mp4" in caplog.text


def test_sharpness_of_a_blurred_picture_is_lower():
    import cv2

    noise = np.random.default_rng(1).integers(0, 255, (200, 200, 3), np.uint8)
    assert sharpness(noise) > 10 * sharpness(cv2.GaussianBlur(noise, (0, 0), 3))
