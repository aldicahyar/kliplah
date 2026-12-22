"""ASS v2 subtitle, hook, and label/arrow overlay builder (S4)."""
import re

from app.core.errors import AppError
from app.core.models import SubtitleLine
from app.domain.clip_doc import Overlay, ShapeStyle
from app.domain.fonts import ass_font_spec
from app.domain.shapes import ass_drawing, shape_contours
from app.domain.text_animation import fit_in_out, state_at
from app.pipeline.ass_caption_anim import (
    _anim_table,
    _ass_alpha,
    _line_height,
    _state_tags,
    animated_caption_events,
    resolve_line_animation,
)
from app.pipeline.subtitles import (
    ass_color,
    ass_color_alpha,
    ass_events_header,
    ass_header,
    ass_timestamp,
    format_ass_style,
    sanitize_ass_text,
    subtitle_dialogue_lines,
)
from app.pipeline.words import NO_SPACE_LANGUAGES, wrap_text

PLAY_RES_X = 1080
PLAY_RES_Y = 1920
HOOK_BASE_SIZE = 96
HOOK_MAX_CHARS_PER_LINE = 18

LABEL_DEFAULT_SIZE = 56
LABEL_DEFAULT_COLOR = "#FFFFFF"
LABEL_DEFAULT_BOX_COLOR = "#000000"
LABEL_DEFAULT_BOX_OPACITY = 0.6
LABEL_DEFAULT_BOX_PADDING = 16

ARROW_DEFAULT_SIZE = 160
ARROW_DEFAULT_COLOR = "#FF3B3B"
ARROW_DEFAULT_OUTLINE_COLOR = "#FFFFFF"
ARROW_DEFAULT_OUTLINE_WIDTH = 6

_HEX_COLOR_RE = re.compile(r"^#[0-9A-Fa-f]{6}$")


def _fmt_num(value: float, decimals: int = 3) -> str:
    rounded = round(float(value), decimals) + 0.0
    s = f"{rounded:.{decimals}f}".rstrip("0").rstrip(".")
    return "0" if s in ("", "-0") else s


def _validate_hex(value: object, field: str) -> str:
    if not isinstance(value, str) or not _HEX_COLOR_RE.match(value):
        raise AppError("VALIDATION", f"Warna '{field}' harus format #RRGGBB.")
    return value


def _hook_max_width(hook_size: int) -> int:
    if hook_size <= HOOK_BASE_SIZE:
        return HOOK_MAX_CHARS_PER_LINE
    return max(1, round(HOOK_MAX_CHARS_PER_LINE * HOOK_BASE_SIZE / hook_size))


def _word_glue(language: str | None) -> str:
    base = (language or "").strip().lower().replace("_", "-").split("-")[0]
    return "" if base in NO_SPACE_LANGUAGES else " "


def _region_style_and_prefix(name: str, cfg: dict, ass_family: str, ass_bold: int) -> tuple[str, str]:
    pos = cfg["position"]
    anchor = pos["anchor"]
    offset_y = int(pos["offset_y"])
    if anchor == "top":
        align, margin_v, prefix = 8, offset_y, ""
    elif anchor == "bottom":
        align, margin_v, prefix = 2, offset_y, ""
    elif anchor == "middle":
        align, margin_v, prefix = 5, 0, f"{{\\pos({PLAY_RES_X // 2},{PLAY_RES_Y // 2 + offset_y})}}"
    else:
        raise AppError("VALIDATION", f"Anchor posisi '{anchor}' tidak dikenal.")

    box = cfg["box"]
    if box["enabled"]:
        # ASS BorderStyle=3 replaces outline stroke with an opaque box; box.radius is ignored here (rectangular only).
        border_style = 3
        outline_ass = ass_color_alpha(_validate_hex(box["color"], f"{name}.box.color"), box["opacity"])
        outline_width = int(box["padding"])
    else:
        border_style = 1
        outline_ass = ass_color(_validate_hex(cfg["outline_color"], f"{name}.outline_color"))
        outline_width = int(cfg["outline_width"])

    style_line = format_ass_style(
        name,
        ass_family,
        int(cfg["size"]),
        ass_color(_validate_hex(cfg["color"], f"{name}.color")),
        outline_ass,
        outline_width,
        align,
        margin_v,
        bold=ass_bold,
        border_style=border_style,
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
            seg_tags.append(f"\\1a{_ass_alpha(base_fill_opacity * st_end.opacity)}")
            if base_box_opacity > 0.0:
                box_a = _ass_alpha(base_box_opacity * st_end.opacity)
                seg_tags.append(f"\\3a{box_a}\\4a{box_a}")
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
) -> list[str]:
    dur_sec = t_end - t_start
    if dur_sec <= 1e-4:
        return []
    if anim_type == "typewriter":
        dur_ms = max(1, round(dur_sec * 1000))
        plain = text.replace("\\N", "\n")
        n = max(1, len(plain.replace("\n", "")))
        step_ms = dur_ms / n
        idx = 0
        parts: list[str] = []
        for ch in plain:
            if ch == "\n":
                parts.append("\\N")
            else:
                parts.append(f"{{\\1a&HFF&\\t({round(idx * step_ms)},{round(idx * step_ms) + 1},\\1a&H00&)}}{ch}")
                idx += 1
        return [
            f"Dialogue: {layer},{ass_timestamp(t_start)},{ass_timestamp(t_end)},{style_name},,0,0,0,,"
            f"{{\\an5\\pos({round(cx)},{round(cy)}){base_tags}}}{''.join(parts)}"
        ]

    if not _anim_has_move(kind, anim_type):
        init_tags, t_blocks = _keyframe_t_tags(
            kind, anim_type, dur_sec, base_box_opacity, base_fill_opacity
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
        a0_1 = _ass_alpha(base_fill_opacity * st0.opacity)
        a1_1 = _ass_alpha(base_fill_opacity * st1.opacity)
        if base_box_opacity > 0.0:
            a0_3 = _ass_alpha(base_box_opacity * st0.opacity)
            a1_3 = _ass_alpha(base_box_opacity * st1.opacity)
            alpha_tag = (
                f"\\1a{a0_1}\\3a{a0_3}\\4a{a0_3}\\t(0,{sub_ms},\\1a{a1_1}\\3a{a1_3}\\4a{a1_3})"
                if (a0_1 != a1_1 or a0_3 != a1_3)
                else f"\\1a{a0_1}\\3a{a0_3}\\4a{a0_3}"
            )
        else:
            alpha_tag = f"\\1a{a0_1}\\t(0,{sub_ms},\\1a{a1_1})" if a0_1 != a1_1 else f"\\1a{a0_1}"
        events.append(
            f"Dialogue: {layer},{ass_timestamp(sub_t0)},{ass_timestamp(sub_t1)},{style_name},,0,0,0,,"
            f"{{\\an5\\move({x0},{y0},{x1},{y1}){base_tags}{alpha_tag}}}{text}"
        )
    return events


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
) -> list[str]:
    shown = max(0.0, end - start)
    if shown <= 1e-4:
        return []
    in_chars = len(text.replace("\\N", ""))
    d_in, d_out = fit_in_out(shown, in_type, out_type, in_chars)
    t_in_end = start + d_in
    t_out_start = end - d_out
    events: list[str] = []

    if d_in > 1e-4 and d_out <= 1e-4 and not _anim_has_move("in", in_type) and in_type != "typewriter":
        init_tags, t_blocks = _keyframe_t_tags("in", in_type, d_in, base_box_opacity, base_fill_opacity)
        return [
            f"Dialogue: {layer},{ass_timestamp(start)},{ass_timestamp(end)},{style_name},,0,0,0,,"
            f"{{\\an5\\pos({round(cx)},{round(cy)}){base_tags}{init_tags}{t_blocks}}}{text}"
        ]

    if d_in > 1e-4:
        if not _anim_has_move("in", in_type) and in_type != "typewriter":
            init_tags, t_blocks = _keyframe_t_tags("in", in_type, d_in, base_box_opacity, base_fill_opacity)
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
                )
            )
            if t_out_start - t_in_end > 1e-4:
                events.append(
                    f"Dialogue: {layer},{ass_timestamp(t_in_end)},{ass_timestamp(t_out_start)},{style_name},,0,0,0,,"
                    f"{{\\an5\\pos({round(cx)},{round(cy)}){base_tags}}}{text}"
                )
    elif t_out_start - start > 1e-4:
        events.append(
            f"Dialogue: {layer},{ass_timestamp(start)},{ass_timestamp(t_out_start)},{style_name},,0,0,0,,"
            f"{{\\an5\\pos({round(cx)},{round(cy)}){base_tags}}}{text}"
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
            )
        )

    return events


def _label_events(ov: Overlay) -> list[str]:
    text = sanitize_ass_text(ov.text or "").strip()
    if not text:
        return []
    px, py = round(ov.x * PLAY_RES_X), round(ov.y * PLAY_RES_Y)
    tags = [f"\\an5\\pos({px},{py})\\frz{_fmt_num(ov.rotation)}"]
    extra_tags = [f"\\frz{_fmt_num(ov.rotation)}"]
    ov_style = ov.style or {}

    if ov_style.get("size") is not None:
        size = int(ov_style["size"])
        if size <= 0:
            raise AppError("VALIDATION", "Ukuran label overlay harus positif.")
        if size != LABEL_DEFAULT_SIZE:
            tags.append(f"\\fs{size}")
            extra_tags.append(f"\\fs{size}")
    if ov_style.get("color") is not None:
        color = _validate_hex(ov_style["color"], "overlay.style.color")
        if color.upper() != LABEL_DEFAULT_COLOR:
            tags.append(f"\\c{ass_color(color)}&")
            extra_tags.append(f"\\c{ass_color(color)}&")
    box = ov_style.get("box")
    if isinstance(box, dict):
        if box.get("enabled") is False:
            tags.append("\\3a&HFF&\\bord0")
            extra_tags.append("\\3a&HFF&\\bord0")
        else:
            if box.get("color") is not None:
                box_color = _validate_hex(box["color"], "overlay.style.box.color")
                if box_color.upper() != LABEL_DEFAULT_BOX_COLOR:
                    tags.append(f"\\3c{ass_color(box_color)}&")
                    extra_tags.append(f"\\3c{ass_color(box_color)}&")
            if box.get("opacity") is not None:
                opacity = float(box["opacity"])
                if not 0.0 <= opacity <= 1.0:
                    raise AppError("VALIDATION", "Opasitas kotak label harus antara 0 dan 1.")
                if opacity != LABEL_DEFAULT_BOX_OPACITY:
                    alpha = max(0, min(255, round((1.0 - opacity) * 255)))
                    tags.append(f"\\3a&H{alpha:02X}&")
                    extra_tags.append(f"\\3a&H{alpha:02X}&")
            if box.get("padding") is not None:
                padding = int(box["padding"])
                if padding < 0:
                    raise AppError("VALIDATION", "Padding kotak label tidak boleh negatif.")
                if padding != LABEL_DEFAULT_BOX_PADDING:
                    tags.append(f"\\bord{padding}")
                    extra_tags.append(f"\\bord{padding}")

    anim = ov_style.get("animation") or {}
    in_type = anim.get("in", "none")
    out_type = anim.get("out", "none")
    if in_type == "none" and out_type == "none":
        return [
            f"Dialogue: 2,{ass_timestamp(ov.start)},{ass_timestamp(ov.end)},Label,,0,0,0,,"
            f"{{{''.join(tags)}}}{text}"
        ]
    if isinstance(box, dict) and box.get("enabled") is False:
        lbl_box_opacity = 0.0
    elif isinstance(box, dict) and box.get("opacity") is not None:
        lbl_box_opacity = float(box["opacity"])
    else:
        lbl_box_opacity = LABEL_DEFAULT_BOX_OPACITY
    return _in_out_events(
        2,
        "Label",
        ov.start,
        ov.end,
        float(px),
        float(py),
        text,
        "".join(extra_tags),
        in_type,
        out_type,
        base_box_opacity=lbl_box_opacity,
    )


def _label_event(ov: Overlay) -> str | None:
    evs = _label_events(ov)
    return evs[0] if evs else None


def _arrow_event(ov: Overlay) -> str:
    px, py = round(ov.x * PLAY_RES_X), round(ov.y * PLAY_RES_Y)
    tags = [f"\\an5\\pos({px},{py})\\frz{_fmt_num(ov.rotation)}"]
    ov_style = ov.style or {}

    size = int(ov_style["size"]) if ov_style.get("size") is not None else ARROW_DEFAULT_SIZE
    if size <= 0:
        raise AppError("VALIDATION", "Ukuran panah overlay harus positif.")
    if ov_style.get("color") is not None:
        color = _validate_hex(ov_style["color"], "overlay.style.color")
        if color.upper() != ARROW_DEFAULT_COLOR:
            tags.append(f"\\c{ass_color(color)}&")
    if ov_style.get("outline_color") is not None:
        outline_color = _validate_hex(ov_style["outline_color"], "overlay.style.outline_color")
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
        f"Dialogue: 2,{ass_timestamp(ov.start)},{ass_timestamp(ov.end)},Arrow,,0,0,0,,"
        f"{{{''.join(tags)}}}{_arrow_polygon(size)}{{\\p0}}"
    )


def _shape_events(ov: Overlay) -> list[str]:
    sh = ShapeStyle.model_validate(ov.style or {})
    hollow = sh.fill is None
    if hollow and sh.outline_width <= 0:
        return []
    contours = shape_contours(sh.shape, sh.w, sh.h, hollow=hollow, outline_width=sh.outline_width)
    drawing = ass_drawing(contours)
    px, py = round(ov.x * PLAY_RES_X), round(ov.y * PLAY_RES_Y)

    tags: list[str] = [f"\\frz{_fmt_num(ov.rotation)}"]
    fill_color = sh.outline_color if hollow else sh.fill
    assert fill_color is not None
    tags.append(f"\\1c{ass_color(fill_color)}&")
    if hollow or sh.outline_width == 0:
        tags.append("\\bord0\\3a&HFF&")
    else:
        tags.append(f"\\3c{ass_color(sh.outline_color)}&\\bord{sh.outline_width}")

    alpha_hex = _ass_alpha(sh.opacity)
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


def build_ass_v2(
    lines: list[SubtitleLine],
    hook: str,
    hook_duration: float,
    style: dict,
    overlays: list[Overlay],
    clip_duration: float,
    *,
    language: str | None = None,
) -> str:
    """Build complete v2 ASS script from effective style, subtitle lines, hook, and label/arrow/shape overlays.

    ``language`` only applies to subtitle lines that carry no ``language`` of their own.
    """
    ass_family, ass_bold = ass_font_spec(style["font_family"])
    hook_cfg, sub_cfg = style["hook"], style["subtitle"]

    hook_style_line, hook_prefix = _region_style_and_prefix("Hook", hook_cfg, ass_family, ass_bold)
    sub_style_line, sub_prefix = _region_style_and_prefix("Sub", sub_cfg, ass_family, ass_bold)

    styles = [hook_style_line, sub_style_line]
    events: list[str] = []

    parsed_overlays = [
        raw_ov if isinstance(raw_ov, Overlay) else Overlay.model_validate(raw_ov)
        for raw_ov in overlays
    ]
    shape_ovs = [(idx, ov) for idx, ov in enumerate(parsed_overlays) if ov.type == "shape"]
    shape_ovs.sort(key=lambda pair: (pair[1].start, pair[0]))
    has_shape = False
    for _, ov in shape_ovs:
        s_evs = _shape_events(ov)
        if s_evs:
            has_shape = True
            events.extend(s_evs)

    hook_text = sanitize_ass_text(hook).strip()
    if hook_cfg.get("enabled", True) and hook_text:
        hook_end = clip_duration if hook_cfg.get("duration") == "full" else hook_duration
        wrapped_hook = wrap_text(hook_text, _hook_max_width(int(hook_cfg["size"])), sep="\\N")
        hook_anim = hook_cfg.get("animation") or {}
        h_in = hook_anim.get("in", "none")
        h_out = hook_anim.get("out", "none")
        if h_in == "none" and h_out == "none":
            events.append(
                f"Dialogue: 1,{ass_timestamp(0)},{ass_timestamp(hook_end)},Hook,,0,0,0,,{hook_prefix}{wrapped_hook}"
            )
        else:
            n_lines = wrapped_hook.count("\\N") + 1
            lh = _line_height(style["font_family"], int(hook_cfg["size"]))
            h_pos = hook_cfg["position"]
            h_anchor = h_pos["anchor"]
            h_offset = int(h_pos["offset_y"])
            if h_anchor == "top":
                h_cy = float(h_offset) + (n_lines * lh) / 2.0
            elif h_anchor == "bottom":
                h_cy = float(PLAY_RES_Y - h_offset) - (n_lines * lh) / 2.0
            else:
                h_cy = float(PLAY_RES_Y // 2 + h_offset)
            hook_box = hook_cfg.get("box") or {}
            hook_box_opacity = float(hook_box["opacity"]) if hook_box.get("enabled") else 1.0
            events.extend(
                _in_out_events(
                    1,
                    "Hook",
                    0.0,
                    hook_end,
                    PLAY_RES_X / 2.0,
                    h_cy,
                    wrapped_hook,
                    "",
                    h_in,
                    h_out,
                    base_box_opacity=hook_box_opacity,
                )
            )

    if sub_cfg.get("enabled", True):
        hl = sub_cfg["highlight_color"] if sub_cfg["mode"] == "highlight_word" else None
        hl_ass = ass_color(hl) if hl else None
        clip_anim = sub_cfg.get("animation") or {"mode": "none", "type": "pop"}
        for line in lines:
            line_language = line.language or language
            eff_anim = resolve_line_animation(line, clip_anim)
            if eff_anim.get("mode", "none") == "none":
                events.extend(
                    subtitle_dialogue_lines(
                        [line],
                        sub_size=int(sub_cfg["size"]),
                        highlight_color=hl,
                        prefix=sub_prefix,
                        word_glue=_word_glue(line_language),
                    )
                )
            else:
                events.extend(
                    animated_caption_events(
                        line,
                        eff_anim,
                        sub_cfg,
                        style["font_family"],
                        ass_family,
                        ass_bold,
                        hl_ass,
                        sub_prefix,
                        line_language,
                    )
                )

    has_label = False
    has_arrow = False
    for ov in parsed_overlays:
        if ov.type in ("emoji", "sticker", "shape"):
            continue
        if ov.type == "label":
            evs = _label_events(ov)
            if evs:
                has_label = True
                events.extend(evs)
        elif ov.type == "arrow":
            has_arrow = True
            events.append(_arrow_event(ov))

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
                ass_color_alpha(LABEL_DEFAULT_BOX_COLOR, LABEL_DEFAULT_BOX_OPACITY),
                LABEL_DEFAULT_BOX_PADDING,
                5,
                0,
                bold=ass_bold,
                border_style=3,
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

    out = [
        *ass_header(PLAY_RES_X, PLAY_RES_Y),
        *styles,
        *ass_events_header(),
        *events,
    ]
    return "\n".join(out) + "\n"
