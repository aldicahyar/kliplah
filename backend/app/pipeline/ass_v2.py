"""ASS v2 subtitle, hook, and label/arrow overlay builder (S4)."""
import re

from app.core.errors import AppError
from app.core.models import SubtitleLine
from app.domain.clip_doc import Overlay
from app.domain.fonts import ass_font_spec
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


def _label_event(ov: Overlay) -> str | None:
    text = sanitize_ass_text(ov.text or "").strip()
    if not text:
        return None
    px, py = round(ov.x * PLAY_RES_X), round(ov.y * PLAY_RES_Y)
    tags = [f"\\an5\\pos({px},{py})\\frz{_fmt_num(ov.rotation)}"]
    ov_style = ov.style or {}

    if ov_style.get("size") is not None:
        size = int(ov_style["size"])
        if size <= 0:
            raise AppError("VALIDATION", "Ukuran label overlay harus positif.")
        if size != LABEL_DEFAULT_SIZE:
            tags.append(f"\\fs{size}")
    if ov_style.get("color") is not None:
        color = _validate_hex(ov_style["color"], "overlay.style.color")
        if color.upper() != LABEL_DEFAULT_COLOR:
            tags.append(f"\\c{ass_color(color)}&")
    box = ov_style.get("box")
    if isinstance(box, dict):
        if box.get("enabled") is False:
            tags.append("\\3a&HFF&\\bord0")
        else:
            if box.get("color") is not None:
                box_color = _validate_hex(box["color"], "overlay.style.box.color")
                if box_color.upper() != LABEL_DEFAULT_BOX_COLOR:
                    tags.append(f"\\3c{ass_color(box_color)}&")
            if box.get("opacity") is not None:
                opacity = float(box["opacity"])
                if not 0.0 <= opacity <= 1.0:
                    raise AppError("VALIDATION", "Opasitas kotak label harus antara 0 dan 1.")
                if opacity != LABEL_DEFAULT_BOX_OPACITY:
                    alpha = max(0, min(255, round((1.0 - opacity) * 255)))
                    tags.append(f"\\3a&H{alpha:02X}&")
            if box.get("padding") is not None:
                padding = int(box["padding"])
                if padding < 0:
                    raise AppError("VALIDATION", "Padding kotak label tidak boleh negatif.")
                if padding != LABEL_DEFAULT_BOX_PADDING:
                    tags.append(f"\\bord{padding}")

    return (
        f"Dialogue: 2,{ass_timestamp(ov.start)},{ass_timestamp(ov.end)},Label,,0,0,0,,"
        f"{{{''.join(tags)}}}{text}"
    )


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
    """Build complete v2 ASS script from effective style, subtitle lines, hook, and label/arrow overlays."""
    ass_family, ass_bold = ass_font_spec(style["font_family"])
    hook_cfg, sub_cfg = style["hook"], style["subtitle"]

    hook_style_line, hook_prefix = _region_style_and_prefix("Hook", hook_cfg, ass_family, ass_bold)
    sub_style_line, sub_prefix = _region_style_and_prefix("Sub", sub_cfg, ass_family, ass_bold)

    styles = [hook_style_line, sub_style_line]
    events: list[str] = []

    hook_text = sanitize_ass_text(hook).strip()
    if hook_cfg.get("enabled", True) and hook_text:
        hook_end = clip_duration if hook_cfg.get("duration") == "full" else hook_duration
        wrapped_hook = wrap_text(hook_text, _hook_max_width(int(hook_cfg["size"])), sep="\\N")
        events.append(
            f"Dialogue: 1,{ass_timestamp(0)},{ass_timestamp(hook_end)},Hook,,0,0,0,,{hook_prefix}{wrapped_hook}"
        )

    if sub_cfg.get("enabled", True):
        hl = sub_cfg["highlight_color"] if sub_cfg["mode"] == "highlight_word" else None
        events.extend(
            subtitle_dialogue_lines(
                lines,
                sub_size=int(sub_cfg["size"]),
                highlight_color=hl,
                prefix=sub_prefix,
                word_glue=_word_glue(language),
            )
        )

    has_label = False
    has_arrow = False
    for raw_ov in overlays:
        ov = raw_ov if isinstance(raw_ov, Overlay) else Overlay.model_validate(raw_ov)
        if ov.type == "emoji":
            continue
        if ov.type == "label":
            ev = _label_event(ov)
            if ev is not None:
                has_label = True
                events.append(ev)
        elif ov.type == "arrow":
            has_arrow = True
            events.append(_arrow_event(ov))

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
