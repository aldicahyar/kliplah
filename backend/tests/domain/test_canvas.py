"""V20: output aspect table, offset scaling, and hook wrapping limits."""
import copy

import pytest

from app.core.errors import AppError
from app.domain.canvas import (
    CANVASES,
    DEFAULT_CANVAS,
    MAX_CANVAS_WIDTH,
    canvas_for,
    hook_max_chars,
    scale_offset_y,
    style_for_canvas,
)
from app.domain.style import default_style


def test_table_matches_spec():
    assert {k: (c.width, c.height) for k, c in CANVASES.items()} == {
        "9:16": (1080, 1920), "3:4": (1080, 1440), "4:5": (1080, 1350), "1:1": (1080, 1080),
        "4:3": (1440, 1080), "16:9": (1920, 1080), "21:9": (2520, 1080), "2.39:1": (2580, 1080)}
    assert [k for k, c in CANVASES.items() if c.legacy_framing] == ["9:16"]
    assert [k for k, c in CANVASES.items() if c.is_wide] == ["4:3", "16:9", "21:9", "2.39:1"]
    assert all(min(c.width, c.height) == 1080 and c.width % 2 == c.height % 2 == 0 for c in CANVASES.values())
    assert (DEFAULT_CANVAS.id, MAX_CANVAS_WIDTH) == ("9:16", 2580)


def test_canvas_center_and_caption_width():
    wide = CANVASES["16:9"]
    assert (wide.center_x, wide.center_y, wide.caption_max_width) == (960, 540, 1800.0)
    assert (DEFAULT_CANVAS.center_x, DEFAULT_CANVAS.center_y, DEFAULT_CANVAS.caption_max_width) == (540, 960, 960.0)


@pytest.mark.parametrize("value", ["2:1", "", None, 9, ["9:16"], "9:16 "])
def test_unknown_aspect_rejected(value):
    with pytest.raises(AppError) as exc:
        canvas_for(value)
    assert (exc.value.code, exc.value.message) == (
        "VALIDATION", "Rasio harus salah satu dari: 9:16, 3:4, 4:5, 1:1, 4:3, 16:9, 21:9, 2.39:1.")


@pytest.mark.parametrize("aspect, offset, expected", [
    ("9:16", 420, 420), ("9:16", -333, -333), ("16:9", 420, 236), ("16:9", 260, 146),
    ("16:9", -900, -506), ("3:4", 420, 315), ("4:5", 260, 183), ("1:1", 0, 0)])
def test_offset_scales_with_height(aspect, offset, expected):
    assert scale_offset_y(offset, CANVASES[aspect]) == expected


def test_style_for_canvas_does_not_touch_input():
    style = default_style()
    before = copy.deepcopy(style)
    out = style_for_canvas(style, CANVASES["16:9"])
    assert (out["subtitle"]["position"]["offset_y"], out["hook"]["position"]["offset_y"]) == (236, 146)
    assert style == before
    assert style_for_canvas(style, DEFAULT_CANVAS) == before


@pytest.mark.parametrize("aspect, base, expected", [
    ("9:16", 18, 18), ("4:5", 18, 18), ("4:3", 18, 25), ("16:9", 18, 34), ("16:9", 12, 23),
    ("21:9", 18, 45), ("2.39:1", 18, 46)])
def test_hook_max_chars(aspect, base, expected):
    assert hook_max_chars(base, CANVASES[aspect]) == expected
