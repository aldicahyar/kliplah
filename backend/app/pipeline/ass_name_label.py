"""ASS generator for person name labels drawn in ``panel.ass`` (V25c)."""
import math
from typing import Any

from app.domain.canvas import Canvas
from app.domain.fonts import ass_font_spec
from app.domain.name_label import NameSpan, measure_name_label, name_label_layout
from app.domain.shapes import _round_half_up, ass_drawing
from app.domain.title_panel import TITLE_PANEL_LOOKS
from app.domain.video_effects import FPS, frame_index
from app.pipeline.ass_shadow import ass_alpha
from app.pipeline.ass_text_box import box_style_line
from app.pipeline.subtitles import ass_color, fmt_num, format_ass_style, sanitize_ass_text, validate_hex
from app.pipeline.text_box import box_contours

LAYER_NAME_BOX = 3
LAYER_NAME_TEXT = 4
_ROLE_OPACITY = 0.85
_TRANSPARENT_SHADOW_PX = 4


def _frame_ass_ts(sec: float) -> str:
    """Floor frame-grid time to hundredths of a second so labels switch on the exact video frame."""
    t_frame = frame_index(max(0.0, sec)) / FPS
    cs = max(0, math.floor(t_frame * 100.0 + 1e-9))
    h, rem = divmod(cs, 360000)
    m, rem = divmod(rem, 6000)
    s, c = divmod(rem, 100)
    return f"{h}:{m:02d}:{s:02d}.{c:02d}"


def _rotate_around(px: float, py: float, cx: float, cy: float, angle_deg: float) -> tuple[float, float]:
    if angle_deg == 0.0:
        return px, py
    rad = math.radians(angle_deg)
    cos_a, sin_a = math.cos(rad), math.sin(rad)
    dx, dy = px - cx, py - cy
    return cx + dx * cos_a - dy * sin_a, cy + dx * sin_a + dy * cos_a


def _rect_drawing(w: int, h: int) -> str:
    return f"m 0 0 l {w} 0 {w} {h} 0 {h}"


def name_labels_ass(
    spans: list[NameSpan],
    style: dict[str, Any],
    first_name_min_y: float,
    canvas: Canvas,
) -> tuple[list[str], list[str]]:
    """Build ``(styles, events)`` for every active person-name span in full-canvas coordinates."""
    if not spans:
        return [], []
    look_cfg = TITLE_PANEL_LOOKS[style["look"]]["name_label"]
    family = str(style["font_family"])
    ass_family, ass_bold = ass_font_spec(family)
    bg_hex = style.get("background")
    has_bg = bg_hex is not None
    has_line = bool(look_cfg["line"])
    radius = int(look_cfg["radius"])
    tilt_css = float(look_cfg["tilt"])
    frz_tag = f"\\frz{fmt_num(-tilt_css)}" if tilt_css != 0.0 else ""
    text_color = ass_color(validate_hex(style["color"], "name_label.color"))
    accent_color = ass_color(validate_hex(style["accent"], "name_label.accent"))
    shadow_px = 0 if has_bg else _TRANSPARENT_SHADOW_PX

    styles = [
        format_ass_style(
            "NameLabelText", ass_family, int(style["size"]), text_color, ass_color("#000000"),
            0, 4, 0, bold=ass_bold, border_style=1, back_ass=ass_color("#000000"), shadow=shadow_px,
        ),
        format_ass_style(
            "NameLabelRole", ass_family, int(style["size"]), text_color, ass_color("#000000"),
            0, 4, 0, bold=ass_bold, border_style=1, back_ass=ass_color("#000000"), shadow=shadow_px,
        ),
    ]
    if has_bg:
        styles.append(box_style_line("NameLabelBox", ass_family))
    if has_line:
        styles.append(box_style_line("NameLabelBar", ass_family))

    events: list[str] = []
    role_alpha = ass_alpha(_ROLE_OPACITY)
    for span in spans:
        start_s, end_s = _frame_ass_ts(span.start), _frame_ass_ts(span.end)
        if start_s == end_s:
            continue
        clean_name = sanitize_ass_text(span.person.name).strip()
        if not clean_name:
            continue
        clean_role = sanitize_ass_text(span.person.role).strip()
        min_y = first_name_min_y if span.is_first else 0.0
        layout = name_label_layout(span.person, style, span.region, min_y)
        metrics = measure_name_label(clean_name, clean_role, style, layout.size)
        rect = layout.rect
        cx, cy = rect.x + rect.w / 2.0, rect.y + rect.h / 2.0

        if has_bg:
            bg_color = ass_color(validate_hex(bg_hex, "name_label.background"))
            drawing = ass_drawing(box_contours([rect], radius, filled=True, outline_width=0))
            events.append(
                f"Dialogue: {LAYER_NAME_BOX},{start_s},{end_s},NameLabelBox,,0,0,0,,"
                f"{{\\an5\\pos({_round_half_up(cx)},{_round_half_up(cy)}){frz_tag}\\1c{bg_color}&\\bord0\\3a&HFF&\\p1}}"
                f"{drawing}{{\\p0}}"
            )
        if has_line:
            bar_cx, bar_cy = _rotate_around(rect.x + metrics.line_w / 2.0, cy, cx, cy, tilt_css)
            bar_draw = _rect_drawing(max(1, metrics.line_w), max(1, _round_half_up(rect.h)))
            events.append(
                f"Dialogue: {LAYER_NAME_BOX},{start_s},{end_s},NameLabelBar,,0,0,0,,"
                f"{{\\an5\\pos({_round_half_up(bar_cx)},{_round_half_up(bar_cy)}){frz_tag}\\1c{accent_color}&\\bord0\\3a&HFF&\\p1}}"
                f"{bar_draw}{{\\p0}}"
            )

        left_x = rect.x + metrics.line_w + metrics.pad_h
        name_x, name_y = _rotate_around(left_x, rect.y + metrics.name_cy_rel, cx, cy, tilt_css)
        events.append(
            f"Dialogue: {LAYER_NAME_TEXT},{start_s},{end_s},NameLabelText,,0,0,0,,"
            f"{{\\an4\\pos({_round_half_up(name_x)},{_round_half_up(name_y)})\\q2\\fs{layout.size}{frz_tag}}}{clean_name}"
        )
        if clean_role:
            role_x, role_y = _rotate_around(left_x, rect.y + metrics.role_cy_rel, cx, cy, tilt_css)
            events.append(
                f"Dialogue: {LAYER_NAME_TEXT},{start_s},{end_s},NameLabelRole,,0,0,0,,"
                f"{{\\an4\\pos({_round_half_up(role_x)},{_round_half_up(role_y)})\\q2\\fs{layout.role_size}{frz_tag}\\1a{role_alpha}}}{clean_role}"
            )
    return styles, events
