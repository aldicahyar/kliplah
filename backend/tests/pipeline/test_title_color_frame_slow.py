"""Slow libass check: a title typed letter by letter keeps its hidden letters hidden in two colours (V25a Task 5)."""
from __future__ import annotations

import subprocess
from pathlib import Path

import numpy as np
import pytest

from app.domain.canvas import DEFAULT_CANVAS
from app.domain.fonts import FONTS_DIR
from app.domain.style import deep_merge, default_style
from app.pipeline.ass_recolor import title_char_ranges
from app.pipeline.ass_v2 import build_ass_v2
from app.pipeline.render import escape_filter_path

TITLE = "Rugi dua miliar sebulan"
TITLE_S = 3.0
INK_LEVEL = 60  # above the antialiased edge noise
# Touching letters blend slightly differently once they are drawn in two colours.
EDGE_PIXELS = 20


def _frame(ass_path: Path, at_s: float) -> np.ndarray:
    size = f"{DEFAULT_CANVAS.width}x{DEFAULT_CANVAS.height}"
    cmd = [
        # RGB before the title is drawn: subsampled chroma would smear the red over its neighbours.
        "ffmpeg", "-v", "error", "-f", "lavfi", "-i", f"color=c=black:s={size}:r=30:d={TITLE_S},format=gbrp",
        "-ss", str(at_s),
        "-vf", f"ass=filename={escape_filter_path(ass_path)}:fontsdir={escape_filter_path(FONTS_DIR)}",
        "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-",
    ]
    out = subprocess.run(cmd, capture_output=True, check=True, timeout=60)
    return np.frombuffer(out.stdout, dtype=np.uint8).reshape((DEFAULT_CANVAS.height, DEFAULT_CANVAS.width, 3))


@pytest.mark.slow
def test_slow_typed_title_in_two_colors(tmp_path: Path):
    ranges = title_char_ranges(TITLE, [{"i": 1, "by": "user"}, {"i": 2, "by": "user"}], "id")
    style = deep_merge(default_style(), {"hook": {
        "color": "#FFFFFF", "mark_color": "#FF0000", "outline_width": 0,
        "animation": {"in": "typewriter", "out": "none"},
    }})

    def ink_and_red(name: str, mark_ranges: list[tuple[int, int]], at_s: float) -> tuple[int, int]:
        path = tmp_path / f"{name}.ass"
        ass = build_ass_v2([], TITLE, TITLE_S, style, [], TITLE_S, hook_mark_ranges=mark_ranges)
        path.write_text(ass, encoding="utf-8")
        frame = _frame(path, at_s)
        ink = frame[..., 0] > INK_LEVEL
        return int(ink.sum()), int((ink & (frame[..., 1] < INK_LEVEL)).sum())

    shown: list[tuple[int, int]] = []
    for at_s in (0.1, 0.25, 2.5):  # typing "Rugi", typing the marked words, everything typed
        plain_ink, plain_red = ink_and_red("plain", [], at_s)
        ink, red = ink_and_red("marked", ranges, at_s)
        assert plain_red == 0
        assert ink == pytest.approx(plain_ink, abs=EDGE_PIXELS)
        shown.append((ink, red))
    (first_ink, first_red), (typing_ink, typing_red), (full_ink, full_red) = shown
    assert 0 < first_ink < typing_ink < full_ink
    assert first_red == 0 < typing_red < full_red < full_ink
