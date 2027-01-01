"""ASS generator for the fixed top title panel and the shared ``panel.ass`` wrapper (V25c)."""
from collections.abc import Sequence
from typing import Any

from app.domain.canvas import REFERENCE_HEIGHT, Canvas
from app.domain.fonts import ass_font_spec
from app.domain.shapes import _round_half_up
from app.domain.title_panel import TITLE_PANEL_LOOKS, TORN_POINTS, PanelLayout, PanelRow, edge_depth_px
from app.pipeline.ass_recolor import color_marked_chars
from app.pipeline.ass_text_box import box_style_line
from app.pipeline.caption_layout import text_width
from app.pipeline.subtitles import (
    ass_color,
    ass_events_header,
    ass_header,
    ass_timestamp,
    fmt_num,
    format_ass_style,
    validate_hex,
)

LAYER_PANEL_BG = 0
LAYER_PANEL_ACCENT = 1
LAYER_PANEL_TEXT = 2
_TAG_ANGLES_CSS = (-2.0, 1.2)
_TAG_PAD_X_RATIO = 0.14
_TAG_HEIGHT_RATIO = 0.90
_HIGHLIGHT_PAD_X_RATIO = 0.08
_HIGHLIGHT_HEIGHT_RATIO = 0.92


def _rect_drawing(w: int, h: int) -> str:
    return f"m 0 0 l {w} 0 {w} {h} 0 {h}"


def _draw_event(layer: int, start_s: str, end_s: str, style_name: str, tags: str, drawing: str) -> str:
    return f"Dialogue: {layer},{start_s},{end_s},{style_name},,0,0,0,,{{{tags}\\p1}}{drawing}{{\\p0}}"


def _bg_events(layout: PanelLayout, panel: dict[str, Any], edge: str, start_s: str, end_s: str, canvas: Canvas) -> list[str]:
    w, h = canvas.width, layout.height
    bg = ass_color(validate_hex(panel["background"], "title_panel.background"))
    accent = ass_color(validate_hex(panel["accent"], "title_panel.accent"))
    ink = ass_color(validate_hex(panel["color"], "title_panel.color"))
    depth = edge_depth_px(edge, canvas)

    if edge == "torn":
        pts = [(w, 0), *[(round(xf * w), round(h + yf * depth)) for xf, yf in reversed(TORN_POINTS)]]
        drawing = "m 0 0 l " + " ".join(f"{px} {py}" for px, py in pts)
    elif edge == "slanted":
        drawing = f"m 0 0 l {w} 0 {w} {h} 0 {h + depth}"
    else:
        drawing = _rect_drawing(w, h)

    events = [_draw_event(LAYER_PANEL_BG, start_s, end_s, "PanelBg", f"\\an7\\pos(0,0)\\1c{bg}&\\bord0\\3a&HFF&", drawing)]
    if edge == "accent_line":
        line_h = max(4, round(16 * canvas.height / REFERENCE_HEIGHT))
        events.append(
            _draw_event(LAYER_PANEL_ACCENT, start_s, end_s, "PanelBg",
                        f"\\an7\\pos(0,{h - line_h})\\1c{accent}&\\bord0\\3a&HFF&", _rect_drawing(w, line_h))
        )
    elif edge == "double_line":
        total = max(6, round(17 * canvas.height / REFERENCE_HEIGHT))
        bar = max(2, round(total * 0.28))
        for y in (h - total, h - bar):
            events.append(
                _draw_event(LAYER_PANEL_ACCENT, start_s, end_s, "PanelBg",
                            f"\\an7\\pos(0,{y})\\1c{ink}&\\bord0\\3a&HFF&", _rect_drawing(w, bar))
            )
    return events


def _row_nospace_len(text: str) -> int:
    return sum(1 for ch in text if not ch.isspace())


def _nospace_to_text_index(text: str, nospace_pos: int) -> int:
    seen = 0
    for idx, ch in enumerate(text):
        if not ch.isspace():
            if seen == nospace_pos:
                return idx
            seen += 1
    return len(text)


def _row_mark_ranges(row: PanelRow, mark_ranges: Sequence[tuple[int, int]]) -> list[tuple[int, int]]:
    row_len = _row_nospace_len(row.text)
    out: list[tuple[int, int]] = []
    for start, end in mark_ranges:
        lo = max(0, start - row.first_char)
        hi = min(row_len, end - row.first_char)
        if hi > lo:
            out.append((lo, hi))
    return out


def _highlight_events(
    row: PanelRow,
    family: str,
    size: int,
    row_step: float,
    mark_ranges: Sequence[tuple[int, int]],
    accent_hex: str,
    start_s: str,
    end_s: str,
    canvas: Canvas,
) -> list[str]:
    row_ranges = _row_mark_ranges(row, mark_ranges) if mark_ranges else ([(0, _row_nospace_len(row.text))] if row.accent else [])
    if not row_ranges:
        return []
    row_w = text_width(row.text, family, size)
    left = canvas.width / 2.0 - row_w / 2.0
    pad_x = round(size * _HIGHLIGHT_PAD_X_RATIO)
    box_h = max(2, round(row_step * _HIGHLIGHT_HEIGHT_RATIO))
    cy = round(row.center_y)
    color = ass_color(validate_hex(accent_hex, "title_panel.accent"))
    events: list[str] = []
    for lo, hi in row_ranges:
        s_idx = _nospace_to_text_index(row.text, lo)
        e_idx = _nospace_to_text_index(row.text, hi)
        x0 = left + text_width(row.text[:s_idx], family, size) - pad_x
        x1 = left + text_width(row.text[:e_idx], family, size) + pad_x
        box_w = max(2, round(x1 - x0))
        cx = round((x0 + x1) / 2.0)
        events.append(
            _draw_event(LAYER_PANEL_ACCENT, start_s, end_s, "PanelHighlight",
                        f"\\an5\\pos({cx},{cy})\\1c{color}&\\bord0\\3a&HFF&", _rect_drawing(box_w, box_h))
        )
    return events


def _row_text_event(
    row: PanelRow,
    row_idx: int,
    edge: str,
    panel: dict[str, Any],
    mark_color: str | None,
    mark_ranges: Sequence[tuple[int, int]],
    start_s: str,
    end_s: str,
    canvas: Canvas,
) -> str:
    cx = canvas.center_x
    cy = _round_half_up(row.center_y)
    frz = f"\\frz{fmt_num(-_TAG_ANGLES_CSS[row_idx % 2])}" if edge == "tags" else ""
    base_hex = panel["accent"] if (edge not in ("highlight", "band", "tags") and row.accent) else panel["color"]
    color_tag = f"\\1c{ass_color(validate_hex(base_hex, 'title_panel.color'))}&"
    event = (
        f"Dialogue: {LAYER_PANEL_TEXT},{start_s},{end_s},PanelText,,0,0,0,,"
        f"{{\\an5\\pos({cx},{cy})\\q2{frz}{color_tag}}}{row.text}"
    )
    if edge == "highlight" or not mark_ranges:
        return event
    row_ranges = _row_mark_ranges(row, mark_ranges)
    if not row_ranges:
        return event
    target_hex = mark_color if edge in ("band", "tags") else panel["accent"]
    if not target_hex:
        return event
    return color_marked_chars([event], "PanelText", row_ranges, validate_hex(target_hex, "title_panel.mark"), base_hex)[0]


def title_panel_ass(
    layout: PanelLayout,
    panel: dict[str, Any],
    mark_ranges: Sequence[tuple[int, int]],
    clip_duration: float,
    canvas: Canvas,
) -> tuple[list[str], list[str]]:
    """Build ``(styles, events)`` for the fixed title panel across ``[0, clip_duration]``."""
    if clip_duration <= 1e-4 or not layout.rows:
        return [], []
    look = TITLE_PANEL_LOOKS[panel["look"]]
    edge = str(look["edge"])
    family = str(panel["font_family"])
    ass_family, ass_bold = ass_font_spec(family)
    start_s, end_s = ass_timestamp(0.0), ass_timestamp(clip_duration)

    styles = [
        box_style_line("PanelBg", ass_family),
        format_ass_style(
            "PanelText", ass_family, layout.size, ass_color(validate_hex(panel["color"], "title_panel.color")),
            ass_color("#000000"), 0, 5, 0, bold=ass_bold, border_style=1,
        ),
    ]
    events = _bg_events(layout, panel, edge, start_s, end_s, canvas)
    used_band = used_tag = used_hl = False

    for idx, row in enumerate(layout.rows):
        if edge == "band" and row.accent:
            used_band = True
            row_top = round(row.center_y - layout.row_step / 2.0)
            band_h = max(2, layout.height - row_top)
            color = ass_color(validate_hex(panel["accent"], "title_panel.accent"))
            events.append(
                _draw_event(LAYER_PANEL_ACCENT, start_s, end_s, "PanelBand",
                            f"\\an7\\pos(0,{row_top})\\1c{color}&\\bord0\\3a&HFF&", _rect_drawing(canvas.width, band_h))
            )
        elif edge == "tags":
            used_tag = True
            pad_x = round(layout.size * _TAG_PAD_X_RATIO)
            box_w = min(canvas.width, max(2, round(text_width(row.text, family, layout.size) + 2 * pad_x)))
            box_h = max(2, round(layout.row_step * _TAG_HEIGHT_RATIO))
            frz = fmt_num(-_TAG_ANGLES_CSS[idx % 2])
            tag_hex = panel["accent"] if row.accent else "#FFFFFF"
            events.append(
                _draw_event(
                    LAYER_PANEL_ACCENT, start_s, end_s, "PanelTag",
                    f"\\an5\\pos({canvas.center_x},{_round_half_up(row.center_y)})\\frz{frz}"
                    f"\\1c{ass_color(validate_hex(tag_hex, 'title_panel.tag'))}&\\bord0\\3a&HFF&",
                    _rect_drawing(box_w, box_h),
                )
            )
        elif edge == "highlight":
            hl = _highlight_events(row, family, layout.size, layout.row_step, mark_ranges, panel["accent"], start_s, end_s, canvas)
            if hl:
                used_hl = True
                events.extend(hl)
        events.append(_row_text_event(row, idx, edge, panel, look.get("mark"), mark_ranges, start_s, end_s, canvas))

    if used_band:
        styles.append(box_style_line("PanelBand", ass_family))
    if used_tag:
        styles.append(box_style_line("PanelTag", ass_family))
    if used_hl:
        styles.append(box_style_line("PanelHighlight", ass_family))
    return styles, events


def backdrop_ass(
    panel_part: tuple[list[str], list[str]],
    names_part: tuple[list[str], list[str]],
    canvas: Canvas,
) -> str | None:
    """Assemble ``panel.ass`` from panel and name-label parts, or ``None`` when both are empty."""
    p_styles, p_events = panel_part
    n_styles, n_events = names_part
    if not p_events and not n_events:
        return None
    lines = [
        *ass_header(canvas.width, canvas.height),
        *p_styles,
        *n_styles,
        *ass_events_header(),
        *p_events,
        *n_events,
        "",
    ]
    return "\n".join(lines)
