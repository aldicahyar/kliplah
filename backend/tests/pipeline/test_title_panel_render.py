"""V25c slow tests: real ffmpeg renders proving edges stay visible, exact frame switching, and all 10 looks."""
import subprocess
from pathlib import Path

import numpy as np
import pytest
from PIL import Image, ImageDraw

from app.domain.canvas import CANVASES, picture_canvas
from app.domain.fonts import FONTS_DIR
from app.domain.name_label import named_spans
from app.domain.style import default_style
from app.domain.title_panel import TITLE_PANEL_LOOKS, title_panel_layout
from app.domain.video_effects import effective_transitions
from app.pipeline.ass_name_label import name_labels_ass
from app.pipeline.ass_title_panel import backdrop_ass, title_panel_ass
from app.pipeline.render_v2 import Backdrop, PieceInput, RenderSpec, SegmentSpec, VideoFx, render_clip_v2

pytestmark = pytest.mark.slow

SRC_W, SRC_H = 1920, 1080
TOP_COLOR = np.array([255, 0, 255])  # magenta top border
BOT_COLOR = np.array([0, 255, 255])  # cyan bottom border
BAND_H = 36


@pytest.fixture(scope="module")
def striped_video(tmp_path_factory) -> Path:
    folder = tmp_path_factory.mktemp("v25c_media")
    img = Image.new("RGB", (SRC_W, SRC_H), (60, 70, 90))
    draw = ImageDraw.Draw(img)
    # Distinct middle color strips so split screen shows left vs right clearly.
    draw.rectangle((0, 0, SRC_W // 2, SRC_H), fill=(70, 90, 120))
    draw.rectangle((SRC_W // 2, 0, SRC_W, SRC_H), fill=(90, 70, 110))
    draw.rectangle((0, 0, SRC_W, BAND_H), fill=tuple(TOP_COLOR))
    draw.rectangle((0, SRC_H - BAND_H, SRC_W, SRC_H), fill=tuple(BOT_COLOR))
    img.save(folder / "src.png")
    out = folder / "src.mp4"
    subprocess.run(
        [
            "ffmpeg", "-v", "error", "-y", "-loop", "1", "-framerate", "30", "-t", "2.0",
            "-i", str(folder / "src.png"),
            "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=2.0",
            "-c:v", "libx264", "-preset", "ultrafast", "-crf", "6", "-pix_fmt", "yuv420p", "-c:a", "aac",
            str(out),
        ],
        check=True,
        timeout=60,
    )
    return out


def _frame_at(video: Path, frame_num: int, size: tuple[int, int]) -> np.ndarray:
    out = subprocess.run(
        [
            "ffmpeg", "-v", "error", "-i", str(video),
            "-vf", f"select=eq(n\\,{frame_num})", "-frames:v", "1",
            "-f", "rawvideo", "-pix_fmt", "rgb24", "-",
        ],
        capture_output=True,
        check=True,
        timeout=30,
    )
    return np.frombuffer(out.stdout, np.uint8).reshape(size[1], size[0], 3).astype(np.int16)


def _has_color(region: np.ndarray, target: np.ndarray, tol: int = 55) -> bool:
    return bool((np.abs(region - target).max(axis=2) <= tol).any())


@pytest.mark.parametrize("aspect,layout", [
    ("9:16", "face_crop"),
    ("9:16", "people_split"),
    ("16:9", "face_crop"),
])
def test_panel_keeps_top_and_bottom_edges_visible(tmp_path: Path, striped_video: Path, aspect: str, layout: str) -> None:
    canvas = CANVASES[aspect]
    panel = {"enabled": True, "look": "krem-merah", **TITLE_PANEL_LOOKS["krem-merah"]["panel"]}
    layout_info = title_panel_layout("Kenapa dokter susah komunikasi?", panel, canvas, "id", False)
    assert layout_info is not None
    panel_ass = backdrop_ass(title_panel_ass(layout_info, panel, (), 1.0, canvas), ([], []), canvas)
    assert panel_ass is not None
    ass_path = tmp_path / "panel.ass"
    ass_path.write_text(panel_ass, encoding="utf-8")

    params = (
        {"people": [{"x": 0.25, "y": 0.5, "zoom": 1.0}, {"x": 0.75, "y": 0.5, "zoom": 1.0}]}
        if layout == "people_split"
        else {"x": 0.5, "zoom": 1.0}
    )
    spec = RenderSpec(
        pieces=[PieceInput(striped_video, 0.0, 1.0, SRC_W, SRC_H, True)],
        segments=[SegmentSpec(0.0, 1.0, 0, layout, params)],
        fonts_dir=FONTS_DIR,
        canvas=canvas,
        backdrop=Backdrop(ass_path=ass_path, top=layout_info.height),
    )
    final = render_clip_v2(spec, tmp_path / f"out_{aspect.replace(':', 'x')}_{layout}")
    frame = _frame_at(final, 10, (canvas.width, canvas.height))
    pic = frame[layout_info.height :, :]
    if layout == "people_split":
        top_part, bot_part = np.array_split(pic, 2, axis=0)
        assert _has_color(top_part[:30, :], TOP_COLOR)
        assert _has_color(top_part[-30:, :], BOT_COLOR)
        assert _has_color(bot_part[:30, :], TOP_COLOR)
        assert _has_color(bot_part[-30:, :], BOT_COLOR)
    else:
        assert _has_color(pic[:30, :], TOP_COLOR)
        assert _has_color(pic[-30:, :], BOT_COLOR)


@pytest.mark.parametrize("with_transition", [False, True])
def test_name_label_switches_on_exact_boundary_frame(tmp_path: Path, striped_video: Path, with_transition: bool) -> None:
    canvas = CANVASES["9:16"]
    # Boundary at 0.5 s = exact frame 15. Label A is red (#E5261F), label B is green (#00B84D).
    raw_segs = [
        {"start": 0.0, "end": 0.5, "layout": "face_crop", "person": {"name": "A", "role": ""}},
        {
            "start": 0.5, "end": 1.0, "layout": "face_crop", "person": {"name": "B", "role": ""},
            **({"transition": {"type": "dip_black", "duration": 0.2}} if with_transition else {}),
        },
    ]
    spans = named_spans(raw_segs, canvas, canvas)
    style_a = {**default_style()["name_label"], "look": "krem-merah", "background": "#E5261F", "color": "#FFFFFF", "accent": "#E5261F"}
    style_b = {**style_a, "background": "#00B84D", "accent": "#00B84D"}
    s1, e1 = name_labels_ass([spans[0]], style_a, 0.0, canvas)
    s2, e2 = name_labels_ass([spans[1]], style_b, 0.0, canvas)
    ass_text = backdrop_ass(([], []), (s1 + s2[:0], e1 + e2), canvas)
    assert ass_text is not None
    ass_path = tmp_path / "names.ass"
    ass_path.write_text(ass_text, encoding="utf-8")

    fx = VideoFx(effects=(), transitions=tuple(effective_transitions(raw_segs, []))) if with_transition else None
    spec = RenderSpec(
        pieces=[PieceInput(striped_video, 0.0, 1.0, SRC_W, SRC_H, True)],
        segments=[SegmentSpec(0.0, 0.5, 0, "face_crop", {"x": 0.5}), SegmentSpec(0.5, 1.0, 0, "face_crop", {"x": 0.5})],
        fonts_dir=FONTS_DIR,
        video_fx=fx,
        canvas=canvas,
        backdrop=Backdrop(ass_path=ass_path, top=0),
    )
    final = render_clip_v2(spec, tmp_path / f"switch_{with_transition}")
    before = _frame_at(final, 14, (canvas.width, canvas.height))[:400, :500]
    after = _frame_at(final, 15, (canvas.width, canvas.height))[:400, :500]
    assert _has_color(before, np.array([229, 38, 31]))
    assert not _has_color(before, np.array([0, 184, 77]))
    assert _has_color(after, np.array([0, 184, 77]))
    assert not _has_color(after, np.array([229, 38, 31]))


@pytest.mark.parametrize("look_id", list(TITLE_PANEL_LOOKS))
def test_all_ten_looks_render_without_error(tmp_path: Path, striped_video: Path, look_id: str) -> None:
    canvas = CANVASES["9:16"]
    look = TITLE_PANEL_LOOKS[look_id]
    panel = {"enabled": True, "look": look_id, **look["panel"]}
    lbl = {**default_style()["name_label"], "look": look_id, **look["name_label"]}
    layout_info = title_panel_layout("Kenapa dokter susah komunikasi?", panel, canvas, "id", False)
    assert layout_info is not None
    area = picture_canvas(canvas, layout_info.height)
    segs = [{"start": 0.0, "end": 0.5, "layout": "face_crop", "person": {"name": "Nama Orang", "role": "Peran"}}]
    spans = named_spans(segs, canvas, area)
    panel_ass = backdrop_ass(
        title_panel_ass(layout_info, panel, (), 0.5, canvas),
        name_labels_ass(spans, lbl, 0.0, canvas),
        canvas,
    )
    assert panel_ass is not None
    ass_path = tmp_path / f"{look_id}.ass"
    ass_path.write_text(panel_ass, encoding="utf-8")
    spec = RenderSpec(
        pieces=[PieceInput(striped_video, 0.0, 0.5, SRC_W, SRC_H, True)],
        segments=[SegmentSpec(0.0, 0.5, 0, "face_crop", {"x": 0.5, "zoom": 1.0})],
        fonts_dir=FONTS_DIR,
        canvas=canvas,
        backdrop=Backdrop(ass_path=ass_path, top=layout_info.height),
    )
    final = render_clip_v2(spec, tmp_path / look_id)
    assert final.is_file() and final.stat().st_size > 0
