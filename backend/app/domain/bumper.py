"""Intro and outro of a clip (V23): what may be stored, whether it can be made, and how long it takes.

The presets and limits live in ``shared/bumper.json``; ``shared/bumper_cases.json`` keeps ``teaser_start`` equal to
the editor's.
"""
import json
from dataclasses import dataclass
from typing import Annotated, Literal, Protocol

from pydantic import AfterValidator, BaseModel, BeforeValidator, ConfigDict, Field, model_validator
from pydantic_core import PydanticCustomError

from app.core.config import REPO_DIR
from app.domain.clip_audio import SoundId, Volume
from app.domain.cover import CoverBase, CoverClip, RowId, Seconds, Share, cover_in_video, parse_pieces, piece_holding, tidy_text
from app.domain.fonts import load_fonts
from app.domain.source_label import SourceFields, clip_label_text
from app.domain.style import Color
from app.domain.timeline import output_duration, round_ms, source_to_output

_TABLE = json.loads((REPO_DIR / "shared" / "bumper.json").read_text(encoding="utf-8"))
LIMITS: dict = _TABLE["limits"]
DEFAULTS: dict = _TABLE["defaults"]
FRAME_RATE = 30
SPOKEN_PRESETS = ("kutipan", "kotak_pesan")  # they put words in somebody's mouth, so the words must be real
_MIN_S: float = min(LIMITS["intro"][0], LIMITS["outro"][0])
_MAX_S: float = max(LIMITS["intro"][1], LIMITS["outro"][1])
_FONTS = tuple(font.family for font in load_fonts())
_EPS = 0.0005

Position = Literal["intro", "outro"]
BumperState = Literal["none", "ok", "needs_moment"]
Transition = Literal["fade", "potong"]


@dataclass(frozen=True)
class Preset:
    """``color`` is the card's own color (background, band, panel or, without those, the text)."""

    id: str
    label: str
    positions: tuple[Position, ...]
    pictures: int
    needs_person: bool
    font_family: str
    small_font: str
    uppercase: bool
    color: str
    accent_color: str
    default_text: str


_PRESETS = {row["id"]: Preset(**{**row, "positions": tuple(row["positions"])}) for row in _TABLE["presets"]}


def presets() -> dict[str, Preset]:
    return dict(_PRESETS)


def _tenths(value: float) -> float:
    rounded = round(value, 1)
    if abs(value - rounded) > _EPS:
        raise PydanticCustomError("bumper_step", "Durasi bumper harus kelipatan 0,1 detik.")
    return rounded


def _known(value: str, choices: tuple[str, ...], what: str) -> str:
    if value not in choices:
        raise PydanticCustomError("bumper_choice", "{what} '{value}' tidak tersedia.", {"what": what, "value": value})
    return value


Duration = Annotated[float, Field(ge=_MIN_S, le=_MAX_S, strict=True, allow_inf_nan=False), AfterValidator(_tenths)]
CardFont = Annotated[
    str, AfterValidator(lambda value: _known(value, _FONTS, "Huruf")), Field(json_schema_extra={"enum": list(_FONTS)})
]
PresetId = Annotated[
    str, AfterValidator(lambda value: _known(value, tuple(_PRESETS), "Preset")),
    Field(json_schema_extra={"enum": list(_PRESETS)}),
]


class _BumperModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class _Bumper(_BumperModel):
    duration: Duration
    transition: Transition = DEFAULTS["transition"]


class LabelledClip(CoverClip, Protocol):
    bumpers: dict | None


class BumperSound(_BumperModel):
    source: Literal["builtin", "asset"]
    sound_id: SoundId
    volume: Volume = 100


class CardBumper(_Bumper):
    """A picture card; ``None`` for a font or color means the preset's own."""

    kind: Literal["kartu"]
    preset: PresetId
    pictures: list[CoverBase]
    text: Annotated[str, BeforeValidator(tidy_text), Field(max_length=LIMITS["text"])] = ""
    small_text: Annotated[str, BeforeValidator(tidy_text), Field(max_length=LIMITS["small_text"])] = ""
    font_family: CardFont | None = None
    color: Color | None = None
    accent_color: Color | None = None
    accent_word: Annotated[int, Field(ge=0, strict=True)] | None = None
    show_logo: bool = False
    sound: BumperSound | None = None

    @model_validator(mode="after")
    def _has_its_pictures(self) -> "CardBumper":
        needed = _PRESETS[self.preset].pictures
        if len(self.pictures) != needed:
            raise PydanticCustomError("bumper_pictures", "Preset ini butuh {n} gambar.", {"n": needed})
        return self


class VideoBumper(_Bumper):
    """An imported video; it always fills the canvas, and ``x``/``focus_y`` choose the part that stays visible."""

    kind: Literal["video"]
    asset_id: RowId
    trim_start: Seconds = 0.0
    volume: Volume | None = None  # filled in from the position when stored
    x: Share = 0.5
    focus_y: Share = 0.5


class TeaserBumper(_Bumper):
    """A piece of the finished clip itself, from ``source_t`` in the source video."""

    kind: Literal["cuplikan"]
    project_id: RowId
    source_t: Seconds


BumperSpec = Annotated[CardBumper | VideoBumper | TeaserBumper, Field(discriminator="kind")]


def at_position(spec: CardBumper | VideoBumper | TeaserBumper, position: Position) -> BumperSpec:
    """``spec`` complete for ``position``; refused when it cannot be used there."""
    shortest, longest = LIMITS[position]
    if not shortest <= spec.duration <= longest:
        raise PydanticCustomError(
            "bumper_duration", "Durasi {position} harus {shortest} sampai {longest} detik.",
            {"position": position, "shortest": shortest, "longest": longest})
    if isinstance(spec, TeaserBumper) and position != "intro":
        raise PydanticCustomError("bumper_position", "Cuplikan hanya bisa menjadi intro.")
    if isinstance(spec, CardBumper) and position not in _PRESETS[spec.preset].positions:
        raise PydanticCustomError(
            "bumper_position", "Preset '{label}' tidak bisa menjadi {position}.",
            {"label": _PRESETS[spec.preset].label, "position": position})
    if isinstance(spec, VideoBumper) and spec.volume is None:
        return spec.model_copy(update={"volume": DEFAULTS["video_volume"][position]})
    return spec


class Bumpers(_BumperModel):
    intro: BumperSpec | None = None
    outro: BumperSpec | None = None

    @model_validator(mode="after")
    def _fit_their_positions(self) -> "Bumpers":
        self.intro = self.intro and at_position(self.intro, "intro")
        self.outro = self.outro and at_position(self.outro, "outro")
        return self


def checked_at(spec: CardBumper | VideoBumper | TeaserBumper, position: Position) -> BumperSpec:
    """Like ``at_position``, but a refusal is a ``ValidationError``, as for every other wrong value."""
    return getattr(Bumpers(**{position: spec}), position)


def read_bumpers(raw: dict | None) -> Bumpers:
    return Bumpers.model_validate(raw or {})


def normalize_bumpers(raw: object) -> dict | None:
    """``raw`` with every default filled in; without an intro and an outro there is nothing to store."""
    bumpers = Bumpers() if raw is None else Bumpers.model_validate(raw)
    if bumpers.intro is None and bumpers.outro is None:
        return None
    return bumpers.model_dump(mode="json")


def teaser_start(spec: TeaserBumper, pieces: list[dict]) -> float | None:
    """Output second where the teaser starts, moved back when it would run past the end of the clip.

    ``None`` when its moment is trimmed away or the clip is shorter than the teaser.
    """
    parsed = parse_pieces(pieces)
    index = piece_holding(spec.source_t, spec.project_id, parsed)
    room = output_duration(parsed) - spec.duration
    if index is None or room < -_EPS:
        return None
    return round_ms(max(0.0, min(source_to_output(parsed, index, spec.source_t) or 0.0, room)))


def bumper_state(spec: CardBumper | VideoBumper | TeaserBumper | None, pieces: list[dict]) -> BumperState:
    if spec is None:
        return "none"
    if isinstance(spec, TeaserBumper) and teaser_start(spec, pieces) is None:
        return "needs_moment"
    return "ok"


def bumper_frames(spec: CardBumper | VideoBumper | TeaserBumper) -> int:
    return round(spec.duration * FRAME_RATE)


def opens_with_cover(clip: LabelledClip) -> bool:
    """Whether the cover flashes over the clip itself; with an intro it flashes there."""
    return cover_in_video(clip.cover) and read_bumpers(clip.bumpers).intro is None


def total_duration(clip_duration: float, bumpers: Bumpers) -> float:
    return clip_duration + sum(spec.duration for spec in (bumpers.intro, bumpers.outro) if spec is not None)


def label_in_outro(timing: str, bumpers: Bumpers) -> bool:
    return timing == "outro" and isinstance(bumpers.outro, CardBumper)


def footage_label_text(clip: LabelledClip, project: SourceFields | None, timing: str) -> str:
    """Source label drawn over the clip itself; empty when it is off, unnamed, or on the outro card instead."""
    return "" if label_in_outro(timing, read_bumpers(clip.bumpers)) else clip_label_text(clip, project)
