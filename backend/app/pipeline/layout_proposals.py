"""Profile-aware initial layout proposals on a clip's output timeline."""
import math

from app.core.models import ReframeSegment
from app.domain.layouts import (
    Layout,
    LayoutSegment,
    from_reframe_segments,
    normalize_layout_segments,
    validate_layout_params,
)
from app.domain.style import effective_style
from app.pipeline.signals import Signals

PEAK_THRESHOLD = 0.8
PEAK_HALF_WINDOW_SEC = 2.0
MIN_PEAK_WINDOW_SEC = 1.0
_MERGE_EPS = 1e-6
_LEN_EPS = 1e-9


def _segment(
    start: float,
    end: float,
    layout: Layout,
    params: dict | None = None,
    *,
    user_override: bool = False,
) -> dict:
    return LayoutSegment(
        start=start,
        end=end,
        layout=layout,
        params=validate_layout_params(layout, params or {}),
        piece_index=0,
        user_override=user_override,
    ).model_dump()


def _peak_windows(
    signals: Signals | None,
    clip_start: float,
    clip_end: float,
    duration: float,
) -> list[tuple[float, float]]:
    if signals is None or duration <= 0.0:
        return []
    raw: list[tuple[float, float]] = []
    for entry in [*signals.chat, *signals.audio]:
        if not isinstance(entry, dict) or "start" not in entry or "end" not in entry:
            continue
        try:
            p_start = float(entry["start"])
            p_end = float(entry["end"])
            val = float(entry.get("value", 0.0))
        except (TypeError, ValueError):
            continue
        if not (math.isfinite(p_start) and math.isfinite(p_end) and math.isfinite(val)):
            continue
        if p_end < p_start or val < PEAK_THRESHOLD:
            continue
        if p_end < clip_start or p_start > clip_end:
            continue
        center = (p_start + p_end) / 2.0 - clip_start
        lo = max(0.0, center - PEAK_HALF_WINDOW_SEC)
        hi = min(duration, center + PEAK_HALF_WINDOW_SEC)
        if hi > lo:
            raw.append((lo, hi))
    if not raw:
        return []
    raw.sort()
    merged: list[tuple[float, float]] = [raw[0]]
    for lo, hi in raw[1:]:
        cur_lo, cur_hi = merged[-1]
        if lo <= cur_hi + _MERGE_EPS:
            merged[-1] = (cur_lo, max(cur_hi, hi))
        else:
            merged.append((lo, hi))
    return [(lo, hi) for lo, hi in merged if (hi - lo) >= MIN_PEAK_WINDOW_SEC - _LEN_EPS]


def _propose_stream_facecam(
    signals: Signals | None,
    clip_start: float,
    clip_end: float,
    duration: float,
) -> list[dict]:
    windows = _peak_windows(signals, clip_start, clip_end, duration)
    segs: list[dict] = []
    cursor = 0.0
    for lo, hi in windows:
        if lo > cursor:
            segs.append(_segment(cursor, lo, "facecam_gameplay"))
        segs.append(_segment(lo, hi, "facecam_full"))
        cursor = hi
    if cursor < duration or not segs:
        segs.append(_segment(cursor, duration, "facecam_gameplay"))
    return normalize_layout_segments(segs, duration)


def _propose_from_reframe(
    reframe: list[ReframeSegment],
    style: dict,
    duration: float,
) -> list[dict]:
    bg_type = effective_style(style or {}, {})["background"]["type"]
    raw = [seg.model_dump() for seg in from_reframe_segments(reframe)]
    normalized = normalize_layout_segments(raw, duration)
    out: list[dict] = []
    for seg in normalized:
        layout: Layout = "fit_solid" if (bg_type == "solid" and seg["layout"] == "fit_blur") else seg["layout"]
        out.append(
            {
                **seg,
                "layout": layout,
                "params": validate_layout_params(layout, seg.get("params", {})),
            }
        )
    return out


def propose_layout_segments(
    *,
    content_type: str,
    style: dict,
    facecam_box: dict | None,
    reframe: list[ReframeSegment],
    signals: Signals | None,
    clip_start: float,
    clip_end: float,
    frame_mode: str = "auto",
) -> list[dict]:
    """Propose normalized clip-relative layout segments for a content profile and frame_mode."""
    duration = round(max(0.0, clip_end - clip_start), 3) + 0.0
    if frame_mode == "full":
        return normalize_layout_segments([{"start": 0.0, "end": duration, "layout": "fit_blur", "params": {}}], duration)
    if content_type == "stream" and bool(facecam_box):
        return _propose_stream_facecam(signals, clip_start, clip_end, duration)
    return _propose_from_reframe(reframe, style, duration)
