"""Source label (V21): its place on the canvas and its ASS lines.

``frontend/src/editor/sourceLabel.ts`` computes the same place; ``shared/source_label_cases.json`` keeps both equal.
"""
from __future__ import annotations

import math
from dataclasses import dataclass

from app.domain.canvas import Canvas
from app.domain.fonts import ass_font_spec
from app.domain.shapes import _round_half_up
from app.domain.source_label import TABLE
from app.pipeline.ass_shadow import ass_alpha
from app.pipeline.ass_text_box import box_events, box_style_line
from app.pipeline.caption_layout import line_height, shadow_offset, text_width
from app.pipeline.subtitles import ass_color, ass_timestamp, format_ass_style, sanitize_ass_text
from app.pipeline.text_box import BoxRect

MIN_MARGIN_PCT: float = TABLE["min_margin_pct"]
PAD_V_RATIO: float = TABLE["pad_v_ratio"]
END_WINDOW_S: float = TABLE["end_window_s"]
_MIDDLE_LEFT = 4  # ASS alignment


@dataclass(frozen=True)
class SourceLabelLayout:
    size: int
    rect: BoxRect
    pad_h: int


def _fitted_size(text: str, family: str, size: int, max_text_width: float) -> int:
    """Shrink a label that would not fit on one line; width grows linearly with the size."""
    width = text_width(text, family, size)
    if width <= max_text_width:
        return size
    return max(1, math.floor(size * max(0.0, max_text_width) / width))


def source_label_layout(text: str, style: dict, canvas: Canvas) -> SourceLabelLayout:
    """Font size after fitting and the outer rectangle, always inside the canvas."""
    safe = canvas.safe_area_pct
    left = canvas.width * max(safe.left, MIN_MARGIN_PCT) / 100
    right = canvas.width * max(safe.right, MIN_MARGIN_PCT) / 100
    pad_h = int(style["box"]["padding"]) if style["box"]["enabled"] else 0
    pad_v = _round_half_up(pad_h * PAD_V_RATIO)
    family = style["font_family"]
    size = _fitted_size(text, family, int(style["size"]), canvas.width - left - right - 2 * pad_h)

    width = text_width(text, family, size) + 2 * pad_h
    height = line_height(family, size) + 2 * pad_v
    x = left if style["x"] is None else style["x"] * canvas.width
    y = canvas.height * safe.top / 100 if style["y"] is None else style["y"] * canvas.height
    rect = BoxRect(
        x=min(max(0.0, x), max(0.0, canvas.width - width)),
        y=min(max(0.0, y), max(0.0, canvas.height - height)),
        w=width,
        h=height,
    )
    return SourceLabelLayout(size=size, rect=rect, pad_h=pad_h)


def source_label_window(timing: str, clip_duration: float) -> tuple[float, float]:
    start = max(0.0, clip_duration - END_WINDOW_S) if timing == "end" else 0.0
    return start, clip_duration


def _text_style_line(style: dict, size: int) -> str:
    family, bold = ass_font_spec(style["font_family"])
    shadow = style["shadow"]
    return format_ass_style(
        "SourceLabel", family, size, ass_color(style["color"]), ass_color("#000000"), 0, _MIDDLE_LEFT, 0,
        bold=bold,
        back_ass=ass_color(shadow["color"]),
        shadow=shadow_offset(int(shadow["distance"])) if shadow["enabled"] else 0,
    )


def _alpha_tags(style: dict) -> str:
    """Text and shadow opacity; the shadow fades along with the text it belongs to."""
    opacity, shadow = float(style["opacity"]), style["shadow"]
    tags = f"\\1a{ass_alpha(opacity)}" if opacity < 1.0 or shadow["enabled"] else ""
    return tags + (f"\\4a{ass_alpha(opacity * float(shadow['opacity']))}" if shadow["enabled"] else "")


def source_label_ass(
    text: str, style: dict, clip_duration: float, first_layer: int, canvas: Canvas
) -> tuple[list[str], list[str]]:
    """``(style lines, event lines)`` of the label: its box on ``first_layer``, the text one layer above."""
    clean = sanitize_ass_text(text).strip()
    if not clean:
        return [], []
    layout = source_label_layout(clean, style, canvas)
    start, end = source_label_window(style["timing"], clip_duration)
    styles, events = [_text_style_line(style, layout.size)], []
    if style["box"]["enabled"]:
        styles.append(box_style_line("SourceLabelBox", ass_font_spec(style["font_family"])[0]))
        events += box_events(first_layer, "SourceLabelBox", start, end, [layout.rect], style["box"])
    x, y = _round_half_up(layout.rect.x + layout.pad_h), _round_half_up(layout.rect.y + layout.rect.h / 2)
    events.append(
        f"Dialogue: {first_layer + 1},{ass_timestamp(start)},{ass_timestamp(end)},SourceLabel,,0,0,0,,"
        f"{{\\an{_MIDDLE_LEFT}\\pos({x},{y})\\q2{_alpha_tags(style)}}}{clean}"
    )
    return styles, events
