"""Request and response bodies of a clip's intro and outro."""
from datetime import datetime

from pydantic import BaseModel, ConfigDict, model_validator

from app.api.schemas_cover import CoverPartOut
from app.domain.bumper import BumperSpec, CardBumper, Position
from app.domain.bumper_saved import SavedBumper


class BumperSuggestIn(BaseModel):
    """``current`` is the card being changed to another preset; what the user chose in it stays."""

    model_config = ConfigDict(extra="forbid")

    preset: str
    current: CardBumper | None = None
    in_clip_only: bool = False


class BumperFromSavedIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    preset_id: str


class BumperRandomIn(BaseModel):
    """``current`` is the card in use; what the user chose in it stays, only its preset changes."""

    model_config = ConfigDict(extra="forbid")

    current: CardBumper | None = None
    in_clip_only: bool = False


class BumperVideoPromptOut(CoverPartOut):
    text: str | None


class BumperVideoPromptsOut(BaseModel):
    intro: BumperVideoPromptOut
    outro: BumperVideoPromptOut


class BumperPictureOut(BaseModel):
    """Where a picture ended up, and in which directions it still has room to move."""

    x: float
    focus_y: float
    can_move_x: bool
    can_move_y: bool


class BumperPreviewOut(BaseModel):
    url: str
    duration: float
    text_covers_face: bool
    pictures: list[BumperPictureOut]


class BumperPresetCreate(BaseModel):
    """``bumper`` is what the clip has; what belongs to that clip is left out before it is stored."""

    model_config = ConfigDict(extra="forbid")

    name: str
    position: Position
    bumper: BumperSpec


class BumperPresetUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str | None = None
    bumper: BumperSpec | None = None

    @model_validator(mode="after")
    def _require_real_change(self) -> "BumperPresetUpdate":
        if not self.model_fields_set or any(getattr(self, field) is None for field in self.model_fields_set):
            raise ValueError("name atau bumper wajib diisi dan tidak boleh null")
        return self


class BumperPresetOut(BaseModel):
    """``bumper`` is null when it can no longer be read; ``problem`` then says so."""

    id: str
    name: str
    position: Position
    bumper: SavedBumper | None
    problem: str | None
    created_at: datetime
    updated_at: datetime


class BumperPresetsOut(BaseModel):
    presets: list[BumperPresetOut]
