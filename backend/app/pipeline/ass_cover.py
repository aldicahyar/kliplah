"""Text of a cover: how large it is, where its rows break, where every block sits, and the ASS document."""
import math
from collections.abc import Iterator
from dataclasses import dataclass, replace
from itertools import combinations, pairwise
from typing import Literal

from app.domain.canvas import DEFAULT_ASPECT, Canvas
from app.domain.cover import ClassicCoverSpec, CoverFace
from app.domain.fonts import ass_font_spec
from app.domain.framing import PixelRect
from app.pipeline.ass_source_label import source_label_ass, source_label_layout
from app.pipeline.caption_layout import baseline_offset, cap_height, tail_height, text_width
from app.pipeline.subtitles import (
    ass_color,
    ass_events_header,
    ass_header,
    ass_timestamp,
    fmt_num,
    format_ass_style,
    sanitize_ass_text,
)
from app.pipeline.text_box import BoxRect

ROW_PITCH = 1.18  # distance between baselines, in heights of a capital
ROW_GAP_PX = 24
SMALL_FAMILY = "Montserrat ExtraBold"
SMALL_MAX_SIZE = 64
SMALL_MAX_HEIGHT = 0.10  # of the canvas
FACE_COVER_SHARE = 0.10
STILL_DURATION_S = 10.0  # any length works: only the first frame is drawn
_TAILS = frozenset("gjpqyQ,;")
_WHITE = "#FFFFFF"
_SHADOW_TAGS = r"\blur18\1c&H000000&\1a&H66&"
_ALIGNMENTS = {"center": 5, "left": 4}  # ASS: middle centre and middle left

# 9:16 keeps to the 3:4 middle that profile grids show, away from the buttons on the right.
_PORTRAIT_ZONE = (140, 240, 800, 1440)
_SIDE_MARGIN, _TOP_MARGIN = 0.05, 0.07
_TALL_TEXT_HEIGHT, _WIDE_TEXT_HEIGHT, _WIDE_TEXT_WIDTH = 0.20, 0.34, 0.60

# Blocks hanging from the top of the zone and blocks standing on its bottom, both from top to bottom.
_STACKS = {
    "bawah": (("label", "logo"), ("main", "small")),
    "atas": (("main", "small"), ("label", "logo")),
    "bawah_kecil_atas": (("small", "label", "logo"), ("main",)),
}


@dataclass(frozen=True)
class CoverZone:
    """Where text, label and logo may be; ``text_w`` and ``max_text_h`` limit the main text."""

    x: float
    y: float
    w: float
    h: float
    text_w: float
    max_text_h: float
    align: Literal["center", "left"]


@dataclass(frozen=True)
class TextBlock:
    """``rect`` runs from the top of the capitals to the lowest letter tail."""

    rows: tuple[str, ...]
    size: int
    family: str
    rect: BoxRect
    pitch: float = ROW_PITCH


@dataclass(frozen=True)
class LabelBlock:
    text: str
    style: dict
    rect: BoxRect


@dataclass(frozen=True)
class CoverText:
    main: TextBlock | None
    small: TextBlock | None
    label: LabelBlock | None
    logo_box: BoxRect | None


def cover_zone(canvas: Canvas) -> CoverZone:
    if canvas.id == DEFAULT_ASPECT:
        x, y, w, h = _PORTRAIT_ZONE
    else:
        x, y = canvas.width * _SIDE_MARGIN, canvas.height * _TOP_MARGIN
        w, h = canvas.width - 2 * x, canvas.height - 2 * y
    if canvas.is_wide:
        return CoverZone(x, y, w, h, w * _WIDE_TEXT_WIDTH, canvas.height * _WIDE_TEXT_HEIGHT, "left")
    return CoverZone(x, y, w, h, w, canvas.height * _TALL_TEXT_HEIGHT, "center")


def block_height(rows: tuple[str, ...], family: str, size: float, pitch: float = ROW_PITCH) -> float:
    tail = tail_height(family, size) if _TAILS.intersection(rows[-1]) else 0.0
    return cap_height(family, size) * (1 + (len(rows) - 1) * pitch) + tail


def largest_size(rows: tuple[str, ...], family: str, max_w: float, max_h: float, pitch: float) -> float:
    """Widths and heights both grow linearly with the size."""
    return min(max_w / max(text_width(row, family, 1) for row in rows), max_h / block_height(rows, family, 1, pitch))


def row_splits(words: list[str], max_rows: int) -> Iterator[tuple[str, ...]]:
    """Every way to break ``words`` into rows, fewest rows first."""
    for cuts in range(min(max_rows, len(words))):
        for breaks in combinations(range(1, len(words)), cuts):
            edges = (0, *breaks, len(words))
            yield tuple(" ".join(words[a:b]) for a, b in pairwise(edges))


def fit_rows(
    text: str, family: str, max_w: float, max_h: float, max_size: int | None = None, max_rows: int = 2,
    pitch: float = ROW_PITCH,
) -> tuple[tuple[str, ...], int]:
    """The split into rows that allows the largest letters; fewer rows when it makes no difference."""
    splits = list(row_splits(text.split(), max_rows))
    limit = math.inf if max_size is None else max_size
    sizes = [max(1, math.floor(min(largest_size(rows, family, max_w, max_h, pitch), limit))) for rows in splits]
    best = max(range(len(splits)), key=lambda i: (sizes[i], -i))
    return splits[best], sizes[best]


def text_block(text: str, family: str, zone: CoverZone, max_h: float, max_size: int | None = None) -> TextBlock | None:
    """A block of the right size at the top of ``zone``; it still has to be moved to its row."""
    clean = " ".join(sanitize_ass_text(text).split())
    if not clean:
        return None
    rows, size = fit_rows(clean, family, zone.text_w, max_h, max_size)
    width = max(text_width(row, family, size) for row in rows)
    x = zone.x if zone.align == "left" else zone.x + (zone.w - width) / 2
    return TextBlock(rows, size, family, BoxRect(x, zone.y, width, block_height(rows, family, size)))


def still_label(style: dict) -> dict:
    """The look of a source label without its place, time and animation: a cover is a still picture."""
    return {
        **style, "x": 0.0, "y": 0.0, "timing": "full", "start": None, "end": None,
        "animation": {"in": "none", "out": "none"},
    }


def label_block(text: str, style: dict, zone: CoverZone, max_h: float, canvas: Canvas) -> LabelBlock | None:
    """The label as the clip shows it, without its time and place, and smaller when it would not fit."""
    clean = sanitize_ass_text(text).strip()
    if not clean:
        return None
    look = {**still_label(style), "x": zone.x / canvas.width}
    full_size = source_label_layout(clean, look, canvas).size
    padding = int(style["box"]["padding"])
    for size in range(full_size, 0, -1):
        fitted = {**look, "size": size, "box": {**style["box"], "padding": padding * size // full_size}}
        rect = source_label_layout(clean, fitted, canvas).rect
        if rect.w <= zone.w and rect.h <= max_h:
            return LabelBlock(clean, fitted, rect)
    return None


def logo_rect(size: tuple[int, int], zone: CoverZone, max_h: float) -> BoxRect | None:
    width, height = size
    scale = min(1.0, zone.w / width, max_h / height)
    if scale <= 0:
        return None
    return BoxRect(zone.x + zone.w - width * scale, zone.y, width * scale, height * scale)


def _tops(layout: str, heights: dict[str, float], zone: CoverZone) -> dict[str, float]:
    """Top edge of every block: one stack hangs from the top of the zone, the other stands on its bottom."""
    upper, lower = ([name for name in stack if name in heights] for stack in _STACKS[layout])
    lower_height = sum(heights[name] + ROW_GAP_PX for name in lower) - ROW_GAP_PX
    tops = {}
    for stack, top in ((upper, zone.y), (lower, zone.y + zone.h - lower_height)):
        for name in stack:
            tops[name] = top
            top += heights[name] + ROW_GAP_PX
    return tops


def cover_text(
    spec: ClassicCoverSpec, canvas: Canvas, label: tuple[str, dict] | None, logo_size: tuple[int, int] | None
) -> CoverText:
    """Place everything that is written or drawn on the picture; what does not fit is made smaller."""
    zone = cover_zone(canvas)
    text = spec.text.upper() if spec.uppercase else spec.text
    main = text_block(text, spec.font_family, zone, zone.max_text_h)
    small = text_block(spec.small_text, SMALL_FAMILY, zone, canvas.height * SMALL_MAX_HEIGHT, SMALL_MAX_SIZE)
    free = zone.h - sum(block.rect.h + ROW_GAP_PX for block in (main, small) if block)
    label_part = None
    if label is not None:
        label_part = label_block(*label, zone, free if logo_size is None else (free - ROW_GAP_PX) / 2, canvas)
    if label_part is not None:
        free -= label_part.rect.h + ROW_GAP_PX
    blocks = {
        "main": main and main.rect,
        "small": small and small.rect,
        "label": label_part and label_part.rect,
        "logo": logo_size and logo_rect(logo_size, zone, free),
    }
    rects = {name: rect for name, rect in blocks.items() if rect is not None}
    tops = _tops(spec.layout, {name: rect.h for name, rect in rects.items()}, zone)
    placed = {name: replace(rect, y=tops[name]) for name, rect in rects.items()}
    return CoverText(
        main=main and replace(main, rect=placed["main"]),
        small=small and replace(small, rect=placed["small"]),
        label=label_part and replace(label_part, rect=placed["label"]),
        logo_box=placed.get("logo"),
    )


def _row_text(words: list[str], first_index: int, accent: tuple[int, str] | None) -> str:
    """One row, with the accented word (counted over the whole text) in its own color."""
    if accent is None:
        return " ".join(words)
    index, color = accent
    return " ".join(
        f"{{\\1c{ass_color(color)}&}}{word}{{\\1c{ass_color(_WHITE)}&}}" if first_index + i == index else word
        for i, word in enumerate(words)
    )


def _text_events(block: TextBlock, style: str, zone: CoverZone, accent: tuple[int, str] | None) -> list[str]:
    """Each row twice: a blurred dark copy below and the letters above it."""
    x = zone.x if zone.align == "left" else zone.x + zone.w / 2
    first_baseline = block.rect.y + cap_height(block.family, block.size)
    pitch = cap_height(block.family, block.size) * ROW_PITCH
    window = f"{ass_timestamp(0)},{ass_timestamp(STILL_DURATION_S)}"
    events, first_index = [], 0
    for i, row in enumerate(block.rows):
        words = row.split()
        y = first_baseline + i * pitch - baseline_offset(block.family, block.size)
        place = f"\\an{_ALIGNMENTS[zone.align]}\\pos({fmt_num(x)},{fmt_num(y)})\\q2"
        events.append(f"Dialogue: 0,{window},{style},,0,0,0,,{{{place}{_SHADOW_TAGS}}}{row}")
        events.append(f"Dialogue: 1,{window},{style},,0,0,0,,{{{place}}}{_row_text(words, first_index, accent)}")
        first_index += len(words)
    return events


def cover_ass(spec: ClassicCoverSpec, layout: CoverText, canvas: Canvas) -> str:
    """The ASS document for ``layout``: the rows of text and the source label."""
    zone = cover_zone(canvas)
    accent = None
    if spec.accent_color is not None and spec.accent_word is not None:
        accent = (spec.accent_word, spec.accent_color)
    styles: list[str] = []
    events: list[str] = []
    for name, block, color in (("CoverMain", layout.main, accent), ("CoverSmall", layout.small, None)):
        if block is None:
            continue
        family, bold = ass_font_spec(block.family)
        styles.append(format_ass_style(
            name, family, block.size, ass_color(_WHITE), ass_color("#000000"), 0, _ALIGNMENTS[zone.align], 0, bold=bold))
        events += _text_events(block, name, zone, color)
    if layout.label is not None:
        look = {**layout.label.style, "y": layout.label.rect.y / canvas.height}
        label_styles, label_events = source_label_ass(layout.label.text, look, STILL_DURATION_S, 2, canvas)
        styles += label_styles
        events += label_events
    section, *header = ass_header(canvas.width, canvas.height)
    # A cover is drawn on RGB; without this line ffmpeg takes the colors for video range and white becomes 235.
    header = [section, "YCbCr Matrix: None", *header]
    return "\n".join([*header, *styles, *ass_events_header(), *events]) + "\n"


def hides(text: BoxRect, face: BoxRect) -> bool:
    """Whether ``text`` lies over a noticeable part of ``face``."""
    shared_w = min(face.x + face.w, text.x + text.w) - max(face.x, text.x)
    shared_h = min(face.y + face.h, text.y + text.h) - max(face.y, text.y)
    if shared_w <= 0 or shared_h <= 0:
        return False
    return shared_w * shared_h > FACE_COVER_SHARE * face.w * face.h


def covers_face(
    layout: CoverText, crop: PixelRect, face: CoverFace | None, src_size: tuple[int, int], canvas: Canvas
) -> bool:
    """Whether the main text hides a noticeable part of the main face."""
    if layout.main is None or face is None:
        return False
    scale = canvas.width / crop.w
    left, right = ((share * src_size[0] - crop.x) * scale for share in (face.x0, face.x1))
    top, bottom = ((share * src_size[1] - crop.y) * scale for share in (face.y0, face.y1))
    return hides(layout.main.rect, BoxRect(left, top, right - left, bottom - top))
