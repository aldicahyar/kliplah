"""V21: place, look, and ASS lines of the source label."""
import json
import re
import subprocess
from pathlib import Path

import numpy as np
import pytest

from app.core.config import REPO_DIR
from app.core.models import SubtitleLine
from app.domain.canvas import CANVASES, canvas_for
from app.domain.clip_doc import Overlay
from app.domain.fonts import FONTS_DIR
from app.domain.source_label_presets import load_source_label_presets
from app.domain.style import default_style, effective_style
from app.pipeline.ass_source_label import source_label_ass, source_label_layout, source_label_window
from app.pipeline.ass_v2 import build_ass_v2
from app.pipeline.render import escape_filter_path

CASES = json.loads((REPO_DIR / "shared" / "source_label_cases.json").read_text(encoding="utf-8"))
LOOKS = {preset.id: preset.look for preset in load_source_label_presets()}
NAME = "YT: Deddy Corbuzier"
TALL = canvas_for("9:16")


def _label(**patch) -> dict:
    return effective_style(default_style(), {"source_label": patch})["source_label"]


def _numbers(text: str, patch: dict, aspect: str) -> tuple[float, ...]:
    layout = source_label_layout(text, _label(**patch), canvas_for(aspect))
    return (layout.size, layout.rect.x, layout.rect.y, layout.rect.w, layout.rect.h)


@pytest.mark.parametrize("text, patch, aspect, expected", [
    (NAME, {}, "9:16", (40, 54, 153.6, 313.94, 60)),
    (NAME, {}, "1:1", (40, 54, 54, 313.94, 60)),
    (NAME, {}, "16:9", (40, 96, 54, 313.94, 60)),
    ("YT: " + "M" * 60, {}, "9:16", (22, 54, 153.6, 868.72, 42)),
    (NAME, {"x": 1.0, "y": 1.0}, "9:16", (40, 766.06, 1860, 313.94, 60)),
    (NAME, {"x": 0.5, "y": 0.25, "box": {"enabled": False}}, "9:16", (40, 540, 480, 277.94, 40)),
])
def test_known_places(text, patch, aspect, expected):
    assert _numbers(text, patch, aspect) == pytest.approx(expected, abs=0.01)


@pytest.mark.parametrize("case", CASES, ids=lambda case: case["name"])
def test_shared_cases(case):
    want = case["expected"]
    assert _numbers(case["text"], case["style"], case["aspect"]) == pytest.approx(
        (want["size"], want["x"], want["y"], want["w"], want["h"]), abs=0.01)


def test_shared_cases_cover_every_aspect():
    assert {case["aspect"] for case in CASES} == set(CANVASES)


@pytest.mark.parametrize("timing, duration, window", [
    ("full", 12, (0, 12)), ("end", 12, (9, 12)), ("end", 2.5, (0, 2.5)),
])
def test_window(timing, duration, window):
    assert source_label_window(timing, duration) == window


def _fields(line: str) -> list[str]:
    return line.split(": ", 1)[1].split(",", 9)


def test_ass_lines():
    styles, events = source_label_ass(NAME, _label(timing="end"), 12.0, 7, TALL)
    assert [_fields(line)[0] for line in styles] == ["SourceLabel", "SourceLabelBox"]
    box, text = (_fields(event) for event in events)
    assert (box[0], box[3], text[0], text[3]) == ("7", "SourceLabelBox", "8", "SourceLabel")
    assert (text[1], text[2]) == ("0:00:09.00", "0:00:12.00")
    # Left edge plus padding, vertical middle of the 60 px box at y 153.6.
    assert text[9] == "{\\an4\\pos(72,184)\\q2}" + NAME


def test_plain_look_has_a_shadow_and_no_box():
    styles, events = source_label_ass(NAME, _label(**LOOKS["polos"]), 12.0, 7, TALL)
    assert len(styles) == len(events) == 1
    # Text at 0.85, shadow at 0.6 x 0.85, one pixel away.
    assert "\\1a&H26&\\4a&H7D&" in events[0]
    assert re.search(r",1,0,1,4,60,60,0,1$", styles[0])


def test_label_text_cannot_inject_ass_tags():
    _, events = source_label_ass("YT: {\\b1}A\\NB", _label(), 12.0, 7, TALL)
    assert events[1].endswith("}YT: /b1A/NB")


def test_nothing_is_drawn_for_text_that_is_only_tags():
    assert source_label_ass("{}", _label(), 12.0, 7, TALL) == ([], [])


def test_label_is_above_everything():
    style = effective_style(default_style(), {
        "subtitle": {"box": {"enabled": True}, "glow": {"enabled": True}}, "hook": {"box": {"enabled": True}}})
    line = SubtitleLine(id=1, start=0.0, end=2.0, text="halo semua", words=[])
    overlay = Overlay(id="o", type="label", start=0, end=2, x=0.5, y=0.5, text="Label")
    for case_style, overlays in ((style, [overlay]), (default_style(), [])):
        doc = build_ass_v2([line], "Judul", 2.0, case_style, overlays, 12.0, source_label_text=NAME)
        layers: dict[bool, list[int]] = {True: [], False: []}
        for event in (row for row in doc.splitlines() if row.startswith("Dialogue: ")):
            layers[_fields(event)[3].startswith("SourceLabel")].append(int(_fields(event)[0]))
        assert min(layers[True]) > max(layers[False])


def _frame(ass_text: str, canvas, folder: Path) -> np.ndarray:
    path = folder / "label.ass"
    path.write_text(ass_text, encoding="utf-8")
    out = subprocess.run([
        "ffmpeg", "-v", "error", "-f", "lavfi", "-i", f"color=c=black:s={canvas.width}x{canvas.height}:r=30:d=1",
        "-vf", f"ass=filename={escape_filter_path(path)}:fontsdir={escape_filter_path(FONTS_DIR)}",
        "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-",
    ], capture_output=True, check=True, timeout=60).stdout
    return np.frombuffer(out, dtype=np.uint8).reshape((canvas.height, canvas.width, 3)).astype(int)


def _bounds(mask: np.ndarray) -> tuple[int, int, int, int]:
    rows, cols = np.where(mask.any(axis=1))[0], np.where(mask.any(axis=0))[0]
    return cols[0], rows[0], cols[-1] + 1, rows[-1] + 1


EDGE_TOLERANCE_PX = 2


@pytest.mark.slow
@pytest.mark.parametrize("aspect, look", [
    *((aspect, "kotak-hitam") for aspect in CANVASES), ("9:16", "pil-putih"), ("16:9", "elegan"),
])
def test_label_edges_match_libass(tmp_path, aspect, look):
    canvas = canvas_for(aspect)
    label = _label(**{**LOOKS[look], "color": "#FF0000",
                      "box": {**LOOKS[look]["box"], "color": "#00FF00", "opacity": 1.0}})
    style = effective_style(default_style(), {"source_label": label, "hook": {"enabled": False}})
    frame = _frame(build_ass_v2([], "", 0.0, style, [], 1.0, canvas=canvas, source_label_text=NAME), canvas, tmp_path)
    rect = source_label_layout(NAME, label, canvas).rect
    want = (rect.x, rect.y, rect.x + rect.w, rect.y + rect.h)
    assert _bounds(frame.sum(axis=2) > 120) == pytest.approx(want, abs=EDGE_TOLERANCE_PX)
    left, top, right, bottom = _bounds(frame[:, :, 0] > 100)
    assert left >= want[0] and top >= want[1] and right <= want[2] and bottom <= want[3]
