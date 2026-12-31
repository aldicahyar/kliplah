"""Slow libass check: a marked word lands where ``keyword_layout`` puts it (V25a Task 4)."""
from __future__ import annotations

import subprocess
from pathlib import Path

import numpy as np
import pytest
from PIL import ImageFont

from app.core.models import SubtitleLine
from app.domain.canvas import CANVASES, Canvas
from app.domain.fonts import FONTS_DIR, load_fonts
from app.domain.style import deep_merge, default_style
from app.pipeline.ass_v2 import build_ass_v2
from app.pipeline.caption_layout import cap_height, font_metrics
from app.pipeline.keyword_layout import KeywordLook, keyword_layout
from app.pipeline.render import escape_filter_path

FAMILY = "Montserrat ExtraBold"
SIZE = 100
SCALE = 2.0
# Capitals without round letters around the keyword: their ink ends exactly on the baseline and the cap height.
TOKENS = ["HILE", "MATA", "HEH", "TIFA", "LIMA", "ILHAM", "MANA", "HALI", "MILIH", "TANAH"]
MARK = 5
TOLERANCE_PX = 6


def _frame(ass_path: Path, canvas: Canvas) -> np.ndarray:
    size = f"{canvas.width}x{canvas.height}"
    cmd = [
        "ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", f"color=c=black:s={size}:r=30:d=1", "-ss", "0.5",
        "-vf", f"ass=filename={escape_filter_path(ass_path)}:fontsdir={escape_filter_path(FONTS_DIR)}",
        "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-",
    ]
    out = subprocess.run(cmd, capture_output=True, check=True, timeout=60)
    return np.frombuffer(out.stdout, dtype=np.uint8).reshape((canvas.height, canvas.width, 3)).astype(np.int16)


def _bearings(word: str, family: str, size: float) -> tuple[float, float]:
    """Empty space left and right of the ink inside the advance width of ``word``."""
    font_file = next(font.file for font in load_fonts() if font.family == family)
    units = 1000
    font = ImageFont.truetype(str(FONTS_DIR / font_file), units)
    # ``font.getbbox`` counts the empty sides as part of the word, so measure the drawn letters.
    left, _, right, _ = font.getmask(word).getbbox()
    px_per_unit = size * float(font_metrics(family)["ass_em_scale"]) / units
    return left * px_per_unit, (font.getlength(word) - right) * px_per_unit


@pytest.mark.slow
@pytest.mark.parametrize("aspect", ["9:16", "16:9"])
@pytest.mark.parametrize("second", [None, "Anton"])
def test_slow_keyword_pixels_match_the_layout(tmp_path: Path, aspect: str, second: str | None):
    canvas = CANVASES[aspect]
    style = deep_merge(default_style(), {
        "font_family": FAMILY,
        "subtitle": {
            "mode": "keyword", "size": SIZE, "color": "#FFFFFF", "outline_width": 0, "highlight_color": "#FF8000",
            "highlight_scale": SCALE, "highlight_font": second, "position": {"anchor": "middle", "offset_y": 0},
        },
        "hook": {"enabled": False},
    })
    line = SubtitleLine(id=1, start=0.0, end=1.0, text=" ".join(TOKENS), words=[], language="id", marks=[MARK])
    ass_path = tmp_path / "keyword.ass"
    ass_path.write_text(build_ass_v2([line], "", 0.0, style, [], 1.0, canvas=canvas), encoding="utf-8")
    image = _frame(ass_path, canvas)

    look = KeywordLook(FAMILY, SIZE, SCALE, second, " ", "middle", 0)
    rows = keyword_layout(TOKENS, [MARK], look, canvas)
    assert len(rows) >= 2
    row = next(row for row in rows if row.first <= MARK < row.first + len(row.words))
    word = row.words[MARK - row.first]
    family, size = (word.font.family, word.font.size) if word.font else (FAMILY, SIZE)
    left, right = _bearings(word.text, family, size * word.scale)
    want = (
        word.cx - word.width / 2 + left, row.baseline - cap_height(family, size * word.scale),
        word.cx + word.width / 2 - right, row.baseline,
    )

    red, blue = image[:, :, 0], image[:, :, 2]
    ys, xs = np.nonzero((red > 128) & (blue < 64))
    x0, y0, x1, y1 = int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1
    assert (x0, y0, x1, y1) == pytest.approx(want, abs=TOLERANCE_PX)
    white = blue > 128
    assert white.any() and not white[y0:y1, x0:x1].any()
