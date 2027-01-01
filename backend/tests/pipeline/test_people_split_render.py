"""V25b: real ffmpeg renders of the split screen. Every person stands in a field of one colour."""
import subprocess
from pathlib import Path

import numpy as np
import pytest
from PIL import Image, ImageDraw

from app.domain.canvas import CANVASES, Canvas
from app.domain.framing import preview_size
from app.pipeline.render_v2 import (
    PieceInput,
    PreviewWindow,
    RenderSpec,
    SegmentSpec,
    build_render_command_v2,
    render_clip_v2,
)

pytestmark = pytest.mark.slow

SIZE = (1920, 1080)
FIELDS = ((200, 40, 40), (40, 160, 40), (40, 40, 200))  # left, middle, right
ORDER = (2, 0, 1)  # the order of the clicks
PEOPLE = [{"x": (field + 0.5) / 3, "y": 0.5, "zoom": 3.0} for field in ORDER]
PART_S = 0.5
GREY = {"brightness": 0, "contrast": 0, "saturation": -100, "temperature": 0}


@pytest.fixture(scope="module")
def video(tmp_path_factory) -> Path:
    folder = tmp_path_factory.mktemp("media")
    image = Image.new("RGB", SIZE)
    draw = ImageDraw.Draw(image)
    for i, color in enumerate(FIELDS):
        draw.rectangle((i * 640, 0, (i + 1) * 640 - 1, SIZE[1]), fill=color)
    image.save(folder / "v.png")
    subprocess.run(
        ["ffmpeg", "-v", "error", "-y", "-loop", "1", "-framerate", "30", "-t", "3", "-i", str(folder / "v.png"),
         "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=3",
         "-c:v", "libx264", "-preset", "ultrafast", "-crf", "6", "-pix_fmt", "yuv420p", "-c:a", "aac",
         str(folder / "v.mp4")],
        check=True, timeout=60)
    return folder / "v.mp4"


def _spec(video: Path, canvas: Canvas, people: list[dict], color: dict | None = None) -> RenderSpec:
    """A split part between two ordinary ones, so the joins are rendered too."""
    parts = (("fit_blur", {}), ("people_split", {"people": people}), ("face_crop", {}))
    segments = [
        SegmentSpec(i * PART_S, (i + 1) * PART_S, 0, layout, params, color=color)
        for i, (layout, params) in enumerate(parts)
    ]
    return RenderSpec(pieces=[PieceInput(video, 0.0, 3 * PART_S, *SIZE, True)], segments=segments, canvas=canvas)


def _split_frame(path: Path, size: tuple[int, int]) -> np.ndarray:
    """Picture in the middle of the split part."""
    out = subprocess.run(
        ["ffmpeg", "-v", "error", "-ss", "0.75", "-i", str(path), "-frames:v", "1", "-f", "rawvideo",
         "-pix_fmt", "rgb24", "-"], capture_output=True, check=True, timeout=30)
    return np.frombuffer(out.stdout, np.uint8).reshape(size[1], size[0], 3).astype(np.int16)


def _fields_in(frame: np.ndarray, count: int, wide: bool) -> list[int]:
    """Which field every part shows; the whole part has to have that colour, up to its edges."""
    shown = []
    for part in np.array_split(frame, count, axis=1 if wide else 0):
        inner = part[6:-6, 6:-6]
        matches = [i for i, color in enumerate(FIELDS) if np.abs(inner - np.array(color)).max() <= 40]
        assert len(matches) == 1, f"potongan berisi lebih dari satu warna: {inner.reshape(-1, 3).mean(axis=0)}"
        shown += matches
    return shown


@pytest.mark.parametrize("aspect", ["9:16", "1:1", "16:9", "2.39:1"])
@pytest.mark.parametrize("count", [2, 3])
def test_people_appear_in_the_order_of_the_clicks(tmp_path, video, aspect, count):
    canvas = CANVASES[aspect]
    final = render_clip_v2(_spec(video, canvas, PEOPLE[:count]), tmp_path)
    frame = _split_frame(final, (canvas.width, canvas.height))
    assert _fields_in(frame, count, canvas.is_wide) == list(ORDER[:count])


def test_the_fast_preview_shows_the_same(tmp_path, video):
    canvas = CANVASES["9:16"]
    preview = tmp_path / "preview.partial.mp4"
    subprocess.run(build_render_command_v2(_spec(video, canvas, PEOPLE), preview, window=PreviewWindow(0.0, 1.5)),
                   capture_output=True, check=True, timeout=60)
    assert _fields_in(_split_frame(preview, preview_size(canvas)), 3, False) == list(ORDER)


def test_a_colour_filter_works_on_the_whole_split(tmp_path, video):
    canvas = CANVASES["9:16"]
    final = render_clip_v2(_spec(video, canvas, PEOPLE, color=GREY), tmp_path)
    frame = _split_frame(final, (canvas.width, canvas.height))
    assert (frame.max(axis=2) - frame.min(axis=2)).max() <= 12
