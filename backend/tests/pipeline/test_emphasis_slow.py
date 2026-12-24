"""Slow libass checks for the text shadow, the scaled active word, and its highlight box (V19b Task 6)."""
from __future__ import annotations

from pathlib import Path

import numpy as np
import pytest

from app.core.models import SubtitleLine, Word
from app.domain.style import deep_merge, default_style
from app.pipeline.ass_v2 import build_ass_v2
from app.pipeline.caption_layout import PlacedWord, active_word_layout, shadow_offset
from app.pipeline.text_box import TextRow, size_tolerance_px, text_box_rects
from tests.pipeline.test_text_box_slow import _render_rgb

FAMILY = "Montserrat ExtraBold"
SIZE = 104
WORDS = ["satu", "HHH", "tiga"]
ACTIVE_T = 1.0


def _render(tmp_path: Path, sub: dict, bg: str = "0x000000", t_sec: float = ACTIVE_T, hook: dict | None = None):
    line = SubtitleLine(
        id=1, start=0.0, end=2.4, text=" ".join(WORDS),
        words=[Word(w=w, start=i * 0.8, end=(i + 1) * 0.8) for i, w in enumerate(WORDS)],
    )
    style = deep_merge(
        default_style(),
        {
            "subtitle": {
                "size": SIZE, "color": "#FFFFFF", "outline_width": 0,
                "position": {"anchor": "middle", "offset_y": 0}, **sub,
            },
            "hook": hook or {"enabled": False},
        },
    )
    ass_path = tmp_path / "emphasis.ass"
    ass_path.write_text(build_ass_v2([line], "HOOK", 2.4, style, [], 2.4, language="id"), encoding="utf-8")
    return _render_rgb(ass_path, bg, t_sec)


def _extent(mask: np.ndarray) -> tuple[int, int, int, int]:
    ys, xs = np.nonzero(mask)
    return int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1


def _active_word(scale: float) -> PlacedWord:
    return active_word_layout([WORDS], FAMILY, SIZE, "middle", 0, " ", (0, 1), scale)[0][1]


@pytest.mark.slow
def test_slow_shadow_offset_pixels(tmp_path: Path):
    shadow = {"enabled": True, "color": "#FF0000", "opacity": 1.0, "distance": 8}
    img = _render(tmp_path, {"shadow": shadow})
    glyph = _extent(img[:, :, 1] > 128)
    # Red covers the white glyphs and the red shadow, so only its right and bottom edges move.
    both = _extent(img[:, :, 0] > 128)
    offset = shadow_offset(8)
    assert both[0] == pytest.approx(glyph[0], abs=1) and both[1] == pytest.approx(glyph[1], abs=1)
    assert both[2] - glyph[2] == pytest.approx(offset, abs=1)
    assert both[3] - glyph[3] == pytest.approx(offset, abs=1)


@pytest.mark.slow
def test_slow_shadow_invisible_at_start_of_hook_fade(tmp_path: Path):
    hook = {
        "color": "#FFFFFF", "outline_width": 0, "animation": {"in": "fade", "out": "none"},
        "shadow": {"enabled": True, "color": "#FF0000", "opacity": 1.0, "distance": 20},
    }
    start = _render(tmp_path, {"enabled": False}, t_sec=0.0, hook=hook)
    settled = _render(tmp_path, {"enabled": False}, t_sec=1.0, hook=hook)
    assert int(start.max()) < 16
    assert int(((settled[:, :, 0] > 200) & (settled[:, :, 1] < 60)).sum()) > 0


@pytest.mark.slow
def test_slow_highlight_box_under_active_word(tmp_path: Path):
    img = _render(
        tmp_path,
        {
            "mode": "highlight_word", "highlight_color": "#FF0000", "highlight_scale": 1.4,
            "highlight_box": {"enabled": True, "color": "#00FF00", "padding": 10, "radius": 0},
        },
    ).astype(np.int16)
    tol = size_tolerance_px()
    placed = _active_word(1.4)
    box = _extent((img[:, :, 1] > 150) & (img[:, :, 0] < 100))
    glyph = _extent((img[:, :, 0] > 150) & (img[:, :, 1] < 100))
    want = text_box_rects([TextRow("HHH", SIZE * 1.4, placed.cy)], FAMILY, 10, "text", center_x=placed.cx)[0]
    assert box[0] == pytest.approx(want.x, abs=tol) and box[2] == pytest.approx(want.x + want.w, abs=tol)
    assert box[1] == pytest.approx(want.y, abs=tol) and box[3] == pytest.approx(want.y + want.h, abs=tol)
    assert (box[0] + box[2]) / 2 == pytest.approx((glyph[0] + glyph[2]) / 2, abs=tol)


@pytest.mark.slow
def test_slow_scaled_word_width(tmp_path: Path):
    sub = {"mode": "highlight_word", "highlight_color": "#FF0000"}
    tol = size_tolerance_px()

    def glyph_width(scale: float) -> int:
        # A box forces placed words at scale 1.0 too; fully transparent, it leaves the pixels alone.
        box = {"enabled": True, "opacity": 0.0}
        img = _render(tmp_path, {**sub, "highlight_scale": scale, "highlight_box": box}).astype(np.int16)
        x0, _, x1, _ = _extent((img[:, :, 0] > 128) & (img[:, :, 1] < 100))
        return x1 - x0

    # Side bearings of the letters are part of PlacedWord.width, so compare the growth of the ink.
    placed = _active_word(1.4)
    side_bearing = _active_word(1.0).width - glyph_width(1.0)
    assert glyph_width(1.4) == pytest.approx(placed.width - side_bearing * 1.4, abs=tol)
