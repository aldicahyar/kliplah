"""Request and response models for a clip's cover; what the user chose is ``CoverSpec`` in ``app/domain/cover.py``."""
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict

from app.domain.cover import FrameBase, Seconds


class CoverPartOut(BaseModel):
    """State of one kind of suggestions. ``updated_at`` changes with every successful run, also without anything new."""

    state: Literal["idle", "running", "failed"]
    message: str | None
    updated_at: datetime | None


class CoverCandidateOut(BaseModel):
    """``object_x`` and ``object_y`` place the whole-frame picture in the clip's shape, like CSS ``object-position``."""

    id: str
    base: FrameBase
    url: str
    object_x: float
    object_y: float


class CoverFramesOut(CoverPartOut):
    items: list[CoverCandidateOut]


class CoverTextsOut(CoverPartOut):
    main: list[str]
    small: list[str]
    note: str | None


class CoverImagePromptOut(CoverPartOut):
    text: str | None


class CoverMaterialsOut(BaseModel):
    frames: CoverFramesOut
    texts: CoverTextsOut
    image_prompt: CoverImagePromptOut


class CoverMomentIn(BaseModel):
    """``at`` is a time in the clip, as on the editor's timeline."""

    model_config = ConfigDict(extra="forbid")

    at: Seconds


class CoverPicturePlaceOut(BaseModel):
    """Where a card cover picture ended up, and in which directions it still has room to move."""

    x: float
    focus_y: float
    can_move_x: bool
    can_move_y: bool


class CoverPreviewOut(BaseModel):
    url: str
    text_covers_face: bool
    x: float
    focus_y: float
    can_move_x: bool
    can_move_y: bool
    pictures: list[CoverPicturePlaceOut] = []
