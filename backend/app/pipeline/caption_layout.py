"""Shared font metrics, word timing normalization, and line breaking (V15a)."""
from __future__ import annotations

import json
import math
from dataclasses import dataclass
from functools import lru_cache

from app.core.config import REPO_DIR
from app.core.models import SubtitleLine
from app.domain.subtitle_words import tokenize_text
from app.pipeline.words import NO_SPACE_LANGUAGES, _base_language, _is_wide_codepoint

METRICS_PATH = REPO_DIR / "shared" / "font_metrics.json"
CANVAS_WIDTH = 1080
CANVAS_HEIGHT = 1920
CAPTION_MAX_WIDTH = CANVAS_WIDTH - 2 * 60.0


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
    """Return measured pixel width on the 1080x1920 canvas for ``text`` at ASS ``size``.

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
    """Return single-row line height on the 1080x1920 canvas for ``family`` at ASS ``size``."""
    m = font_metrics(family)
    asc = float(m["ascender"])
    desc = float(m["descender"])
    gap = float(m["line_gap"])
    span = asc - desc
    if span <= 0:
        return float(size)
    return float(size) * (span + gap) / span


def break_lines(
    words: list[str],
    family: str,
    size: int | float,
    max_width: float = CAPTION_MAX_WIDTH,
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


def balance_break_lines(
    tokens: list[str],
    family: str,
    size: int | float,
    max_width: float = CAPTION_MAX_WIDTH,
    glue: str = " ",
) -> list[list[str]]:
    """Wrap ``tokens`` greedily, then shift trailing tokens down to balance lines like libass ``WrapStyle: 0``."""
    if not tokens:
        return []
    rows = [[tokens[i] for i in row] for row in break_lines(tokens, family, size, max_width, glue)]
    changed = True
    while changed:
        changed = False
        for i in range(len(rows) - 1, 0, -1):
            while len(rows[i - 1]) > 1:
                cand_bot = [rows[i - 1][-1], *rows[i]]
                cand_top = rows[i - 1][:-1]
                w_bot = text_width(glue.join(cand_bot), family, size)
                w_top = text_width(glue.join(cand_top), family, size)
                if w_bot <= w_top and w_bot <= max_width:
                    rows[i - 1] = cand_top
                    rows[i] = cand_bot
                    changed = True
                else:
                    break
    return rows


def row_center_ys(
    n_rows: int,
    family: str,
    size: int | float,
    anchor: str,
    offset_y: int,
) -> list[float]:
    """Return canvas center Y coordinates for ``n_rows`` stacked rows at ``anchor``/``offset_y``."""
    if n_rows <= 0:
        return []
    lh = line_height(family, size)
    out: list[float] = []
    for r in range(n_rows):
        if anchor == "bottom":
            cy = float(CANVAS_HEIGHT - offset_y) - (n_rows - 1 - r + 0.5) * lh
        elif anchor == "top":
            cy = float(offset_y) + (r + 0.5) * lh
        else:
            cy = float(CANVAS_HEIGHT // 2 + offset_y) + (r - (n_rows - 1) / 2.0) * lh
        out.append(cy)
    return out


@dataclass(frozen=True)
class PlacedWord:
    """A word with its center on the canvas; ``width`` already includes ``scale``."""

    text: str
    cx: float
    cy: float
    width: float
    scale: float


def _fitting_scale(row_width: float, word_width: float, scale: float) -> float:
    """Return ``scale``, lowered to the largest whole percent that keeps the row inside the caption width."""
    if word_width <= 0 or row_width + word_width * (scale - 1.0) <= CAPTION_MAX_WIDTH:
        return scale
    # Whole percents, because the renderer writes the scale as an integer percentage.
    fitting = math.floor((1.0 + (CAPTION_MAX_WIDTH - row_width) / word_width) * 100) / 100
    return max(1.0, fitting)


def active_word_layout(
    rows: list[list[str]],
    family: str,
    size: int,
    anchor: str,
    offset_y: int,
    glue: str,
    active: tuple[int, int] | None,
    scale: float,
) -> list[list[PlacedWord]]:
    """Place every word of ``rows``; the ``active`` (row, index) word grows and its row is centered again."""
    row_ys = row_center_ys(len(rows), family, size, anchor, offset_y)
    glue_width = text_width(glue, family, size)
    out: list[list[PlacedWord]] = []
    for r, row in enumerate(rows):
        scales = [1.0] * len(row)
        if active is not None and active[0] == r:
            word_width = text_width(row[active[1]], family, size)
            scales[active[1]] = _fitting_scale(text_width(glue.join(row), family, size), word_width, scale)
        widths = [text_width(word, family, size) * s for word, s in zip(row, scales, strict=True)]
        left = CANVAS_WIDTH / 2.0 - (sum(widths) + glue_width * (len(row) - 1)) / 2.0
        placed: list[PlacedWord] = []
        for word, width, word_scale in zip(row, widths, scales, strict=True):
            placed.append(PlacedWord(word, left + width / 2.0, row_ys[r], width, word_scale))
            left += width + glue_width
        out.append(placed)
    return out


def widest_active_row(row: list[str], family: str, size: int, glue: str, scale: float) -> float:
    """Return the width of ``row`` at its widest, over every choice of active word."""
    row_width = text_width(glue.join(row), family, size)
    widest = row_width
    for word in row:
        word_width = text_width(word, family, size)
        widest = max(widest, row_width + word_width * (_fitting_scale(row_width, word_width, scale) - 1.0))
    return widest


def shadow_offset(distance: int) -> int:
    """Return the equal x and y offset of a 45 degree shadow of length ``distance``, rounded half up."""
    return math.floor(distance / math.sqrt(2.0) + 0.5)
