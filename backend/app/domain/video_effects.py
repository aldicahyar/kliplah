"""Shared video effects table and state evaluator (V15d)."""
from __future__ import annotations

import json
import math
from dataclasses import dataclass
from functools import lru_cache

from app.core.config import REPO_DIR
from app.domain.canvas import DEFAULT_CANVAS, Canvas
from app.domain.text_animation import ease_curve

VIDEO_EFFECTS_PATH = REPO_DIR / "shared" / "video_effects.json"
# Only for the M1 preset block in ``clip_doc``; effects take the clip's ``Canvas``.
CANVAS: tuple[int, int] = (DEFAULT_CANVAS.width, DEFAULT_CANVAS.height)
_OVERLAP_EPS_S = 1e-6
_ALPHA_EPS = 1e-9
CRASH_RAMP_MAX_FRAC = 0.25
ZOOM_THROUGH_TYPES: frozenset[str] = frozenset({"zoom_through", "flash_zoom"})


@lru_cache
def _load_table() -> dict:
    return json.loads(VIDEO_EFFECTS_PATH.read_text(encoding="utf-8"))


TABLE: dict = _load_table()
FPS: int = int(TABLE["fps"])
ALLOWED_EASE_CURVES: tuple[str, ...] = tuple(TABLE["eases"])
ZOOM_MOTIONS: tuple[str, ...] = tuple(TABLE["zoom"]["motions"])
PAN_CURVE: str = str(TABLE["zoom"]["pan_curve"])
if PAN_CURVE not in ALLOWED_EASE_CURVES:
    raise ValueError(f"Kurva pan zoom '{PAN_CURVE}' tidak dikenal.")
TRANSITION_TYPES: tuple[str, ...] = tuple(TABLE["transition"]["types"])
FRAME_ROUNDING: str = str(TABLE["frame_rounding"])
FRAME_ROUNDING_TOL: float = float(TABLE["frame_rounding_tol"])
if FRAME_ROUNDING != "half_up_floor":
    raise ValueError(f"Aturan pembulatan bingkai '{FRAME_ROUNDING}' tidak didukung.")


@dataclass(frozen=True)
class JoinTransition:
    index: int
    j: float
    h: float
    type: str
    center: tuple[float, float]


@dataclass(frozen=True)
class VideoEffectState:
    scale: float
    x0: float
    y0: float
    color: str | None
    alpha: float
    blur: float = 0.0
    glitch: float = 0.0


@dataclass(frozen=True)
class _TransitionSample:
    scale: float = 1.0
    center: tuple[float, float] | None = None
    color: str | None = None
    alpha: float = 0.0
    blur: float = 0.0
    glitch: float = 0.0


def ease(name: str, u: float) -> float:
    """Evaluate a named easing curve clamped to ``[0, 1]``; raises ``ValueError`` for unknown curves."""
    if name not in ALLOWED_EASE_CURVES:
        raise ValueError(f"Kurva easing '{name}' tidak dikenal.")
    return ease_curve(name, float(u))


def has_zoom_pan(effect: dict) -> bool:
    """Return True when a zoom block defines both ``end_x`` and ``end_y``."""
    return effect.get("end_x") is not None and effect.get("end_y") is not None


def zoom_center(effect: dict, t: float) -> tuple[float, float]:
    """Evaluate the normalized zoom center ``(cx, cy)`` at clip time ``t`` (clamped to block span)."""
    ax = float(effect["x"])
    ay = float(effect["y"])
    if not has_zoom_pan(effect):
        return (ax, ay)
    t0 = float(effect["start"])
    t1 = float(effect["end"])
    length = t1 - t0
    if length <= 0.0:
        return (ax, ay)
    bx = float(effect["end_x"])
    by = float(effect["end_y"])
    u = max(0.0, min(1.0, (float(t) - t0) / length))
    p = ease(PAN_CURVE, u)
    return (ax + (bx - ax) * p, ay + (by - ay) * p)


def frame_index(t: float) -> int:
    """Snap clip time ``t`` (seconds) to an integer 30 fps frame index via shared ``half_up_floor`` rule."""
    return math.floor(float(t) * FPS + 0.5 + FRAME_ROUNDING_TOL)


def join_time(seg_start: float) -> float:
    """Snap a join timestamp to the 30 fps frame grid using the shared rounding rule."""
    return frame_index(seg_start) / FPS


def _pick_zoom_through_center(
    j: float,
    h: float,
    effects: list[dict],
) -> tuple[float, float]:
    lo = j - h
    hi = j + h
    overlapping: list[tuple[float, dict]] = []
    for eff in effects:
        if eff.get("type", "zoom") != "zoom":
            continue
        es = float(eff["start"])
        ee = float(eff["end"])
        ov = min(ee, hi) - max(es, lo)
        if ov > _OVERLAP_EPS_S:
            overlapping.append((ov, eff))
    if not overlapping:
        return (0.5, 0.5)
    for _, eff in overlapping:
        if float(eff["start"]) <= j < float(eff["end"]):
            return zoom_center(eff, j)
    chosen = max(overlapping, key=lambda pair: (pair[0], -float(pair[1]["start"])))[1]
    return zoom_center(chosen, j)


def effective_transitions(segments: list[dict], effects: list[dict]) -> list[JoinTransition]:
    """Compute grid-aligned effective half-durations and fixed centers for transitions on ``segments``."""
    if len(segments) < 2:
        return []
    grid_frames = [frame_index(float(seg["start"])) for seg in segments] + [
        frame_index(float(segments[-1]["end"]))
    ]
    out: list[JoinTransition] = []
    for i in range(1, len(segments)):
        seg = segments[i]
        tr = seg.get("transition") if isinstance(seg, dict) else None
        if not isinstance(tr, dict):
            continue
        tr_type = tr.get("type")
        if tr_type not in TRANSITION_TYPES:
            raise ValueError(f"Jenis transisi '{tr_type}' tidak dikenal.")
        d = float(tr["duration"])
        left_len = max(0.0, (grid_frames[i] - grid_frames[i - 1]) / FPS)
        right_len = max(0.0, (grid_frames[i + 1] - grid_frames[i]) / FPS)
        h = min(d / 2.0, left_len / 2.0, right_len / 2.0)
        if h <= _ALPHA_EPS:
            continue
        j = grid_frames[i] / FPS
        center = _pick_zoom_through_center(j, h, effects) if tr_type in ZOOM_THROUGH_TYPES else (0.5, 0.5)
        out.append(JoinTransition(index=i, j=j, h=h, type=tr_type, center=center))
    return out


def zoom_window(scale: float, cx: float, cy: float, canvas: Canvas = DEFAULT_CANVAS) -> tuple[float, float]:
    """Compute clamped top-left corner ``(x0, y0)`` in ``canvas`` px for zoom ``scale`` at ``(cx, cy)``."""
    if scale <= 1.0:
        return (0.0, 0.0)
    w, h = canvas.width, canvas.height
    win_w = w / scale
    win_h = h / scale
    x0 = max(0.0, min(float(cx) * w - win_w / 2.0, w - win_w))
    y0 = max(0.0, min(float(cy) * h - win_h / 2.0, h - win_h))
    return (x0, y0)


def _smooth_scale(length: float, dt: float, s: float) -> float:
    curves = TABLE["zoom"]["curves"]
    r = min(float(TABLE["zoom"]["smooth_ramp"]), length / 2.0)
    if r > 0.0 and dt < r:
        return 1.0 + (s - 1.0) * ease(str(curves["smooth_in"]), dt / r)
    if r > 0.0 and dt > length - r:
        return s + (1.0 - s) * ease(str(curves["smooth_out"]), (dt - (length - r)) / r)
    return s


def _breathe_scale(u: float, s: float) -> float:
    curve = str(TABLE["zoom"]["curves"]["breathe"])
    if u < 0.5:
        return 1.0 + (s - 1.0) * ease(curve, u * 2.0)
    return s + (1.0 - s) * ease(curve, (u - 0.5) * 2.0)


def _crash_scale(length: float, dt: float, s: float) -> float:
    crash = TABLE["zoom"]["crash"]
    scale_max = float(TABLE["zoom"]["scale_max"])
    r_in = min(float(crash["ramp_in"]), length * CRASH_RAMP_MAX_FRAC)
    r_out = min(float(crash["ramp_out"]), length * CRASH_RAMP_MAX_FRAC)
    r_settle = min(float(crash["settle"]), max(0.0, length - r_in - r_out))
    s_peak = min(scale_max, 1.0 + (s - 1.0) * float(crash["overshoot"]))
    if r_in > 0.0 and dt < r_in:
        return 1.0 + (s_peak - 1.0) * ease(str(crash["curve_in"]), dt / r_in)
    if r_settle > 0.0 and dt < r_in + r_settle:
        return s_peak + (s - s_peak) * ease(str(crash["curve_settle"]), (dt - r_in) / r_settle)
    if r_out > 0.0 and dt > length - r_out:
        return s + (1.0 - s) * ease(str(crash["curve_out"]), (dt - (length - r_out)) / r_out)
    return s


def _pulse_scale(u: float, s: float) -> float:
    curves = TABLE["zoom"]["curves"]
    peak_at = float(TABLE["zoom"]["pulse"]["peak_at"])
    if u < peak_at:
        return 1.0 + (s - 1.0) * ease(str(curves["pulse_in"]), u / peak_at)
    return s + (1.0 - s) * ease(str(curves["pulse_out"]), (u - peak_at) / (1.0 - peak_at))


def zoom_block_scale(effect: dict, t: float) -> float:
    """Evaluate zoom scale for one zoom block at clip time ``t`` (1.0 outside ``[start, end)``)."""
    t0 = float(effect["start"])
    t1 = float(effect["end"])
    length = t1 - t0
    if length <= 0.0 or t < t0 or t >= t1:
        return 1.0
    s = float(effect["scale"])
    dt = t - t0
    u = dt / length
    motion = effect["motion"]
    curves = TABLE["zoom"]["curves"]
    if motion == "instant":
        return s
    if motion == "smooth":
        return _smooth_scale(length, dt, s)
    if motion == "slow":
        return 1.0 + (s - 1.0) * ease(str(curves["slow"]), u)
    if motion == "zoom_out":
        return s + (1.0 - s) * ease(str(curves["zoom_out"]), u)
    if motion == "breathe":
        return _breathe_scale(u, s)
    if motion == "crash":
        return _crash_scale(length, dt, s)
    if motion == "pulse":
        return _pulse_scale(u, s)
    raise ValueError(f"Gerak zoom '{motion}' tidak dikenal.")


def _find_active_zoom_block(effects: list[dict], t: float) -> dict | None:
    for eff in effects:
        if eff.get("type", "zoom") == "zoom" and float(eff["start"]) <= t < float(eff["end"]):
            return eff
    return None


def _triangle_alpha(t: float, j: float, h: float) -> float:
    cur = (t - (j - h)) / h if t < j else 1.0 - (t - j) / h
    return max(0.0, min(1.0, cur))


def _double_flash_alpha(t: float, j: float, h: float) -> float:
    best = 0.0
    for peak in TABLE["transition"]["double_flash_peaks"]:
        pk_center = j + float(peak["offset_frac"]) * h
        pk_half = float(peak["half_frac"]) * h
        if pk_half <= 0.0:
            continue
        val = max(0.0, 1.0 - abs(t - pk_center) / pk_half) * float(peak["amp"])
        best = max(best, val)
    return max(0.0, min(1.0, best))


def _dip_snap_alpha(t: float, j: float, h: float) -> float:
    tr_cfg = TABLE["transition"]
    cut_start = j - h * float(tr_cfg["dip_snap_cut_frac"])
    if t < cut_start:
        return 0.0
    if t < j:
        return 1.0
    out = 1.0 - ease(str(tr_cfg["dip_snap_curve"]), (t - j) / h)
    return max(0.0, min(1.0, out))


def _blur_through_values(t: float, j: float, h: float) -> tuple[float, float]:
    bt = TABLE["transition"]["blur_through"]
    if t < j:
        p = ease(str(bt["curve_in"]), (t - (j - h)) / h)
    else:
        p = 1.0 - ease(str(bt["curve_out"]), (t - j) / h)
    p = max(0.0, min(1.0, p))
    return 1.0 + p * (float(bt["scale_max"]) - 1.0), p * float(bt["blur_max_px"])


def _glitch_values(t: float, j: float, h: float) -> tuple[float, float]:
    g_cfg = TABLE["transition"]["glitch"]
    p = _triangle_alpha(t, j, h)
    cur_alpha = float(g_cfg["flash_alpha"]) if p > float(g_cfg["flash_threshold"]) else 0.0
    return p, cur_alpha


def _zoom_through_scale(tr: JoinTransition, t: float, zt_max: float, zt_curves: dict) -> float:
    if t < tr.j:
        u = (t - (tr.j - tr.h)) / tr.h
        return 1.0 + (zt_max - 1.0) * ease(str(zt_curves["in"]), u)
    u = (t - tr.j) / tr.h
    return zt_max + (1.0 - zt_max) * ease(str(zt_curves["out"]), u)


def _eval_one_transition(tr: JoinTransition, t: float) -> _TransitionSample:
    tr_cfg = TABLE["transition"]
    zt_max = float(tr_cfg["zoom_through_scale"])
    zt_curves = tr_cfg["zoom_through_curves"]
    colors = tr_cfg["colors"]
    if tr.type == "zoom_through":
        return _TransitionSample(scale=_zoom_through_scale(tr, t, zt_max, zt_curves), center=tr.center)
    if tr.type == "flash_zoom":
        peak = float(tr_cfg["flash_zoom_alpha_peak"])
        return _TransitionSample(
            scale=_zoom_through_scale(tr, t, zt_max, zt_curves),
            center=tr.center,
            color=colors[tr.type],
            alpha=_triangle_alpha(t, tr.j, tr.h) * peak,
        )
    if tr.type == "double_flash":
        return _TransitionSample(color=colors[tr.type], alpha=_double_flash_alpha(t, tr.j, tr.h))
    if tr.type == "warm_flash":
        peak = float(tr_cfg["warm_flash_alpha_peak"])
        return _TransitionSample(color=colors[tr.type], alpha=_triangle_alpha(t, tr.j, tr.h) * peak)
    if tr.type == "dip_snap":
        return _TransitionSample(color=colors[tr.type], alpha=_dip_snap_alpha(t, tr.j, tr.h))
    if tr.type == "blur_through":
        cur_scale, cur_blur = _blur_through_values(t, tr.j, tr.h)
        return _TransitionSample(scale=cur_scale, blur=cur_blur)
    if tr.type == "glitch":
        cur_glitch, cur_alpha = _glitch_values(t, tr.j, tr.h)
        return _TransitionSample(color=colors[tr.type], alpha=cur_alpha, glitch=cur_glitch)
    return _TransitionSample(color=colors[tr.type], alpha=_triangle_alpha(t, tr.j, tr.h))


def _eval_transition_state(
    t: float,
    effects: list[dict],
    segments: list[dict],
    center: tuple[float, float],
) -> tuple[float, tuple[float, float], str | None, float, float, float]:
    tr_scale = 1.0
    color: str | None = None
    alpha = 0.0
    blur = 0.0
    glitch = 0.0

    for tr in effective_transitions(segments, effects):
        if not (tr.j - tr.h <= t < tr.j + tr.h):
            continue
        sample = _eval_one_transition(tr, t)
        tr_scale *= sample.scale
        if sample.center is not None:
            center = sample.center
        if sample.alpha > _ALPHA_EPS and sample.alpha >= alpha:
            alpha = sample.alpha
            color = sample.color
        blur = max(blur, sample.blur)
        glitch = max(glitch, sample.glitch)
    return tr_scale, center, color, alpha, blur, glitch


def video_effect_state(
    t: float, effects: list[dict], segments: list[dict], canvas: Canvas = DEFAULT_CANVAS
) -> VideoEffectState:
    """Evaluate combined zoom + transition state at clip time ``t``."""
    active_block = _find_active_zoom_block(effects, t)
    block_scale = zoom_block_scale(active_block, t) if active_block is not None else 1.0
    base_center = zoom_center(active_block, t) if active_block is not None else (0.5, 0.5)
    tr_scale, (cx, cy), color, alpha, blur, glitch = _eval_transition_state(
        t, effects, segments, base_center
    )
    total_scale = block_scale * tr_scale
    x0, y0 = zoom_window(total_scale, cx, cy, canvas)
    return VideoEffectState(
        scale=total_scale,
        x0=x0,
        y0=y0,
        color=color,
        alpha=alpha,
        blur=blur,
        glitch=glitch,
    )
