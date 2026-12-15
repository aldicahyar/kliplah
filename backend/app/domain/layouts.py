"""Layout segments of a clip (spec 4.7) and their mapping to M1 reframe segments.

Layout segments live on the clip's output timeline. Until S4 the renderer is the M1 one,
which only knows ``face_crop`` (M1 ``track``) and ``fit_blur`` (M1 ``wide``/``general``).
"""
import copy
import math
import re
from typing import Annotated, Any, Literal, get_args

from pydantic import (
    AfterValidator,
    BaseModel,
    BeforeValidator,
    ConfigDict,
    Field,
    StrictStr,
    ValidationError,
    model_serializer,
    model_validator,
)

from app.core.errors import AppError
from app.core.models import ReframeSegment
from app.domain.timeline import Piece, output_duration

Layout = Literal["face_crop", "fit_blur", "fit_solid", "facecam_gameplay", "gameplay_full", "facecam_full", "stack"]
LAYOUTS: tuple[str, ...] = get_args(Layout)
FACECAM_LAYOUTS = frozenset({"facecam_gameplay", "gameplay_full", "facecam_full"})
MIN_SEGMENT_SEC = 0.05
MIN_SPLIT_SEGMENT_SEC = 0.2


def _r(t: float) -> float:
    return round(t, 3) + 0.0


def _strict_num(value: object) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise ValueError("harus berupa angka yang valid")
    return float(value)


def _check_hex_color(value: str) -> str:
    if not re.fullmatch(r"#[0-9A-Fa-f]{6}", value):
        raise ValueError("warna harus format #RRGGBB")
    return value


def _check_non_empty_str(value: str) -> str:
    if not value.strip():
        raise ValueError("tidak boleh kosong")
    return value


Num = Annotated[float, BeforeValidator(_strict_num)]
HexColor = Annotated[StrictStr, AfterValidator(_check_hex_color)]
NonEmptyStr = Annotated[StrictStr, AfterValidator(_check_non_empty_str)]


class _ParamModel(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


class CropParams(_ParamModel):
    x: Annotated[Num, Field(ge=0.0, le=1.0)] = 0.5
    zoom: Annotated[Num, Field(ge=1.0)] = 1.0


class FitParams(_ParamModel):
    y: Annotated[Num, Field(ge=-0.5, le=0.5)] = 0.0
    scale: Annotated[Num, Field(ge=0.5, le=1.5)] = 1.0


class FitSolidParams(FitParams):
    y: Annotated[Num, Field(ge=-0.5, le=0.5)] = -0.15
    color: HexColor | None = None


class FacecamGameplayParams(_ParamModel):
    split: Annotated[Num, Field(ge=0.15, le=0.7)] = 0.34
    game_x: Annotated[Num, Field(ge=0.0, le=1.0)] = 0.5


GameplayFullParams = CropParams


class FacecamFullParams(_ParamModel):
    pass


class SecondarySource(_ParamModel):
    project_id: NonEmptyStr
    start: Annotated[Num, Field(ge=0.0), AfterValidator(_r)]


class StackParams(_ParamModel):
    top: CropParams = Field(default_factory=CropParams)
    bottom: CropParams = Field(default_factory=CropParams)
    split: Annotated[Num, Field(ge=0.2, le=0.8)] = 0.5
    secondary: SecondarySource


LAYOUT_PARAM_MODELS: dict[str, type[BaseModel]] = {
    "face_crop": CropParams,
    "fit_blur": FitParams,
    "fit_solid": FitSolidParams,
    "facecam_gameplay": FacecamGameplayParams,
    "gameplay_full": GameplayFullParams,
    "facecam_full": FacecamFullParams,
    "stack": StackParams,
}


def validate_layout_params(layout: str, params: dict) -> dict:
    """Validate layout ``params`` against the layout's parameter model and return default-filled dict."""
    model = LAYOUT_PARAM_MODELS.get(layout)
    if model is None:
        raise AppError("VALIDATION", f"Layout '{layout}' tidak dikenal.", status=422)
    if not isinstance(params, dict):
        raise AppError("VALIDATION", f"Parameter layout '{layout}' harus berupa objek.", status=422)
    try:
        return model.model_validate(params).model_dump()
    except ValidationError as exc:
        first = exc.errors()[0]
        loc = ".".join(str(p) for p in first["loc"]) or "params"
        raise AppError(
            "VALIDATION",
            f"Parameter layout '{layout}' tidak valid pada '{loc}': {first['msg']}",
            status=422,
        ) from exc


FilterInt = Annotated[int, Field(ge=-100, le=100)]


class SegmentColor(BaseModel):
    model_config = ConfigDict(extra="forbid")

    mode: Literal["none", "custom"]
    brightness: FilterInt | None = None
    contrast: FilterInt | None = None
    saturation: FilterInt | None = None
    temperature: FilterInt | None = None

    @model_validator(mode="after")
    def _check_mode_fields(self) -> "SegmentColor":
        vals = (self.brightness, self.contrast, self.saturation, self.temperature)
        if self.mode == "none":
            if any(v is not None for v in vals):
                raise ValueError("Mode 'none' tidak boleh memiliki nilai filter.")
        else:
            if any(v is None for v in vals):
                raise ValueError("Mode 'custom' wajib mengisi seluruh nilai filter.")
        return self

    @model_serializer(mode="plain")
    def _serialize(self) -> dict[str, Any]:
        if self.mode == "none":
            return {"mode": "none"}
        return {
            "mode": "custom",
            "brightness": self.brightness,
            "contrast": self.contrast,
            "saturation": self.saturation,
            "temperature": self.temperature,
        }


class LayoutSegment(BaseModel):
    start: float
    end: float
    layout: Layout
    params: dict = {}
    piece_index: int = 0
    user_override: bool = False
    color: SegmentColor | None = None

    @model_serializer(mode="wrap")
    def _serialize(self, handler: Any) -> dict[str, Any]:
        data = handler(self)
        if data.get("color") is None:
            data.pop("color", None)
        return data


def from_reframe_segments(segs: list[ReframeSegment]) -> list[LayoutSegment]:
    out = []
    for s in segs:
        if s.mode == "track":
            out.append(LayoutSegment(start=s.start, end=s.end, layout="face_crop",
                                     params={"x": s.x, "zoom": s.zoom}, user_override=s.user_override))
        else:
            out.append(LayoutSegment(start=s.start, end=s.end, layout="fit_blur", user_override=s.user_override))
    return out


def to_reframe_segments(segs: list[LayoutSegment]) -> list[ReframeSegment]:
    out = []
    for s in segs:
        if s.layout in ("face_crop", "gameplay_full"):
            out.append(ReframeSegment(start=s.start, end=s.end, mode="track", x=s.params.get("x", 0.5),
                                      zoom=s.params.get("zoom", 1.0), user_override=s.user_override))
        elif s.layout in ("fit_blur", "fit_solid", "facecam_gameplay", "facecam_full", "stack"):
            out.append(ReframeSegment(start=s.start, end=s.end, mode="wide", x=0.5, user_override=s.user_override))
        else:
            raise AppError("VALIDATION", f"Layout '{s.layout}' tidak dikenal.", status=422)
    return out


def normalize_layout_segments(segments: list[dict], duration: float) -> list[dict]:
    """Make segments tile the output timeline [0, duration] exactly.

    Sorted by start, clamped to [0, duration] and rounded to 0.001 s; segments shorter than 0.05 s are dropped,
    an overlap is cut off the later segment, a gap is closed by extending the preceding segment, the first
    segment starts at 0 and the last ends at ``duration``. No segment left -> one ``fit_blur`` segment.
    """
    duration = _r(max(duration, 0.0))
    out: list[dict] = []
    for seg in sorted(segments, key=lambda s: (s["start"], s["end"])):
        start = _r(min(max(seg["start"], 0.0), duration))
        end = _r(min(max(seg["end"], 0.0), duration))
        if out:
            start = max(start, out[-1]["end"])
        if end - start < MIN_SEGMENT_SEC - 0.0005:
            continue
        if out:
            out[-1]["end"] = start  # close the gap before this segment
        out.append({**copy.deepcopy(seg), "start": start, "end": end})
    if not out:
        return [LayoutSegment(start=0.0, end=duration, layout="fit_blur").model_dump()]
    out[0]["start"] = 0.0
    out[-1]["end"] = duration
    return out


def split_segments_at_pieces(segments: list[dict], pieces: list[Piece]) -> list[dict]:
    """Normalize segments to ``[0, duration]``, split at piece boundaries, assign ``piece_index``,
    and merge segments shorter than 0.2 s into an adjacent neighbor (same-piece neighbor preferred)."""
    if not pieces:
        return []
    duration = output_duration(pieces)
    piece_spans: list[tuple[int, float, float]] = []
    acc = 0.0
    for idx, piece in enumerate(pieces):
        p_start = _r(acc)
        acc += piece.end - piece.start
        p_end = duration if idx == len(pieces) - 1 else _r(acc)
        piece_spans.append((idx, p_start, p_end))

    norm = normalize_layout_segments(segments, duration)
    split: list[dict] = []
    for seg in norm:
        for idx, p_start, p_end in piece_spans:
            lo = _r(max(seg["start"], p_start))
            hi = _r(min(seg["end"], p_end))
            if _r(hi - lo) > 0.0:
                split.append({**copy.deepcopy(seg), "start": lo, "end": hi, "piece_index": idx})

    while len(split) > 1:
        short = [i for i, seg in enumerate(split) if _r(seg["end"] - seg["start"]) < MIN_SPLIT_SEGMENT_SEC]
        if not short:
            break
        i = min(short, key=lambda idx: (_r(split[idx]["end"] - split[idx]["start"]), idx))
        neighbors = [j for j in (i - 1, i + 1) if 0 <= j < len(split)]
        target = max(
            neighbors,
            key=lambda j: (
                split[j]["piece_index"] == split[i]["piece_index"],
                _r(split[j]["end"] - split[j]["start"]),
                j < i,
            ),
        )
        if target < i:
            split[target]["end"] = split[i]["end"]
        else:
            split[target]["start"] = split[i]["start"]
        split.pop(i)

    if split:
        split[0]["start"] = 0.0
        split[-1]["end"] = duration
    return split


def check_layout_requirements(segments: list[dict], facecam_by_piece: list[dict | None]) -> None:
    """Verify per-piece facecam boxes for facecam layouts and ``secondary`` presence for ``stack``."""
    for seg in segments:
        layout = seg.get("layout")
        if layout in FACECAM_LAYOUTS:
            idx = seg.get("piece_index", 0)
            if isinstance(idx, bool) or not isinstance(idx, int) or idx < 0 or idx >= len(facecam_by_piece) or not facecam_by_piece[idx]:
                raise AppError(
                    "VALIDATION",
                    "Kotak facecam belum diatur untuk potongan ini. Atur atau deteksi dulu.",
                    status=422,
                )
        elif layout == "stack":
            sec = (seg.get("params") or {}).get("secondary")
            if not isinstance(sec, dict) or not isinstance(sec.get("project_id"), str) or not sec["project_id"].strip() or sec.get("start") is None:
                raise AppError(
                    "VALIDATION",
                    "Layout 'stack' memerlukan sumber kedua (params.secondary).",
                    status=422,
                )
