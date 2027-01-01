"""Request and response models for the split screen picker; the choice itself is saved with the clip's layouts."""
from typing import Literal

from pydantic import BaseModel, ConfigDict

from app.domain.cover import CoverFace


class SplitShotOut(BaseModel):
    """One camera picture in seconds of the clip; ``similar`` lists shots of the same camera, most alike first."""

    id: int
    start: float
    end: float
    similar: list[int]
    picture_url: str | None


class SplitShotsOut(BaseModel):
    """``shots`` is ``null`` until the clip, as it is trimmed now, has been searched."""

    state: Literal["idle", "running", "failed"]
    message: str | None
    shots: list[SplitShotOut] | None


class SplitPeopleIn(BaseModel):
    """``key`` names the source picture, the last part of a cover's ``source_url``."""

    model_config = ConfigDict(extra="forbid")

    key: str


class SplitPeopleOut(BaseModel):
    faces: list[CoverFace]
