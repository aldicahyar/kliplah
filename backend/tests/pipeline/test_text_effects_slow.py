"""Slow libass/ffmpeg pixel checks for glow, soft shadow, second font, and collisions (V19c Task 6)."""
from __future__ import annotations

from pathlib import Path

import numpy as np
import pytest

from app.core.models import SubtitleLine, Word
from app.domain.style import deep_merge, default_style
from app.pipeline.ass_v2 import build_ass_v2
from tests.pipeline.test_emphasis_slow import _extent, _render
from tests.pipeline.test_text_box_slow import _render_rgb

GLOW_RED = {"enabled": True, "color": "#FF0000", "strength": 1.0, "size": 12}


def _render_sub(tmp_path: Path, name: str, sub: dict, bg: str = "0x000000", t_sec: float = 1.0, hook: dict | None = None):
    sub_dir = tmp_path / name
    sub_dir.mkdir(parents=True, exist_ok=True)
    return _render(sub_dir, sub, bg=bg, t_sec=t_sec, hook=hook)


@pytest.mark.slow
def test_slow_glow_fades_outward(tmp_path: Path):
    base_sub = {"outline_width": 8, "outline_color": "#000000"}
    plain = _render_sub(tmp_path, "plain", base_sub)
    glow = _render_sub(tmp_path, "glow", {**base_sub, "glow": GLOW_RED})

    # Fill pixels (bright green channel) and outline bounding box must match the render without glow.
    fill_mask = plain[:, :, 1] > 180
    assert int(fill_mask.sum()) > 500
    assert int(np.abs(glow[fill_mask].astype(np.int16) - plain[fill_mask].astype(np.int16)).max()) <= 2

    # Outline pixels just outside the white fill must stay black (diff <= 2).
    padded = np.zeros_like(fill_mask)
    padded[1:-1, 1:-1] = (
        fill_mask[:-2, 1:-1] | fill_mask[2:, 1:-1] | fill_mask[1:-1, :-2] | fill_mask[1:-1, 2:]
    )
    outline_ring = padded & ~fill_mask & (plain.max(axis=2) < 20)
    assert int(outline_ring.sum()) > 100
    assert int(np.abs(glow[outline_ring].astype(np.int16) - plain[outline_ring].astype(np.int16)).max()) <= 2

    # Just outside the top of the word's bounding box (+8 outline), glow red fades outward.
    fx0, fy0, fx1, _ = _extent(fill_mask)
    col_slice = slice(fx0 + (fx1 - fx0) // 4, fx1 - (fx1 - fx0) // 4)
    near_y = fy0 - 12
    far_y = fy0 - 48
    assert int(glow[near_y, col_slice, 0].max()) > 100
    assert int(glow[far_y, col_slice, 0].max()) < 30


@pytest.mark.slow
def test_slow_glow_does_not_cover_neighbour_word(tmp_path: Path):
    sub = {"outline_width": 6, "animation": {"mode": "word", "type": "pop"}}
    plain = _render_sub(tmp_path, "plain_pop", sub, t_sec=0.85)
    glow = _render_sub(tmp_path, "glow_pop", {**sub, "glow": GLOW_RED}, t_sec=0.85)
    # Find the gap between the settled first word ("satu") and the popping second word ("HHH").
    col_has_fill = (plain[:, :, 1] > 180).sum(axis=0) > 0
    xs = np.nonzero(col_has_fill)[0]
    gaps = np.nonzero(np.diff(xs) > 10)[0]
    assert len(gaps) >= 1
    first_word_right = int(xs[gaps[0]]) + 1
    word1_fill = plain[:, :first_word_right, 1] > 180
    assert int(word1_fill.sum()) > 500
    diff = np.abs(
        glow[:, :first_word_right][word1_fill].astype(np.int16)
        - plain[:, :first_word_right][word1_fill].astype(np.int16)
    )
    assert int(diff.max()) <= 2


@pytest.mark.slow
def test_slow_glow_invisible_at_start_of_hook_fade(tmp_path: Path):
    hook = {
        "color": "#FFFFFF",
        "outline_width": 0,
        "animation": {"in": "fade", "out": "none"},
        "glow": GLOW_RED,
    }
    start = _render_sub(tmp_path, "start", {"enabled": False}, t_sec=0.0, hook=hook)
    settled = _render_sub(tmp_path, "settled", {"enabled": False}, t_sec=1.0, hook=hook)
    assert int(start.max()) < 16
    assert int(((settled[:, :, 0] > 150) & (settled[:, :, 1] < 40)).sum()) > 100


@pytest.mark.slow
def test_slow_soft_shadow_has_no_seam(tmp_path: Path):
    shadow = {"enabled": True, "color": "#000000", "opacity": 0.9, "distance": 12, "softness": 8}
    plain = _render_sub(tmp_path, "plain_bg", {}, bg="0x808080").astype(np.int16)
    img = _render_sub(tmp_path, "soft", {"shadow": shadow}, bg="0x808080").astype(np.int16)
    glyph_mask = plain.mean(axis=2) > 190
    # Exclude glyph anti-aliased edge pixels by comparing strictly against background pixels of plain render.
    pure_bg = plain.max(axis=2) <= 0x80 + 2
    assert int(glyph_mask.sum()) > 500
    # No shadow pixel may brighten above the gray background (0x80) + 2 tolerance.
    assert int(img[pure_bg].max()) <= 0x80 + 2

    dark_mask = pure_bg & (img.mean(axis=2) < 110)
    assert int(dark_mask.sum()) > 500
    gy, gx = np.nonzero(glyph_mask)
    dy, dx = np.nonzero(dark_mask)
    assert float(dx.mean()) > float(gx.mean()) + 2.0
    assert float(dy.mean()) > float(gy.mean()) + 2.0


@pytest.mark.slow
@pytest.mark.parametrize("second_font", ["Bangers", "Lilita One", "DM Serif Display Italic", "Caveat Brush"])
def test_slow_second_font_baseline_and_cap_height(tmp_path: Path, second_font: str):
    words = ["HHH", "HHH", "HHH"]
    line = SubtitleLine(
        id=1, start=0.0, end=2.4, text=" ".join(words),
        words=[Word(w=w, start=i * 0.8, end=(i + 1) * 0.8) for i, w in enumerate(words)],
    )
    style = deep_merge(
        default_style(),
        {
            "font_family": "Montserrat ExtraBold",
            "subtitle": {
                "size": 104,
                "color": "#FFFFFF",
                "outline_width": 0,
                "mode": "highlight_word",
                "highlight_color": "#FF0000",
                "highlight_font": second_font,
                "position": {"anchor": "middle", "offset_y": 0},
            },
            "hook": {"enabled": False},
        },
    )
    ass_path = tmp_path / f"second_{second_font.replace(' ', '_')}.ass"
    ass_path.write_text(build_ass_v2([line], "", 0.0, style, [], 2.4, language="id"), encoding="utf-8")
    img = _render_rgb(ass_path, "0x000000", 1.0).astype(np.int16)
    main_mask = img[:, :, 1] > 150
    active_mask = (img[:, :, 0] > 150) & (img[:, :, 1] < 80)
    _, my0, _, my1 = _extent(main_mask)
    _, ay0, _, ay1 = _extent(active_mask)
    assert abs(ay1 - my1) <= 2, f"{second_font}: baseline bottom {ay1} vs {my1}"
    assert abs((ay1 - ay0) - (my1 - my0)) <= 3, f"{second_font}: height {ay1 - ay0} vs {my1 - my0}"


@pytest.mark.slow
def test_slow_copies_follow_overlapping_lines(tmp_path: Path):
    lines = [
        SubtitleLine(id=1, start=0.0, end=2.0, text="BAWAH", words=[]),
        SubtitleLine(id=2, start=0.0, end=2.0, text="ATAS", words=[]),
    ]
    style = deep_merge(
        default_style(),
        {
            "subtitle": {
                "size": 104,
                "color": "#FFFFFF",
                "outline_color": "#000000",
                "outline_width": 6,
                "position": {"anchor": "bottom", "offset_y": 420},
                "glow": GLOW_RED,
            },
            "hook": {"enabled": False},
        },
    )
    ass_path = tmp_path / "overlap.ass"
    ass_path.write_text(build_ass_v2(lines, "", 0.0, style, [], 2.0, language="id"), encoding="utf-8")
    img = _render_rgb(ass_path, "0x000000", 1.0)
    row_has_fill = (img[:, :, 1] > 180).sum(axis=1) > 20
    transitions = np.diff(row_has_fill.astype(np.int8))
    starts = np.nonzero(transitions == 1)[0] + 1
    ends = np.nonzero(transitions == -1)[0] + 1
    assert len(starts) == 2 and len(ends) == 2
    for sy, ey in zip(starts, ends, strict=True):
        band_red = img[sy - 10 : sy - 6, :, 0].max()
        assert int(band_red) > 100
