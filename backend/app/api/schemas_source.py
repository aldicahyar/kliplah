"""API shapes of the source label (V21)."""
from typing import Any

from pydantic import BaseModel, ConfigDict

from app.domain.source_label import SourceOrigin, SourcePlatform


class SourceInfoOut(BaseModel):
    """Source name in use, where it came from, and the finished label and credit texts."""

    model_config = ConfigDict(from_attributes=True)

    platform: SourcePlatform | None
    name: str | None
    origin: SourceOrigin
    auto_platform: SourcePlatform | None
    auto_name: str | None
    suggestion: str | None
    overridden: bool
    label_text: str
    credit_text: str


class SourceNameOut(BaseModel):
    platform: SourcePlatform
    name: str
    label_text: str


class SourceNamesOut(BaseModel):
    names: list[SourceNameOut]


class SourceLabelPresetOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    name: str
    description: str
    look: dict[str, Any]


class SourceLabelPresetsOut(BaseModel):
    presets: list[SourceLabelPresetOut]
