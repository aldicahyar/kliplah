"""ASS v2 subtitle, hook, and label/arrow overlay builder (S4)."""
from collections.abc import Sequence
from dataclasses import dataclass

from app.core.errors import AppError
from app.core.models import SubtitleLine
from app.domain.canvas import DEFAULT_CANVAS, Canvas, hook_max_chars
from app.domain.clip_doc import Overlay, ShapeStyle
from app.domain.emphasis import emphasis_active
from app.domain.fonts import ass_font_spec
from app.domain.shapes import ass_drawing, shape_contours
from app.domain.text_animation import fit_in_out, state_at
from app.pipeline.ass_caption_anim import (
    _anim_table,
    _state_tags,
    animated_caption_events,
)
from app.pipeline.ass_emphasis import EmphasisLayers, emphasis_caption_events
from app.pipeline.ass_keyword import keyword_caption_events, line_style, shows_keywords
from app.pipeline.ass_recolor import color_title_events, tint_line_events
from app.pipeline.ass_shadow import (
    ass_alpha,
    edge_alpha_tags,
    shadow_opacity,
    shadow_style_columns,
    typewriter_body,
)
from app.pipeline.ass_source_label import source_label_ass
from app.pipeline.ass_text_box import (
    LABEL_DEFAULT_COLOR,
    LABEL_DEFAULT_SIZE,
    LAYER_HOOK_BOX,
    LAYER_HOOK_TEXT,
    LAYER_LABEL_BOX,
    LAYER_LABEL_TEXT,
    LAYER_SUB_BOX,
    LAYER_SUB_TEXT,
    box_style_line,
    boxed_hook_events,
    boxed_label_events,
    boxed_subtitle_static_events,
    hook_center_y,
    label_box_style,
)
from app.pipeline.ass_text_copy import CopyLook, copy_event, copy_looks, copy_style_line
from app.pipeline.subtitles import (
    ass_color,
    ass_events_header,
    ass_header,
    ass_timestamp,
    fmt_num,
    format_ass_style,
    sanitize_ass_text,
    subtitle_dialogue_lines,
    validate_hex,
)
from app.pipeline.words import NO_SPACE_LANGUAGES, wrap_text

HOOK_BASE_SIZE = 96
HOOK_MAX_CHARS_PER_LINE = 18

ARROW_DEFAULT_SIZE = 160
ARROW_DEFAULT_COLOR = "#FF3B3B"
ARROW_DEFAULT_OUTLINE_COLOR = "#FFFFFF"
ARROW_DEFAULT_OUTLINE_WIDTH = 6

def _hook_max_width(hook_size: int) -> int:
    """Return the characters per hook row at 9:16; ``hook_max_chars`` widens it for other canvases."""
    if hook_size <= HOOK_BASE_SIZE:
        return HOOK_MAX_CHARS_PER_LINE
    return max(1, round(HOOK_MAX_CHARS_PER_LINE * HOOK_BASE_SIZE / hook_size))


def _word_glue(language: str | None) -> str:
    base = (language or "").strip().lower().replace("_", "-").split("-")[0]
    return "" if base in NO_SPACE_LANGUAGES else " "


def _region_style_and_prefix(
    name: str, cfg: dict, ass_family: str, ass_bold: int, canvas: Canvas
) -> tuple[str, str]:
    pos = cfg["position"]
    anchor = pos["anchor"]
    offset_y = int(pos["offset_y"])
    if anchor == "top":
        align, margin_v, prefix = 8, offset_y, ""
    elif anchor == "bottom":
        align, margin_v, prefix = 2, offset_y, ""
    elif anchor == "middle":
        align, margin_v, prefix = 5, 0, f"{{\\pos({canvas.center_x},{canvas.center_y + offset_y})}}"
    else:
        raise AppError("VALIDATION", f"Anchor posisi '{anchor}' tidak dikenal.")

    box = cfg["box"]
    if box["enabled"]:
        validate_hex(box["color"], f"{name}.box.color")
        # Vector boxes replace BorderStyle=3; a filled box still hides the text outline.
        outline_width = 0 if box.get("filled", True) else int(cfg["outline_width"])
    else:
        outline_width = int(cfg["outline_width"])
    outline_ass = ass_color(validate_hex(cfg["outline_color"], f"{name}.outline_color"))

    back_ass, shadow_px = shadow_style_columns(name, cfg)
    style_line = format_ass_style(
        name,
        ass_family,
        int(cfg["size"]),
        ass_color(validate_hex(cfg["color"], f"{name}.color")),
        outline_ass,
        outline_width,
        align,
        margin_v,
        bold=ass_bold,
        border_style=1,
        back_ass=back_ass,
        shadow=shadow_px,
    )
    return style_line, prefix


def _arrow_polygon(height: int) -> str:
    """Return an ASS \\p1 polygon pointing toward +x at rotation 0 with non-negative integer coords."""
    h = max(4, int(height))
    w = max(4, round(h * 1.2))
    head_x = round(w * 0.52)
    mid_y = h // 2
    shaft_top = min(mid_y - 1, round(h * 0.32))
    shaft_bot = max(mid_y + 1, h - shaft_top)
    pts = [
        (0, shaft_top),
        (head_x, shaft_top),
        (head_x, 0),
        (w, mid_y),
        (head_x, h),
        (head_x, shaft_bot),
        (0, shaft_bot),
    ]
    tail = " ".join(f"{x} {y}" for x, y in pts[1:])
    return f"m {pts[0][0]} {pts[0][1]} l {tail}"


def _anim_has_move(kind: str, anim_type: str) -> bool:
    if anim_type in ("none", "typewriter", "sweep", "dim"):
        return False
    kfs = _anim_table()[kind][anim_type].get("keyframes") or []
    return any("dx" in kf or "dy" in kf for kf in kfs)


def _keyframe_t_tags(
    kind: str,
    anim_type: str,
    dur_sec: float,
    base_box_opacity: float = 1.0,
    base_fill_opacity: float = 1.0,
    base_shadow_opacity: float | None = None,
) -> tuple[str, str]:
    """Return ``(init_tags, t_blocks)`` for a non-move keyframe animation."""
    dur_ms = max(1, round(dur_sec * 1000))
    spec = _anim_table()[kind][anim_type]
    kfs = spec.get("keyframes") or []
    s0 = state_at(kind, anim_type, 0.0, gap=dur_sec)
    init_tags = _state_tags(
        s0.scale,
        s0.opacity,
        s0.blur,
        s0.rotate,
        base_box_opacity,
        base_fill_opacity,
        base_shadow_opacity,
    )
    ats = sorted({float(kf["at"]) for kf in kfs})
    if len(ats) < 2:
        ats = [0.0, 1.0]
    t_blocks: list[str] = []
    for a0, a1 in zip(ats, ats[1:]):
        ms0 = round(a0 * dur_ms)
        ms1 = max(ms0 + 1, round(a1 * dur_ms))
        st_end = state_at(
            kind,
            anim_type,
            dur_sec if a1 >= 1.0 else a1 * dur_sec * 0.9999,
            gap=dur_sec,
        )
        seg_tags: list[str] = []
        if any("scale" in kf for kf in kfs):
            pct = round(st_end.scale * 100)
            seg_tags.append(f"\\fscx{pct}\\fscy{pct}")
        if any("opacity" in kf for kf in kfs):
            seg_tags.append(f"\\1a{ass_alpha(base_fill_opacity * st_end.opacity)}")
            seg_tags.append(edge_alpha_tags(st_end.opacity, base_box_opacity, base_shadow_opacity))
        if any("blur" in kf for kf in kfs):
            seg_tags.append(f"\\blur{st_end.blur:.1f}")
        if any("rotate" in kf for kf in kfs):
            seg_tags.append(f"\\frz{st_end.rotate:.2f}")
        if seg_tags:
            t_blocks.append(f"\\t({ms0},{ms1},{''.join(seg_tags)})")
    return init_tags, "".join(t_blocks)


def _segment_anim_events(
    layer: int,
    style_name: str,
    kind: str,
    anim_type: str,
    t_start: float,
    t_end: float,
    cx: float,
    cy: float,
    base_tags: str,
    text: str,
    base_box_opacity: float = 1.0,
    base_fill_opacity: float = 1.0,
    base_shadow_opacity: float | None = None,
) -> list[str]:
    dur_sec = t_end - t_start
    if dur_sec <= 1e-4:
        return []
    if anim_type == "typewriter":
        dur_ms = max(1, round(dur_sec * 1000))
        return [
            f"Dialogue: {layer},{ass_timestamp(t_start)},{ass_timestamp(t_end)},{style_name},,0,0,0,,"
            f"{{\\an5\\pos({round(cx)},{round(cy)}){base_tags}}}"
            f"{typewriter_body(text, dur_ms, base_shadow_opacity, base_fill_opacity=base_fill_opacity)}"
        ]

    if not _anim_has_move(kind, anim_type):
        init_tags, t_blocks = _keyframe_t_tags(
            kind, anim_type, dur_sec, base_box_opacity, base_fill_opacity, base_shadow_opacity
        )
        return [
            f"Dialogue: {layer},{ass_timestamp(t_start)},{ass_timestamp(t_end)},{style_name},,0,0,0,,"
            f"{{\\an5\\pos({round(cx)},{round(cy)}){base_tags}{init_tags}{t_blocks}}}{text}"
        ]

    kfs = _anim_table()[kind][anim_type].get("keyframes") or []
    steps = max(4, len(kfs))
    events: list[str] = []
    for s_idx in range(steps):
        u0 = s_idx / steps
        u1 = (s_idx + 1) / steps
        sub_t0 = t_start + u0 * dur_sec
        sub_t1 = t_end if s_idx == steps - 1 else t_start + u1 * dur_sec
        sub_ms = max(1, round((sub_t1 - sub_t0) * 1000))
        st0 = state_at(kind, anim_type, u0 * dur_sec, gap=dur_sec)
        st1 = state_at(kind, anim_type, dur_sec if s_idx == steps - 1 else u1 * dur_sec * 0.9999, gap=dur_sec)
        x0, y0 = round(cx + st0.dx), round(cy + st0.dy)
        x1, y1 = round(cx + st1.dx), round(cy + st1.dy)
        alpha0, alpha1 = (
            f"\\1a{ass_alpha(base_fill_opacity * st.opacity)}"
            f"{edge_alpha_tags(st.opacity, base_box_opacity, base_shadow_opacity)}"
            for st in (st0, st1)
        )
        alpha_tag = f"{alpha0}\\t(0,{sub_ms},{alpha1})" if alpha0 != alpha1 else alpha0
        events.append(
            f"Dialogue: {layer},{ass_timestamp(sub_t0)},{ass_timestamp(sub_t1)},{style_name},,0,0,0,,"
            f"{{\\an5\\move({x0},{y0},{x1},{y1}){base_tags}{alpha_tag}}}{text}"
        )
    return events


def _hold_alpha_tags(base_tags: str, base_fill_opacity: float, base_shadow_opacity: float | None) -> str:
    """Keep reduced fill or shadow opacity during hold segments without duplicating tags in ``base_tags``."""
    tags = ""
    if base_fill_opacity < 1.0:
        fill_tag = f"\\1a{ass_alpha(base_fill_opacity)}"
        if fill_tag not in base_tags:
            tags += fill_tag
    if base_shadow_opacity is not None:
        shadow_tag = f"\\4a{ass_alpha(base_shadow_opacity)}"
        if shadow_tag not in base_tags:
            tags += shadow_tag
    return tags


def _in_out_events(
    layer: int,
    style_name: str,
    start: float,
    end: float,
    cx: float,
    cy: float,
    text: str,
    base_tags: str,
    in_type: str,
    out_type: str,
    base_box_opacity: float = 1.0,
    base_fill_opacity: float = 1.0,
    base_shadow_opacity: float | None = None,
    *,
    fit_in_type: str | None = None,
    fit_in_chars: int | None = None,
) -> list[str]:
    shown = max(0.0, end - start)
    if shown <= 1e-4:
        return []
    in_chars = len(text.replace("\\N", ""))
    d_in, d_out = fit_in_out(
        shown,
        in_type if fit_in_type is None else fit_in_type,
        out_type,
        in_chars if fit_in_chars is None else fit_in_chars,
    )
    if fit_in_type is not None and in_type == "none":
        d_in = 0.0
    t_in_end = start + d_in
    t_out_start = end - d_out
    hold_alpha = _hold_alpha_tags(base_tags, base_fill_opacity, base_shadow_opacity)
    events: list[str] = []

    if d_in > 1e-4 and d_out <= 1e-4 and not _anim_has_move("in", in_type) and in_type != "typewriter":
        init_tags, t_blocks = _keyframe_t_tags(
            "in", in_type, d_in, base_box_opacity, base_fill_opacity, base_shadow_opacity
        )
        return [
            f"Dialogue: {layer},{ass_timestamp(start)},{ass_timestamp(end)},{style_name},,0,0,0,,"
            f"{{\\an5\\pos({round(cx)},{round(cy)}){base_tags}{init_tags}{t_blocks}}}{text}"
        ]

    if d_in > 1e-4:
        if not _anim_has_move("in", in_type) and in_type != "typewriter":
            init_tags, t_blocks = _keyframe_t_tags(
                "in", in_type, d_in, base_box_opacity, base_fill_opacity, base_shadow_opacity
            )
            events.append(
                f"Dialogue: {layer},{ass_timestamp(start)},{ass_timestamp(t_out_start)},{style_name},,0,0,0,,"
                f"{{\\an5\\pos({round(cx)},{round(cy)}){base_tags}{init_tags}{t_blocks}}}{text}"
            )
        else:
            events.extend(
                _segment_anim_events(
                    layer,
                    style_name,
                    "in",
                    in_type,
                    start,
                    t_in_end,
                    cx,
                    cy,
                    base_tags,
                    text,
                    base_box_opacity,
                    base_fill_opacity,
                    base_shadow_opacity,
                )
            )
            if t_out_start - t_in_end > 1e-4:
                events.append(
                    f"Dialogue: {layer},{ass_timestamp(t_in_end)},{ass_timestamp(t_out_start)},{style_name},,0,0,0,,"
                    f"{{\\an5\\pos({round(cx)},{round(cy)}){base_tags}{hold_alpha}}}{text}"
                )
    elif t_out_start - start > 1e-4:
        events.append(
            f"Dialogue: {layer},{ass_timestamp(start)},{ass_timestamp(t_out_start)},{style_name},,0,0,0,,"
            f"{{\\an5\\pos({round(cx)},{round(cy)}){base_tags}{hold_alpha}}}{text}"
        )

    if d_out > 1e-4:
        events.extend(
            _segment_anim_events(
                layer,
                style_name,
                "out",
                out_type,
                t_out_start,
                end,
                cx,
                cy,
                base_tags,
                text,
                base_box_opacity,
                base_fill_opacity,
                base_shadow_opacity,
            )
        )

    return events


def _arrow_event(ov: Overlay, canvas: Canvas, layer: int) -> str:
    px, py = round(ov.x * canvas.width), round(ov.y * canvas.height)
    tags = [f"\\an5\\pos({px},{py})\\frz{fmt_num(ov.rotation)}"]
    ov_style = ov.style or {}

    size = int(ov_style["size"]) if ov_style.get("size") is not None else ARROW_DEFAULT_SIZE
    if size <= 0:
        raise AppError("VALIDATION", "Ukuran panah overlay harus positif.")
    if ov_style.get("color") is not None:
        color = validate_hex(ov_style["color"], "overlay.style.color")
        if color.upper() != ARROW_DEFAULT_COLOR:
            tags.append(f"\\c{ass_color(color)}&")
    if ov_style.get("outline_color") is not None:
        outline_color = validate_hex(ov_style["outline_color"], "overlay.style.outline_color")
        if outline_color.upper() != ARROW_DEFAULT_OUTLINE_COLOR:
            tags.append(f"\\3c{ass_color(outline_color)}&")
    if ov_style.get("outline_width") is not None:
        outline_width = int(ov_style["outline_width"])
        if outline_width < 0:
            raise AppError("VALIDATION", "Lebar garis tepi panah tidak boleh negatif.")
        if outline_width != ARROW_DEFAULT_OUTLINE_WIDTH:
            tags.append(f"\\bord{outline_width}")

    tags.append("\\p1")
    return (
        f"Dialogue: {layer},{ass_timestamp(ov.start)},{ass_timestamp(ov.end)},Arrow,,0,0,0,,"
        f"{{{''.join(tags)}}}{_arrow_polygon(size)}{{\\p0}}"
    )


def _shape_events(ov: Overlay, canvas: Canvas) -> list[str]:
    sh = ShapeStyle.model_validate(ov.style or {})
    hollow = sh.fill is None
    if hollow and sh.outline_width <= 0:
        return []
    contours = shape_contours(sh.shape, sh.w, sh.h, hollow=hollow, outline_width=sh.outline_width)
    drawing = ass_drawing(contours)
    px, py = round(ov.x * canvas.width), round(ov.y * canvas.height)

    tags: list[str] = [f"\\frz{fmt_num(ov.rotation)}"]
    fill_color = sh.outline_color if hollow else sh.fill
    assert fill_color is not None
    tags.append(f"\\1c{ass_color(fill_color)}&")
    if hollow or sh.outline_width == 0:
        tags.append("\\bord0\\3a&HFF&")
    else:
        tags.append(f"\\3c{ass_color(sh.outline_color)}&\\bord{sh.outline_width}")

    alpha_hex = ass_alpha(sh.opacity)
    if sh.opacity < 1.0:
        tags.append(f"\\1a{alpha_hex}")
        if not hollow and sh.outline_width > 0:
            tags.append(f"\\3a{alpha_hex}")

    anim = sh.animation
    in_type = anim.in_ if anim else "none"
    out_type = anim.out if anim else "none"
    base_box_opacity = sh.opacity if (not hollow and sh.outline_width > 0) else 0.0

    if in_type == "none" and out_type == "none":
        return [
            f"Dialogue: 0,{ass_timestamp(ov.start)},{ass_timestamp(ov.end)},Shape,,0,0,0,,"
            f"{{\\an5\\pos({px},{py}){''.join(tags)}\\p1}}{drawing}{{\\p0}}"
        ]
    return _in_out_events(
        0,
        "Shape",
        ov.start,
        ov.end,
        float(px),
        float(py),
        f"{{\\p1}}{drawing}{{\\p0}}",
        "".join(tags),
        in_type,
        out_type,
        base_box_opacity=base_box_opacity,
        base_fill_opacity=sh.opacity,
    )


@dataclass(frozen=True)
class _AssLayers:
    sub_box: int
    word_box: int
    sub_copies: tuple[int, ...]
    sub_text: int
    sub_word: int
    hook_box: int
    hook_copies: tuple[int, ...]
    hook_text: int
    label_box: int
    label_text: int


def _compute_layers(
    use_vector_layers: bool,
    has_word_box: bool,
    sub_copy_count: int,
    hook_copy_count: int,
) -> _AssLayers:
    if not use_vector_layers:
        return _AssLayers(
            sub_box=LAYER_SUB_BOX,
            word_box=LAYER_SUB_BOX,
            sub_copies=(),
            sub_text=0,
            sub_word=1,
            hook_box=LAYER_HOOK_BOX,
            hook_copies=(),
            hook_text=1,
            label_box=LAYER_LABEL_BOX,
            label_text=2,
        )
    word_box = LAYER_SUB_BOX + 1 if has_word_box else LAYER_SUB_BOX
    cursor = word_box + 1
    sub_copies = tuple(range(cursor, cursor + sub_copy_count))
    cursor += sub_copy_count
    sub_text = cursor
    hook_box = sub_text + 1
    cursor = hook_box + 1
    hook_copies = tuple(range(cursor, cursor + hook_copy_count))
    cursor += hook_copy_count
    hook_text = cursor
    label_box = hook_text + 1
    label_text = label_box + 1
    return _AssLayers(
        sub_box=LAYER_SUB_BOX,
        word_box=word_box,
        sub_copies=sub_copies,
        sub_text=sub_text,
        sub_word=sub_text,
        hook_box=hook_box,
        hook_copies=hook_copies,
        hook_text=hook_text,
        label_box=label_box,
        label_text=label_text,
    )


def _expand_copy_events(
    events: list[str],
    region_style: str,
    looks: list[CopyLook],
    copy_layers: tuple[int, ...],
) -> list[str]:
    if not looks:
        return events
    copies = [
        copy_event(ev, look, copy_layer)
        for look, copy_layer in zip(looks, copy_layers, strict=True)
        for ev in events
        if ev.startswith("Dialogue: ") and ev.split(",", 4)[3] == region_style
    ]
    return [*copies, *events]


def build_ass_v2(
    lines: list[SubtitleLine],
    hook: str,
    hook_duration: float,
    style: dict,
    overlays: list[Overlay],
    clip_duration: float,
    *,
    language: str | None = None,
    canvas: Canvas = DEFAULT_CANVAS,
    source_label_text: str = "",
    hook_mark_ranges: Sequence[tuple[int, int]] = (),
) -> str:
    """Build complete v2 ASS script from effective style, subtitle lines, hook, and label/arrow/shape overlays.

    ``language`` only applies to subtitle lines that carry no ``language`` of their own.
    Offsets in ``style`` must already be in ``canvas`` px (``style_for_canvas``); nothing is converted here.
    ``hook_mark_ranges`` are the title letters in ``hook.mark_color`` (``title_char_ranges``).
    """
    ass_family, ass_bold = ass_font_spec(style["font_family"])
    hook_cfg, sub_cfg = style["hook"], style["subtitle"]
    hook_family = hook_cfg.get("font_family") or style["font_family"]
    hook_ass_family, hook_ass_bold = ass_font_spec(hook_family)

    hook_style_line, hook_prefix = _region_style_and_prefix("Hook", hook_cfg, hook_ass_family, hook_ass_bold, canvas)
    sub_style_line, sub_prefix = _region_style_and_prefix("Sub", sub_cfg, ass_family, ass_bold, canvas)

    hook_looks = copy_looks("Hook", hook_cfg) if hook_cfg.get("enabled", True) else []
    sub_looks = copy_looks("Sub", sub_cfg) if sub_cfg.get("enabled", True) else []
    hook_copy_styles = [copy_style_line(hook_style_line, look) for look in hook_looks]
    sub_copy_styles = [copy_style_line(sub_style_line, look) for look in sub_looks]
    styles = [hook_style_line, *hook_copy_styles, sub_style_line, *sub_copy_styles]
    events: list[str] = []

    parsed_overlays = [
        raw_ov if isinstance(raw_ov, Overlay) else Overlay.model_validate(raw_ov)
        for raw_ov in overlays
    ]
    shape_ovs = [(idx, ov) for idx, ov in enumerate(parsed_overlays) if ov.type == "shape"]
    shape_ovs.sort(key=lambda pair: (pair[1].start, pair[0]))
    has_shape = False
    for _, ov in shape_ovs:
        s_evs = _shape_events(ov, canvas)
        if s_evs:
            has_shape = True
            events.extend(s_evs)

    sub_box_enabled = bool(sub_cfg["box"].get("enabled", False))
    hook_box_enabled = bool(hook_cfg["box"].get("enabled", False))
    has_label_box_cfg = any(
        ov.type == "label"
        and sanitize_ass_text(ov.text or "").strip()
        and label_box_style(ov.style or {}) is not None
        for ov in parsed_overlays
    )
    line_cfgs = [line_style(line, sub_cfg) for line in lines]
    has_word_box = bool((sub_cfg.get("highlight_box") or {}).get("enabled")) and any(
        shows_keywords(line, line_cfg) or emphasis_active(line_cfg, style["font_family"])
        for line, line_cfg in zip(lines, line_cfgs, strict=True)
    )
    use_vector_layers = (
        sub_box_enabled or hook_box_enabled or has_label_box_cfg or has_word_box or bool(sub_looks) or bool(hook_looks)
    )
    layers = _compute_layers(use_vector_layers, has_word_box, len(sub_looks), len(hook_looks))
    sub_layer = layers.sub_text
    sub_word_layer = layers.sub_word
    hook_layer = layers.hook_text
    label_layer = layers.label_text
    emphasis_layers = EmphasisLayers(line_box=layers.sub_box, word_box=layers.word_box, text=sub_layer)
    has_hook_box_event = False
    has_sub_box_event = False
    has_label_box_event = False

    hook_text = sanitize_ass_text(hook).strip()
    if hook_cfg.get("enabled", True) and hook_text:
        hook_end = clip_duration if hook_cfg.get("duration") == "full" else hook_duration
        max_chars = hook_max_chars(_hook_max_width(int(hook_cfg["size"])), canvas)
        wrapped_hook = wrap_text(hook_text, max_chars, sep="\\N")
        if hook_box_enabled:
            h_evs = boxed_hook_events(
                wrapped_hook,
                hook_end,
                hook_cfg,
                hook_family,
                layers.hook_box,
                hook_layer,
                canvas,
            )
            has_hook_box_event = any(",HookBox," in ev for ev in h_evs)
        else:
            hook_anim = hook_cfg.get("animation") or {}
            h_in = hook_anim.get("in", "none")
            h_out = hook_anim.get("out", "none")
            if h_in == "none" and h_out == "none":
                h_evs = [
                    f"Dialogue: {hook_layer},{ass_timestamp(0)},{ass_timestamp(hook_end)},Hook,,0,0,0,,"
                    f"{hook_prefix}{wrapped_hook}"
                ]
            else:
                n_lines = wrapped_hook.count("\\N") + 1
                h_pos = hook_cfg["position"]
                h_size, h_offset = int(hook_cfg["size"]), int(h_pos["offset_y"])
                h_cy = hook_center_y(n_lines, hook_family, h_size, h_pos["anchor"], h_offset, canvas)
                h_evs = _in_out_events(
                    hook_layer,
                    "Hook",
                    0.0,
                    hook_end,
                    canvas.width / 2.0,
                    h_cy,
                    wrapped_hook,
                    "",
                    h_in,
                    h_out,
                    base_box_opacity=1.0,
                    base_shadow_opacity=shadow_opacity(hook_cfg),
                )
        h_evs = _expand_copy_events(h_evs, "Hook", hook_looks, layers.hook_copies)
        events.extend(color_title_events(h_evs, hook_mark_ranges, hook_cfg))

    if sub_cfg.get("enabled", True):
        hl = sub_cfg["highlight_color"] if sub_cfg["mode"] == "highlight_word" else None
        hl_ass = ass_color(hl) if hl else None
        sub_events: list[str] = []
        for line, line_cfg in zip(lines, line_cfgs, strict=True):
            line_language = line.language or language
            eff_anim = line_cfg["animation"]
            line_first = len(sub_events)
            is_keyword_line = shows_keywords(line, line_cfg)
            if is_keyword_line or emphasis_active(line_cfg, style["font_family"]):
                draw_words = keyword_caption_events if is_keyword_line else emphasis_caption_events
                evs = draw_words(
                    line, line_cfg, style["font_family"], line_language, emphasis_layers, canvas
                )
                has_sub_box_event = has_sub_box_event or any(",SubBox," in ev for ev in evs)
                sub_events.extend(evs)
            elif eff_anim.get("mode", "none") == "none":
                if sub_box_enabled:
                    evs = boxed_subtitle_static_events(
                        line,
                        line_cfg,
                        style["font_family"],
                        hl,
                        _word_glue(line_language),
                        line_language,
                        layers.sub_box,
                        sub_layer,
                        canvas,
                    )
                    if evs:
                        has_sub_box_event = True
                        sub_events.extend(evs)
                else:
                    sub_events.extend(
                        subtitle_dialogue_lines(
                            [line],
                            sub_size=int(sub_cfg["size"]),
                            highlight_color=hl,
                            prefix=sub_prefix,
                            word_glue=_word_glue(line_language),
                            layer=sub_layer,
                        )
                    )
            else:
                evs = animated_caption_events(
                    line,
                    eff_anim,
                    line_cfg,
                    style["font_family"],
                    hl_ass,
                    sub_prefix,
                    line_language,
                    box_layer=layers.sub_box if sub_box_enabled else None,
                    text_layer=sub_layer,
                    word_layer=sub_word_layer,
                    canvas=canvas,
                )
                if sub_box_enabled and any(",SubBox," in ev for ev in evs):
                    has_sub_box_event = True
                sub_events.extend(evs)
            if line.color:
                sub_events[line_first:] = tint_line_events(sub_events[line_first:], line.color)
        events.extend(_expand_copy_events(sub_events, "Sub", sub_looks, layers.sub_copies))
    if has_hook_box_event:
        styles.append(box_style_line("HookBox", hook_ass_family))
    if has_sub_box_event:
        styles.append(box_style_line("SubBox", ass_family))

    has_label = False
    has_arrow = False
    for ov in parsed_overlays:
        if ov.type in ("emoji", "sticker", "shape"):
            continue
        if ov.type == "label":
            evs, lbl_has_box = boxed_label_events(
                ov,
                style["font_family"],
                language,
                _word_glue(language),
                layers.label_box,
                label_layer,
                canvas,
            )
            if evs:
                has_label = True
                if lbl_has_box:
                    has_label_box_event = True
                events.extend(evs)
        elif ov.type == "arrow":
            has_arrow = True
            events.append(_arrow_event(ov, canvas, label_layer))

    if has_label_box_event:
        styles.append(box_style_line("LabelBox", ass_family))
    if has_shape:
        styles.append(
            format_ass_style(
                "Shape",
                ass_family,
                ARROW_DEFAULT_SIZE,
                ass_color("#FFFFFF"),
                ass_color("#FFFFFF"),
                0,
                5,
                0,
                bold=0,
                border_style=1,
            )
        )
    if has_label:
        styles.append(
            format_ass_style(
                "Label",
                ass_family,
                LABEL_DEFAULT_SIZE,
                ass_color(LABEL_DEFAULT_COLOR),
                ass_color("#000000"),
                0,
                5,
                0,
                bold=ass_bold,
                border_style=1,
            )
        )
    if has_arrow:
        styles.append(
            format_ass_style(
                "Arrow",
                ass_family,
                ARROW_DEFAULT_SIZE,
                ass_color(ARROW_DEFAULT_COLOR),
                ass_color(ARROW_DEFAULT_OUTLINE_COLOR),
                ARROW_DEFAULT_OUTLINE_WIDTH,
                5,
                0,
                bold=0,
                border_style=1,
            )
        )

    if source_label_text:
        label_styles, label_events = source_label_ass(
            source_label_text, style["source_label"], clip_duration, label_layer + 1, canvas
        )
        styles.extend(label_styles)
        events.extend(label_events)

    out = [
        *ass_header(canvas.width, canvas.height),
        *styles,
        *ass_events_header(),
        *events,
    ]
    return "\n".join(out) + "\n"
