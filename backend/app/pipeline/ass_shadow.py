"""Hard text shadow for ASS styles and its alpha during animations (V19b)."""
from __future__ import annotations

from app.pipeline.caption_layout import shadow_offset
from app.pipeline.subtitles import ass_color_alpha, validate_hex

HIDDEN_ALPHA = "&HFF&"
SHOWN_ALPHA = "&H00&"


def ass_alpha(opacity: float) -> str:
    a = max(0, min(255, round((1.0 - float(opacity)) * 255)))
    return f"&H{a:02X}&"


def shadow_opacity(cfg: dict) -> float | None:
    """Return the hard-shadow opacity of a config, or ``None`` when disabled or drawn as a soft copy."""
    shadow = cfg.get("shadow") or {}
    if not shadow.get("enabled") or int(shadow.get("softness", 0)) > 0:
        return None
    return float(shadow["opacity"])


def shadow_style_columns(name: str, cfg: dict) -> tuple[str, int]:
    """Return the ``BackColour`` and ``Shadow`` style columns."""
    opacity = shadow_opacity(cfg)
    if opacity is None:
        return "&H00000000", 0
    shadow = cfg["shadow"]
    color = validate_hex(shadow["color"], f"{name}.shadow.color")
    return ass_color_alpha(color, opacity), shadow_offset(int(shadow["distance"]))


def edge_alpha_tags(state_opacity: float, outline_opacity: float, base_shadow_opacity: float | None) -> str:
    """Fade the outline and the shadow with the glyphs.

    Without a shadow (``None``) ``\\4a`` repeats the outline alpha, exactly as before shadows existed.
    """
    outline = ass_alpha(outline_opacity * state_opacity) if outline_opacity > 0.0 else None
    if base_shadow_opacity is None:
        return f"\\3a{outline}\\4a{outline}" if outline else ""
    shadow_tag = f"\\4a{ass_alpha(base_shadow_opacity * state_opacity)}"
    return f"\\3a{outline}{shadow_tag}" if outline else shadow_tag


def text_alpha_tag(alpha: str, state_opacity: float, base_shadow_opacity: float | None) -> str:
    """Set every alpha of a run with ``\\alpha``, then give the shadow its own opacity back."""
    if base_shadow_opacity is None:
        return f"\\alpha{alpha}"
    return f"\\alpha{alpha}\\4a{ass_alpha(base_shadow_opacity * state_opacity)}"


def typewriter_body(
    text: str, dur_ms: int, base_shadow_opacity: float | None, base_fill_opacity: float = 1.0
) -> str:
    """Reveal ``text`` letter by letter; ``\\N`` line breaks take no time."""
    lines = text.split("\\N")
    step_ms = dur_ms / max(1, sum(len(line) for line in lines))
    hidden = f"\\1a{HIDDEN_ALPHA}"
    shown_alpha = SHOWN_ALPHA if base_fill_opacity >= 1.0 else ass_alpha(base_fill_opacity)
    shown = f"\\1a{shown_alpha}"
    if base_shadow_opacity is not None:
        hidden += f"\\4a{HIDDEN_ALPHA}"
        shown += f"\\4a{ass_alpha(base_shadow_opacity)}"
    index = 0
    out: list[str] = []
    for line in lines:
        parts: list[str] = []
        for ch in line:
            at = round(index * step_ms)
            parts.append(f"{{{hidden}\\t({at},{at + 1},{shown})}}{ch}")
            index += 1
        out.append("".join(parts))
    return "\\N".join(out)
