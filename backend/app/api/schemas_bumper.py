"""Request and response bodies of a clip's intro and outro."""
from pydantic import BaseModel, ConfigDict

from app.domain.bumper import CardBumper


class BumperSuggestIn(BaseModel):
    """``current`` is the card being changed to another preset; what the user chose in it stays."""

    model_config = ConfigDict(extra="forbid")

    preset: str
    current: CardBumper | None = None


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
