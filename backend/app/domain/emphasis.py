"""Which caption modes support active-word emphasis: a larger word and a highlight box (V19b)."""
import json
from functools import lru_cache
from typing import Any

from app.core.config import REPO_DIR

EMPHASIS_PATH = REPO_DIR / "shared" / "emphasis.json"


@lru_cache
def _load_emphasis() -> dict[str, Any]:
    return json.loads(EMPHASIS_PATH.read_text(encoding="utf-8"))


SCALE_MIN = float(_load_emphasis()["scale_min"])
SCALE_MAX = float(_load_emphasis()["scale_max"])  # the spoken word
KEYWORD_SCALE_MAX = float(_load_emphasis()["keyword_scale_max"])  # a marked word, also the stored limit
SUPPORTED_ACTIVE_TYPES: tuple[str, ...] = tuple(_load_emphasis()["supported_active_types"])


def active_scale(sub_cfg: dict[str, Any]) -> float:
    """Size factor of the spoken word; a larger value left over from keyword mode is kept but not drawn."""
    return min(float(sub_cfg.get("highlight_scale", SCALE_MIN)), SCALE_MAX)


def emphasis_supported(sub_cfg: dict[str, Any]) -> bool:
    """True when the caption mode and animation leave the active word free to be placed on its own."""
    if sub_cfg.get("mode") != "highlight_word":
        return False
    animation = sub_cfg.get("animation") or {}
    mode = animation.get("mode", "none")
    return mode == "none" or (mode == "active" and animation.get("type") in SUPPORTED_ACTIVE_TYPES)


def highlight_family(sub_cfg: dict[str, Any], font_family: str) -> str | None:
    """Return the active-word font family, or ``None`` when unset or equal to the main font."""
    raw = sub_cfg.get("highlight_font")
    if not isinstance(raw, str) or not raw or raw == font_family:
        return None
    return raw


def emphasis_active(sub_cfg: dict[str, Any], font_family: str) -> bool:
    """True when the style asks for a larger word, a highlight box, or a second font in a supported mode."""
    wants_scale = float(sub_cfg.get("highlight_scale", SCALE_MIN)) > SCALE_MIN
    wants_box = bool((sub_cfg.get("highlight_box") or {}).get("enabled", False))
    wants_font = highlight_family(sub_cfg, font_family) is not None
    return (wants_scale or wants_box or wants_font) and emphasis_supported(sub_cfg)
