"""Built-in look presets for captions and hooks (``shared/style_presets.json``).

The file holds partial styles. Each preset is completed with the default value of every whitelisted key, so
switching presets never leaves anything behind from the previous one (for example its box).
"""
import json
from functools import lru_cache
from typing import Any

from pydantic import BaseModel, ValidationError

from app.core.config import REPO_DIR
from app.core.errors import AppError
from app.domain.style import deep_merge, default_style, effective_style

PRESETS_PATH = REPO_DIR / "shared" / "style_presets.json"

# Keys a preset may set. Everything else (language mode, logo, background, color filter, on/off switches) is a
# choice of the user that a preset must not touch. ``None`` marks a plain value instead of a section.
PRESET_KEYS: dict[str, tuple[str, ...] | None] = {
    "font_family": None,
    "subtitle": (
        "mode", "size", "color", "outline_color", "outline_width", "highlight_color", "uppercase",
        "words_per_line", "highlight_scale", "highlight_box", "highlight_font", "box", "shadow", "glow",
        "position", "animation",
    ),
    "hook": ("size", "color", "outline_color", "outline_width", "box", "shadow", "glow", "position", "animation"),
}


class StylePreset(BaseModel):
    id: str
    name: str
    description: str
    style: dict[str, Any]


def apply_preset(style: dict, preset_style: dict) -> dict:
    """Validated full ``style`` with the look of a preset on top."""
    return effective_style(deep_merge(style, preset_style), {})


def _invalid(preset_id: str, reason: str) -> AppError:
    return AppError("VALIDATION", f"Preset gaya '{preset_id}' tidak valid: {reason}")


def _check_keys(preset: StylePreset) -> None:
    for key, value in preset.style.items():
        if key not in PRESET_KEYS:
            raise _invalid(preset.id, f"kunci '{key}' tidak boleh diatur preset.")
        allowed = PRESET_KEYS[key]
        if allowed is None:
            continue
        if not isinstance(value, dict):
            raise _invalid(preset.id, f"'{key}' harus berupa objek.")
        for sub_key in value:
            if sub_key not in allowed:
                raise _invalid(preset.id, f"kunci '{key}.{sub_key}' tidak boleh diatur preset.")


def _pick_preset_keys(style: dict) -> dict:
    return {
        key: style[key] if allowed is None else {sub_key: style[key][sub_key] for sub_key in allowed}
        for key, allowed in PRESET_KEYS.items()
    }


def _resolve(preset: StylePreset) -> StylePreset:
    _check_keys(preset)
    try:
        full = apply_preset(default_style(), preset.style)
    except AppError as exc:
        raise _invalid(preset.id, exc.message) from exc
    return preset.model_copy(update={"style": _pick_preset_keys(full)})


@lru_cache
def _load() -> tuple[StylePreset, ...]:
    presets: list[StylePreset] = []
    seen: set[str] = set()
    for entry in json.loads(PRESETS_PATH.read_text(encoding="utf-8")):
        try:
            preset = StylePreset.model_validate(entry)
        except ValidationError as exc:
            raise _invalid(str(entry.get("id")), str(exc.errors()[0]["msg"])) from exc
        if preset.id in seen:
            raise _invalid(preset.id, "id dipakai lebih dari sekali.")
        seen.add(preset.id)
        presets.append(_resolve(preset))
    return tuple(presets)


def load_presets() -> list[StylePreset]:
    """Copies of all presets in gallery order; ``style`` holds every whitelisted key."""
    return [preset.model_copy(deep=True) for preset in _load()]
