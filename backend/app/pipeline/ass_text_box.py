"""ASS vector background box builder for subtitles, hooks, and labels (V19a)."""
from __future__ import annotations

from app.core.errors import AppError
from app.core.models import SubtitleLine
from app.domain.canvas import Canvas
from app.domain.clip_doc import Overlay
from app.domain.shapes import ass_drawing
from app.domain.subtitle_words import tokenize_text
from app.pipeline.ass_original import original_text_events, original_text_rows
from app.pipeline.ass_shadow import ass_alpha, shadow_opacity
from app.pipeline.caption_layout import (
    balance_break_lines,
    line_height,
    row_center_ys,
)
from app.pipeline.subtitles import (
    ass_color,
    ass_timestamp,
    fmt_num,
    format_ass_style,
    sanitize_ass_text,
    subtitle_dialogue_lines,
    validate_hex,
)
from app.pipeline.text_box import BoxRect, TextRow, box_contours, text_box_rects, union_bounds

LABEL_DEFAULT_SIZE = 56
LABEL_DEFAULT_COLOR = "#FFFFFF"
LABEL_DEFAULT_BOX_COLOR = "#000000"
LABEL_DEFAULT_BOX_OPACITY = 0.6
LABEL_DEFAULT_BOX_PADDING = 16
LABEL_DEFAULT_BOX_RADIUS = 0
LABEL_DEFAULT_BOX_OUTLINE_WIDTH = 4
LAYER_SUB_BOX = 1
LAYER_SUB_TEXT = 2
LAYER_HOOK_BOX = 3
LAYER_HOOK_TEXT = 4
LAYER_LABEL_BOX = 5
LAYER_LABEL_TEXT = 6


def box_style_line(name: str, ass_family: str = "Montserrat ExtraBold") -> str:
    """Return an ASS style line with no outline or shadow for vector box drawing events."""
    return format_ass_style(
        name,
        ass_family,
        100,
        ass_color("#FFFFFF"),
        ass_color("#000000"),
        0,
        5,
        0,
        bold=0,
        border_style=1,
    )


def _box_drawing_tags(style_name: str, box: dict, opacity: float, rotation: float) -> str:
    tags = f"\\frz{fmt_num(rotation)}" if rotation != 0.0 else ""
    fill = ass_color(validate_hex(box["color"], f"{style_name}.color"))
    return f"{tags}\\1c{fill}&\\1a{ass_alpha(opacity)}\\bord0\\3a&HFF&"


def box_events(
    layer: int,
    style_name: str,
    start: float,
    end: float,
    rects: list[BoxRect],
    box: dict,
    *,
    rotation: float = 0.0,
    in_type: str = "none",
    out_type: str = "none",
    in_chars: int | None = None,
) -> list[str]:
    """Emit ASS ``\\p1`` drawing event(s) for ``rects``; typewriter enters full-box from start."""
    if not rects or end - start <= 1e-4:
        return []
    opacity = float(box["opacity"])
    if not 0.0 <= opacity <= 1.0:
        raise AppError("VALIDATION", "Opasitas kotak harus antara 0 dan 1.")
    base_tags = _box_drawing_tags(style_name, box, opacity, rotation)
    contours = box_contours(
        rects, int(box.get("radius", 0)), bool(box.get("filled", True)), int(box.get("outline_width", 4))
    )
    drawing = ass_drawing(contours)
    bounds = union_bounds(rects)
    cx = bounds.x + bounds.w / 2.0
    cy = bounds.y + bounds.h / 2.0

    eff_in = "none" if in_type == "typewriter" else in_type
    if eff_in == "none" and out_type == "none":
        return [
            f"Dialogue: {layer},{ass_timestamp(start)},{ass_timestamp(end)},{style_name},,0,0,0,,"
            f"{{\\an5\\pos({round(cx)},{round(cy)}){base_tags}\\p1}}{drawing}{{\\p0}}"
        ]

    from app.pipeline.ass_v2 import _in_out_events

    body = f"{{\\p1}}{drawing}{{\\p0}}"
    # Preserve the text typewriter's fit budget when sizing the box's exit window.
    fit_in_type = in_type if in_chars is not None and in_type == "typewriter" and out_type != "none" else None
    fit_in_chars = in_chars if fit_in_type is not None else None
    return _in_out_events(
        layer, style_name, start, end, cx, cy, body, base_tags, eff_in, out_type,
        base_box_opacity=0.0, base_fill_opacity=opacity,
        fit_in_type=fit_in_type, fit_in_chars=fit_in_chars,
    )


def _static_token_rows(
    line: SubtitleLine,
    family: str,
    size: int,
    language: str | None,
    word_glue: str,
    by_words: bool,
    canvas: Canvas,
) -> list[list[str]]:
    if by_words and not line.edited and line.words:
        toks = [sanitize_ass_text(w.w) for w in line.words]
    else:
        toks = tokenize_text(sanitize_ass_text(line.text), language)
    return balance_break_lines(toks, family, size, canvas.caption_max_width, word_glue)


def boxed_subtitle_static_events(
    line: SubtitleLine,
    sub_cfg: dict,
    family: str,
    highlight_color: str | None,
    word_glue: str,
    language: str | None,
    box_layer: int,
    text_layer: int,
    canvas: Canvas,
) -> list[str]:
    """Emit one vector ``SubBox`` event plus explicitly wrapped ``Sub`` event(s) for a static line."""
    size = int(sub_cfg["size"])
    box = sub_cfg["box"]
    anchor = sub_cfg["position"]["anchor"]
    offset_y = int(sub_cfg["position"]["offset_y"])

    has_original = bool(line.original and sanitize_ass_text(line.original).strip())
    by_words = bool(highlight_color) and not has_original
    rows = _static_token_rows(line, family, size, language, word_glue, by_words, canvas)
    if not rows and not has_original:
        return []

    row_ys = row_center_ys(len(rows), family, size, anchor, offset_y, canvas)
    originals = original_text_rows(line, row_ys, family, size, anchor, offset_y, canvas)
    main_rows = [TextRow(text=word_glue.join(row), size=size, center_y=y) for row, y in zip(rows, row_ys)]
    rects = text_box_rects(
        [*originals, *main_rows], family, int(box["padding"]), box.get("width", "text"), canvas=canvas
    )
    events = box_events(box_layer, "SubBox", float(line.start), float(line.end), rects, box)
    events.extend(original_text_events(line, originals, text_layer, canvas))

    text_prefix = ""
    if rows:
        mid_cy = (row_ys[0] + row_ys[-1]) / 2.0
        text_prefix = f"{{\\q2\\an5\\pos({canvas.center_x},{round(mid_cy)})}}"
    events.extend(
        subtitle_dialogue_lines(
            [line.model_copy(update={"original": None})],
            sub_size=size,
            highlight_color=None if has_original else highlight_color,
            prefix=text_prefix,
            word_glue=word_glue,
            layer=text_layer,
            explicit_rows=rows or None,
            primary_color=sub_cfg["color"],
        )
    )
    return events


def label_box_style(ov_style: dict) -> dict | None:
    """Return normalized label box dict (defaults: black 0.6, padding 16, radius 0, text width) or ``None``."""
    raw_box = ov_style.get("box")
    if isinstance(raw_box, dict) and raw_box.get("enabled") is False:
        return None
    box = raw_box if isinstance(raw_box, dict) else {}

    color = (
        validate_hex(box["color"], "overlay.style.box.color")
        if box.get("color") is not None
        else LABEL_DEFAULT_BOX_COLOR
    )
    opacity = float(box["opacity"]) if box.get("opacity") is not None else LABEL_DEFAULT_BOX_OPACITY
    if not 0.0 <= opacity <= 1.0:
        raise AppError("VALIDATION", "Opasitas kotak label harus antara 0 dan 1.")
    padding = int(box["padding"]) if box.get("padding") is not None else LABEL_DEFAULT_BOX_PADDING
    if padding < 0:
        raise AppError("VALIDATION", "Padding kotak label tidak boleh negatif.")
    radius = int(box["radius"]) if box.get("radius") is not None else LABEL_DEFAULT_BOX_RADIUS
    if not 0 <= radius <= 200:
        raise AppError("VALIDATION", "Radius sudut kotak label harus antara 0 dan 200.")
    filled = bool(box["filled"]) if box.get("filled") is not None else True
    outline_width = (
        int(box["outline_width"])
        if box.get("outline_width") is not None
        else LABEL_DEFAULT_BOX_OUTLINE_WIDTH
    )
    if not 1 <= outline_width <= 20:
        raise AppError("VALIDATION", "Tebal garis bingkai label harus antara 1 dan 20.")
    return {
        "enabled": True,
        "color": color,
        "opacity": opacity,
        "padding": padding,
        "radius": radius,
        "width": "text",
        "filled": filled,
        "outline_width": outline_width,
    }


def hook_center_y(n_lines: int, family: str, size: int, anchor: str, offset_y: int, canvas: Canvas) -> float:
    """Return vertical center of a hook text block on ``canvas``."""
    lh = line_height(family, size)
    if anchor == "top":
        return float(offset_y) + (n_lines * lh) / 2.0
    if anchor == "bottom":
        return float(canvas.height - offset_y) - (n_lines * lh) / 2.0
    return float(canvas.center_y + offset_y)


def boxed_hook_events(
    wrapped_hook: str,
    hook_end: float,
    hook_cfg: dict,
    family: str,
    box_layer: int,
    text_layer: int,
    canvas: Canvas,
) -> list[str]:
    """Emit vector ``HookBox`` drawing event(s) and matching ``Hook`` text event(s)."""
    hook_size = int(hook_cfg["size"])
    h_pos = hook_cfg["position"]
    h_anim = hook_cfg.get("animation") or {}
    h_in = h_anim.get("in", "none")
    h_out = h_anim.get("out", "none")
    rows_text = wrapped_hook.split("\\N")
    n_lines = len(rows_text)
    h_cy = hook_center_y(n_lines, family, hook_size, h_pos["anchor"], int(h_pos["offset_y"]), canvas)
    lh = line_height(family, hook_size)
    box_rows = [
        TextRow(text=row_t, size=hook_size, center_y=h_cy + (r - (n_lines - 1) / 2.0) * lh)
        for r, row_t in enumerate(rows_text)
    ]
    hook_box = hook_cfg["box"]
    rects = text_box_rects(
        box_rows, family, int(hook_box["padding"]), hook_box.get("width", "text"), canvas=canvas
    )
    events = box_events(
        box_layer, "HookBox", 0.0, hook_end, rects, hook_box,
        in_type=h_in, out_type=h_out, in_chars=len("".join(rows_text)),
    )

    if h_in == "none" and h_out == "none":
        events.append(
            f"Dialogue: {text_layer},{ass_timestamp(0)},{ass_timestamp(hook_end)},Hook,,0,0,0,,"
            f"{{\\an5\\pos({canvas.center_x},{round(h_cy)})\\q2}}{wrapped_hook}"
        )
        return events

    from app.pipeline.ass_v2 import _in_out_events

    events.extend(
        _in_out_events(
            text_layer,
            "Hook",
            0.0,
            hook_end,
            canvas.width / 2.0,
            h_cy,
            wrapped_hook,
            "",
            h_in,
            h_out,
            # A visible outline (outline-only box) must fade with the glyphs; a filled box has none.
            base_box_opacity=0.0 if hook_box.get("filled", True) else 1.0,
            base_shadow_opacity=shadow_opacity(hook_cfg),
        )
    )
    return events


def _label_text_tags(ov_style: dict, rotation: float) -> tuple[int, str]:
    """Return the label font size and its ASS override tags."""
    size = LABEL_DEFAULT_SIZE
    tags = f"\\frz{fmt_num(rotation)}"
    if ov_style.get("size") is not None:
        size = int(ov_style["size"])
        if size <= 0:
            raise AppError("VALIDATION", "Ukuran label overlay harus positif.")
        if size != LABEL_DEFAULT_SIZE:
            tags += f"\\fs{size}"
    if ov_style.get("color") is not None:
        color = validate_hex(ov_style["color"], "overlay.style.color")
        if color.upper() != LABEL_DEFAULT_COLOR:
            tags += f"\\c{ass_color(color)}&"
    return size, tags


def _label_text_events(
    ov: Overlay, layer: int, text: str, tags: str, no_wrap_tag: str, in_type: str, out_type: str, canvas: Canvas
) -> list[str]:
    px, py = round(ov.x * canvas.width), round(ov.y * canvas.height)
    if in_type == "none" and out_type == "none":
        return [
            f"Dialogue: {layer},{ass_timestamp(ov.start)},{ass_timestamp(ov.end)},Label,,0,0,0,,"
            f"{{\\an5\\pos({px},{py}){tags}{no_wrap_tag}}}{text}"
        ]

    from app.pipeline.ass_v2 import _in_out_events

    return _in_out_events(
        layer, "Label", ov.start, ov.end, float(px), float(py), text, tags, in_type, out_type,
        base_box_opacity=0.0,
    )


def boxed_label_events(
    ov: Overlay,
    family: str,
    language: str | None,
    word_glue: str,
    box_layer: int,
    text_layer: int,
    canvas: Canvas,
) -> tuple[list[str], bool]:
    """Emit label drawing (when boxed) and text events; returns ``(events, has_label_box)``."""
    text = sanitize_ass_text(ov.text or "").strip()
    if not text:
        return [], False
    ov_style = ov.style or {}
    size, tags = _label_text_tags(ov_style, ov.rotation)
    box = label_box_style(ov_style)
    anim = ov_style.get("animation") or {}
    in_type, out_type = anim.get("in", "none"), anim.get("out", "none")
    if box is None:
        return _label_text_events(ov, text_layer, text, tags, "", in_type, out_type, canvas), False

    rows = balance_break_lines(tokenize_text(text, language), family, size, canvas.caption_max_width, word_glue)
    row_texts = [word_glue.join(row) for row in rows] or [text]
    center_x, center_y = float(round(ov.x * canvas.width)), float(round(ov.y * canvas.height))
    lh = line_height(family, size)
    box_rows = [
        TextRow(text=row_text, size=size, center_y=center_y + (r - (len(row_texts) - 1) / 2.0) * lh)
        for r, row_text in enumerate(row_texts)
    ]
    rects = text_box_rects(box_rows, family, int(box["padding"]), "text", center_x=center_x, canvas=canvas)
    events = box_events(
        box_layer, "LabelBox", ov.start, ov.end, rects, box,
        rotation=ov.rotation, in_type=in_type, out_type=out_type, in_chars=len("".join(row_texts)),
    )
    wrapped = "\\N".join(row_texts)
    events.extend(_label_text_events(ov, text_layer, wrapped, tags, "\\q2", in_type, out_type, canvas))
    return events, True
