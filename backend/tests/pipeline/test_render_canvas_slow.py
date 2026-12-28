"""V20: real ffmpeg renders of every output aspect. Colours in the source tell which part of it is visible."""
import json
import subprocess
from pathlib import Path

import numpy as np
import pytest
from PIL import Image, ImageDraw

from app.core.models import SubtitleLine
from app.domain.canvas import CANVASES, DEFAULT_CANVAS, Canvas, style_for_canvas
from app.domain.clip_doc import Overlay
from app.domain.framing import fit_box, preview_size
from app.domain.layouts import validate_layout_params
from app.domain.style import deep_merge, default_style
from app.domain.video_effects import effective_transitions
from app.pipeline.ass_v2 import build_ass_v2
from app.pipeline.caption_layout import row_center_ys
from app.pipeline.render_v2 import (
    PieceInput,
    PngOverlay,
    PreviewWindow,
    RenderSpec,
    SecondaryInput,
    SegmentSpec,
    VideoFx,
    build_render_command_v2,
    render_clip_v2,
)

pytestmark = pytest.mark.slow

BANDS = {"top": (200, 40, 40), "middle": (40, 160, 40), "bottom": (40, 40, 200)}
CORNERS = {"tl": (230, 230, 30), "tr": (220, 40, 220), "bl": (30, 220, 220), "br": (235, 235, 235)}
CORNER_PX = 120
SOURCE_S = 3.0
PART_S = 0.5
DARK = (20, 20, 20)
ORANGE = (240, 140, 20)
WIDE = CANVASES["16:9"]
SIZES = {"wide": (1920, 1080), "tall": (1080, 1920)}


def _encode(image: Image.Image, path: Path) -> Path:
    png = path.with_suffix(".png")
    image.save(png)
    subprocess.run(
        ["ffmpeg", "-v", "error", "-y", "-loop", "1", "-framerate", "30", "-t", str(SOURCE_S), "-i", str(png),
         "-f", "lavfi", "-i", f"sine=frequency=440:sample_rate=48000:duration={SOURCE_S}",
         "-c:v", "libx264", "-preset", "ultrafast", "-crf", "6", "-pix_fmt", "yuv420p", "-c:a", "aac", str(path)],
        check=True, timeout=60,
    )
    return path


def _pattern(width: int, height: int) -> Image.Image:
    image = Image.new("RGB", (width, height))
    draw = ImageDraw.Draw(image)
    for i, color in enumerate(BANDS.values()):
        draw.rectangle((0, i * height // 3, width, (i + 1) * height // 3 - 1), fill=color)
    last_x, last_y = width - CORNER_PX, height - CORNER_PX
    for color, (x, y) in zip(CORNERS.values(), ((0, 0), (last_x, 0), (0, last_y), (last_x, last_y))):
        draw.rectangle((x, y, x + CORNER_PX - 1, y + CORNER_PX - 1), fill=color)
    return image


@pytest.fixture(scope="module")
def media(tmp_path_factory) -> dict[str, Path]:
    folder = tmp_path_factory.mktemp("media")
    out = {name: _encode(_pattern(*size), folder / f"{name}.mp4") for name, size in SIZES.items()}
    out["dark"] = _encode(Image.new("RGB", SIZES["wide"], DARK), folder / "dark.mp4")
    out["orange"] = _encode(Image.new("RGB", SIZES["wide"], ORANGE), folder / "orange.mp4")
    return out


def _spec(source: Path, size: tuple[int, int], canvas: Canvas, *layouts: tuple[str, dict], **kwargs) -> RenderSpec:
    box = kwargs.pop("facecam_box", None)
    segments = [
        SegmentSpec(i * PART_S, (i + 1) * PART_S, 0, layout, params, facecam_box=box,
                    secondary_index=0 if layout == "stack" else None)
        for i, (layout, params) in enumerate(layouts)
    ]
    return RenderSpec(pieces=[PieceInput(source, 0.0, len(layouts) * PART_S, *size, True)], segments=segments,
                      canvas=canvas, **kwargs)


def _probe(path: Path) -> dict:
    out = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                          "stream=width,height,sample_aspect_ratio", "-of", "json", str(path)],
                         capture_output=True, check=True, timeout=30)
    return json.loads(out.stdout)["streams"][0]


def _frame(path: Path, t: float, canvas: Canvas) -> np.ndarray:
    out = subprocess.run(["ffmpeg", "-v", "error", "-ss", f"{t:.3f}", "-i", str(path), "-frames:v", "1",
                          "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], capture_output=True, check=True, timeout=30)
    return np.frombuffer(out.stdout, dtype=np.uint8).reshape((canvas.height, canvas.width, 3)).astype(np.int16)


def _is(pixel: np.ndarray, color: tuple[int, int, int]) -> bool:
    return bool(np.abs(pixel - np.array(color)).max() <= 40)


def _center_of(frame: np.ndarray, mask: np.ndarray) -> tuple[float, float]:
    ys, xs = np.where(mask)
    assert len(xs) > 0, "unsur tidak terlihat"
    return (xs.min() + xs.max() + 1) / 2, (ys.min() + ys.max() + 1) / 2


def _color_change(line: np.ndarray, before: tuple[int, int, int]) -> int:
    """Index of the first pixel along ``line`` that no longer has the colour ``before``."""
    return next(i for i, pixel in enumerate(line) if not _is(pixel, before))


@pytest.mark.parametrize("aspect, source", [*((a, "wide") for a in CANVASES), ("1:1", "tall"), ("16:9", "tall")])
def test_every_aspect_renders_at_its_size(tmp_path, media, aspect, source):
    canvas, size = CANVASES[aspect], SIZES[source]
    spec = _spec(media[source], size, canvas, ("face_crop", {}), ("fit_blur", {}), ("fit_solid", {"color": "#101010"}))
    final = render_clip_v2(spec, tmp_path)
    assert _probe(final) == {"width": canvas.width, "height": canvas.height, "sample_aspect_ratio": "1:1"}

    preview = tmp_path / "preview.partial.mp4"
    subprocess.run(build_render_command_v2(spec, preview, window=PreviewWindow(0.0, 1.5)),
                   capture_output=True, check=True, timeout=60)
    assert (_probe(preview)["width"], _probe(preview)["height"]) == preview_size(canvas)
    if canvas.legacy_framing:
        return

    filled = _frame(final, 0.25, canvas)
    for y in range(canvas.height // 6, canvas.height, canvas.height // 6):
        middle = filled[y, canvas.center_x]
        if any(_is(middle, color) for color in BANDS.values()):  # not on the line between two bands
            assert _is(filled[y, 2 + int(CORNER_PX * 2.4)], tuple(middle)), f"tepi kiri tidak terisi di y={y}"
            assert _is(filled[y, -int(CORNER_PX * 2.4)], tuple(middle)), f"tepi kanan tidak terisi di y={y}"

    for t, layout in ((0.75, "fit_blur"), (1.25, "fit_solid")):
        params = validate_layout_params(layout, {})  # the two defaults differ in y
        box = fit_box(*size, canvas, params["y"], params["scale"])
        inset = int(CORNER_PX * box.w / size[0] / 2)
        whole = _frame(final, t, canvas)
        spots = ((box.x + inset, box.y + inset), (box.x + box.w - inset, box.y + inset),
                 (box.x + inset, box.y + box.h - inset), (box.x + box.w - inset, box.y + box.h - inset))
        for name, (x, y) in zip(CORNERS, spots):
            assert _is(whole[y, x], CORNERS[name]), f"sudut {name} tidak terlihat di {layout}"


def test_tall_source_fills_a_wide_canvas_to_the_edges(tmp_path, media):
    final = render_clip_v2(_spec(media["tall"], SIZES["tall"], WIDE, ("face_crop", {})), tmp_path)
    frame = _frame(final, 0.25, WIDE)
    top_band = _color_change(frame[:, WIDE.center_x], BANDS["top"])
    for x in (0, 1, WIDE.width - 2, WIDE.width - 1):
        assert _color_change(frame[:, x], BANDS["top"]) == pytest.approx(top_band, abs=2)
    # 1080x608 of the source from y 437: the band that ends at 640 ends at (640 - 437) * 1920 / 1080 px.
    assert top_band == pytest.approx((640 - 437) * 1920 / 1080, abs=4)


def test_cinema_crop_loses_twice_as_much_at_the_bottom(tmp_path, media):
    canvas = CANVASES["21:9"]
    final = render_clip_v2(_spec(media["wide"], SIZES["wide"], canvas, ("face_crop", {})), tmp_path)
    scale = canvas.width / 1920
    column = _frame(final, 0.25, canvas)[:, canvas.center_x]
    lost_top = 360 - _color_change(column, BANDS["top"]) / scale
    lost_bottom = 1080 - canvas.height / scale - lost_top
    assert lost_top > 50
    assert lost_bottom == pytest.approx(2 * lost_top, abs=4)


def test_split_layouts_sit_side_by_side(tmp_path, media):
    box = {"x": 0.1, "y": 0.72, "w": 0.3, "h": 0.25}  # inside the bottom band
    spec = _spec(media["wide"], SIZES["wide"], WIDE,
                 ("facecam_gameplay", {"split": 0.34, "game_x": 0.5}), ("stack", {"split": 0.45}),
                 facecam_box=box, secondaries=[SecondaryInput(media["orange"], 0.0, *SIZES["wide"])])
    final = render_clip_v2(spec, tmp_path)

    cam = _frame(final, 0.25, WIDE)
    assert all(_is(cam[y, 300], BANDS["bottom"]) for y in (20, 540, 1060))
    assert [_is(cam[y, 1300], color) for y, color in zip((180, 540, 900), BANDS.values())] == [True] * 3
    assert _color_change(cam[300], BANDS["bottom"]) == pytest.approx(652, abs=2)

    stack = _frame(final, 0.75, WIDE)
    assert [_is(stack[y, 430], color) for y, color in zip((180, 540, 900), BANDS.values())] == [True] * 3
    assert all(_is(stack[y, 1500], ORANGE) for y in (20, 540, 1060))
    assert _color_change(stack[300], BANDS["top"]) == pytest.approx(864, abs=2)


OFFSETS = {"subtitle": 420, "hook": 260}
TEXT_SIZE = 100


def _overlay_spec(tmp_path: Path, source: Path, canvas: Canvas) -> RenderSpec:
    text = {"size": TEXT_SIZE, "outline_width": 0}
    style = deep_merge(default_style(), {
        "subtitle": {**text, "color": "#FFFFFF", "position": {"anchor": "bottom", "offset_y": OFFSETS["subtitle"]}},
        "hook": {**text, "color": "#FF0000", "position": {"anchor": "top", "offset_y": OFFSETS["hook"]}},
    })
    shape = Overlay(id="s", type="shape", start=0.0, end=PART_S, x=0.2, y=0.55,
                    style={"shape": "rect", "w": 200, "h": 100, "fill": "#0000FF", "outline_color": "#0000FF",
                           "outline_width": 0, "opacity": 1.0})
    ass = tmp_path / "subs.ass"
    ass.write_text(build_ass_v2([SubtitleLine(id=0, start=0.0, end=PART_S, text="HHH", words=[])], "HHH", PART_S,
                                style_for_canvas(style, canvas), [shape], PART_S, canvas=canvas), encoding="utf-8")
    sticker = tmp_path / "sticker.png"
    Image.new("RGBA", (64, 64), (0, 255, 0, 255)).save(sticker)
    return _spec(source, SIZES["wide"], canvas, ("fit_solid", {"color": "#141414"}), ass_path=ass,
                 png_overlays=[PngOverlay(sticker, x=0.8, y=0.6, size=120, height=120, start=0.0, end=PART_S,
                                          legacy=False)])


def _overlay_centers(tmp_path: Path, source: Path, canvas: Canvas) -> dict[str, tuple[float, float]]:
    tmp_path.mkdir()
    frame = _frame(render_clip_v2(_overlay_spec(tmp_path, source, canvas), tmp_path), 0.25, canvas)
    r, g, b = frame[..., 0], frame[..., 1], frame[..., 2]
    masks = {"subtitle": (r > 135) & (g > 135) & (b > 135), "hook": (r > 135) & (g < 90) & (b < 90),
             "shape": (b > 135) & (r < 90) & (g < 90), "sticker": (g > 135) & (r < 90) & (b < 90)}
    return {name: _center_of(frame, mask) for name, mask in masks.items()}


def test_overlays_and_text_land_where_the_editor_puts_them(tmp_path, media):
    wide = _overlay_centers(tmp_path / "wide", media["dark"], WIDE)
    tall = _overlay_centers(tmp_path / "tall", media["dark"], DEFAULT_CANVAS)
    assert wide["shape"] == pytest.approx((0.2 * 1920, 0.55 * 1080), abs=2)
    assert wide["sticker"] == pytest.approx((0.8 * 1920, 0.6 * 1080), abs=2)
    family = default_style()["font_family"]
    for part, anchor, wide_offset in (("subtitle", "bottom", 236), ("hook", "top", 146)):
        # Capitals sit at the same distance from the row centre on every canvas; the row itself must move.
        row_tall = row_center_ys(1, family, TEXT_SIZE, anchor, OFFSETS[part], DEFAULT_CANVAS)[0]
        row_wide = row_center_ys(1, family, TEXT_SIZE, anchor, wide_offset, WIDE)[0]
        assert wide[part][0] == pytest.approx(960, abs=2)
        assert wide[part][1] - row_wide == pytest.approx(tall[part][1] - row_tall, abs=2)


def test_zoom_and_transition_cover_the_wide_canvas(tmp_path, media):
    zoom = {"id": "z", "type": "zoom", "start": 0.1, "end": 0.3, "scale": 2.0, "x": 0.25, "y": 0.25,
            "motion": "instant"}
    raw = [{"start": 0.0, "end": PART_S},
           {"start": PART_S, "end": 2 * PART_S, "transition": {"type": "dip_black", "duration": 0.2}}]
    spec = _spec(media["wide"], SIZES["wide"], WIDE, ("face_crop", {}), ("face_crop", {}),
                 video_fx=VideoFx(effects=(zoom,), transitions=tuple(effective_transitions(raw, [zoom]))))
    final = render_clip_v2(spec, tmp_path)
    zoomed = _frame(final, 0.2, WIDE)
    assert _color_change(zoomed[:, 960], BANDS["top"]) == pytest.approx(720, abs=2)  # 360 px, twice as large
    assert _color_change(zoomed[60], CORNERS["tl"]) == pytest.approx(2 * CORNER_PX, abs=2)
    assert _frame(final, PART_S, WIDE).max() <= 24  # black up to every corner
    assert _is(_frame(final, 0.85, WIDE)[540, 960], BANDS["middle"])
