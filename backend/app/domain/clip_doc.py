"""v2 clip document shapes (spec 4.9, 4.10) and the adapter to the M1 renderer.

``to_clip_plan`` turns a v2 ``Clip`` row plus its project style into the M1 ``ClipPlan`` and
a presets dict shaped like ``shared/caption_presets.json``, so ``render_clip``/``build_ass``
can render it unchanged. Until S4 only single-piece clips, the ``face_crop``/``fit_blur``
layouts and the bundled font are supported; style fields the M1 renderer cannot express
are ignored with one warning.
"""
import math
from typing import Annotated, Any, Literal

from pydantic import (
    AfterValidator,
    BaseModel,
    BeforeValidator,
    ConfigDict,
    Field,
    SerializerFunctionWrapHandler,
    StrictInt,
    StrictStr,
    model_serializer,
    model_validator,
)

from app.core.errors import AppError
from app.core.models import Candidate, ClipPlan, Materials, PlatformCaption, SubtitleLine, Word
from app.db.tables import Clip
from app.domain.canvas import MAX_CANVAS_WIDTH
from app.domain.caption_language import CaptionLanguages, shown_language, text_language
from app.domain.emoji_set import emoji_file
from app.domain.fonts import load_fonts
from app.domain.layouts import LayoutSegment, check_non_empty_str, to_reframe_segments
from app.domain.timeline import Piece, output_duration, remap_output_items, round_ms, strict_num
from app.domain.shapes import HOLLOW_KINDS, SHAPE_KINDS
from app.domain.sticker_keyframes import (
    DEFAULT_EASE as KF_DEFAULT_EASE,
    KF_TABLE,
    KEYFRAME_EASES,
    MAX_KEYFRAMES,
    MIN_GAP_S as KF_MIN_GAP_S,
)
from app.domain.style import CaptionAnimation, InOutAnimation, effective_style
from app.domain.subtitle_words import tokenize_text, words_match_text
from app.domain.text_animation import IN_TYPES, OUT_TYPES
from app.domain.text_marks import TextMark, checked_marks, keyword_phrases
from app.domain.video_effects import CANVAS as FX_CANVAS, TABLE as FX_TABLE, ZOOM_MOTIONS

CANVAS = {"width": FX_CANVAS[0], "height": FX_CANVAS[1]}
FONT_FILES = {f.family: f.file for f in load_fonts() if not f.fallback}
HOOK_MAX_CHARS_PER_LINE = 18
ZOOM_EPS_S = 1e-6


class WordV2(BaseModel):
    w: str
    start: float
    end: float
    prob: float | None = None
    approx: bool = False


_ColorHex = Annotated[str, Field(pattern=r"^#[0-9A-Fa-f]{6}$")]


class SubtitleLineV2(BaseModel):
    id: int
    start: float
    end: float
    text: str
    edited: bool = False
    source: Literal["whisper", "youtube_manual", "youtube_auto", "translated"] = "whisper"
    text_original: str | None = None
    speaker_emoji: str | None = None
    words: list[WordV2] = []
    animation: CaptionAnimation | None = None
    # Shared by the parts a style preset cut out of one line; see app/domain/subtitle_groups.py.
    split_group: int | None = None
    marks: Annotated[list[TextMark], AfterValidator(checked_marks)] = []  # V25a: keywords of ``text``
    color: _ColorHex | None = None  # V25a: own text colour of this line

    @model_serializer(mode="wrap")
    def _serialize(self, handler: SerializerFunctionWrapHandler) -> dict[str, Any]:
        """Leave the empty V25a fields out, so lines stored before them do not look changed."""
        data = handler(self)
        for key in ("marks", "color"):
            if not data.get(key):
                data.pop(key, None)
        return data


MAX_STICKERS = 20
MAX_SHAPES = 30
MAX_ZOOM_EFFECTS = int(FX_TABLE["zoom"]["max_per_clip"])
MIN_ZOOM_SEC = float(FX_TABLE["zoom"]["min_len"])
NEW_IN_TYPES: tuple[str, ...] = tuple(t for t in IN_TYPES if t != "typewriter")


_FxNum = Annotated[float, BeforeValidator(strict_num)]
_FxId = Annotated[StrictStr, AfterValidator(check_non_empty_str)]


class ZoomEffect(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    id: _FxId
    type: Literal["zoom"]
    start: Annotated[_FxNum, Field(ge=0.0), AfterValidator(round_ms)]
    end: Annotated[_FxNum, Field(gt=0.0), AfterValidator(round_ms)]
    scale: Annotated[
        _FxNum,
        Field(ge=float(FX_TABLE["zoom"]["scale_min"]), le=float(FX_TABLE["zoom"]["scale_max"])),
    ]
    x: Annotated[_FxNum, Field(ge=0.0, le=1.0)]
    y: Annotated[_FxNum, Field(ge=0.0, le=1.0)]
    end_x: Annotated[_FxNum, Field(ge=0.0, le=1.0)] | None = None
    end_y: Annotated[_FxNum, Field(ge=0.0, le=1.0)] | None = None
    motion: Literal[ZOOM_MOTIONS]

    @model_validator(mode="after")
    def _check_times(self) -> "ZoomEffect":
        if self.end <= self.start:
            raise ValueError("Waktu akhir zoom harus lebih besar dari awal.")
        if (self.end_x is None) != (self.end_y is None):
            raise ValueError("Pusat akhir zoom harus berisi x dan y.")
        return self

    @model_serializer(mode="wrap")
    def _serialize(self, handler: SerializerFunctionWrapHandler) -> dict[str, Any]:
        data = handler(self)
        if self.end_x is None:
            data.pop("end_x", None)
        if self.end_y is None:
            data.pop("end_y", None)
        return data


def validate_effects(raw: list, duration: float) -> list[dict]:
    """Validate, clamp to ``[0, duration]``, sort by ``start``, and enforce non-overlap & 30-block cap."""
    if not isinstance(raw, list):
        raise AppError("VALIDATION", "Data 'effects' harus berupa daftar.", status=422)
    dur = round_ms(max(0.0, float(duration)))
    if len(raw) > MAX_ZOOM_EFFECTS:
        raise AppError("VALIDATION", f"Batas {MAX_ZOOM_EFFECTS} zoom per klip.", status=422)

    items: list[dict] = []
    for entry in raw:
        dumped = ZoomEffect.model_validate(entry).model_dump()
        s = round_ms(max(0.0, dumped["start"]))
        e = round_ms(min(dur, dumped["end"]))
        if round_ms(e - s) < MIN_ZOOM_SEC - ZOOM_EPS_S:
            raise AppError("VALIDATION", "Durasi blok zoom minimal 0,2 detik.", status=422)
        dumped["start"], dumped["end"] = s, e
        items.append(dumped)

    items.sort(key=lambda item: (item["start"], item["end"]))
    for prev, cur in zip(items, items[1:]):
        if cur["start"] < prev["end"] - ZOOM_EPS_S:
            raise AppError("VALIDATION", "Blok zoom tidak boleh bertumpuk.", status=422)
    return items


def remap_effects(
    effects: list[dict],
    old_pieces: list[Piece],
    new_pieces: list[Piece],
    duration: float,
) -> list[dict]:
    """Remap zoom blocks on piece changes, trim overlaps on the later block, and drop < 0.2 s."""
    if not effects:
        return []
    remapped = remap_output_items(effects, old_pieces, new_pieces, min_len=MIN_ZOOM_SEC)
    dur = round_ms(max(0.0, float(duration)))
    fitted: list[dict] = []
    for item in remapped:
        s = round_ms(max(0.0, float(item["start"])))
        e = round_ms(min(dur, float(item["end"])))
        if round_ms(e - s) < MIN_ZOOM_SEC - ZOOM_EPS_S:
            continue
        fitted.append({**item, "start": s, "end": e})
    fitted.sort(key=lambda item: (item["start"], item["end"]))

    resolved: list[dict] = []
    for item in fitted:
        if resolved and item["start"] < resolved[-1]["end"] - ZOOM_EPS_S:
            item = {**item, "start": resolved[-1]["end"]}
        if round_ms(item["end"] - item["start"]) >= MIN_ZOOM_SEC - ZOOM_EPS_S:
            resolved.append(item)
    return resolved[:MAX_ZOOM_EFFECTS]


class NewInOutAnimation(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    in_: Literal[NEW_IN_TYPES] = Field("none", alias="in")
    out: Literal[OUT_TYPES] = "none"


class ShapeStyle(BaseModel):
    model_config = ConfigDict(extra="forbid")

    shape: Literal[SHAPE_KINDS]
    w: StrictInt = Field(ge=8, le=MAX_CANVAS_WIDTH)
    h: StrictInt = Field(ge=2, le=1920)
    fill: _ColorHex | None = None
    outline_color: _ColorHex
    outline_width: StrictInt = Field(ge=0, le=40)
    opacity: float = Field(1.0, ge=0.0, le=1.0)
    animation: NewInOutAnimation | None = None

    @model_validator(mode="after")
    def _check_shape_rules(self) -> "ShapeStyle":
        if not math.isfinite(self.opacity):
            raise ValueError("Transparansi bentuk harus angka valid.")
        if self.shape == "line":
            if not 2 <= self.h <= 80:
                raise ValueError("Tebal garis harus antara 2 dan 80 px.")
        elif not 8 <= self.h <= 1920:
            raise ValueError("Tinggi bentuk harus antara 8 dan 1920 px.")
        if self.fill is None:
            if self.shape not in HOLLOW_KINDS:
                raise ValueError(f"Bentuk '{self.shape}' harus memiliki warna isi.")
            if self.outline_width < 2:
                raise ValueError("Bentuk tanpa isi memerlukan tebal tepi minimal 2 px.")
        return self


def _validate_sticker_aspect(aspect: float | None, *, required: bool) -> None:
    if aspect is None:
        if required:
            raise ValueError("Sumber aset wajib memiliki rasio aspek lebih dari nol.")
        return
    if isinstance(aspect, bool) or not math.isfinite(aspect) or aspect <= 0:
        message = (
            "Sumber aset wajib memiliki rasio aspek lebih dari nol."
            if required
            else "Rasio aspek harus lebih dari nol."
        )
        raise ValueError(message)


class StickerSource(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: Literal["emoji", "asset"]
    emoji: str | None = None
    asset_id: str | None = None
    aspect: float | None = None

    def _check_emoji_source(self) -> None:
        if not isinstance(self.emoji, str) or not self.emoji.strip() or emoji_file(self.emoji) is None:
            raise ValueError(f"Emoji '{self.emoji}' tidak tersedia di set bawaan.")
        if self.asset_id is not None:
            raise ValueError("Sumber emoji tidak boleh memiliki asset_id.")
        _validate_sticker_aspect(self.aspect, required=False)

    def _check_asset_source(self) -> None:
        if not isinstance(self.asset_id, str) or not self.asset_id.strip():
            raise ValueError("Sumber aset wajib memiliki asset_id.")
        if self.emoji is not None:
            raise ValueError("Sumber aset tidak boleh memiliki emoji.")
        _validate_sticker_aspect(self.aspect, required=True)

    @model_validator(mode="after")
    def _check_source(self) -> "StickerSource":
        if self.kind == "emoji":
            self._check_emoji_source()
        else:
            self._check_asset_source()
        return self

    @model_serializer(mode="wrap")
    def _serialize(self, handler: SerializerFunctionWrapHandler) -> dict[str, Any]:
        data = handler(self)
        return {k: v for k, v in data.items() if v is not None}


class StickerKeyframe(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    t: Annotated[
        _FxNum,
        Field(ge=float(KF_TABLE["t_min"]), le=float(KF_TABLE["t_max"])),
        AfterValidator(round_ms),
    ]
    x: Annotated[_FxNum, Field(ge=float(KF_TABLE["x_min"]), le=float(KF_TABLE["x_max"]))]
    y: Annotated[_FxNum, Field(ge=float(KF_TABLE["y_min"]), le=float(KF_TABLE["y_max"]))]
    scale: Annotated[
        _FxNum,
        Field(ge=float(KF_TABLE["scale_min"]), le=float(KF_TABLE["scale_max"])),
    ]
    opacity: Annotated[
        _FxNum,
        Field(ge=float(KF_TABLE["opacity_min"]), le=float(KF_TABLE["opacity_max"])),
    ]
    ease: Literal[KEYFRAME_EASES] = KF_DEFAULT_EASE


class StickerStyle(BaseModel):
    model_config = ConfigDict(extra="forbid")

    size: StrictInt = Field(ge=24, le=1080)
    opacity: float = Field(1.0, ge=0.0, le=1.0)
    animation: NewInOutAnimation | None = None
    keyframes: list[StickerKeyframe] | None = None

    @model_validator(mode="after")
    def _check_sticker_opacity(self) -> "StickerStyle":
        if not math.isfinite(self.opacity):
            raise ValueError("Transparansi stiker harus angka valid.")
        if self.keyframes is not None:
            if len(self.keyframes) > MAX_KEYFRAMES:
                raise ValueError(f"Batas {MAX_KEYFRAMES} keyframe per stiker.")
            ordered = sorted(self.keyframes, key=lambda kf: kf.t)
            for k0, k1 in zip(ordered, ordered[1:]):
                if k1.t - k0.t < KF_MIN_GAP_S - 1e-9:
                    raise ValueError("Keyframe stiker tidak boleh berdekatan kurang dari satu bingkai.")
            self.keyframes = ordered
        return self

    @model_serializer(mode="wrap")
    def _serialize(self, handler: SerializerFunctionWrapHandler) -> dict[str, Any]:
        data = handler(self)
        if not data.get("keyframes"):
            data.pop("keyframes", None)
        return data


class Overlay(BaseModel):
    id: str
    type: Literal["label", "arrow", "emoji", "shape", "sticker"]
    start: float
    end: float
    x: float  # normalised to the output canvas
    y: float
    rotation: float = 0.0
    text: str | None = None
    emoji: str | None = None
    source: StickerSource | None = None
    style: dict = {}

    def _normalize_non_sticker_style(self) -> None:
        if self.type == "label":
            if "animation" in self.style and self.style["animation"] is not None:
                validated = InOutAnimation.model_validate(self.style["animation"]).model_dump(by_alias=True)
                self.style = {**self.style, "animation": validated}
        elif self.type == "shape":
            self.style = ShapeStyle.model_validate(self.style).model_dump(by_alias=True)

    @model_validator(mode="after")
    def _validate_overlay(self) -> "Overlay":
        if self.type != "sticker" and isinstance(self.style, dict) and "keyframes" in self.style:
            raise ValueError(f"Overlay '{self.type}' tidak boleh memiliki 'keyframes'.")
        if self.type == "sticker":
            if self.source is None:
                raise ValueError("Overlay 'sticker' wajib memiliki 'source'.")
            self.style = StickerStyle.model_validate(self.style).model_dump(by_alias=True)
            return self
        if self.source is not None:
            raise ValueError(f"Overlay '{self.type}' tidak boleh memiliki 'source'.")
        self._normalize_non_sticker_style()
        return self

    @model_serializer(mode="wrap")
    def _serialize(self, handler: SerializerFunctionWrapHandler) -> dict[str, Any]:
        data = handler(self)
        if self.source is None:
            data.pop("source", None)
        return data


def subtitles_from_m1(lines: list[SubtitleLine]) -> list[dict]:
    return [SubtitleLineV2(id=line.id, start=line.start, end=line.end, text=line.text, edited=line.edited,
                           source="whisper",
                           words=[WordV2(w=w.w, start=w.start, end=w.end, prob=w.prob, approx=w.approx)
                                  for w in line.words]).model_dump()
            for line in lines]


def _presets(style: dict) -> tuple[str, dict]:
    family = style["font_family"]
    if family not in FONT_FILES:
        raise AppError("VALIDATION", f"Font '{family}' tidak ada di katalog.")
    sub, hook = style["subtitle"], style["hook"]
    highlight = sub["mode"] == "highlight_word"
    name = "sorot_kata" if highlight else "klasik"
    return name, {
        "canvas": dict(CANVAS),
        "font": {"family": family, "file": FONT_FILES[family]},
        "hook": {"size": hook["size"], "color": hook["color"], "outline": hook["outline_color"],
                 "outline_width": hook["outline_width"], "margin_top": hook["position"]["offset_y"],
                 "max_chars_per_line": HOOK_MAX_CHARS_PER_LINE},
        "presets": {name: {"size": sub["size"], "color": sub["color"],
                           "highlight": sub["highlight_color"] if highlight else None,
                           "outline": sub["outline_color"], "outline_width": sub["outline_width"],
                           "margin_bottom": sub["position"]["offset_y"]}},
    }


def _m1_line(
    line: SubtitleLineV2,
    uppercase: bool,
    language_mode: str,
    languages: CaptionLanguages = CaptionLanguages(),
) -> SubtitleLine:
    def up(s: str) -> str:
        return s.upper() if uppercase else s

    orig_src = line.text_original if (line.text_original and line.text_original.strip()) else None
    if language_mode == "original":
        shown = up(orig_src) if orig_src else up(line.text)
        orig = None
    elif language_mode == "bilingual":
        shown = up(line.text)
        orig = up(orig_src) if orig_src else None
    else:
        shown = up(line.text)
        orig = None

    # Highlight-word mode relies on exact per-word timing, so approx, translated, or non-target modes fall back to whole-line.
    has_approx = line.source == "translated" or any(w.approx for w in line.words)
    words = (
        []
        if (has_approx or language_mode != "target")
        else [Word(w=up(w.w), start=w.start, end=w.end, approx=w.approx, prob=w.prob) for w in line.words]
    )
    own_language = text_language(line.source, languages)
    edited = False if words_match_text(line.words, line.text, own_language) else line.edited
    # Marks count the words of ``text``, so they mean nothing while the original text is the one shown.
    shows_text = language_mode != "original" or orig_src is None
    word_count = len(tokenize_text(line.text, own_language))
    return SubtitleLine(
        id=line.id,
        start=line.start,
        end=line.end,
        text=shown,
        words=words,
        edited=edited,
        original=orig,
        animation=line.animation,
        language=shown_language(line.source, line.text_original, language_mode, languages),
        marks=[mark.i for mark in line.marks if mark.i < word_count] if shows_text else [],
        color=line.color,
    )


def _m1_lines(
    subtitles: list[dict],
    uppercase: bool,
    language_mode: str = "target",
    languages: CaptionLanguages = CaptionLanguages(),
) -> list[SubtitleLine]:
    lines = [_m1_line(SubtitleLineV2.model_validate(s), uppercase, language_mode, languages) for s in subtitles]
    # Counted over the whole clip: a preview of a few seconds then gives every keyword box its final colour.
    keywords = 0
    for line in sorted(lines, key=lambda line: line.start):
        line.keywords_before = keywords
        keywords += len(keyword_phrases(line.marks))
    return lines


def _caption(captions: dict, key: str) -> PlatformCaption:
    return PlatformCaption.model_validate({"title": "", "caption": "", "hashtags": [], **captions.get(key, {})})


def to_clip_plan(clip: Clip, project_style: dict) -> tuple[ClipPlan, dict]:
    pieces = [Piece.model_validate(p) for p in clip.pieces]
    if not pieces:
        raise AppError("VALIDATION", "Klip tidak punya potongan.")
    if len(pieces) > 1:
        raise AppError("VALIDATION", "Render multi-piece tersedia di S4")
    style = effective_style(project_style, clip.style_override)
    preset_name, presets = _presets(style)
    segments = to_reframe_segments([LayoutSegment.model_validate(s) for s in clip.layout_segments])

    sub, hook = style["subtitle"], style["hook"]
    hook_text = clip.hook_text if hook["enabled"] else ""
    hook_duration = output_duration(pieces) if hook["duration"] == "full" else float(hook["duration"])
    subtitles = _m1_lines(clip.subtitles, sub["uppercase"], sub["language_mode"]) if sub["enabled"] else []

    piece = pieces[0]
    candidate = Candidate(start_sentence=0, end_sentence=0, start=piece.start, end=piece.end,
                          llm_score=clip.llm_score, category=clip.category, reason=clip.reason,
                          hook=hook_text, score=clip.score)
    materials = Materials(hook=hook_text, tiktok=_caption(clip.captions, "tiktok"),
                          reels=_caption(clip.captions, "reels"), shorts=_caption(clip.captions, "shorts"))
    plan = ClipPlan(id=clip.id, rank=clip.rank, candidate=candidate, materials=materials, subtitles=subtitles,
                    reframe_segments=segments,
                    layout="face_crop" if any(s.mode == "track" for s in segments) else "fit_blur",
                    caption_preset=preset_name, hook_duration_sec=hook_duration)
    return plan, presets
