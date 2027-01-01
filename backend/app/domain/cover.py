"""The cover (thumbnail) of a clip: what may be stored, which moment it shows and where its picture is cut."""
import json
import math
from collections.abc import Mapping
from dataclasses import dataclass, replace
from typing import TYPE_CHECKING, Annotated, Literal, Protocol

from pydantic import (
    AfterValidator,
    BaseModel,
    BeforeValidator,
    ConfigDict,
    Discriminator,
    Field,
    SerializerFunctionWrapHandler,
    Tag,
    TypeAdapter,
    model_serializer,
    model_validator,
)
from pydantic_core import PydanticCustomError

from app.core.config import REPO_DIR
from app.core.errors import AppError
from app.domain.canvas import Canvas
from app.domain.fonts import load_fonts
from app.domain.framing import PixelRect, clamp_pos, crop_window
from app.domain.source_label import ClipSourceFlags, SourceFields, clean_name, clip_label_text, source_info
from app.domain.style import Color
from app.domain.timeline import Piece, output_to_source, round_ms, source_to_output

if TYPE_CHECKING:
    from app.domain.bumper import CardBumper

_TABLE = json.loads((REPO_DIR / "shared" / "cover.json").read_text(encoding="utf-8"))
_DEFAULTS = _TABLE["defaults"]
COVER_FONTS: tuple[str, ...] = tuple(_TABLE["fonts"])
COVER_LIMITS: dict = _TABLE["limits"]
_BUMPER_TABLE = json.loads((REPO_DIR / "shared" / "bumper.json").read_text(encoding="utf-8"))
_BUMPER_LIMITS: dict = _BUMPER_TABLE["limits"]
_INTRO_PRESETS: dict[str, int] = {
    row["id"]: int(row["pictures"]) for row in _BUMPER_TABLE["presets"] if "intro" in row["positions"]
}
_CARD_FONTS: tuple[str, ...] = tuple(font.family for font in load_fonts())

END_GUARD_S = 0.1  # the last frame of a piece may end before the time its cut is stored at
FACE_CENTRE_Y = 0.42  # faces sit a little above the middle of a good cover
CONTAIN_BG_BRIGHTNESS = 0.45  # shared by OpenCV contain_with_blur and FFmpeg cover free_crop
_POSITION_DECIMALS = 4
_EPS = 0.0005
_CROP_LAYOUTS = frozenset({"face_crop", "gameplay_full"})

CoverState = Literal["none", "ok", "needs_frame"]
CoverLayoutId = Literal["bawah", "atas", "bawah_kecil_atas"]


def _known_font(value: str) -> str:
    if value not in COVER_FONTS:
        raise PydanticCustomError(
            "cover_font", "Huruf '{font}' tidak tersedia. Pilihan: {choices}.",
            {"font": value, "choices": ", ".join(COVER_FONTS)},
        )
    return value


def tidy_text(value: object) -> object:
    return clean_name(value) if isinstance(value, str) else value


def _known_card_choice(value: str, choices: tuple[str, ...], what: str) -> str:
    if value not in choices:
        raise PydanticCustomError(
            "cover_card_choice", "{what} '{value}' tidak tersedia.", {"what": what, "value": value}
        )
    return value


# ``strict`` keeps ``true`` from being read as 1.
Share = Annotated[float, Field(ge=0, le=1, strict=True, allow_inf_nan=False)]
Seconds = Annotated[float, Field(ge=0, strict=True, allow_inf_nan=False)]
Zoom = Annotated[
    float, Field(ge=COVER_LIMITS["zoom"][0], le=COVER_LIMITS["zoom"][1], strict=True, allow_inf_nan=False)
]
RowId = Annotated[str, Field(min_length=1)]
CoverFont = Annotated[str, AfterValidator(_known_font), Field(json_schema_extra={"enum": list(COVER_FONTS)})]
IntroPresetId = Annotated[
    str,
    AfterValidator(lambda value: _known_card_choice(value, tuple(_INTRO_PRESETS), "Preset")),
    Field(json_schema_extra={"enum": list(_INTRO_PRESETS)}),
]
CardCoverFont = Annotated[
    str,
    AfterValidator(lambda value: _known_card_choice(value, _CARD_FONTS, "Huruf")),
    Field(json_schema_extra={"enum": list(_CARD_FONTS)}),
]


class _CoverModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class CoverFace(_CoverModel):
    """The main face, in shares of the source picture."""

    x0: Share
    y0: Share
    x1: Share
    y1: Share

    @model_validator(mode="after")
    def _has_a_size(self) -> "CoverFace":
        if self.x1 <= self.x0 or self.y1 <= self.y0:
            raise PydanticCustomError("cover_face", "Kotak wajah harus punya lebar dan tinggi.")
        return self


class CropRect(_CoverModel):
    """A free crop box, in shares of the source picture."""

    x0: Share
    y0: Share
    x1: Share
    y1: Share

    @model_validator(mode="after")
    def _has_a_size(self) -> "CropRect":
        if self.x1 <= self.x0 or self.y1 <= self.y0:
            raise PydanticCustomError("cover_crop", "Area potong harus punya lebar dan tinggi.")
        return self


class _Framing(_CoverModel):
    """``x`` and ``focus_y`` are shares of the spare room: 0 = left/top edge, 1 = right/bottom edge, like CSS
    ``object-position``. ``None`` = automatic, worked out for whatever canvas the clip has at that time."""

    x: Share | None = None
    focus_y: Share | None = None
    zoom: Zoom = 1.0
    crop: CropRect | None = None

    @model_serializer(mode="wrap")
    def _serialize(self, handler: SerializerFunctionWrapHandler):
        # Return annotation omitted so Pydantic preserves field properties in OpenAPI output schemas.
        # Left out while unset so existing cover and bumper dumps stay unchanged when crop is unused.
        data: dict[str, object] = handler(self)
        if data.get("crop") is None:
            data.pop("crop", None)
        return data


class FrameBase(_Framing):
    kind: Literal["frame"]
    project_id: RowId
    source_t: Seconds
    face: CoverFace | None = None


class AssetBase(_Framing):
    kind: Literal["asset"]
    asset_id: RowId


CoverBase = Annotated[FrameBase | AssetBase, Field(discriminator="kind")]


class ClassicCoverSpec(_CoverModel):
    """Everything the user chose for a classic cover; candidates and AI suggestions live in the clip's folder."""

    base: CoverBase
    text: Annotated[str, BeforeValidator(tidy_text), Field(max_length=COVER_LIMITS["text"])] = _DEFAULTS["text"]
    small_text: Annotated[str, BeforeValidator(tidy_text), Field(max_length=COVER_LIMITS["small_text"])] = (
        _DEFAULTS["small_text"]
    )
    layout: CoverLayoutId = _DEFAULTS["layout"]
    font_family: CoverFont = _DEFAULTS["font_family"]
    uppercase: bool = _DEFAULTS["uppercase"]
    accent_color: Color | None = _DEFAULTS["accent_color"]
    accent_word: Annotated[int, Field(ge=0, strict=True)] | None = _DEFAULTS["accent_word"]
    dim: Annotated[int, Field(ge=COVER_LIMITS["dim"][0], le=COVER_LIMITS["dim"][1], strict=True)] = _DEFAULTS["dim"]
    show_source_label: bool = _DEFAULTS["show_source_label"]
    show_logo: bool = _DEFAULTS["show_logo"]
    first_frame: bool = _DEFAULTS["first_frame"]


class CardCoverSpec(_CoverModel):
    """A cover drawn from one of the intro card presets in ``shared/bumper.json``."""

    kind: Literal["kartu"]
    preset: IntroPresetId
    pictures: list[CoverBase]
    text: Annotated[str, BeforeValidator(tidy_text), Field(max_length=_BUMPER_LIMITS["text"])] = ""
    small_text: Annotated[str, BeforeValidator(tidy_text), Field(max_length=_BUMPER_LIMITS["small_text"])] = ""
    font_family: CardCoverFont | None = None
    color: Color | None = None
    accent_color: Color | None = None
    accent_word: Annotated[int, Field(ge=0, strict=True)] | None = None
    show_logo: bool = _DEFAULTS["show_logo"]
    first_frame: bool = _DEFAULTS["first_frame"]

    @model_validator(mode="after")
    def _has_its_pictures(self) -> "CardCoverSpec":
        needed = _INTRO_PRESETS[self.preset]
        if len(self.pictures) != needed:
            raise PydanticCustomError("cover_card_pictures", "Preset ini butuh {n} gambar.", {"n": needed})
        return self


def _cover_kind(value: object) -> str | None:
    if isinstance(value, CardCoverSpec):
        return "kartu"
    if isinstance(value, ClassicCoverSpec):
        return "klasik"
    if isinstance(value, Mapping):
        kind = value.get("kind")
        if kind is None:
            return "klasik"
        return kind if isinstance(kind, str) else None
    return None


CoverSpec = Annotated[
    Annotated[ClassicCoverSpec, Tag("klasik")] | Annotated[CardCoverSpec, Tag("kartu")],
    Discriminator(_cover_kind),
]
_COVER_ADAPTER: TypeAdapter[CoverSpec] = TypeAdapter(CoverSpec)


def card_cover_to_bumper(spec: CardCoverSpec) -> "CardBumper":
    """Convert a card cover into a ``CardBumper`` with intro defaults so it reuses bumper rendering."""
    # Imported here to avoid a circular import because ``app.domain.bumper`` imports primitives from this module.
    from app.domain.bumper import DEFAULTS, CardBumper

    return CardBumper(
        kind="kartu",
        duration=float(DEFAULTS["duration"]["intro"]),
        transition=DEFAULTS["transition"],
        preset=spec.preset,
        pictures=[picture.model_copy(deep=True) for picture in spec.pictures],
        text=spec.text,
        small_text=spec.small_text,
        font_family=spec.font_family,
        color=spec.color,
        accent_color=spec.accent_color,
        accent_word=spec.accent_word,
        show_logo=spec.show_logo,
        sound=None,
    )


@dataclass(frozen=True)
class CoverMoment:
    """Where a cover's frame is taken; ``source_t`` already keeps clear of the end of its piece."""

    piece_index: int
    source_t: float
    output_t: float


class CoverClip(ClipSourceFlags, Protocol):
    cover: dict | None


def parse_cover(raw: object) -> ClassicCoverSpec | CardCoverSpec:
    """Validate ``raw`` into either a classic or card cover spec."""
    return _COVER_ADAPTER.validate_python(raw)


def normalize_cover(raw: object) -> dict | None:
    """``raw`` with every default filled in; ``None`` stays "no cover"."""
    return None if raw is None else parse_cover(raw).model_dump(mode="json")


def parse_pieces(pieces: list[dict]) -> list[Piece]:
    return [Piece.model_validate(piece) for piece in pieces]


def piece_holding(source_t: float, project_id: str, pieces: list[Piece]) -> int | None:
    """Index of the piece showing ``source_t``; on a cut between two pieces the one that starts there."""
    holding = [
        i for i, piece in enumerate(pieces)
        if piece.project_id == project_id and piece.start - _EPS <= source_t <= piece.end + _EPS
    ]
    inside = [i for i in holding if source_t < pieces[i].end - _EPS]
    return next(iter(inside or holding), None)


def cover_moment(base: FrameBase, pieces: list[dict]) -> CoverMoment | None:
    """The moment ``base`` points at, or ``None`` when it has been trimmed away."""
    parsed = parse_pieces(pieces)
    index = piece_holding(base.source_t, base.project_id, parsed)
    if index is None:
        return None
    piece = parsed[index]
    source_t = round_ms(max(piece.start, min(base.source_t, piece.end - END_GUARD_S)))
    return CoverMoment(index, source_t, source_to_output(parsed, index, source_t) or 0.0)


def cover_state(cover: CoverSpec | dict | None, pieces: list[dict]) -> CoverState:
    if cover is None:
        return "none"
    spec = cover if isinstance(cover, (ClassicCoverSpec, CardCoverSpec)) else parse_cover(cover)
    bases = spec.pictures if isinstance(spec, CardCoverSpec) else [spec.base]
    if any(isinstance(base, FrameBase) and cover_moment(base, pieces) is None for base in bases):
        return "needs_frame"
    return "ok"


def output_moment(at: float, pieces: list[dict]) -> tuple[str, float]:
    """``(project_id, source_t)`` shown at output second ``at``; past the end it is the end of the clip."""
    parsed = parse_pieces(pieces)
    if not parsed:
        raise AppError("VALIDATION", "Klip ini tidak punya bagian video.")
    index, source_t = output_to_source(parsed, at) or (len(parsed) - 1, parsed[-1].end)
    return parsed[index].project_id, source_t


def _share(offset: float, room: int) -> float:
    return round(min(1.0, max(0.0, offset / room)), _POSITION_DECIMALS)


def _crop_size(base: FrameBase | AssetBase, src_w: int, src_h: int, canvas: Canvas) -> PixelRect:
    return crop_window(src_w, src_h, canvas.width, canvas.height, 0.5, base.zoom, 0.5)


def cover_position(base: FrameBase | AssetBase, src_w: int, src_h: int, canvas: Canvas) -> tuple[float, float]:
    """``(x, focus_y)`` in use: the user's own, else the main face in the middle, else the centre."""
    size = _crop_size(base, src_w, src_h, canvas)
    room_x, room_y = src_w - size.w, src_h - size.h
    face = base.face if isinstance(base, FrameBase) else None
    x, focus_y = base.x, base.focus_y
    if x is None and face is not None and room_x > 0:
        x = _share((face.x0 + face.x1) / 2 * src_w - size.w / 2, room_x)
    if focus_y is None and face is not None and room_y > 0:
        focus_y = _share((face.y0 + face.y1) / 2 * src_h - FACE_CENTRE_Y * size.h, room_y)
    return (
        x if x is not None and room_x > 0 else 0.5,
        focus_y if focus_y is not None and room_y > 0 else 0.5,
    )


def _finite_number(value: object) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    number = float(value)
    return number if math.isfinite(number) else None


def crop_pixel_rect(crop: CropRect, src_w: int, src_h: int) -> PixelRect:
    """Normalized ``crop`` mapped to whole pixels inside ``(src_w, src_h)``."""
    x0 = clamp_pos(round(crop.x0 * src_w), src_w - 1)
    y0 = clamp_pos(round(crop.y0 * src_h), src_h - 1)
    x1 = max(x0 + 1, min(src_w, round(crop.x1 * src_w)))
    y1 = max(y0 + 1, min(src_h, round(crop.y1 * src_h)))
    return PixelRect(w=x1 - x0, h=y1 - y0, x=x0, y=y0)


def layout_crop_rect(segment: Mapping[str, object] | None, src_w: int, src_h: int, canvas: Canvas) -> CropRect | None:
    """Active crop layout window in normalized source coordinates, or ``None`` when uncropped."""
    if segment is None or src_w < 2 or src_h < 2 or segment.get("layout") not in _CROP_LAYOUTS:
        return None
    raw_params = segment.get("params")
    params = raw_params if isinstance(raw_params, Mapping) else {}
    raw_x = _finite_number(params.get("x"))
    raw_zoom = _finite_number(params.get("zoom"))
    raw_focus_y = _finite_number(params.get("focus_y"))
    x = 0.5 if raw_x is None else min(1.0, max(0.0, raw_x))
    zoom = 1.0 if raw_zoom is None or raw_zoom < 1.0 else raw_zoom
    focus_y = None if raw_focus_y is None else min(1.0, max(0.0, raw_focus_y))
    rect = crop_window(src_w, src_h, canvas.width, canvas.height, x, zoom, focus_y)
    return CropRect(
        x0=rect.x / src_w,
        y0=rect.y / src_h,
        x1=(rect.x + rect.w) / src_w,
        y1=(rect.y + rect.h) / src_h,
    )


def cover_crop(base: FrameBase | AssetBase, src_w: int, src_h: int, canvas: Canvas) -> PixelRect:
    """Part of the source picture that fills the cover."""
    size = _crop_size(base, src_w, src_h, canvas)
    x, focus_y = cover_position(base, src_w, src_h, canvas)
    room_x, room_y = src_w - size.w, src_h - size.h
    return replace(size, x=clamp_pos(round(x * room_x), room_x), y=clamp_pos(round(focus_y * room_y), room_y))


def cover_in_video(cover: Mapping[str, object] | None) -> bool:
    """Whether the cover flashes at the start of the rendered video."""
    return cover is not None and bool(cover.get("first_frame"))


def changes_cover_in_video(before: dict | None, after: dict | None) -> bool:
    shown = [cover if cover_in_video(cover) else None for cover in (before, after)]
    return shown[0] != shown[1]


def video_label_text(clip: CoverClip, project: SourceFields | None) -> str:
    """Source label seen anywhere in the rendered video: over the footage, or on the cover at its start."""
    on_footage = clip_label_text(clip, project)
    if on_footage or project is None or clip.cover is None:
        return on_footage
    on_cover = cover_in_video(clip.cover) and bool(clip.cover.get("show_source_label"))
    return source_info(project).label_text if on_cover else ""
