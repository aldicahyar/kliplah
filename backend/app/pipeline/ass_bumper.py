"""What is written on an intro or outro card (V23): its rows, places and ASS document."""
import json
import math
from dataclasses import dataclass, replace
from functools import lru_cache
from typing import Literal, NamedTuple

from app.core.config import REPO_DIR
from app.domain.canvas import Canvas
from app.domain.fonts import ass_font_spec
from app.pipeline.ass_cover import (
    ROW_PITCH,
    CoverZone,
    LabelBlock,
    TextBlock,
    block_height,
    fit_rows,
    label_block,
    largest_size,
    logo_rect,
    row_splits,
)
from app.pipeline.ass_source_label import source_label_ass
from app.pipeline.caption_layout import baseline_offset, cap_height, tail_height, text_width
from app.pipeline.foreign_text import fit_foreign_rows, needs_other_font
from app.pipeline.subtitles import (
    ass_color,
    ass_events_header,
    ass_header,
    ass_timestamp,
    fmt_num,
    format_ass_style,
    sanitize_ass_text,
)
from app.pipeline.text_box import BoxRect, union_bounds

Align = Literal["left", "center"]
Anchor = Literal["top", "middle", "bottom"]

REFERENCE_SIDE_PX = 1080  # the text movements are made for a canvas this wide
MOVES_END_S = 0.8  # everything stands still from here on, so there is time to read
MOVES_END_SHARE = 0.6  # of a short card
WORD_GAP_S = 0.05
_GAP_SHARE, _GAP_MAX_HEIGHT = 0.026, 0.06  # between the blocks: of the shorter canvas side, at most of the area
_MAIN_MIN_HEIGHT = 0.42  # of the area; everything else shrinks before the main text does
_SMALL_MAX_SHARE, _SMALL_MAX_HEIGHT = 0.075, 0.2  # letter size of the shorter side, height of the area
_BRAND_MAX_HEIGHT = 0.25  # label or logo, of the area
_LOGO_MAX_SHARE = 0.12  # of the shorter side
_EVEN_ROWS_MIN_SIZE = 0.8  # of the largest possible letters
_SHADOW_TAGS = r"\blur18\1c&H000000&\1a&H60&"
_WHITE, _BLACK = "#FFFFFF", "#000000"
_MIDDLE_CENTRE, _MIDDLE_LEFT = 5, 4  # ASS alignment
_LABEL_LAYER = 2


class TextParts(NamedTuple):
    main: str
    main_font: str
    small: str
    small_font: str
    label: tuple[str, dict] | None = None
    logo_size: tuple[int, int] | None = None


@dataclass(frozen=True)
class TextArea:
    """Where everything written has to fit; ``padding`` is the edge of a band or bubble around the text."""

    box: BoxRect
    align: Align
    anchor: Anchor
    main_h: float
    rows: int = 2
    padding: float = 0.0


@dataclass(frozen=True)
class TextLook:
    color: str = _WHITE
    small_color: str = _WHITE
    accent_color: str | None = None
    accent_word: int | None = None
    shadow: bool = True
    angle: float = 0.0  # degrees, counterclockwise around the middle of the text


@dataclass(frozen=True)
class CardText:
    main: TextBlock | None
    small: TextBlock | None
    label: LabelBlock | None
    logo_box: BoxRect | None

    @property
    def text_rect(self) -> BoxRect | None:
        rects = [block.rect for block in (self.main, self.small) if block is not None]
        return union_bounds(rects) if rects else None


def last_move_end(duration: float) -> float:
    return min(MOVES_END_S, MOVES_END_SHARE * duration)


@lru_cache
def _rise() -> tuple[float, float]:
    """``(seconds, distance in px)`` of the shared "rise" movement."""
    row = json.loads((REPO_DIR / "shared" / "text_animations.json").read_text(encoding="utf-8"))["word"]["rise"]
    return float(row["duration"]), float(row["keyframes"][0]["dy"])


def _aligned(rect: BoxRect, box: BoxRect, align: Align) -> BoxRect:
    return replace(rect, x=box.x if align == "left" else box.x + (box.w - rect.w) / 2)


def _row_pitch(text: str, family: str) -> float:
    """Capitals can stand close together; the tails of small letters would run into the row below."""
    if text == text.upper():
        return ROW_PITCH
    return max(ROW_PITCH, 1 + tail_height(family, 1) / cap_height(family, 1))


def _fitted(
    raw: str, family: str, zone: CoverZone, max_h: float, max_size: int | None = None, max_rows: int = 2
) -> TextBlock | None:
    """The largest letters that fit, in rows of about the same width."""
    text = " ".join(sanitize_ass_text(raw).split())
    if not text:
        return None
    if needs_other_font(text, family):
        rows, size, wide = fit_foreign_rows(row_splits(text.split(), max_rows), family, zone.text_w, max_h, max_size)
        return TextBlock(rows, size, family, BoxRect(zone.x, zone.y, wide, size * len(rows)))
    pitch = _row_pitch(text, family)
    found, best = fit_rows(text, family, zone.text_w, max_h, max_size, max_rows, pitch)

    def size_of(rows: tuple[str, ...]) -> int:
        return min(best, math.floor(largest_size(rows, family, zone.text_w, max_h, pitch)))

    def width(rows: tuple[str, ...], size: int = 1) -> float:
        return max(text_width(row, family, size) for row in rows)

    # Slightly smaller letters are worth it when they save the last word from standing alone.
    even = [rows for rows in row_splits(text.split(), max_rows)
            if len(rows) == len(found) and size_of(rows) >= _EVEN_ROWS_MIN_SIZE * best]
    rows = min(even, key=width, default=found)
    size = max(1, size_of(rows))
    rect = BoxRect(zone.x, zone.y, width(rows, size), block_height(rows, family, size, pitch))
    return TextBlock(rows, size, family, rect, pitch)


def card_text(parts: TextParts, area: TextArea, canvas: Canvas) -> CardText:
    """Logo, main text, small text and label from top to bottom; the main text gets the height that is left."""
    box, short = area.box, min(canvas.width, canvas.height)
    gap = min(_GAP_SHARE * short, _GAP_MAX_HEIGHT * box.h)
    room = box.h - 2 * area.padding
    others_count = sum(part is not None and part != "" for part in (parts.small, parts.label, parts.logo_size))
    reserved = _MAIN_MIN_HEIGHT * room if parts.main else 0.0
    share = max(1.0, (room - reserved - others_count * gap) / max(1, others_count))
    zone = CoverZone(box.x, box.y, box.w, box.h, box.w, area.main_h, area.align)
    inner = replace(zone, x=box.x + area.padding, w=box.w - 2 * area.padding, text_w=box.w - 2 * area.padding)
    small = _fitted(parts.small, parts.small_font, inner, min(_SMALL_MAX_HEIGHT * box.h, share),
                    round(_SMALL_MAX_SHARE * short))
    brand_h = min(_BRAND_MAX_HEIGHT * box.h, share) if parts.main or parts.small else share
    label = label_block(*parts.label, zone, brand_h, canvas) if parts.label else None
    logo = None
    if parts.logo_size is not None:
        logo = logo_rect(parts.logo_size, zone, min(brand_h, _LOGO_MAX_SHARE * short))
    others = [rect for rect in (logo, small and small.rect, label and label.rect) if rect is not None]
    free = room - sum(rect.h + gap for rect in others)
    main = _fitted(parts.main, parts.main_font, inner, min(area.main_h, free), max_rows=area.rows)

    rects = {"logo": logo, "main": main and main.rect, "small": small and small.rect, "label": label and label.rect}
    tops = _tops({name: rect.h for name, rect in rects.items() if rect is not None}, area, gap)
    placed = {name: replace(_aligned(rects[name], box if name in ("logo", "label") else BoxRect(
        inner.x, inner.y, inner.w, inner.h), area.align), y=top) for name, top in tops.items()}
    return CardText(
        main=main and replace(main, rect=placed["main"]),
        small=small and replace(small, rect=placed["small"]),
        label=label and replace(label, rect=placed["label"]),
        logo_box=placed.get("logo"),
    )


def _tops(heights: dict[str, float], area: TextArea, gap: float) -> dict[str, float]:
    """Top edge of every block; the padding belongs to the text, not to the logo and label outside the band."""
    before = {name: gap for name in heights}
    texts = [name for name in heights if name in ("main", "small")]
    after = {name: 0.0 for name in heights}
    if texts:
        before[texts[0]] += area.padding
        after[texts[-1]] = area.padding
    total = sum(heights[name] + before[name] + after[name] for name in heights) - gap
    spare = area.box.h - total
    y = area.box.y - gap + {"top": 0.0, "middle": spare / 2, "bottom": spare}[area.anchor]
    tops = {}
    for name, height in heights.items():
        tops[name] = y + before[name]
        y = tops[name] + height + after[name]
    return tops


class _Word(NamedTuple):
    text: str
    x: float  # where ``anchor`` is: the middle, or the left edge
    y: float  # middle of the row, as ASS wants it
    first: int  # its place in the whole text
    anchor: int = _MIDDLE_CENTRE


def _placed_rows(block: TextBlock, align: Align) -> list[_Word]:
    """Whole rows, for text that only the renderer can put in order."""
    # The width is only an upper limit, so a row on the left has to start at the edge itself.
    x, anchor = (block.rect.x, _MIDDLE_LEFT) if align == "left" else (block.rect.x + block.rect.w / 2, _MIDDLE_CENTRE)
    rows, first = [], 0
    for i, row in enumerate(block.rows):
        rows.append(_Word(row, x, block.rect.y + block.size * (i + 0.5), first, anchor))
        first += len(row.split())
    return rows


def _placed_words(block: TextBlock, align: Align) -> list[_Word]:
    """Each word by itself, so that they can arrive one after another."""
    if needs_other_font("".join(block.rows), block.family):
        return _placed_rows(block, align)
    capital = cap_height(block.family, block.size)
    space = text_width(" ", block.family, block.size)
    words = []
    for i, row in enumerate(block.rows):
        width = text_width(row, block.family, block.size)
        x = block.rect.x + (0.0 if align == "left" else (block.rect.w - width) / 2)
        y = block.rect.y + capital * (1 + i * block.pitch) - baseline_offset(block.family, block.size)
        for word in row.split():
            word_width = text_width(word, block.family, block.size)
            words.append(_Word(word, x + word_width / 2, y, len(words)))
            x += word_width + space
    return words


def _painted(word: _Word, accent_word: int | None, color: str | None) -> str:
    """The text with the accent on its one word, which may be in the middle of a row."""
    parts = word.text.split()
    at = -1 if accent_word is None else accent_word - word.first
    if color is None or not 0 <= at < len(parts):
        return word.text
    parts[at] = f"{{\\1c{ass_color(color)}&}}{parts[at]}{{\\1c}}"
    return " ".join(parts)


def _word_events(
    word: _Word, style: str, start: float, end: float, distance: float, painted: str, shadow: bool, turn: str
) -> list[str]:
    """The word above a blurred dark copy of itself."""
    fade_ms = round(_rise()[0] * 1000)
    x, y = fmt_num(word.x), fmt_num(word.y)
    tags = (f"\\an{word.anchor}\\move({x},{fmt_num(word.y + distance)},{x},{y},0,{fade_ms})"
            f"\\fad({fade_ms},0)\\q2{turn}")
    window = f"{ass_timestamp(start)},{ass_timestamp(end)}"
    dark = [f"Dialogue: 0,{window},{style},,0,0,0,,{{{tags}{_SHADOW_TAGS}}}{word.text}"] if shadow else []
    return [*dark, f"Dialogue: 1,{window},{style},,0,0,0,,{{{tags}}}{painted}"]


def _document(canvas: Canvas, styles: list[str], events: list[str]) -> str:
    section, *header = ass_header(canvas.width, canvas.height)
    # The card is bt709 video by the time the text is drawn; without this line its colors would be off.
    return "\n".join([section, "YCbCr Matrix: TV.709", *header, *styles, *ass_events_header(), *events]) + "\n"


def _style_line(name: str, family: str, size: int, color: str, align: int = _MIDDLE_CENTRE) -> str:
    ass_family, bold = ass_font_spec(family)
    return format_ass_style(name, ass_family, size, ass_color(color), ass_color(_BLACK), 0, align, 0, bold=bold)


def card_text_ass(
    text: CardText, look: TextLook, canvas: Canvas, duration: float, delay: float = 0.0, align: Align = "center"
) -> str | None:
    """The ASS document, or ``None`` when nothing is written. Its words rise one after another from ``delay`` on."""
    blocks = [(name, block, color) for name, block, color in (
        ("BumperMain", text.main, look.color), ("BumperSmall", text.small, look.small_color)) if block is not None]
    words = [(name, word) for name, block, _color in blocks for word in _placed_words(block, align)]
    seconds, distance = _rise()
    latest_start = last_move_end(duration) - seconds
    first = min(delay * last_move_end(duration) / MOVES_END_S, latest_start)
    step = min(WORD_GAP_S, (latest_start - first) / max(1, len(words) - 1))
    distance *= min(canvas.width, canvas.height) / REFERENCE_SIDE_PX
    turn = ""
    if look.angle and text.text_rect is not None:
        rect = text.text_rect
        turn = f"\\org({fmt_num(rect.x + rect.w / 2)},{fmt_num(rect.y + rect.h / 2)})\\frz{fmt_num(look.angle)}"

    styles = [_style_line(name, block.family, block.size, color) for name, block, color in blocks]
    events: list[str] = []
    for i, (name, word) in enumerate(words):
        painted = _painted(word, look.accent_word, look.accent_color) if name == "BumperMain" else word.text
        events += _word_events(word, name, first + i * step, duration, distance, painted, look.shadow, turn)
    if text.label is not None:
        rect = text.label.rect
        style = {**text.label.style, "x": rect.x / canvas.width, "y": rect.y / canvas.height}
        label_styles, label_events = source_label_ass(text.label.text, style, duration, _LABEL_LAYER, canvas)
        styles, events = styles + label_styles, events + label_events
    return _document(canvas, styles, events) if events else None


def mark_ass(
    mark: str, family: str, capital_px: float, place: tuple[float, float], color: str, canvas: Canvas, duration: float
) -> str:
    """One large character, such as a quotation mark, whose capitals would start at ``place``."""
    size = round(capital_px / cap_height(family, 1))
    y = place[1] + capital_px - baseline_offset(family, size)
    fade_ms = round(_rise()[0] * 1000)
    event = (f"Dialogue: 0,{ass_timestamp(0)},{ass_timestamp(duration)},BumperMark,,0,0,0,,"
             f"{{\\pos({fmt_num(place[0])},{fmt_num(y)})\\fad({fade_ms},0)}}{mark}")
    return _document(canvas, [_style_line("BumperMark", family, size, color, _MIDDLE_LEFT)], [event])
