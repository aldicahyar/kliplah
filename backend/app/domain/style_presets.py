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
from app.domain.fonts import selectable_families
from app.domain.style import deep_merge, default_style, effective_style

PRESETS_PATH = REPO_DIR / "shared" / "style_presets.json"
INCOMPLETE_STYLE_MESSAGE = "Gaya klip belum lengkap. Tunggu sampai klip tersimpan, lalu coba lagi."
UNREADABLE_PRESET_MESSAGE = "Isi preset ini tidak bisa dibaca."

# Keys a preset may set. Everything else (language mode, logo, background, color filter, on/off switches) is a
# choice of the user that a preset must not touch. ``None`` marks a plain value instead of a section.
PRESET_KEYS: dict[str, tuple[str, ...] | None] = {
    "font_family": None,
    "subtitle": (
        "mode", "size", "color", "outline_color", "outline_width", "highlight_color", "uppercase",
        "words_per_line", "highlight_scale", "highlight_box", "highlight_font", "box", "shadow", "glow",
        "position", "animation",
    ),
    "hook": (
        "font_family", "size", "color", "outline_color", "outline_width", "mark_color", "box", "shadow", "glow",
        "position", "animation",
    ),
}

# Only user presets made from a clip whose title panel is on may carry these (never x/y).
USER_PANEL_PRESET_KEYS: dict[str, tuple[str, ...]] = {
    "title_panel": ("enabled", "look", "font_family", "size", "background", "color", "accent"),
    "name_label": ("look", "font_family", "size", "background", "color", "accent"),
}

# Keys a built-in preset may set but does not have to. Without them the choice of the user stays, and a preset made
# from a clip never takes them along.
OPTIONAL_PRESET_KEYS: dict[str, tuple[str, ...]] = {"hook": ("duration",)}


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


def _check_keys(preset_id: str, style: dict, *, allow_panel: bool = False) -> None:
    for key, value in style.items():
        if key in USER_PANEL_PRESET_KEYS and allow_panel:
            if not isinstance(value, dict):
                raise _invalid(preset_id, f"'{key}' harus berupa objek.")
            for sub_key in value:
                if sub_key not in USER_PANEL_PRESET_KEYS[key]:
                    raise _invalid(preset_id, f"kunci '{key}.{sub_key}' tidak boleh diatur preset.")
            continue
        if key not in PRESET_KEYS:
            raise _invalid(preset_id, f"kunci '{key}' tidak boleh diatur preset.")
        allowed = PRESET_KEYS[key]
        if allowed is None:
            continue
        if not isinstance(value, dict):
            raise _invalid(preset_id, f"'{key}' harus berupa objek.")
        for sub_key in value:
            if sub_key not in allowed and sub_key not in OPTIONAL_PRESET_KEYS.get(key, ()):
                raise _invalid(preset_id, f"kunci '{key}.{sub_key}' tidak boleh diatur preset.")


def _has_all_preset_keys(style: dict) -> bool:
    for key, allowed in PRESET_KEYS.items():
        if key not in style:
            return False
        if allowed is None:
            continue
        section = style[key]
        if not isinstance(section, dict) or any(sub_key not in section for sub_key in allowed):
            return False
    return True


def _missing_font(stored: dict) -> str | None:
    families = set(selectable_families())
    candidates: list[object] = [stored.get("font_family")]
    for section, field in (
        ("subtitle", "highlight_font"),
        ("hook", "font_family"),
        ("title_panel", "font_family"),
        ("name_label", "font_family"),
    ):
        part = stored.get(section)
        if isinstance(part, dict):
            candidates.append(part.get(field))
    return next((font for font in candidates if isinstance(font, str) and font not in families), None)


def _pick_preset_keys(style: dict) -> dict:
    return {
        key: style[key] if allowed is None else {sub_key: style[key][sub_key] for sub_key in allowed}
        for key, allowed in PRESET_KEYS.items()
    }


def _pick_panel_keys(style: dict, keys: tuple[str, ...] = tuple(USER_PANEL_PRESET_KEYS)) -> dict:
    return {
        key: {sub_key: style[key][sub_key] for sub_key in USER_PANEL_PRESET_KEYS[key]}
        for key in keys
    }


def preset_style_from_clip(style: dict) -> dict:
    """Validate a full clip style and return only ``PRESET_KEYS``; reject incomplete originals."""
    if not isinstance(style, dict):
        raise AppError("VALIDATION", "Gaya tidak valid: harus berupa objek.")
    # Validate first so invalid keys/values fail with their specific message; check completeness on raw input
    # because effective_style fills missing fields with defaults.
    full = effective_style(style, {})
    if not _has_all_preset_keys(style):
        raise AppError("VALIDATION", INCOMPLETE_STYLE_MESSAGE)
    picked = _pick_preset_keys(full)
    if full["title_panel"]["enabled"]:
        picked.update(_pick_panel_keys(full))
    return picked


def read_preset_style(stored: object) -> tuple[dict | None, str | None]:
    """Read and normalize one stored user preset without mutating it or raising on corrupt data."""
    if not isinstance(stored, dict):
        return None, UNREADABLE_PRESET_MESSAGE
    missing = _missing_font(stored)
    if missing is not None:
        return None, f"Huruf '{missing}' tidak tersedia lagi."
    try:
        _check_keys("user", stored, allow_panel=True)
        full = apply_preset(default_style(), stored)
    except AppError:
        return None, UNREADABLE_PRESET_MESSAGE
    picked = _pick_preset_keys(full)
    present_panel = tuple(key for key in USER_PANEL_PRESET_KEYS if key in stored)
    if present_panel:
        picked.update(_pick_panel_keys(full, present_panel))
    return picked, None


def _resolve(preset: StylePreset) -> StylePreset:
    _check_keys(preset.id, preset.style)
    try:
        full = apply_preset(default_style(), preset.style)
    except AppError as exc:
        raise _invalid(preset.id, exc.message) from exc
    style = _pick_preset_keys(full)
    for section, optional in OPTIONAL_PRESET_KEYS.items():
        named = preset.style.get(section, {})
        style[section].update({key: full[section][key] for key in optional if key in named})
    return preset.model_copy(update={"style": style})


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
