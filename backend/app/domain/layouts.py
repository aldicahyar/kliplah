"""Layout segments of a clip (spec 4.7) and their mapping to M1 reframe segments.

Layout segments live on the clip's output timeline. Until S4 the renderer is the M1 one,
which only knows ``face_crop`` (M1 ``track``) and ``fit_blur`` (M1 ``wide``/``general``).
"""
import copy
import re
from collections.abc import Callable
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
from app.domain.people_split import PeopleSplitParams
from app.domain.person_name import PersonName
from app.domain.timeline import Piece, output_duration, piece_offsets, round_ms, strict_num
from app.domain.video_effects import TABLE, TRANSITION_TYPES

Layout = Literal[
    "face_crop", "fit_blur", "fit_solid", "facecam_gameplay", "gameplay_full", "facecam_full", "stack", "people_split"
]
LAYOUTS: tuple[str, ...] = get_args(Layout)
FACECAM_LAYOUTS = frozenset({"facecam_gameplay", "gameplay_full", "facecam_full"})
MIN_SEGMENT_SEC = 0.05
MIN_SPLIT_SEGMENT_SEC = 0.2
_JOIN_TIME_TOL_S = 0.001
_JOIN_TOL_EPS_S = 1e-9
_JOIN_CMP_TOL_S = _JOIN_TIME_TOL_S + _JOIN_TOL_EPS_S
_OVERLAP_MIN_S = _JOIN_TIME_TOL_S - _JOIN_TOL_EPS_S


_r = round_ms
Num = Annotated[float, BeforeValidator(strict_num)]


def _check_hex_color(value: str) -> str:
    if not re.fullmatch(r"#[0-9A-Fa-f]{6}", value):
        raise ValueError("warna harus format #RRGGBB")
    return value


def check_non_empty_str(value: str) -> str:
    if not value.strip():
        raise ValueError("tidak boleh kosong")
    return value
HexColor = Annotated[StrictStr, AfterValidator(_check_hex_color)]
NonEmptyStr = Annotated[StrictStr, AfterValidator(check_non_empty_str)]


class _ParamModel(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


class StackCropParams(_ParamModel):
    x: Annotated[Num, Field(ge=0.0, le=1.0)] = 0.5
    zoom: Annotated[Num, Field(ge=1.0)] = 1.0


class CropParams(StackCropParams):
    focus_y: Annotated[Num, Field(ge=0.0, le=1.0)] | None = None

    @model_serializer(mode="wrap")
    def _serialize(self, handler: Any) -> dict[str, Any]:
        # Left out while unset, so re-saving a clip from before focus_y existed changes nothing.
        data = handler(self)
        if data.get("focus_y") is None:
            data.pop("focus_y", None)
        return data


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
    top: StackCropParams = Field(default_factory=StackCropParams)
    bottom: StackCropParams = Field(default_factory=StackCropParams)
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
    "people_split": PeopleSplitParams,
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


class SegmentTransition(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)

    type: Literal[TRANSITION_TYPES]
    duration: Annotated[
        Num,
        Field(
            ge=float(TABLE["transition"]["duration_min"]),
            le=float(TABLE["transition"]["duration_max"]),
        ),
        AfterValidator(_r),
    ]


class LayoutSegment(BaseModel):
    start: float
    end: float
    layout: Layout
    params: dict = {}
    piece_index: int = 0
    user_override: bool = False
    color: SegmentColor | None = None
    transition: SegmentTransition | None = None
    person: PersonName | None = None

    @model_serializer(mode="wrap")
    def _serialize(self, handler: Any) -> dict[str, Any]:
        data = handler(self)
        if data.get("color") is None:
            data.pop("color", None)
        if data.get("transition") is None:
            data.pop("transition", None)
        if data.get("person") is None:
            data.pop("person", None)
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
        elif s.layout in ("fit_blur", "fit_solid", "facecam_gameplay", "facecam_full", "stack", "people_split"):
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
        orig_start = _r(min(max(seg["start"], 0.0), duration))
        start = orig_start
        end = _r(min(max(seg["end"], 0.0), duration))
        start_shifted = False
        if out and out[-1]["end"] > orig_start:
            start = out[-1]["end"]
            start_shifted = True
        if end - start < MIN_SEGMENT_SEC - 0.0005:
            continue
        if out:
            out[-1]["end"] = start  # close the gap before this segment
        entry = {**copy.deepcopy(seg), "start": start, "end": end}
        if start_shifted:
            entry.pop("transition", None)
        out.append(entry)
    if not out:
        return [LayoutSegment(start=0.0, end=duration, layout="fit_blur").model_dump()]
    out[0]["start"] = 0.0
    out[0].pop("transition", None)
    out[-1]["end"] = duration
    return out


def _build_piece_spans(pieces: list[Piece], duration: float) -> list[tuple[int, float, float]]:
    piece_spans: list[tuple[int, float, float]] = []
    acc = 0.0
    last_idx = len(pieces) - 1
    for idx, piece in enumerate(pieces):
        p_start = _r(acc)
        acc += piece.end - piece.start
        p_end = duration if idx == last_idx else _r(acc)
        piece_spans.append((idx, p_start, p_end))
    return piece_spans


def _slice_segments_at_spans(norm: list[dict], piece_spans: list[tuple[int, float, float]]) -> list[dict]:
    split: list[dict] = []
    for seg in norm:
        first_slice = True
        for idx, p_start, p_end in piece_spans:
            lo = _r(max(seg["start"], p_start))
            hi = _r(min(seg["end"], p_end))
            if _r(hi - lo) <= 0.0:
                continue
            entry = {**copy.deepcopy(seg), "start": lo, "end": hi, "piece_index": idx}
            if not first_slice:
                entry.pop("transition", None)
            first_slice = False
            split.append(entry)
    return split


def _merge_neighbor_into(split: list[dict], short_idx: int, target_idx: int) -> None:
    if target_idx < short_idx:
        split[target_idx]["end"] = split[short_idx]["end"]
        return
    split[target_idx]["start"] = split[short_idx]["start"]
    if "transition" in split[short_idx]:
        split[target_idx]["transition"] = copy.deepcopy(split[short_idx]["transition"])
    else:
        split[target_idx].pop("transition", None)


def _merge_short_split_segments(split: list[dict]) -> None:
    while len(split) > 1:
        short = [i for i, seg in enumerate(split) if _r(seg["end"] - seg["start"]) < MIN_SPLIT_SEGMENT_SEC]
        if not short:
            break
        short_idx = min(short, key=lambda idx: (_r(split[idx]["end"] - split[idx]["start"]), idx))
        neighbors = [j for j in (short_idx - 1, short_idx + 1) if 0 <= j < len(split)]
        target = max(
            neighbors,
            key=lambda j, i=short_idx: (
                split[j]["piece_index"] == split[i]["piece_index"],
                _r(split[j]["end"] - split[j]["start"]),
                j < i,
            ),
        )
        _merge_neighbor_into(split, short_idx, target)
        split.pop(short_idx)


def split_segments_at_pieces(segments: list[dict], pieces: list[Piece]) -> list[dict]:
    """Normalize segments to ``[0, duration]``, split at piece boundaries, assign ``piece_index``,
    and merge segments shorter than 0.2 s into an adjacent neighbor (same-piece neighbor preferred)."""
    if not pieces:
        return []
    duration = output_duration(pieces)
    piece_spans = _build_piece_spans(pieces, duration)
    norm = normalize_layout_segments(segments, duration)
    split = _slice_segments_at_spans(norm, piece_spans)
    _merge_short_split_segments(split)
    if split:
        split[0]["start"] = 0.0
        split[0].pop("transition", None)
        split[-1]["end"] = duration
    return split


def strip_segment_effects(segments: list | None) -> list[dict]:
    """Return a deep copy of ``segments`` without per-segment ``color`` or ``transition`` keys."""
    return [
        {k: v for k, v in seg.items() if k not in ("color", "transition")}
        for seg in copy.deepcopy(segments or [])
        if isinstance(seg, dict)
    ]


def carry_transitions_by_time(
    old_segs: list[dict],
    new_segs: list[dict],
    tol: float = _JOIN_TIME_TOL_S,
) -> list[dict]:
    """Attach transitions from ``old_segs`` onto ``new_segs`` joins whose ``start`` matches within ``tol``."""
    out = copy.deepcopy(new_segs)
    if not out:
        return out
    out[0].pop("transition", None)
    old_joins: list[tuple[float, dict]] = []
    for seg in old_segs[1:]:
        tr = seg.get("transition") if isinstance(seg, dict) else None
        if isinstance(tr, dict):
            old_joins.append((float(seg["start"]), tr))
    if not old_joins:
        return out
    for seg in out[1:]:
        s_start = float(seg["start"])
        matched = next((tr for old_t, tr in old_joins if abs(old_t - s_start) <= tol + _JOIN_TOL_EPS_S), None)
        if matched is not None:
            seg["transition"] = copy.deepcopy(matched)
    return out


def _join_source_pair(
    segs: list[dict],
    join_idx: int,
    pieces: list[Piece],
    offsets: list[float],
) -> tuple[tuple[str, float], tuple[str, float]] | None:
    if join_idx <= 0 or join_idx >= len(segs):
        return None
    left_seg, right_seg = segs[join_idx - 1], segs[join_idx]
    li = left_seg.get("piece_index", 0)
    ri = right_seg.get("piece_index", 0)
    if not (0 <= li < len(pieces) and 0 <= ri < len(pieces)):
        return None
    j_t = float(right_seg["start"])
    lp, rp = pieces[li], pieces[ri]
    return (
        (lp.project_id, _r(lp.start + (j_t - offsets[li]))),
        (rp.project_id, _r(rp.start + (j_t - offsets[ri]))),
    )


def _piece_boundary_pair(
    segs: list[dict],
    join_idx: int,
    pieces: list[Piece],
    offsets: list[float],
) -> tuple[int, int] | None:
    if join_idx <= 0 or join_idx >= len(segs):
        return None
    li = segs[join_idx - 1].get("piece_index", 0)
    ri = segs[join_idx].get("piece_index", 0)
    if not (0 <= li < len(pieces) and 0 <= ri < len(pieces)) or li == ri:
        return None
    j_t = float(segs[join_idx]["start"])
    left_end = offsets[li] + (pieces[li].end - pieces[li].start)
    if abs(j_t - left_end) <= _JOIN_CMP_TOL_S and abs(j_t - offsets[ri]) <= _JOIN_CMP_TOL_S:
        return (li, ri)
    return None


def _pieces_overlap(a: Piece, b: Piece) -> bool:
    return a.project_id == b.project_id and min(a.end, b.end) - max(a.start, b.start) > _OVERLAP_MIN_S


def _piece_contains(outer: Piece, inner: Piece) -> bool:
    return (
        outer.project_id == inner.project_id
        and outer.start - _JOIN_CMP_TOL_S <= inner.start
        and inner.end <= outer.end + _JOIN_CMP_TOL_S
    )


def _pieces_contiguous(left: Piece, right: Piece) -> bool:
    return left.project_id == right.project_id and abs(left.end - right.start) <= _JOIN_CMP_TOL_S


def _match_pieces_one_to_one(old_pieces: list[Piece], new_pieces: list[Piece]) -> dict[int, int]:
    """Greedily match old pieces to new pieces 1-to-1 by largest source overlap (ties keep earliest indices)."""
    cands: list[tuple[float, int, int]] = []
    for oi, op in enumerate(old_pieces):
        for ni, np in enumerate(new_pieces):
            if op.project_id != np.project_id:
                continue
            ov = min(op.end, np.end) - max(op.start, np.start)
            if ov > _OVERLAP_MIN_S:
                cands.append((-ov, oi, ni))
    cands.sort()
    mapping: dict[int, int] = {}
    used_new: set[int] = set()
    for _neg_ov, oi, ni in cands:
        if oi in mapping or ni in used_new:
            continue
        mapping[oi] = ni
        used_new.add(ni)
    return mapping


def _has_contiguous_neighbor(
    pieces: list[Piece],
    idx: int,
    in_lineage: Callable[[int], bool],
) -> bool:
    cur = pieces[idx]
    prev_ok = idx > 0 and in_lineage(idx - 1) and _pieces_contiguous(pieces[idx - 1], cur)
    next_ok = idx + 1 < len(pieces) and in_lineage(idx + 1) and _pieces_contiguous(cur, pieces[idx + 1])
    return prev_ok or next_ok


def _expand_split_new_pieces(
    old_pieces: list[Piece],
    new_pieces: list[Piece],
    old_to_new: dict[int, int],
    new_to_old: dict[int, int],
    lineage: set[tuple[int, int]],
) -> bool:
    changed = False
    for ni, np in enumerate(new_pieces):
        if ni in new_to_old:
            continue
        for oi, op in enumerate(old_pieces):
            if (oi, ni) in lineage or not _pieces_overlap(op, np):
                continue
            contiguous = _has_contiguous_neighbor(new_pieces, ni, lambda adj, o=oi: (o, adj) in lineage)
            if contiguous or (oi in old_to_new and _piece_contains(op, np)):
                lineage.add((oi, ni))
                changed = True
    return changed


def _expand_merged_old_pieces(
    old_pieces: list[Piece],
    new_pieces: list[Piece],
    old_to_new: dict[int, int],
    new_to_old: dict[int, int],
    lineage: set[tuple[int, int]],
) -> bool:
    changed = False
    for oi, op in enumerate(old_pieces):
        if oi in old_to_new:
            continue
        for ni, np in enumerate(new_pieces):
            if (oi, ni) in lineage or not _pieces_overlap(op, np):
                continue
            contiguous = _has_contiguous_neighbor(old_pieces, oi, lambda adj, n=ni: (adj, n) in lineage)
            if contiguous or (ni in new_to_old and _piece_contains(np, op)):
                lineage.add((oi, ni))
                changed = True
    return changed


def _split_merge_piece_lineage(
    old_pieces: list[Piece],
    new_pieces: list[Piece],
    old_to_new: dict[int, int],
) -> set[tuple[int, int]]:
    """Expand 1-to-1 matches to contiguous split new pieces and merged old pieces."""
    lineage: set[tuple[int, int]] = set(old_to_new.items())
    new_to_old = {ni: oi for oi, ni in old_to_new.items()}
    while True:
        split_changed = _expand_split_new_pieces(old_pieces, new_pieces, old_to_new, new_to_old, lineage)
        merge_changed = _expand_merged_old_pieces(old_pieces, new_pieces, old_to_new, new_to_old, lineage)
        if not (split_changed or merge_changed):
            break
    return lineage


def _same_join_source_time(
    old_pair: tuple[tuple[str, float], tuple[str, float]],
    new_pair: tuple[tuple[str, float], tuple[str, float]],
    tol: float = _JOIN_CMP_TOL_S,
) -> bool:
    (ol_pid, ol_t), (or_pid, or_t) = old_pair
    (nl_pid, nl_t), (nr_pid, nr_t) = new_pair
    return nl_pid == ol_pid and abs(nl_t - ol_t) <= tol and nr_pid == or_pid and abs(nr_t - or_t) <= tol


def _seg_pieces(segs: list[dict], join_idx: int) -> tuple[int, int]:
    return int(segs[join_idx - 1].get("piece_index", 0)), int(segs[join_idx].get("piece_index", 0))


def _old_transition_join(
    old_segs: list[dict],
    idx: int,
    old_pieces: list[Piece],
    old_offsets: list[float],
) -> tuple[dict, tuple[tuple[str, float], tuple[str, float]]] | None:
    seg = old_segs[idx]
    tr = seg.get("transition") if isinstance(seg, dict) else None
    if not isinstance(tr, dict):
        return None
    old_pair = _join_source_pair(old_segs, idx, old_pieces, old_offsets)
    if old_pair is None:
        return None
    return tr, old_pair


def _same_kind_join_matches(
    out: list[dict],
    k: int,
    old_pb: tuple[int, int] | None,
    old_pair: tuple[tuple[str, float], tuple[str, float]],
    old_pieces_idx: tuple[int, int],
    new_pairs: list[tuple[tuple[str, float], tuple[str, float]] | None],
    new_pbs: list[tuple[int, int] | None],
    old_to_new: dict[int, int],
) -> bool:
    new_pb = new_pbs[k]
    if old_pb is not None and new_pb is not None:
        return old_to_new.get(old_pb[0]) == new_pb[0] and old_to_new.get(old_pb[1]) == new_pb[1]
    if old_pb is not None or new_pb is not None:
        return False
    np = new_pairs[k]
    if np is None:
        return False
    new_li, new_ri = _seg_pieces(out, k)
    old_li, old_ri = old_pieces_idx
    return (
        old_to_new.get(old_li) == new_li
        and old_to_new.get(old_ri) == new_ri
        and _same_join_source_time(old_pair, np)
    )


def _remap_same_kind_joins(
    out: list[dict],
    old_segs: list[dict],
    old_pieces: list[Piece],
    old_offsets: list[float],
    new_pairs: list[tuple[tuple[str, float], tuple[str, float]] | None],
    new_pbs: list[tuple[int, int] | None],
    old_to_new: dict[int, int],
) -> set[int]:
    used_old: set[int] = set()
    for i in range(1, len(old_segs)):
        old_join = _old_transition_join(old_segs, i, old_pieces, old_offsets)
        if old_join is None:
            continue
        tr, old_pair = old_join
        old_pb = _piece_boundary_pair(old_segs, i, old_pieces, old_offsets)
        old_pieces_idx = _seg_pieces(old_segs, i)
        for k in range(1, len(out)):
            if "transition" in out[k]:
                continue
            if _same_kind_join_matches(out, k, old_pb, old_pair, old_pieces_idx, new_pairs, new_pbs, old_to_new):
                out[k]["transition"] = copy.deepcopy(tr)
                used_old.add(i)
                break
    return used_old


def _is_continuous_source_join(old_pair: tuple[tuple[str, float], tuple[str, float]]) -> bool:
    (ol_pid, ol_t), (or_pid, or_t) = old_pair
    return ol_pid == or_pid and abs(ol_t - or_t) <= _JOIN_CMP_TOL_S


def _attach_lineage_join(
    out: list[dict],
    tr: dict,
    old_pair: tuple[tuple[str, float], tuple[str, float]],
    old_pieces_idx: tuple[int, int],
    new_pairs: list[tuple[tuple[str, float], tuple[str, float]] | None],
    lineage: set[tuple[int, int]],
) -> bool:
    old_li, old_ri = old_pieces_idx
    for k in range(1, len(out)):
        if "transition" in out[k]:
            continue
        np = new_pairs[k]
        new_li, new_ri = _seg_pieces(out, k)
        if (
            np is not None
            and _same_join_source_time(old_pair, np)
            and (old_li, new_li) in lineage
            and (old_ri, new_ri) in lineage
        ):
            out[k]["transition"] = copy.deepcopy(tr)
            return True
    return False


def _remap_continuous_lineage_joins(
    out: list[dict],
    old_segs: list[dict],
    old_pieces: list[Piece],
    old_offsets: list[float],
    new_pairs: list[tuple[tuple[str, float], tuple[str, float]] | None],
    lineage: set[tuple[int, int]],
    used_old: set[int],
) -> None:
    """Carry source-continuous joins across split or merged pieces (same source time J' and piece lineage)."""
    for i in range(1, len(old_segs)):
        if i in used_old:
            continue
        old_join = _old_transition_join(old_segs, i, old_pieces, old_offsets)
        if old_join is None:
            continue
        tr, old_pair = old_join
        if not _is_continuous_source_join(old_pair):
            continue
        if _attach_lineage_join(out, tr, old_pair, _seg_pieces(old_segs, i), new_pairs, lineage):
            used_old.add(i)


def remap_transitions(
    old_segs: list[dict],
    old_pieces: list[Piece],
    new_segs: list[dict],
    new_pieces: list[Piece],
) -> list[dict]:
    """Keep transitions on surviving 1-to-1 joins or continuous source-time joins across split/merge."""
    out = copy.deepcopy(new_segs)
    for seg in out:
        seg.pop("transition", None)
    if len(old_segs) < 2 or len(out) < 2 or not old_pieces or not new_pieces:
        return out

    old_offsets = piece_offsets(old_pieces)
    new_offsets = piece_offsets(new_pieces)
    old_to_new = _match_pieces_one_to_one(old_pieces, new_pieces)
    lineage = _split_merge_piece_lineage(old_pieces, new_pieces, old_to_new)
    new_pairs = [_join_source_pair(out, k, new_pieces, new_offsets) for k in range(len(out))]
    new_pbs = [_piece_boundary_pair(out, k, new_pieces, new_offsets) for k in range(len(out))]
    used_old = _remap_same_kind_joins(out, old_segs, old_pieces, old_offsets, new_pairs, new_pbs, old_to_new)
    _remap_continuous_lineage_joins(out, old_segs, old_pieces, old_offsets, new_pairs, lineage, used_old)
    return out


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
