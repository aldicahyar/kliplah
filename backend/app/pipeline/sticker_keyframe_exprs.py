"""FFmpeg expression builders for V15e sticker keyframes."""
from __future__ import annotations

import math
from typing import TYPE_CHECKING

from app.core.errors import AppError
from app.domain.sticker_keyframes import (
    DEFAULT_EASE,
    KF_TABLE,
    KEYFRAME_EASES,
    MAX_KEYFRAMES,
    MIN_GAP_S,
)

if TYPE_CHECKING:
    from app.pipeline.render_v2 import PngOverlay

_VAL_EPS = 1e-9
_SPAN_EPS = 1e-6
_ENABLE_PAD_S = 1e-4


def _fmt(v: float) -> str:
    s = f"{v:.6f}".rstrip("0").rstrip(".")
    return "0" if s in ("", "-0") else s


def _check_num(value: object, lo: float, hi: float) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise ValueError("angka keyframe tidak valid")
    f = float(value)
    if f < lo or f > hi:
        raise ValueError("angka keyframe di luar rentang")
    return f


def validate_render_keyframes(raw_kfs: tuple[dict, ...] | list[dict]) -> list[dict]:
    """Validate raw keyframe dicts at render time and return sorted normalized dicts."""
    try:
        if not raw_kfs or len(raw_kfs) > MAX_KEYFRAMES:
            raise ValueError("jumlah keyframe tidak valid")
        out: list[dict] = []
        for entry in raw_kfs:
            if not isinstance(entry, dict):
                raise ValueError("entry keyframe harus objek")
            ease_name = str(entry.get("ease", DEFAULT_EASE))
            if ease_name not in KEYFRAME_EASES:
                raise ValueError(f"ease '{ease_name}' tidak dikenal")
            out.append(
                {
                    "t": _check_num(entry.get("t"), float(KF_TABLE["t_min"]), float(KF_TABLE["t_max"])),
                    "x": _check_num(entry.get("x"), float(KF_TABLE["x_min"]), float(KF_TABLE["x_max"])),
                    "y": _check_num(entry.get("y"), float(KF_TABLE["y_min"]), float(KF_TABLE["y_max"])),
                    "scale": _check_num(entry.get("scale"), float(KF_TABLE["scale_min"]), float(KF_TABLE["scale_max"])),
                    "opacity": _check_num(
                        entry.get("opacity"), float(KF_TABLE["opacity_min"]), float(KF_TABLE["opacity_max"])
                    ),
                    "ease": ease_name,
                }
            )
        out.sort(key=lambda kf: kf["t"])
        for k0, k1 in zip(out, out[1:]):
            if k1["t"] - k0["t"] < MIN_GAP_S - _VAL_EPS:
                raise ValueError("jarak keyframe terlalu dekat")
        return out
    except (ValueError, TypeError) as exc:
        raise AppError("VALIDATION", "Data keyframe stiker tidak valid.", status=422) from exc


def keyframe_prop_expr(prop: str, ov: "PngOverlay", time_var: str = "t") -> str | None:
    """Build piecewise FFmpeg expression in absolute clip time for ``prop`` (None if constant)."""
    from app.pipeline.sticker_anim import ease_ff_expr

    if prop not in ("x", "y", "scale", "opacity"):
        raise ValueError(f"Properti keyframe '{prop}' tidak dikenal.")
    ordered = validate_render_keyframes(ov.keyframes)
    vals = [float(kf[prop]) for kf in ordered]
    if max(vals) - min(vals) <= _VAL_EPS:
        return None

    abs_ts = [float(ov.start) + float(kf["t"]) for kf in ordered]
    expr = _fmt(vals[-1])
    for i in range(len(ordered) - 2, -1, -1):
        t0, t1 = abs_ts[i], abs_ts[i + 1]
        v0, v1 = vals[i], vals[i + 1]
        delta = v1 - v0
        span = t1 - t0
        if abs(delta) <= _VAL_EPS or span <= _SPAN_EPS:
            seg_expr = _fmt(v0)
        else:
            raw_u = f"({time_var}-{_fmt(t0)})/{_fmt(span)}"
            e_expr = ease_ff_expr(ordered[i]["ease"], raw_u)
            seg_expr = f"({_fmt(v0)}+{_fmt(delta)}*{e_expr})"
        expr = f"if(lt({time_var},{_fmt(t1)}),{seg_expr},{expr})"

    return f"if(lte({time_var},{_fmt(abs_ts[0])}),{_fmt(vals[0])},{expr})"


def _merge_spans(spans: list[tuple[float, float]]) -> list[tuple[float, float]]:
    if not spans:
        return []
    spans.sort()
    merged = [spans[0]]
    for a, b in spans[1:]:
        ma, mb = merged[-1]
        if a <= mb + _SPAN_EPS:
            merged[-1] = (ma, max(mb, b))
        else:
            merged.append((a, b))
    return merged


def opacity_changing_spans(ov: "PngOverlay") -> list[tuple[float, float]]:
    """Return merged absolute clip-time spans inside ``[start, end]`` where kf opacity != max opacity."""
    ordered = validate_render_keyframes(ov.keyframes)
    ops = [float(kf["opacity"]) for kf in ordered]
    max_op = max(ops)
    min_op = min(ops)
    if max_op - min_op <= _VAL_EPS:
        return []

    win_a, win_b = float(ov.start), float(ov.end)
    abs_ts = [win_a + float(kf["t"]) for kf in ordered]
    raw_spans: list[tuple[float, float]] = []

    if ops[0] < max_op - _VAL_EPS and abs_ts[0] > win_a + _SPAN_EPS:
        raw_spans.append((win_a, min(win_b, abs_ts[0])))

    for i in range(len(ordered) - 1):
        seg_a = max(win_a, abs_ts[i])
        seg_b = min(win_b, abs_ts[i + 1])
        if seg_b <= seg_a + _SPAN_EPS:
            continue
        if ops[i] < max_op - _VAL_EPS or ops[i + 1] < max_op - _VAL_EPS:
            raw_spans.append((seg_a, seg_b))

    if ops[-1] < max_op - _VAL_EPS and win_b > abs_ts[-1] + _SPAN_EPS:
        raw_spans.append((max(win_a, abs_ts[-1]), win_b))

    return _merge_spans(raw_spans)


def padded_enable_terms(spans: list[tuple[float, float]]) -> list[str]:
    """Convert time spans to ffmpeg ``between(t,...)`` terms padded by ``_ENABLE_PAD_S``."""
    return [
        f"between(t,{_fmt(max(0.0, a - _ENABLE_PAD_S))},{_fmt(b + _ENABLE_PAD_S)})"
        for a, b in spans
    ]
