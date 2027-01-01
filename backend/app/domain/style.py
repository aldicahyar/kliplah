"""Three-layer style model: template -> project style (full) -> clip override (diff).

The effective style of a clip is ``deep_merge(project.style, clip.style_override)``
validated against ``Style``. The JSON schema and default values are exported to
``shared/style_schema.json`` and ``shared/style_default.json`` (see
``scripts/export_style_schema.py``) and checked by a parity test.
"""
import copy
import json
from typing import Annotated, Any, Literal

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, ValidationError, model_validator
from pydantic_core import PydanticCustomError

from app.core.config import REPO_DIR
from app.core.errors import AppError
from app.domain.emphasis import KEYWORD_SCALE_MAX, SCALE_MIN
from app.domain.fonts import selectable_families
from app.domain.text_animation import ACTIVE_TYPES, IN_TYPES, OUT_TYPES, WORD_TYPES
from app.domain.text_glow import SIZE_MAX, SIZE_MIN, SOFTNESS_MAX

Color = Annotated[str, Field(pattern=r"^#[0-9A-Fa-f]{6}$")]
Opacity = Annotated[float, Field(ge=0.0, le=1.0)]
_SELECTABLE_FAMILIES: tuple[str, ...] = tuple(selectable_families())
_PANEL_LOOKS: tuple[dict[str, Any], ...] = tuple(
    json.loads((REPO_DIR / "shared" / "title_panel.json").read_text(encoding="utf-8"))["looks"]
)
_PANEL_LOOK_IDS: tuple[str, ...] = tuple(look["id"] for look in _PANEL_LOOKS)
_DEFAULT_LOOK: dict[str, Any] = _PANEL_LOOKS[0]
_DEFAULT_PANEL: dict[str, Any] = _DEFAULT_LOOK["panel"]
_DEFAULT_LABEL: dict[str, Any] = _DEFAULT_LOOK["name_label"]


def _validate_look_id(value: str) -> str:
    if value not in _PANEL_LOOK_IDS:
        raise PydanticCustomError(
            "title_panel_look",
            "Gaya panel '{look}' tidak tersedia. Pilihan: {choices}.",
            {"look": value, "choices": ", ".join(_PANEL_LOOK_IDS)},
        )
    return value


LookId = Annotated[
    str,
    AfterValidator(_validate_look_id),
    Field(json_schema_extra={"enum": list(_PANEL_LOOK_IDS)}),
]


def _validate_font_family(value: str) -> str:
    if value not in _SELECTABLE_FAMILIES:
        # PydanticCustomError keeps the message as written; ValueError would add an English "Value error, " prefix.
        raise PydanticCustomError(
            "font_family",
            "Huruf '{font}' tidak tersedia. Pilihan: {choices}.",
            {"font": value, "choices": ", ".join(_SELECTABLE_FAMILIES)},
        )
    return value


FontFamily = Annotated[
    str,
    AfterValidator(_validate_font_family),
    Field(json_schema_extra={"enum": list(_SELECTABLE_FAMILIES)}),
]


class _StyleModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class BoxStyle(_StyleModel):
    """Background box styling; ``radius`` is clamped to ``min(w, h) / 2`` when drawing."""

    enabled: bool = False
    color: Color = "#000000"
    opacity: Opacity = 0.6
    padding: Annotated[int, Field(ge=0)] = 16
    radius: Annotated[int, Field(ge=0, le=200)] = 12
    width: Literal["text", "full"] = "text"
    filled: bool = True
    outline_width: Annotated[int, Field(ge=1, le=20)] = 4


def _validate_box_colors(value: list[str]) -> list[str]:
    if len(value) == 1:
        raise PydanticCustomError("box_colors", "Warna kotak berganti perlu paling sedikit 2 warna.")
    return value


BoxColors = Annotated[list[Color], Field(max_length=6), AfterValidator(_validate_box_colors)]


class HighlightBox(_StyleModel):
    """Box behind the word being spoken; ignored in caption modes that do not support emphasis."""

    enabled: bool = False
    color: Color = "#FFD21F"
    opacity: Opacity = 1.0
    radius: Annotated[int, Field(ge=0, le=200)] = 12
    padding: Annotated[int, Field(ge=0)] = 10
    # Keyword mode only: the n-th keyword of the clip takes the n-th colour; empty = ``color``.
    colors: BoxColors = Field(default_factory=list)


class ShadowStyle(_StyleModel):
    """Text shadow; ``distance`` is the 45 degree offset, ``softness`` blurs it via a separate copy."""

    enabled: bool = False
    color: Color = "#000000"
    opacity: Opacity = 0.6
    distance: Annotated[int, Field(ge=0, le=20)] = 6
    softness: Annotated[int, Field(ge=0, le=SOFTNESS_MAX)] = 0


class GlowStyle(_StyleModel):
    """Single-layer glow behind glyphs and outline; drawn by a blurred copy event."""

    enabled: bool = False
    color: Color = "#00B7FF"
    strength: Opacity = 1.0
    size: Annotated[int, Field(ge=SIZE_MIN, le=SIZE_MAX)] = 12


class Position(_StyleModel):
    anchor: Literal["top", "middle", "bottom"]
    # Pixels on a 1920 px high canvas, from the anchor edge; ``style_for_canvas`` converts them once per render.
    offset_y: int


class CaptionAnimation(_StyleModel):
    mode: Literal["none", "word", "active"] = "none"
    type: str = "pop"

    @model_validator(mode="after")
    def _check_type_for_mode(self) -> "CaptionAnimation":
        if self.mode == "word":
            allowed = WORD_TYPES
        elif self.mode == "active":
            allowed = ACTIVE_TYPES
        else:
            allowed = (*WORD_TYPES, *ACTIVE_TYPES)
        if self.type not in allowed:
            raise ValueError(f"Jenis animasi '{self.type}' tidak valid untuk mode '{self.mode}'.")
        return self


class InOutAnimation(_StyleModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    in_: Literal[IN_TYPES] = Field("none", alias="in")
    out: Literal[OUT_TYPES] = "none"


class SubtitleStyle(_StyleModel):
    enabled: bool = True
    mode: Literal["line", "highlight_word", "keyword"] = "line"
    size: Annotated[int, Field(gt=0)] = 104
    color: Color = "#FFFFFF"
    outline_color: Color = "#000000"
    outline_width: Annotated[int, Field(ge=0)] = 8
    highlight_color: Color = "#FFE14D"
    highlight_scale: Annotated[float, Field(ge=SCALE_MIN, le=KEYWORD_SCALE_MAX)] = SCALE_MIN
    highlight_box: HighlightBox = Field(default_factory=HighlightBox)
    highlight_font: FontFamily | None = None
    uppercase: bool = False
    words_per_line: Annotated[int, Field(ge=1, le=4)] = 4
    box: BoxStyle = Field(default_factory=BoxStyle)
    shadow: ShadowStyle = Field(default_factory=ShadowStyle)
    glow: GlowStyle = Field(default_factory=GlowStyle)
    speaker_emoji: bool = False
    position: Position = Field(default_factory=lambda: Position(anchor="bottom", offset_y=420))
    language_mode: Literal["target", "bilingual", "original"] = "target"
    animation: CaptionAnimation = Field(default_factory=CaptionAnimation)


class HookStyle(_StyleModel):
    enabled: bool = True
    duration: Annotated[float, Field(gt=0)] | Literal["full"] = 3.0
    font_family: FontFamily | None = None
    size: Annotated[int, Field(gt=0)] = 96
    color: Color = "#FFFFFF"
    outline_color: Color = "#000000"
    outline_width: Annotated[int, Field(ge=0)] = 7
    mark_color: Color | None = None  # colour of marked title words; None = one colour
    position: Position = Field(default_factory=lambda: Position(anchor="top", offset_y=260))
    box: BoxStyle = Field(default_factory=BoxStyle)
    shadow: ShadowStyle = Field(default_factory=ShadowStyle)
    glow: GlowStyle = Field(default_factory=GlowStyle)
    animation: InOutAnimation = Field(default_factory=InOutAnimation)


class LogoStyle(_StyleModel):
    enabled: bool
    asset_id: str
    anchor: Literal["top-left", "top-right", "bottom-left", "bottom-right", "top-center"]
    size: Annotated[int, Field(gt=0)]
    opacity: Opacity


class SourceLabelBox(BoxStyle):
    opacity: Opacity = 0.55
    padding: Annotated[int, Field(ge=0)] = 18
    enabled: bool = True


class SourceLabelShadow(ShadowStyle):
    """``softness`` is ignored: the label is a single line without the copy layer that blurs a shadow."""

    distance: Annotated[int, Field(ge=0, le=20)] = 2


class SourceLabelStyle(_StyleModel):
    """Look, place, timing, and animation of the source label (V21/V21b). Whether it shows is a clip column, so no template can turn it on."""

    font_family: FontFamily = "Montserrat ExtraBold"
    size: Annotated[int, Field(ge=16, le=200)] = 40
    color: Color = "#FFFFFF"
    opacity: Opacity = 1.0
    box: SourceLabelBox = Field(default_factory=SourceLabelBox)
    shadow: SourceLabelShadow = Field(default_factory=SourceLabelShadow)
    # Top left corner as a fraction of the canvas; None = the automatic place inside the safe area.
    x: Annotated[float, Field(ge=0, le=1)] | None = None
    y: Annotated[float, Field(ge=0, le=1)] | None = None
    timing: Literal["full", "start", "end", "custom", "outro"] = "full"
    # "outro" (V23): on the outro card, or at the end of the clip while there is no such card.
    # Only for "custom"; a built-in window follows from the clip's length.
    start: Annotated[float, Field(ge=0, allow_inf_nan=False)] | None = None
    end: Annotated[float, Field(ge=0, allow_inf_nan=False)] | None = None
    animation: InOutAnimation = Field(default_factory=InOutAnimation)

    @model_validator(mode="after")
    def _check_custom_window(self) -> "SourceLabelStyle":
        if self.timing == "custom" and (self.start is None or self.end is None):
            raise PydanticCustomError(
                "source_label_window_missing",
                "Waktu mulai dan selesai wajib diisi untuk pilihan 'custom'.",
            )
        if self.start is not None and self.end is not None and self.end <= self.start:
            raise PydanticCustomError(
                "source_label_window_order",
                "Waktu selesai harus lebih besar dari waktu mulai.",
            )
        if self.timing != "custom":
            self.start = self.end = None
        return self


class Background(_StyleModel):
    type: Literal["blur", "solid"] = "blur"
    color: Color = "#000000"


FilterInt = Annotated[int, Field(ge=-100, le=100)]


class ColorFilterStyle(_StyleModel):
    brightness: FilterInt = 0
    contrast: FilterInt = 0
    saturation: FilterInt = 0
    temperature: FilterInt = 0


class TitlePanelStyle(_StyleModel):
    """Fixed header panel above the picture (V25c); off by default so older clips stay unchanged."""

    enabled: bool = False
    look: LookId = _DEFAULT_LOOK["id"]
    font_family: FontFamily = _DEFAULT_PANEL["font_family"]
    size: Annotated[int, Field(ge=16, le=400)] = _DEFAULT_PANEL["size"]
    background: Color = _DEFAULT_PANEL["background"]
    color: Color = _DEFAULT_PANEL["color"]
    accent: Color = _DEFAULT_PANEL["accent"]


class NameLabelStyle(_StyleModel):
    """Look and shared relative position of person name labels (V25c)."""

    look: LookId = _DEFAULT_LOOK["id"]
    font_family: FontFamily = "Rubik Bold"
    size: Annotated[int, Field(ge=16, le=200)] = 76
    background: Color | None = _DEFAULT_LABEL["background"]
    color: Color = _DEFAULT_LABEL["color"]
    accent: Color = _DEFAULT_LABEL["accent"]
    x: Annotated[float, Field(ge=0.0, le=1.0)] | None = None
    y: Annotated[float, Field(ge=0.0, le=1.0)] | None = None


class Style(_StyleModel):
    font_family: FontFamily = "Montserrat ExtraBold"
    subtitle: SubtitleStyle = Field(default_factory=SubtitleStyle)
    hook: HookStyle = Field(default_factory=HookStyle)
    logo: LogoStyle | None = None
    source_label: SourceLabelStyle = Field(default_factory=SourceLabelStyle)
    background: Background = Field(default_factory=Background)
    color_filter: ColorFilterStyle = Field(default_factory=ColorFilterStyle)
    title_panel: TitlePanelStyle = Field(default_factory=TitlePanelStyle)
    name_label: NameLabelStyle = Field(default_factory=NameLabelStyle)


def default_style() -> dict:
    """Full default style as a plain dict (fresh copy on every call)."""
    return Style().model_dump(by_alias=True)


def without_idle_panel_keys(
    style: dict, *, keep_title_panel: bool = False, keep_name_label: bool = False
) -> dict:
    """Copy of ``style`` without V25c keys that do not currently affect the video."""
    result = copy.deepcopy(style)
    panel = result.get("title_panel")
    if not keep_title_panel and isinstance(panel, dict) and not panel.get("enabled"):
        result.pop("title_panel", None)
    if not keep_name_label:
        result.pop("name_label", None)
    hook = result.get("hook")
    if isinstance(hook, dict) and hook.get("font_family") is None:
        hook.pop("font_family", None)
    return result


def without_unset_keyword_keys(style: dict) -> dict:
    """A full ``style`` without the V25a keys that are still empty, as it was shaped before they existed.

    For cache keys only, and only for complete styles: in an override an empty value replaces the base one.
    """
    result = copy.deepcopy(style)
    box = (result.get("subtitle") or {}).get("highlight_box")
    if isinstance(box, dict) and not box.get("colors"):
        box.pop("colors", None)
    hook = result.get("hook")
    if isinstance(hook, dict) and hook.get("mark_color") is None:
        hook.pop("mark_color", None)
    return result


def deep_merge(base: dict, override: dict) -> dict:
    """Recursively merge ``override`` into a copy of ``base``.

    Dicts merge key by key; any non-dict value (including lists and ``None``) replaces.
    Neither input is mutated.
    """
    result = copy.deepcopy(base)
    for key, value in override.items():
        if isinstance(value, dict) and isinstance(result.get(key), dict):
            result[key] = deep_merge(result[key], value)
        else:
            result[key] = copy.deepcopy(value)
    return result


def style_diff(base: dict, target: dict) -> dict:
    """Leaves of ``target`` that differ from ``base``; ``deep_merge(base, diff) == target``.

    Keys present in ``base`` but missing from ``target`` cannot be expressed as an
    override and are ignored (styles are always complete).
    """
    diff: dict[str, Any] = {}
    for key, value in target.items():
        if key not in base:
            diff[key] = copy.deepcopy(value)
            continue
        base_value = base[key]
        if isinstance(value, dict) and isinstance(base_value, dict):
            sub = style_diff(base_value, value)
            if sub:
                diff[key] = sub
        elif value != base_value or type(value) is not type(base_value):
            diff[key] = copy.deepcopy(value)
    return diff


def _validate(style: dict) -> dict:
    try:
        return Style.model_validate(style).model_dump(by_alias=True)
    except ValidationError as exc:
        first = exc.errors()[0]
        loc = ".".join(str(p) for p in first["loc"]) or "gaya"
        raise AppError("VALIDATION", f"Gaya tidak valid pada '{loc}': {first['msg']}") from exc


def effective_style(project_style: dict, override: dict) -> dict:
    """Project style deep-merged with a clip override, validated and normalised."""
    return _validate(deep_merge(project_style, override or {}))


def validate_style_patch(patch: dict) -> dict:
    """Accept a partial style patch if it is valid on top of the defaults; return it unchanged."""
    if not isinstance(patch, dict):
        raise AppError("VALIDATION", "Gaya tidak valid: patch harus berupa objek.")
    _validate(deep_merge(default_style(), patch))
    return patch
