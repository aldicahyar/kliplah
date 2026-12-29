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
from app.pipeline.ass_shadow import ass_alpha
from app.pipeline.ass_source_label import source_label_ass, source_label_layout, source_label_window
from app.pipeline.ass_v2 import build_ass_v2
from app.pipeline.render import escape_filter_path

CASES = json.loads((REPO_DIR / "shared" / "source_label_cases.json").read_text(encoding="utf-8"))
WINDOWS = json.loads((REPO_DIR / "shared" / "source_label_windows.json").read_text(encoding="utf-8"))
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


@pytest.mark.parametrize("case", WINDOWS, ids=lambda case: case["name"])
def test_shared_windows(case):
    got = source_label_window(case["timing"], case["duration"], case["start"], case["end"])
    assert got == pytest.approx((case["expected_start"], case["expected_end"]), abs=1e-6)


def _timestamp_to_s(stamp: str) -> float:
    hours, minutes, seconds = stamp.split(":")
    return int(hours) * 3600 + int(minutes) * 60 + float(seconds)


@pytest.mark.parametrize("timing, expected_start", [("full", "0:00:00.00"), ("end", "0:00:09.00")])
def test_static_none_animation_matches_v21_ass(timing, expected_start):
    label = _label(timing=timing, animation={"in": "none", "out": "none"})
    styles, events = source_label_ass(NAME, label, 12.0, 7, TALL)
    assert [_fields(line)[0] for line in styles] == ["SourceLabel", "SourceLabelBox"]
    box, text = (_fields(event) for event in events)
    assert (box[0], box[1], box[2], box[3]) == ("7", expected_start, "0:00:12.00", "SourceLabelBox")
    assert (text[0], text[1], text[2], text[3]) == ("8", expected_start, "0:00:12.00", "SourceLabel")
    assert text[9] == "{\\an4\\pos(72,184)\\q2}" + NAME
    assert re.search(r"\{\\an5\\pos\(211,184\)\\1c&H00000000&\\1a&H73&\\bord0\\3a&HFF&\\p1\}", box[9])


@pytest.mark.parametrize("start, end", [(12.0, 15.0), (10.0, 12.0)])
def test_custom_window_beyond_clip_duration_draws_nothing(start, end):
    label = _label(timing="custom", start=start, end=end, animation={"in": "fade", "out": "fade"})
    assert source_label_ass(NAME, label, 10.0, 7, TALL) == ([], [])


def test_fade_in_out_centers_box_and_text_with_an5():
    label = _label(timing="end", animation={"in": "fade", "out": "fade"})
    layout = source_label_layout(NAME, label, TALL)
    cx, cy = round(layout.rect.x + layout.rect.w / 2.0), round(layout.rect.y + layout.rect.h / 2.0)
    _, events = source_label_ass(NAME, label, 12.0, 7, TALL)
    box_events_out = [_fields(e) for e in events if _fields(e)[3] == "SourceLabelBox"]
    text_events_out = [_fields(e) for e in events if _fields(e)[3] == "SourceLabel"]
    assert box_events_out and text_events_out
    for row in [*box_events_out, *text_events_out]:
        assert row[9].startswith(f"{{\\an5\\pos({cx},{cy})")


def test_hold_segment_keeps_text_and_shadow_opacity_before_fade_out():
    label = _label(
        timing="full",
        opacity=0.85,
        shadow={"enabled": True, "opacity": 0.6, "color": "#000000", "distance": 2},
        box={"enabled": False},
        animation={"in": "none", "out": "fade"},
    )
    _, events = source_label_ass(NAME, label, 5.0, 7, TALL)
    assert len(events) == 2
    hold, fade_out = (_fields(e) for e in events)
    fill_alpha = ass_alpha(0.85)
    shadow_alpha = ass_alpha(0.85 * 0.6)
    assert f"\\1a{fill_alpha}\\4a{shadow_alpha}" in hold[9]
    assert f"\\1a{fill_alpha}\\4a{shadow_alpha}" in fade_out[9]


def test_typewriter_in_fade_out_keeps_box_still_and_preserves_text_opacity():
    label = _label(timing="full", opacity=0.85, animation={"in": "typewriter", "out": "fade"})
    _, events = source_label_ass(NAME, label, 5.0, 7, TALL)
    fill_alpha = ass_alpha(0.85)
    box_rows = [_fields(e) for e in events if _fields(e)[3] == "SourceLabelBox"]
    text_rows = [_fields(e) for e in events if _fields(e)[3] == "SourceLabel"]
    assert len(box_rows) == 2
    # Box stays static during typewriter enter + hold, then fades out at the end.
    assert _timestamp_to_s(box_rows[0][1]) == pytest.approx(0.0, abs=0.01)
    assert r"\t(" not in box_rows[0][9]
    assert r"\t(" in box_rows[1][9]
    # Text types in to fill_alpha, holds at fill_alpha, then fades out.
    assert len(text_rows) == 3
    typewriter_row, hold_row, fade_row = text_rows
    assert rf"\1a{fill_alpha})" in typewriter_row[9]
    assert rf"\1a{fill_alpha}" in hold_row[9]
    assert rf"\1a{fill_alpha}" in fade_row[9]


def test_animated_box_hold_event_does_not_duplicate_1a():
    label = _label(
        timing="full",
        box={"enabled": True, "color": "#000000", "opacity": 0.55},
        animation={"in": "none", "out": "fade"},
    )
    _, events = source_label_ass(NAME, label, 5.0, 7, TALL)
    box_rows = [_fields(e) for e in events if _fields(e)[3] == "SourceLabelBox"]
    assert len(box_rows) == 2
    box_alpha = ass_alpha(0.55)
    assert box_rows[0][9].count(r"\1a") == 1
    assert f"\\1a{box_alpha}" in box_rows[0][9]


def test_short_custom_window_fits_in_out_animation_bounds():
    label = _label(timing="custom", start=2.0, end=2.4, animation={"in": "bounce", "out": "fade"})
    _, events = source_label_ass(NAME, label, 10.0, 7, TALL)
    assert events
    parsed = [_fields(e) for e in events]
    assert min(_timestamp_to_s(row[1]) for row in parsed) >= 2.0 - 1e-6
    assert max(_timestamp_to_s(row[2]) for row in parsed) <= 2.4 + 1e-6
    assert min(_timestamp_to_s(row[1]) for row in parsed) == pytest.approx(2.0, abs=0.01)
    assert max(_timestamp_to_s(row[2]) for row in parsed) == pytest.approx(2.4, abs=0.01)


@pytest.mark.parametrize("end", [2.6, 2.2])
def test_typewriter_in_fade_out_box_exit_syncs_on_short_windows(end):
    label = _label(timing="custom", start=2.0, end=end, animation={"in": "typewriter", "out": "fade"})
    _, events = source_label_ass(NAME, label, 10.0, 7, TALL)
    box_rows = [_fields(e) for e in events if _fields(e)[3] == "SourceLabelBox"]
    text_rows = [_fields(e) for e in events if _fields(e)[3] == "SourceLabel"]
    assert len(box_rows) == 2
    assert len(text_rows) == 2
    assert _timestamp_to_s(box_rows[0][1]) == pytest.approx(2.0, abs=0.01)
    assert r"\t(" not in box_rows[0][9]
    assert r"\t(" in box_rows[1][9]
    assert box_rows[0][2] == box_rows[1][1] == text_rows[-1][1]
    assert _timestamp_to_s(box_rows[1][1]) > 2.0
    assert box_rows[1][2] == text_rows[-1][2]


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
