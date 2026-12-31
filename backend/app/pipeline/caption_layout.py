"""Shared font metrics, word timing normalization, and line breaking (V15a)."""
from __future__ import annotations

import json
import math
from collections.abc import Callable
from dataclasses import dataclass
from functools import lru_cache

from app.core.config import REPO_DIR
from app.core.models import SubtitleLine
from app.domain.canvas import DEFAULT_CANVAS, Canvas
from app.domain.subtitle_words import tokenize_text
from app.pipeline.words import NO_SPACE_LANGUAGES, _base_language, _is_wide_codepoint

METRICS_PATH = REPO_DIR / "shared" / "font_metrics.json"
# Only for the 9:16 tests; app code takes the width of its own canvas from ``Canvas.caption_max_width``.
CAPTION_MAX_WIDTH = DEFAULT_CANVAS.caption_max_width


@lru_cache
def _load_metrics() -> dict[str, dict]:
    return json.loads(METRICS_PATH.read_text(encoding="utf-8"))


def font_metrics(family: str) -> dict:
    """Return exported metrics dict for ``family``, falling back to Montserrat ExtraBold if unknown."""
    metrics = _load_metrics()
    return metrics.get(family) or metrics["Montserrat ExtraBold"]


@dataclass(frozen=True)
class TimedWord:
    text: str
    start: float
    end: float


def glue_for_language(language: str | None) -> str:
    """Return word separator for ``language`` (empty for CJK/Thai, space otherwise)."""
    return "" if _base_language(language) in NO_SPACE_LANGUAGES else " "


def effective_words(line: SubtitleLine, language: str | None = None) -> list[TimedWord]:
    """Return timed words for ``line``, spreading evenly across ``[start, end]`` when per-word timings are absent."""
    if line.words and not line.edited:
        return [TimedWord(text=w.w, start=float(w.start), end=float(w.end)) for w in line.words]
    tokens = tokenize_text(line.text, language)
    if not tokens:
        return []
    n = len(tokens)
    start = float(line.start)
    end = float(line.end)
    step = (end - start) / n
    return [
        TimedWord(
            text=tok,
            start=start + i * step,
            end=end if i == n - 1 else start + (i + 1) * step,
        )
        for i, tok in enumerate(tokens)
    ]


def _char_advance(ch: str, advances: dict[str, int], units_per_em: int) -> int:
    cp = ord(ch)
    adv = advances.get(str(cp))
    if adv is not None:
        return adv
    if _is_wide_codepoint(cp) or cp >= 0x1F000:
        return units_per_em
    return round(0.55 * units_per_em)


def text_width(text: str, family: str, size: int | float) -> float:
    """Return measured width in canvas pixels for ``text`` at ASS ``size``.

    Scale is ``(size / units_per_em) * ass_em_scale``, matching libass's ``Fontsize``
    scaling where ``ass_em_scale = units_per_em / (ascender - descender)``.
    """
    m = font_metrics(family)
    upm = int(m["units_per_em"])
    advances = m["advances"]
    scale = (float(size) / upm) * float(m["ass_em_scale"])
    total = sum(_char_advance(ch, advances, upm) for ch in text)
    return total * scale


def line_height(family: str, size: int | float) -> float:
    """Return single-row line height in canvas pixels for ``family`` at ASS ``size``."""
    m = font_metrics(family)
    asc = float(m["ascender"])
    desc = float(m["descender"])
    gap = float(m["line_gap"])
    span = asc - desc
    if span <= 0:
        return float(size)
    return float(size) * (span + gap) / span


def _win_span(metrics: dict) -> float:
    return float(metrics["win_ascent"]) + float(metrics["win_descent"])


def cap_height(family: str, size: float) -> float:
    """Height of a capital letter in canvas pixels at ASS ``size``."""
    metrics = font_metrics(family)
    return size * float(metrics["cap_height"]) / _win_span(metrics)


def tail_height(family: str, size: float) -> float:
    """How far letters such as "g" reach below the baseline."""
    metrics = font_metrics(family)
    return size * max(0.0, -float(metrics["descender"])) / _win_span(metrics)


def baseline_offset(family: str, size: float) -> float:
    """Distance from the vertical middle of a row, which ASS positions with ``an4`` to ``an6``, down to its baseline."""
    return size * _baseline_offset(font_metrics(family))


def break_lines(
    words: list[str],
    family: str,
    size: int | float,
    max_width: float,
    glue: str = " ",
) -> list[list[int]]:
    """Greedily pack word indices into lines whose measured width <= ``max_width``."""
    if not words:
        return []
    lines: list[list[int]] = []
    cur: list[int] = []
    cur_text = ""
    for i, w in enumerate(words):
        cand = w if not cur else cur_text + glue + w
        if cur and text_width(cand, family, size) > max_width:
            lines.append(cur)
            cur = [i]
            cur_text = w
        else:
            cur.append(i)
            cur_text = cand
    if cur:
        lines.append(cur)
    return lines


def _can_move_down[T](
    upper: list[T], lower: list[T], width_of: Callable[[list[T]], float], max_width: float, tolerance: float
) -> bool:
    """True when the last word of ``upper`` fits in ``lower`` without making it the wider row."""
    if len(upper) < 2:
        return False
    return width_of([upper[-1], *lower]) <= min(width_of(upper[:-1]), max_width) + tolerance


def balance_rows[T](
    rows: list[list[T]], width_of: Callable[[list[T]], float], max_width: float, tolerance: float = 0.0
) -> list[list[T]]:
    """Shift trailing words down while the lower row still fits and stays no wider than the upper one."""
    rows = list(rows)
    changed = True
    while changed:
        changed = False
        for i in range(len(rows) - 1, 0, -1):
            while _can_move_down(rows[i - 1], rows[i], width_of, max_width, tolerance):
                rows[i] = [rows[i - 1][-1], *rows[i]]
                rows[i - 1] = rows[i - 1][:-1]
                changed = True
    return rows


def balance_break_lines(
    tokens: list[str],
    family: str,
    size: int | float,
    max_width: float,
    glue: str = " ",
) -> list[list[str]]:
    """Wrap ``tokens`` greedily, then shift trailing tokens down to balance lines like libass ``WrapStyle: 0``."""
    if not tokens:
        return []
    rows = [[tokens[i] for i in row] for row in break_lines(tokens, family, size, max_width, glue)]
    return balance_rows(rows, lambda row: text_width(glue.join(row), family, size), max_width)


def row_center_ys(
    n_rows: int,
    family: str,
    size: int | float,
    anchor: str,
    offset_y: int,
    canvas: Canvas = DEFAULT_CANVAS,
) -> list[float]:
    """Return canvas center Y coordinates for ``n_rows`` stacked rows at ``anchor``/``offset_y``."""
    if n_rows <= 0:
        return []
    lh = line_height(family, size)
    out: list[float] = []
    for r in range(n_rows):
        if anchor == "bottom":
            cy = float(canvas.height - offset_y) - (n_rows - 1 - r + 0.5) * lh
        elif anchor == "top":
            cy = float(offset_y) + (r + 0.5) * lh
        else:
            cy = float(canvas.center_y + offset_y) + (r - (n_rows - 1) / 2.0) * lh
        out.append(cy)
    return out


@dataclass(frozen=True)
class WordFont:
    """Font family and matched ASS size for a word rendered in the second font."""

    family: str
    size: int


@dataclass(frozen=True)
class PlacedWord:
    """A word with its center on the canvas; ``width`` already includes ``scale``."""

    text: str
    cx: float
    cy: float
    width: float
    scale: float
    font: WordFont | None = None


def _baseline_offset(metrics: dict) -> float:
    return float(metrics["win_ascent"]) / _win_span(metrics) - 0.5


def second_font(word: str, family: str, size: int, highlight_family: str | None) -> WordFont | None:
    """Return the matched second font for ``word``, or ``None`` if disabled or any glyph is missing."""
    if not highlight_family or highlight_family == family:
        return None
    second_metrics = font_metrics(highlight_family)
    advances = second_metrics["advances"]
    if any(str(ord(ch)) not in advances for ch in word):
        return None
    main_metrics = font_metrics(family)
    main_cap = float(main_metrics["cap_height"])
    second_cap = float(second_metrics["cap_height"])
    if main_cap <= 0 or second_cap <= 0:
        return None
    cap_ratio_main = main_cap / _win_span(main_metrics)
    cap_ratio_second = second_cap / _win_span(second_metrics)
    matched_size = math.floor(size * cap_ratio_main / cap_ratio_second + 0.5)
    return WordFont(family=highlight_family, size=max(1, matched_size))


def _fitting_scale(
    row_width: float, word_width: float, scale: float, canvas: Canvas, min_scale: float = 1.0
) -> float:
    """Return ``scale``, lowered to the largest whole percent that keeps the row inside the caption width."""
    if word_width <= 0 or row_width + word_width * (scale - 1.0) <= canvas.caption_max_width:
        return scale
    # Whole percents, because the renderer writes the scale as an integer percentage.
    fitting = math.floor((1.0 + (canvas.caption_max_width - row_width) / word_width) * 100) / 100
    return max(min_scale, fitting)


def _active_word_metrics(
    row_width: float, word: str, family: str, size: int, scale: float, highlight_family: str | None, canvas: Canvas
) -> tuple[float, float, WordFont | None]:
    """Return ``(placed_width, final_scale, word_font)`` for one active word."""
    main_width = text_width(word, family, size)
    word_font = second_font(word, family, size, highlight_family)
    if word_font is None:
        final_scale = _fitting_scale(row_width, main_width, scale, canvas)
        return main_width * final_scale, final_scale, None
    second_width = text_width(word, word_font.family, word_font.size)
    base_row_width = row_width - main_width + second_width
    final_scale = _fitting_scale(base_row_width, second_width, scale, canvas, min_scale=0.5)
    return second_width * final_scale, final_scale, word_font


def active_word_layout(
    rows: list[list[str]],
    family: str,
    size: int,
    anchor: str,
    offset_y: int,
    glue: str,
    active: tuple[int, int] | None,
    scale: float,
    highlight_family: str | None = None,
    canvas: Canvas = DEFAULT_CANVAS,
) -> list[list[PlacedWord]]:
    """Place every word of ``rows``; the ``active`` (row, index) word grows and its row is centered again."""
    row_ys = row_center_ys(len(rows), family, size, anchor, offset_y, canvas)
    glue_width = text_width(glue, family, size)
    main_base = _baseline_offset(font_metrics(family))
    out: list[list[PlacedWord]] = []
    for r, row in enumerate(rows):
        scales = [1.0] * len(row)
        widths = [text_width(word, family, size) for word in row]
        fonts: list[WordFont | None] = [None] * len(row)
        cys = [row_ys[r]] * len(row)
        if active is not None and active[0] == r:
            idx = active[1]
            row_width = text_width(glue.join(row), family, size)
            widths[idx], scales[idx], fonts[idx] = _active_word_metrics(
                row_width, row[idx], family, size, scale, highlight_family, canvas
            )
            word_font = fonts[idx]
            if word_font is not None:
                second_base = _baseline_offset(font_metrics(word_font.family))
                cys[idx] = row_ys[r] + (main_base * size - second_base * word_font.size) * scales[idx]
        left = canvas.width / 2.0 - (sum(widths) + glue_width * (len(row) - 1)) / 2.0
        placed: list[PlacedWord] = []
        for word, width, word_scale, cy, word_font in zip(row, widths, scales, cys, fonts, strict=True):
            placed.append(PlacedWord(word, left + width / 2.0, cy, width, word_scale, word_font))
            left += width + glue_width
        out.append(placed)
    return out


def widest_active_row(
    row: list[str],
    family: str,
    size: int,
    glue: str,
    scale: float,
    highlight_family: str | None = None,
    canvas: Canvas = DEFAULT_CANVAS,
) -> float:
    """Return the width of ``row`` at its widest, over every choice of active word."""
    row_width = text_width(glue.join(row), family, size)
    widest = row_width
    for word in row:
        main_width = text_width(word, family, size)
        active_width, _, _ = _active_word_metrics(row_width, word, family, size, scale, highlight_family, canvas)
        widest = max(widest, row_width - main_width + active_width)
    return widest


def shadow_offset(distance: int) -> int:
    """Return the equal x and y offset of a 45 degree shadow of length ``distance``, rounded half up."""
    return math.floor(distance / math.sqrt(2.0) + 0.5)
