"""V23: real card videos."""
import subprocess

import numpy as np
import pytest

from app.domain.bumper import presets
from app.domain.canvas import CANVASES
from app.pipeline.bumper_card import FadeSpec, card_command, still_command, write_scene
from app.pipeline.bumper_scenes import build_scene
from app.pipeline.bumper_segment import DEFAULT_TAGS
from app.pipeline.cover_image import read_picture
from tests.pipeline.bumper_world import card_input

pytestmark = pytest.mark.slow
SMALL_SIDE = 270
CUT = FadeSpec(None, 0.03)


def frames(path, size) -> np.ndarray:
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", str(path), "-f", "rawvideo", "-pix_fmt", "bgr24", "-"],
                         capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.uint8).reshape(-1, size[1], size[0], 3)


def make(preset, aspect, tmp_path, fade=CUT, out_size=None, **values):
    canvas = CANVASES[aspect]
    shrink = SMALL_SIDE / min(canvas.width, canvas.height)
    size = out_size or (round(canvas.width * shrink / 2) * 2, round(canvas.height * shrink / 2) * 2)
    files = write_scene(build_scene(card_input(preset, aspect, **values)), tmp_path)
    video, still = tmp_path / "card.mp4", tmp_path / "still.png"
    subprocess.run(card_command(files, canvas, 60, video, sound=None, fade=fade, tags=DEFAULT_TAGS, cover=None,
                                out_size=size), check=True, capture_output=True)
    subprocess.run(still_command(files, canvas, 59 / 30, still, size), check=True, capture_output=True)
    return frames(video, size), read_picture(still).astype(int)


@pytest.mark.parametrize("aspect", ["9:16", "16:9"])
@pytest.mark.parametrize("preset", presets())
def test_every_card_plays(preset, aspect, tmp_path):
    shown, still = make(preset, aspect, tmp_path, text="Pikir tiga kali", small_text="kata dokter", accent_word=1)
    assert len(shown) == 60
    assert all(frame.mean() > 8 for frame in shown[10:])
    assert np.abs(shown[-1].astype(int) - still).mean() <= 4


def test_colors_come_out_as_chosen(tmp_path):
    shown, still = make("polos_warna", "9:16", tmp_path, color="#D3121B", text="IIII", accent_word=0,
                        accent_color="#1473E6", out_size=(1080, 1920))
    for picture in (shown[-1].astype(int), still):
        assert np.abs(picture[40:80, 40:80].mean((0, 1)) - (0x1B, 0x12, 0xD3)).max() <= 4
        blue = picture[(picture[..., 0] > 180) & (picture[..., 2] < 80)]
        assert len(blue) > 500 and np.abs(np.median(blue, 0) - (0xE6, 0x73, 0x14)).max() <= 6


def test_slow_zoom_moves_evenly(tmp_path):
    """Every frame differs a little from the one before; a zoom in whole pixels would stand still in between."""
    shown, _still = make("foto_penuh", "9:16", tmp_path, out_size=(540, 960))
    steps = [np.abs(b.astype(int) - a.astype(int)).mean() for a, b in zip(shown[5:], shown[6:])]
    assert min(steps) > 0.25 * np.median(steps) > 0


def test_fades_to_and_from_black(tmp_path):
    out, _ = make("polos_warna", "9:16", tmp_path, fade=FadeSpec("out", 0.3))
    assert out[-1].mean() < 0.2 * out[30].mean() and out[45].mean() == pytest.approx(out[30].mean(), abs=1)
    into, _ = make("polos_warna", "9:16", tmp_path, fade=FadeSpec("in", 0.3))
    assert into[0].mean() < 0.2 * into[30].mean()
