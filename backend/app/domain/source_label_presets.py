"""Built-in looks of the source label (``shared/source_label_presets.json``).

The file holds only what differs from the default look; each preset is completed on load, so switching presets
never leaves anything behind from the previous one. Size, place, and timing are the user's and never in a preset.
"""
import json
from functools import lru_cache
from typing import Any

from pydantic import BaseModel, ValidationError

from app.core.config import REPO_DIR
from app.core.errors import AppError
from app.domain.style import SourceLabelStyle, deep_merge

SOURCE_LABEL_PRESETS_PATH = REPO_DIR / "shared" / "source_label_presets.json"
SOURCE_LABEL_LOOK_KEYS = ("font_family", "color", "opacity", "box", "shadow")


class SourceLabelPreset(BaseModel):
    id: str
    name: str
    description: str
    look: dict[str, Any]


def _invalid(preset_id: str, reason: str) -> AppError:
    return AppError("VALIDATION", f"Preset label sumber '{preset_id}' tidak valid: {reason}")


def complete_preset(preset: SourceLabelPreset) -> SourceLabelPreset:
    """``preset`` with every look key filled in; refuses keys that are the user's own choice."""
    for key in preset.look:
        if key not in SOURCE_LABEL_LOOK_KEYS:
            raise _invalid(preset.id, f"kunci '{key}' tidak boleh diatur preset.")
    try:
        full = SourceLabelStyle.model_validate(deep_merge(SourceLabelStyle().model_dump(), preset.look)).model_dump()
    except ValidationError as exc:
        raise _invalid(preset.id, str(exc.errors()[0]["msg"])) from exc
    return preset.model_copy(update={"look": {key: full[key] for key in SOURCE_LABEL_LOOK_KEYS}})


@lru_cache
def _load() -> tuple[SourceLabelPreset, ...]:
    entries = json.loads(SOURCE_LABEL_PRESETS_PATH.read_text(encoding="utf-8"))
    return tuple(complete_preset(SourceLabelPreset.model_validate(entry)) for entry in entries)


def load_source_label_presets() -> list[SourceLabelPreset]:
    """Copies of all presets in gallery order."""
    return [preset.model_copy(deep=True) for preset in _load()]
