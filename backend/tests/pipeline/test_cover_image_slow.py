"""V22 with real ffmpeg: colors, sizes, empty tails and where the letters land."""
import subprocess
from pathlib import Path

import cv2
import numpy as np
import pytest

from app.domain.canvas import CANVASES
from app.domain.cover import ClassicCoverSpec, cover_crop
from app.domain.fonts import FONTS_DIR
from app.domain.framing import preview_size
from app.pipeline.ass_cover import cover_ass, cover_text
from app.pipeline.cover_image import (
    ComposeInput,
    compose_command,
    frame_command,
    picture_command,
    picture_size,
    shown_frame_seek,
    write_image,
)
from app.pipeline.render import _probe
from app.pipeline.render_v2 import LogoInput, PieceInput, RenderSpec, SegmentSpec, build_render_command_v2

pytestmark = pytest.mark.slow

BRICK = (200, 60, 40)
TOLERANCE = 6
CONTRAST = {"brightness": 0, "contrast": 40, "saturation": 0, "temperature": 0}


def _ffmpeg(*args: object) -> None:
    subprocess.run(["ffmpeg", "-v", "error", "-y", *map(str, args)], check=True)


def _video(path: Path, *, fps: int = 30, seconds: float = 3.0, full_range: bool = False, audio_s: float = 0) -> Path:
    """A brick-colored bt709 video; ``audio_s`` longer than ``seconds`` leaves a tail without a picture."""
    out_range, pixels = ("pc", "yuvj420p") if full_range else ("tv", "yuv420p")
    color = "0x%02X%02X%02X" % BRICK
    args = ["-f", "lavfi", "-i", f"color=c={color}:s=1280x720:r={fps}:d={seconds},format=rgb24"]
    if audio_s:
        args += ["-f", "lavfi", "-i", f"sine=d={audio_s}"]
    _ffmpeg(*args, "-vf", f"scale=out_color_matrix=bt709:out_range={out_range},format={pixels},"
            f"setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709:range={out_range}",
            "-c:v", "libx264", "-crf", "10", path)
    return path


def _pixels(path: Path) -> np.ndarray:
    return cv2.cvtColor(cv2.imdecode(np.fromfile(path, np.uint8), cv2.IMREAD_COLOR), cv2.COLOR_BGR2RGB).astype(int)


def _middle(path: Path) -> np.ndarray:
    picture = _pixels(path)
    return picture[picture.shape[0] // 2, picture.shape[1] // 2]


def _frame(source: Path, t: float, out: Path, color: dict | None = None) -> bool:
    return write_image(lambda path: frame_command(source, t, 720, color, path), out)


def _compose(base: Path, out: Path, aspect: str = "9:16", *, logo: Path | None = None, small: bool = False, **values):
    """Compose ``values`` over ``base`` the way the service does and return the text layout."""
    canvas = CANVASES[aspect]
    spec = ClassicCoverSpec.model_validate({"base": {"kind": "asset", "asset_id": "a"}, **values})
    size = picture_size(base)
    layout = cover_text(spec, canvas, None, (200, 200) if logo else None)
    ass_path = out.with_suffix(".ass")
    ass_path.write_text(cover_ass(spec, layout, canvas), encoding="utf-8")
    inp = ComposeInput(
        base, cover_crop(spec.base, *size, canvas), canvas, spec.dim, layout.main and layout.main.rect, ass_path,
        logo and LogoInput(logo, "top-right", 200, 1.0), layout.logo_box,
        preview_size(canvas) if small else (canvas.width, canvas.height))
    assert write_image(lambda path: compose_command(inp, path), out)
    return layout


@pytest.fixture(scope="module")
def grey(tmp_path_factory) -> Path:
    path = tmp_path_factory.mktemp("grey") / "grey.png"
    cv2.imencode(".png", np.full((1080, 1920, 3), 90, np.uint8))[1].tofile(path)
    return path


@pytest.mark.parametrize("fps, last_t", [(30, 2.9), (8, 2.875)])
def test_moment_at_the_very_end_has_a_frame(tmp_path, fps, last_t):
    """0.1 s before the end is a frame at 30 fps; at 8 fps the step back of 0.5 s has to find one."""
    source = _video(tmp_path / "v.mp4", fps=fps)
    found = _frame(source, last_t, tmp_path / "a.png") or _frame(source, last_t - 0.5, tmp_path / "a.png")
    assert found and np.abs(_middle(tmp_path / "a.png") - BRICK).max() <= TOLERANCE


def test_moment_in_an_audio_only_tail_steps_back(tmp_path):
    source = _video(tmp_path / "v.mp4", audio_s=3.3)
    assert _frame(source, 3.2, tmp_path / "a.png") is False
    assert _frame(source, 2.7, tmp_path / "a.png") is True


@pytest.mark.parametrize("t, start, colour", [
    (0.97, 0.0, "red"), (0.99, 0.0, "red"), (1.0, 0.0, "blue"), (1.01, 0.0, "blue"), (1.01, 1.0, "blue"), (0.0, 0.0, "red"),
])
def test_frame_at_a_cut_is_the_one_on_screen(tmp_path, t, start, colour):
    source, out = tmp_path / "v.mp4", tmp_path / "a.png"
    _ffmpeg("-f", "lavfi", "-i", "color=c=red:s=320x180:r=30:d=1", "-f", "lavfi", "-i", "color=c=blue:s=320x180:r=30:d=1",
            "-filter_complex", "[0:v][1:v]concat=n=2:v=1,format=yuv420p", "-c:v", "libx264", source)
    assert _frame(source, shown_frame_seek(t, start, _probe(source)), out)
    red, _, blue = _middle(out)
    assert ("red" if red > blue else "blue") == colour


@pytest.mark.parametrize("aspect", ["9:16", "1:1", "2.39:1"])
def test_size_is_the_canvas_or_half_of_it(tmp_path, grey, aspect):
    canvas = CANVASES[aspect]
    _compose(grey, tmp_path / "full.jpg", aspect, text="HALO")
    _compose(grey, tmp_path / "small.jpg", aspect, text="HALO", small=True)
    assert picture_size(tmp_path / "full.jpg") == (canvas.width, canvas.height)
    assert picture_size(tmp_path / "small.jpg") == preview_size(canvas)


def test_colors_of_the_video_are_kept(tmp_path):
    _frame(_video(tmp_path / "v.mp4"), 1.0, tmp_path / "base.png")
    _compose(tmp_path / "base.png", tmp_path / "even.jpg", dim=0)
    _compose(tmp_path / "base.png", tmp_path / "dark.jpg", dim=60)
    assert np.abs(_middle(tmp_path / "even.jpg") - BRICK).max() <= TOLERANCE
    assert np.abs(_middle(tmp_path / "dark.jpg") - np.array(BRICK) * 0.4).max() <= TOLERANCE


@pytest.mark.parametrize("full_range", [False, True])
def test_filter_matches_the_rendered_video(tmp_path, full_range):
    source = _video(tmp_path / "v.mp4", full_range=full_range, audio_s=3.0)
    spec = RenderSpec(
        [PieceInput(source, 0.0, 3.0, 1280, 720)], fonts_dir=FONTS_DIR,
        segments=[SegmentSpec(0.0, 3.0, 0, "face_crop", color=CONTRAST)])
    subprocess.run(build_render_command_v2(spec, tmp_path / "out.mp4"), check=True, capture_output=True)
    _frame(tmp_path / "out.mp4", 1.0, tmp_path / "video.png")
    _frame(source, 1.0, tmp_path / "cover.png", CONTRAST)
    assert np.abs(_middle(tmp_path / "cover.png") - _middle(tmp_path / "video.png")).max() <= TOLERANCE


@pytest.mark.parametrize("aspect, layout, text", [
    ("9:16", "bawah", "PIKIR TIGA KALI"), ("9:16", "atas", "gajah pergi, yuk"), ("16:9", "bawah", "PIKIR TIGA KALI"),
    ("1:1", "bawah_kecil_atas", "OK"),
])
@pytest.mark.parametrize("font", ["Anton", "Poppins Black"])
def test_letters_are_inside_their_rectangle(tmp_path, grey, aspect, layout, text, font):
    placed = _compose(grey, tmp_path / "c.jpg", aspect, text=text, layout=layout, font_family=font, uppercase=False)
    rows, columns = np.where(_pixels(tmp_path / "c.jpg").min(axis=2) > 200)
    rect = placed.main.rect
    # Round letters such as "O" pass the line a little, and letters such as "k" are taller than capitals.
    edge = 0.02 * placed.main.size
    rise = edge if text.isupper() else 0.08 * placed.main.size
    assert rect.y - rise <= rows.min() and rows.max() <= rect.y + rect.h + edge
    assert rect.x - edge <= columns.min() and columns.max() <= rect.x + rect.w + edge
    assert rows.max() - rows.min() > 0.75 * rect.h and columns.max() - columns.min() > 0.9 * rect.w


def test_text_has_exactly_the_chosen_colors(tmp_path):
    black = tmp_path / "black.png"
    cv2.imencode(".png", np.zeros((1920, 1080, 3), np.uint8))[1].tofile(black)
    _compose(black, tmp_path / "white.jpg", text="PUTIH BERSIH")
    assert _pixels(tmp_path / "white.jpg").max(axis=(0, 1)).min() >= 253
    _compose(black, tmp_path / "accent.jpg", text="PUTIH BERSIH", accent_color="#C83C28", accent_word=1)
    picture = _pixels(tmp_path / "accent.jpg").reshape(-1, 3)
    assert (np.abs(picture - BRICK).max(axis=1) <= TOLERANCE).sum() > 10_000


def test_background_is_darkest_behind_the_text(tmp_path, grey):
    placed = _compose(grey, tmp_path / "c.jpg", text="PIKIR TIGA KALI", dim=20)
    side = _pixels(tmp_path / "c.jpg")[:, 20, 0]
    middle = round(placed.main.rect.y + placed.main.rect.h / 2)
    assert side[middle] == pytest.approx(90 * 0.4, abs=3) and side[40] == pytest.approx(90 * 0.8, abs=3)


def test_logo_and_transparent_pictures(tmp_path):
    picture = np.full((400, 400, 4), 255, np.uint8)
    picture[:, :200, 3] = 0
    cv2.imencode(".png", picture)[1].tofile(tmp_path / "own.png")
    assert write_image(lambda path: picture_command(tmp_path / "own.png", path), tmp_path / "base.png")
    flat = _pixels(tmp_path / "base.png")
    assert flat[200, 100].tolist() == [0, 0, 0] and flat[200, 300].tolist() == [255, 255, 255]

    red = np.zeros((100, 100, 4), np.uint8)
    red[...] = (0, 0, 255, 255)
    cv2.imencode(".png", red)[1].tofile(tmp_path / "logo.png")
    black = tmp_path / "black.png"
    cv2.imencode(".png", np.zeros((1920, 1080, 3), np.uint8))[1].tofile(black)
    box = _compose(black, tmp_path / "c.jpg", logo=tmp_path / "logo.png", dim=0).logo_box
    drawn = _pixels(tmp_path / "c.jpg")
    assert drawn[round(box.y + box.h / 2), round(box.x + box.w / 2), 0] > 240
    assert drawn[round(box.y + box.h + 20), round(box.x + box.w / 2)].max() < 10
