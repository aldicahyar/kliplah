"""Slow libass/ffmpeg verification tests for vector text boxes (V19a Task 8)."""
from __future__ import annotations

import json
import subprocess
from pathlib import Path

import numpy as np
import pytest

from app.core.config import REPO_DIR
from app.core.models import SubtitleLine, Word
from app.domain.fonts import FONTS_DIR
from app.domain.style import deep_merge, default_style
from app.pipeline.ass_caption_anim import row_center_ys
from app.pipeline.ass_v2 import build_ass_v2
from app.pipeline.render import escape_filter_path
from app.pipeline.text_box import TextRow, size_tolerance_px, text_box_rects

BALANCE_CASES = json.loads((REPO_DIR / "shared" / "balance_wrap_cases.json").read_text(encoding="utf-8"))["cases"]


def _render_rgb(ass_path: Path, bg: str, t_sec: float, duration: float = 2.5) -> np.ndarray:
    cmd = [
        "ffmpeg", "-v", "error", "-y",
        "-f", "lavfi", "-i", f"color=c={bg}:s=1080x1920:r=30:d={duration}",
        "-ss", f"{t_sec:.3f}",
        "-vf", f"ass=filename={escape_filter_path(ass_path)}:fontsdir={escape_filter_path(FONTS_DIR)}",
        "-frames:v", "1",
        "-f", "rawvideo", "-pix_fmt", "rgb24", "-",
    ]
    out = subprocess.run(cmd, capture_output=True, check=True, timeout=60)
    assert len(out.stdout) == 1080 * 1920 * 3
    return np.frombuffer(out.stdout, dtype=np.uint8).reshape((1920, 1080, 3))


@pytest.mark.slow
def test_slow_rounded_corner_is_transparent(tmp_path: Path):
    line = SubtitleLine(id=1, start=0.0, end=2.0, text="PIL BULAT", words=[])
    style = deep_merge(
        default_style(),
        {
            "font_family": "Montserrat ExtraBold",
            "subtitle": {
                "size": 104,
                "color": "#FFFFFF",
                "outline_width": 0,
                "position": {"anchor": "middle", "offset_y": 0},
                "box": {"enabled": True, "color": "#00FF00", "opacity": 1.0, "padding": 24, "radius": 40},
            },
            "hook": {"enabled": False},
        },
    )
    ass_path = tmp_path / "corner.ass"
    ass_path.write_text(build_ass_v2([line], "", 0.0, style, [], 2.0, language="id"), encoding="utf-8")
    img = _render_rgb(ass_path, "0x0000FF", 0.5)

    rects = text_box_rects([TextRow("PIL BULAT", 104, 960.0)], "Montserrat ExtraBold", 24, "text")
    r = rects[0]
    cx, cy = int(round(r.x + r.w / 2.0)), int(round(r.y + 8))
    corner_x, corner_y = int(round(r.x + 3)), int(round(r.y + 3))

    # Corner outside the 40 px arc must show the blue background (0, 0, 255).
    corner_px = img[corner_y, corner_x].astype(np.int16)
    assert np.max(np.abs(corner_px - np.array([0, 0, 255]))) <= 12

    # Middle of the top edge must show the green box (0, 255, 0).
    top_mid = img[cy, cx].astype(np.int16)
    assert top_mid[1] > 200 and top_mid[0] < 30 and top_mid[2] < 30


@pytest.mark.slow
def test_slow_translucent_box_has_no_seams(tmp_path: Path):
    words_txt = ["satu", "dua", "tiga", "empat", "lima", "enam"]
    words = [Word(w=w, start=0.1 + i * 0.25, end=0.35 + i * 0.25) for i, w in enumerate(words_txt)]
    line = SubtitleLine(id=1, start=0.0, end=2.5, text=" ".join(words_txt), words=words)
    style = deep_merge(
        default_style(),
        {
            "font_family": "Montserrat ExtraBold",
            "subtitle": {
                "size": 104,
                "color": "#FFFFFF",
                "outline_width": 0,
                "position": {"anchor": "middle", "offset_y": 0},
                "box": {"enabled": True, "color": "#000000", "opacity": 0.55, "padding": 24, "radius": 16},
                "animation": {"mode": "word", "type": "rise"},
            },
            "hook": {"enabled": False},
        },
    )
    ass_path = tmp_path / "seams.ass"
    ass_path.write_text(build_ass_v2([line], "", 0.0, style, [], 2.5, language="id"), encoding="utf-8")
    # Capture after every word has finished animating so only background + box + text remain.
    img = _render_rgb(ass_path, "0x808080", 2.1, duration=2.5)
    lum = img.mean(axis=2)

    row_ys = row_center_ys(2, "Montserrat ExtraBold", 104, "middle", 0)
    rects = text_box_rects(
        [TextRow("satu dua tiga empat", 104, row_ys[0]), TextRow("lima enam", 104, row_ys[1])],
        "Montserrat ExtraBold",
        24,
        "text",
    )
    # Clean box interior near the top edge (above glyphs) gives the un-darkened reference luminance.
    ref_band = lum[int(rects[0].y + 4) : int(rects[0].y + 12), int(rects[0].x + 40) : int(rects[0].x + rects[0].w - 40)]
    ref_lum = float(np.median(ref_band))
    assert 40.0 < ref_lum < 80.0

    # Overlap band between row 0 bottom and row 1 top (avoiding glyph strokes):
    # double-alpha darkening drops luminance sharply below ref_lum (~57 -> ~25), never above it.
    ov_y0 = int(rects[1].y) + 3
    ov_y1 = int(rects[0].y + rects[0].h) - 3
    assert ov_y1 > ov_y0
    overlap = lum[ov_y0:ov_y1, int(rects[1].x + 30) : int(rects[1].x + rects[1].w - 30)]
    assert abs(float(np.median(overlap)) - ref_lum) <= 6.0
    assert float(np.min(overlap)) >= ref_lum - 6.0

    # Check along row 0's horizontal word-join band (inside box, strictly above row 1 glyphs).
    join_y0 = int(row_ys[0] + 24)
    join_y1 = int(row_ys[0] + 34)
    join_band = lum[join_y0:join_y1, int(rects[0].x + 40) : int(rects[0].x + rects[0].w - 40)]
    assert float(np.min(join_band)) >= ref_lum - 6.0
    assert abs(float(np.median(join_band)) - ref_lum) <= 6.0


@pytest.mark.slow
def test_slow_box_edges_match_geometry(tmp_path: Path):
    tol = size_tolerance_px()
    for text in ("halo semua", "HALO SEMUA", "ygpkq", "Halo Dunia!", "Ini contoh kata"):
        style = deep_merge(
            default_style(),
            {
                "font_family": "Montserrat ExtraBold",
                "subtitle": {
                    "size": 104,
                    "color": "#FFFFFF",
                    "outline_width": 0,
                    "position": {"anchor": "middle", "offset_y": 0},
                    "box": {"enabled": True, "color": "#00FF00", "opacity": 1.0, "padding": 16, "radius": 0},
                },
                "hook": {"enabled": False},
            },
        )
        line = SubtitleLine(id=1, start=0.0, end=2.0, text=text, words=[])
        ass_path = tmp_path / "edge.ass"
        ass_path.write_text(build_ass_v2([line], "", 0.0, style, [], 2.0, language="id"), encoding="utf-8")
        img = _render_rgb(ass_path, "0x000000", 0.5)
        mask = img[:, :, 1] > 150
        ys, xs = np.nonzero(mask)
        got_x0, got_x1 = int(xs.min()), int(xs.max()) + 1
        got_y0, got_y1 = int(ys.min()), int(ys.max()) + 1
        exp = text_box_rects([TextRow(text, 104, 960.0)], "Montserrat ExtraBold", 16, "text")[0]
        assert abs(got_x0 - exp.x) <= tol, f"{text}: left {got_x0} vs {exp.x}"
        assert abs(got_x1 - (exp.x + exp.w)) <= tol, f"{text}: right {got_x1} vs {exp.x + exp.w}"
        assert abs(got_y0 - exp.y) <= tol, f"{text}: top {got_y0} vs {exp.y}"
        assert abs(got_y1 - (exp.y + exp.h)) <= tol, f"{text}: bottom {got_y1} vs {exp.y + exp.h}"


@pytest.mark.slow
def test_slow_balance_wrap_matches_libass(tmp_path: Path):
    two_line_cases = [c for c in BALANCE_CASES if len(c["expected_rows"]) == 2 and c["glue"] == " "]
    assert len(two_line_cases) >= 2
    for case in two_line_cases:
        text = " ".join(case["tokens"])
        line = SubtitleLine(id=1, start=0.0, end=2.0, text=text, words=[])
        style = deep_merge(
            default_style(),
            {
                "font_family": case["family"],
                "subtitle": {
                    "size": int(case["size"]),
                    "color": "#FFFFFF",
                    "outline_width": 0,
                    "position": {"anchor": "middle", "offset_y": 0},
                    "box": {"enabled": False},
                },
                "hook": {"enabled": False},
            },
        )
        # Render raw libass WrapStyle:0 text (no explicit \N) and check horizontal projection yields 2 rows.
        ass_path = tmp_path / f"wrap_{case['name']}.ass"
        ass_path.write_text(build_ass_v2([line], "", 0.0, style, [], 2.0, language="id"), encoding="utf-8")
        img = _render_rgb(ass_path, "0x000000", 0.5)
        row_sums = (img.mean(axis=2) > 100).sum(axis=1)
        active = row_sums > 10
        transitions = np.diff(active.astype(np.int8))
        starts = np.nonzero(transitions == 1)[0] + 1
        ends = np.nonzero(transitions == -1)[0] + 1
        assert len(starts) == 2 and len(ends) == 2, f"{case['name']}: expected 2 libass rows, got {len(starts)}"
        # Documented divergence: libass WrapStyle:0 minimizes |w0-w1| (so bottom may exceed top, e.g. two_lines_rebalanced),
        # while Task 3's algorithm enforces w_bot <= w_top so render and preview always agree on boxed text.
        if case["name"] == "anton_uppercase":
            xs0 = np.nonzero((img[starts[0]:ends[0]].mean(axis=2) > 100).sum(axis=0) > 0)[0]
            xs1 = np.nonzero((img[starts[1]:ends[1]].mean(axis=2) > 100).sum(axis=0) > 0)[0]
            w0 = int(xs0.max() - xs0.min()) + 1
            w1 = int(xs1.max() - xs1.min()) + 1
            assert w0 >= w1 - 20, f"{case['name']}: libass row widths {w0} vs {w1}"


@pytest.mark.slow
def test_slow_outline_ring_hides_text_outline_before_word_appears(tmp_path: Path):
    line = SubtitleLine(
        id=1, start=0.5, end=2.0, text="halo", words=[Word(w="halo", start=0.5, end=2.0)]
    )
    style = deep_merge(
        default_style(),
        {
            "subtitle": {
                "outline_color": "#000000",
                "outline_width": 8,
                "position": {"anchor": "middle", "offset_y": 0},
                "box": {"enabled": True, "color": "#FFFFFF", "opacity": 1.0, "filled": False},
                "animation": {"mode": "word", "type": "fade"},
            },
            "hook": {"enabled": False},
        },
    )
    ass_path = tmp_path / "ring_fade.ass"
    ass_path.write_text(build_ass_v2([line], "", 0.0, style, [], 2.5, language="id"), encoding="utf-8")

    def dark_px(t_sec: float) -> int:
        return int((_render_rgb(ass_path, "0x808080", t_sec).mean(axis=2) < 40).sum())

    # 0.02 s after the word starts it is still nearly transparent, outline included.
    assert dark_px(0.52) == 0
    assert dark_px(1.9) > 0
