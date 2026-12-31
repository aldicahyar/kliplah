"""Where the words of a subtitle line with marked words go (V25a): breaks, scale, baseline, phrase boxes.

The editor computes the same places; ``shared/keyword_layout_cases.json`` keeps both sides equal.
"""
from __future__ import annotations

import math
from dataclasses import dataclass

from app.domain.canvas import Canvas
from app.domain.shapes import _round_half_up
from app.pipeline.caption_layout import (
    PlacedWord,
    WordFont,
    balance_rows,
    baseline_offset,
    line_height,
    second_font,
    text_width,
)
from app.pipeline.text_box import BoxRect, pad_v_ratio

MIN_WORD_SCALE = 0.1
# Widths are sums of floats: two equally wide rows may differ in the last bits, which must not decide a break.
# The TypeScript side must use the same tolerance in the same comparisons, or its breaks can differ from the video.
WIDTH_TOLERANCE_PX = 1e-6


@dataclass(frozen=True)
class KeywordLook:
    """Text settings of the line; ``scale`` and ``highlight_family`` apply to marked words only."""

    family: str
    size: int
    scale: float
    highlight_family: str | None
    glue: str
    anchor: str
    offset_y: int


@dataclass(frozen=True)
class KeywordRow:
    """One screen row; ``first`` is the position of its first word in the whole line."""

    words: list[PlacedWord]
    first: int
    top: float
    height: float
    baseline: float
    width: float


@dataclass(frozen=True)
class _Word:
    """A word measured at its final scale, before it has a place."""

    text: str
    width: float
    scale: float
    font: WordFont | None


def _measure_word(text: str, marked: bool, look: KeywordLook, max_width: float) -> _Word:
    if not marked:
        return _Word(text, text_width(text, look.family, look.size), 1.0, None)
    font = second_font(text, look.family, look.size, look.highlight_family)
    base_width = (
        text_width(text, look.family, look.size) if font is None else text_width(text, font.family, font.size)
    )
    scale = look.scale
    if base_width > 0:
        # Whole percents, because the renderer writes the scale as an integer percentage.
        scale = max(MIN_WORD_SCALE, min(scale, math.floor(100 * max_width / base_width) / 100))
    return _Word(text, base_width * scale, scale, font)


def _gap(left: _Word, right: _Word, glue_width: float) -> float:
    return glue_width * min(left.scale, right.scale)


def _row_width(row: list[_Word], glue_width: float) -> float:
    gaps = sum(_gap(left, right, glue_width) for left, right in zip(row, row[1:], strict=False))
    return sum(word.width for word in row) + gaps


def _greedy_rows(words: list[_Word], glue_width: float, max_width: float) -> list[list[_Word]]:
    rows: list[list[_Word]] = []
    for word in words:
        if rows and _row_width([*rows[-1], word], glue_width) <= max_width + WIDTH_TOLERANCE_PX:
            rows[-1].append(word)
        else:
            rows.append([word])
    return rows


def _final_font(word: _Word, look: KeywordLook) -> tuple[str, float]:
    """Return the family and the size ``word`` is drawn at, scale included."""
    if word.font is None:
        return look.family, look.size * word.scale
    return word.font.family, word.font.size * word.scale


def _row_extent(row: list[_Word], look: KeywordLook) -> tuple[float, float]:
    """Return how far ``row`` reaches above and below its baseline; the main font always counts."""
    fonts = [(look.family, float(look.size)), *(_final_font(word, look) for word in row)]
    ascent = max(line_height(family, size) / 2.0 + baseline_offset(family, size) for family, size in fonts)
    descent = max(line_height(family, size) / 2.0 - baseline_offset(family, size) for family, size in fonts)
    return ascent, descent


def _stack_top(total_height: float, look: KeywordLook, canvas: Canvas) -> float:
    if look.anchor == "top":
        return float(look.offset_y)
    if look.anchor == "bottom":
        return float(canvas.height - look.offset_y) - total_height
    return float(canvas.center_y + look.offset_y) - total_height / 2.0


def _place_words(
    row: list[_Word], left: float, baseline: float, glue_width: float, look: KeywordLook
) -> list[PlacedWord]:
    placed: list[PlacedWord] = []
    for i, word in enumerate(row):
        if i > 0:
            left += _gap(row[i - 1], word, glue_width)
        cy = baseline - baseline_offset(*_final_font(word, look))
        placed.append(PlacedWord(word.text, left + word.width / 2.0, cy, word.width, word.scale, word.font))
        left += word.width
    return placed


def keyword_layout(tokens: list[str], marks: list[int], look: KeywordLook, canvas: Canvas) -> list[KeywordRow]:
    """Break ``tokens`` into screen rows and place every word; ``marks`` are the positions of marked words."""
    marked = set(marks)
    max_width = canvas.caption_max_width
    glue_width = text_width(look.glue, look.family, look.size)
    words = [_measure_word(token, i in marked, look, max_width) for i, token in enumerate(tokens)]
    rows = balance_rows(
        _greedy_rows(words, glue_width, max_width),
        lambda row: _row_width(row, glue_width),
        max_width,
        WIDTH_TOLERANCE_PX,
    )
    extents = [_row_extent(row, look) for row in rows]
    top = _stack_top(sum(ascent + descent for ascent, descent in extents), look, canvas)
    first = 0
    out: list[KeywordRow] = []
    for row, (ascent, descent) in zip(rows, extents, strict=True):
        width, height, baseline = _row_width(row, glue_width), ascent + descent, top + ascent
        placed = _place_words(row, canvas.width / 2.0 - width / 2.0, baseline, glue_width, look)
        out.append(KeywordRow(placed, first, top, height, baseline, width))
        first += len(row)
        top += height
    return out


def phrase_rects(
    rows: list[KeywordRow], phrase: tuple[int, int], look: KeywordLook, padding: int
) -> list[BoxRect]:
    """Return one box per screen row that holds a part of ``phrase``, as tall as the largest word of that part."""
    start, end = phrase
    pad_v = _round_half_up(padding * pad_v_ratio())
    rects: list[BoxRect] = []
    for row in rows:
        words = row.words[max(0, start - row.first):max(0, end - row.first)]
        if not words:
            continue
        # Only this row's words count: a larger word on another row would push the box over its neighbours.
        # Height and middle follow the main font, so boxes do not jump between words of different fonts.
        size = look.size * max(word.scale for word in words)
        height = line_height(look.family, size) + 2 * pad_v
        left = words[0].cx - words[0].width / 2.0 - padding
        right = words[-1].cx + words[-1].width / 2.0 + padding
        middle = row.baseline - baseline_offset(look.family, size)
        rects.append(BoxRect(x=left, y=middle - height / 2.0, w=right - left, h=height))
    return rects
