"""Blurred silhouette copies for ASS glow and soft shadows (V19c)."""
from __future__ import annotations

import math
import re
from dataclasses import dataclass

from app.domain.text_glow import glow_spread
from app.pipeline.ass_shadow import ass_alpha
from app.pipeline.caption_layout import shadow_offset
from app.pipeline.subtitles import ass_color, fmt_num, validate_hex

_DROP_ALPHA_RE = re.compile(r"\\(?:3a|4a)(?:&H[0-9A-Fa-f]+&?)?")
_DROP_COLOR_RE = re.compile(r"\\[1-4]?c(?:&H[0-9A-Fa-f]+&?)?")
_FILL_ALPHA_RE = re.compile(r"\\(?:1a|alpha)&H([0-9A-Fa-f]{1,2})&?")
_BLUR_RE = re.compile(r"\\blur(-?[0-9]+(?:\.[0-9]+)?)")
_BORD_RE = re.compile(r"\\bord(-?[0-9]+(?:\.[0-9]+)?)")
_RESET_RE = re.compile(r"\\r([^\\]*)")
_TAG_BLOCK_RE = re.compile(r"\{([^}]*)\}")
_MIN_NONZERO_YSHAD = 0.05
_STYLE_FIELD_COUNT = 23


@dataclass(frozen=True)
class CopyLook:
    """Visual parameters for one glow or soft-shadow silhouette copy."""

    style: str
    color: str
    opacity: float
    blur: int
    dx: float
    dy: float
    spread: int


def copy_looks(region: str, cfg: dict) -> list[CopyLook]:
    """Return active copy looks for ``region`` ordered bottom to top (shade then glow)."""
    looks: list[CopyLook] = []
    shadow = cfg.get("shadow") or {}
    softness = int(shadow.get("softness", 0))
    if shadow.get("enabled") and softness > 0:
        offset = float(shadow_offset(int(shadow["distance"])))
        looks.append(
            CopyLook(
                style=f"{region}Shade",
                color=validate_hex(shadow["color"], f"{region}.shadow.color"),
                opacity=float(shadow["opacity"]),
                blur=softness,
                dx=offset,
                dy=offset if offset > 0.0 else _MIN_NONZERO_YSHAD,
                spread=0,
            )
        )
    glow = cfg.get("glow") or {}
    if glow.get("enabled"):
        size = int(glow["size"])
        looks.append(
            CopyLook(
                style=f"{region}Glow",
                color=validate_hex(glow["color"], f"{region}.glow.color"),
                opacity=float(glow["strength"]),
                blur=size,
                dx=0.0,
                # libass drops a shadow with zero offset on both axes; 0.05 px keeps it centered and visible.
                dy=_MIN_NONZERO_YSHAD,
                spread=glow_spread(size),
            )
        )
    return looks


def copy_style_line(style_line: str, look: CopyLook) -> str:
    """Clone an ASS style line with near-transparent &HFE colors, expanded outline, and zero hard shadow."""
    fields = style_line.removeprefix("Style: ").split(",")
    if len(fields) != _STYLE_FIELD_COUNT:
        raise ValueError(f"Baris style ASS tidak memiliki {_STYLE_FIELD_COUNT} kolom: {style_line!r}")
    bgr = ass_color(look.color)[4:]
    # &HFE& is intentional: libass clips the center of the shadow and leaves a seam at &HFF&.
    alpha_fe_color = f"&HFE{bgr}"
    fields[0] = look.style
    fields[3] = alpha_fe_color
    fields[4] = alpha_fe_color
    fields[5] = alpha_fe_color
    fields[6] = alpha_fe_color
    fields[16] = str(int(fields[16]) + look.spread)
    fields[17] = "0"
    return f"Style: {','.join(fields)}"


def _copy_prefix(look: CopyLook) -> str:
    # &HFE& is intentional: libass clips the center of the shadow and leaves a seam at &HFF&.
    return (
        f"\\1a&HFE&\\3a&HFE&\\4a{ass_alpha(look.opacity)}"
        f"\\blur{fmt_num(look.blur, 1)}\\xshad{fmt_num(look.dx)}\\yshad{fmt_num(look.dy)}"
    )


def _transform_single_tag(tag: str, look: CopyLook, prefix: str) -> str:
    if _DROP_COLOR_RE.fullmatch(tag) or _DROP_ALPHA_RE.fullmatch(tag):
        return ""
    fill_match = _FILL_ALPHA_RE.fullmatch(tag)
    if fill_match:
        orig_opacity = 1.0 - int(fill_match.group(1), 16) / 255.0
        return f"\\4a{ass_alpha(orig_opacity * look.opacity)}"
    blur_match = _BLUR_RE.fullmatch(tag)
    if blur_match:
        combined = math.hypot(float(blur_match.group(1)), float(look.blur))
        return f"\\blur{fmt_num(combined, 1)}"
    bord_match = _BORD_RE.fullmatch(tag)
    if bord_match:
        return f"\\bord{fmt_num(float(bord_match.group(1)) + look.spread)}"
    reset_match = _RESET_RE.fullmatch(tag)
    if reset_match:
        return f"{tag}{prefix}"
    return tag


def _find_matching_paren(text: str, open_idx: int) -> int:
    depth = 0
    for idx in range(open_idx, len(text)):
        if text[idx] == "(":
            depth += 1
        elif text[idx] == ")":
            depth -= 1
            if depth == 0:
                return idx
    return len(text) - 1


def _transform_tags(content: str, look: CopyLook, prefix: str) -> str:
    out: list[str] = []
    pos = 0
    length = len(content)
    while pos < length:
        if content[pos] != "\\":
            next_bs = content.find("\\", pos)
            if next_bs == -1:
                out.append(content[pos:])
                break
            out.append(content[pos:next_bs])
            pos = next_bs
            continue
        if content.startswith("\\t(", pos):
            end_paren = _find_matching_paren(content, pos + 2)
            inner = content[pos + 3 : end_paren]
            tag_start = inner.find("\\")
            if tag_start == -1:
                out.append(content[pos : end_paren + 1])
            else:
                timing = inner[:tag_start]
                transformed = _transform_tags(inner[tag_start:], look, prefix)
                if transformed:
                    out.append(f"\\t({timing}{transformed})")
            pos = end_paren + 1
            continue
        next_bs = content.find("\\", pos + 1)
        tag = content[pos:] if next_bs == -1 else content[pos:next_bs]
        out.append(_transform_single_tag(tag, look, prefix))
        pos = length if next_bs == -1 else next_bs
    return "".join(out)


def copy_event(event: str, look: CopyLook, layer: int) -> str:
    """Clone one ``Dialogue:`` event onto ``layer`` so only its blurred shadow silhouette renders."""
    fields = event.split(",", 9)
    fields[0] = f"Dialogue: {layer}"
    fields[3] = look.style
    prefix = _copy_prefix(look)

    def replace_block(match: re.Match[str]) -> str:
        transformed = _transform_tags(match.group(1), look, prefix)
        return f"{{{transformed}}}" if transformed else ""

    fields[9] = f"{{{prefix}}}{_TAG_BLOCK_RE.sub(replace_block, fields[9])}"
    return ",".join(fields)
