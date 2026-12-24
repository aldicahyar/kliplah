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
SCALE_MAX = float(_load_emphasis()["scale_max"])
SUPPORTED_ACTIVE_TYPES: tuple[str, ...] = tuple(_load_emphasis()["supported_active_types"])


def emphasis_supported(sub_cfg: dict[str, Any]) -> bool:
    """True when the caption mode and animation leave the active word free to be placed on its own."""
    if sub_cfg.get("mode") != "highlight_word":
        return False
    animation = sub_cfg.get("animation") or {}
    mode = animation.get("mode", "none")
    return mode == "none" or (mode == "active" and animation.get("type") in SUPPORTED_ACTIVE_TYPES)


def emphasis_active(sub_cfg: dict[str, Any]) -> bool:
    """True when the style asks for a larger word or a highlight box in a supported mode."""
    wants_scale = float(sub_cfg.get("highlight_scale", SCALE_MIN)) > SCALE_MIN
    wants_box = bool((sub_cfg.get("highlight_box") or {}).get("enabled", False))
    return (wants_scale or wants_box) and emphasis_supported(sub_cfg)
