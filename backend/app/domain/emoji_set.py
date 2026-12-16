"""Bundled emoji catalog lookup and group definitions (V15c)."""
from __future__ import annotations

import json
from functools import lru_cache

from app.core.config import BACKEND_DIR

EMOJI_SET_PATH = BACKEND_DIR / "app" / "data" / "emoji_set.json"
EMOJI_DIR = BACKEND_DIR / "assets" / "emoji"
EMOJI_GROUPS: tuple[str, ...] = ("Reaksi", "Tangan", "Simbol", "Benda")


@lru_cache
def _load_emoji_maps_cached(set_path: str) -> tuple[dict[str, str], dict[str, str]]:
    raw = json.loads((EMOJI_SET_PATH if set_path == str(EMOJI_SET_PATH) else EMOJI_SET_PATH.__class__(set_path)).read_text(encoding="utf-8"))
    by_emoji: dict[str, str] = {}
    by_codepoints: dict[str, str] = {}
    for entry in raw:
        filename = entry["file"]
        norm_emoji = entry["emoji"].replace("\ufe0f", "")
        norm_cp = "-".join(part for part in entry["codepoints"].lower().split("-") if part != "fe0f")
        by_emoji[norm_emoji] = filename
        by_codepoints[norm_cp] = filename
    return by_emoji, by_codepoints


def load_emoji_maps() -> tuple[dict[str, str], dict[str, str]]:
    """Return ``(by_emoji, by_codepoints)`` maps for the bundled emoji set."""
    return _load_emoji_maps_cached(str(EMOJI_SET_PATH))


def emoji_file(emoji: str) -> str | None:
    """Resolve an emoji character (with or without U+FE0F) to its bundled PNG filename, or ``None``."""
    if not isinstance(emoji, str) or not emoji.strip():
        return None
    cleaned = emoji.strip().replace("\ufe0f", "")
    codepoints = "-".join(f"{ord(ch):x}" for ch in cleaned)
    by_emoji, by_codepoints = load_emoji_maps()
    return by_emoji.get(cleaned) or by_codepoints.get(codepoints)
