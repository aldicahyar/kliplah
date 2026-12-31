"""Request and response models for keyword suggestions (V25a)."""
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StrictInt

MAX_LINES = 2000
MAX_TEXT_CHARS = 2000  # far above a real line or title; keeps one request small
MAX_LANGUAGE_CHARS = 35  # longest language tag BCP 47 asks to support

_Text = Annotated[str, Field(max_length=MAX_TEXT_CHARS)]


class KeywordLineIn(BaseModel):
    """``language`` is the language of ``text``, which decides how it is split into words."""

    model_config = ConfigDict(extra="forbid")

    id: StrictInt
    text: _Text
    language: Annotated[str, Field(max_length=MAX_LANGUAGE_CHARS)] | None


class KeywordTextsIn(BaseModel):
    """The texts as they are in the editor now, saved or not."""

    model_config = ConfigDict(extra="forbid")

    lines: list[KeywordLineIn] = Field(max_length=MAX_LINES)
    hook_text: _Text


class KeywordLineOut(BaseModel):
    """``text`` is the text the word positions in ``marks`` belong to."""

    id: int
    text: str
    marks: list[int]


class KeywordSuggestionOut(BaseModel):
    lines: list[KeywordLineOut]
    hook_marks: list[int]


class KeywordAiResultOut(KeywordSuggestionOut):
    """``lines`` holds every line the AI checked, also those it chose nothing from."""

    hook_text: str
    checked: int
    total: int


class KeywordAiOut(BaseModel):
    """``checked`` and ``total`` count the lines of the search that runs or failed; ``result`` is the last usable one."""

    state: Literal["idle", "running", "failed"]
    checked: int
    total: int
    message: str | None
    result: KeywordAiResultOut | None
