"""Shared sticker keyframe table and state evaluator (V15e)."""
from __future__ import annotations

import json
from dataclasses import dataclass
from functools import lru_cache

from app.core.config import REPO_DIR
from app.domain.canvas import DEFAULT_CANVAS, Canvas
from app.domain.text_animation import duration, fit_in_out, state_at
from app.domain.video_effects import ease

STICKER_KEYFRAMES_PATH = REPO_DIR / "shared" / "sticker_keyframes.json"
ANIM_EPS_S = 1e-4


@lru_cache
def _load_table() -> dict:
    return json.loads(STICKER_KEYFRAMES_PATH.read_text(encoding="utf-8"))


KF_TABLE: dict = _load_table()
MAX_KEYFRAMES: int = int(KF_TABLE["max_per_sticker"])
KEYFRAME_EASES: tuple[str, ...] = tuple(KF_TABLE["eases"])
DEFAULT_EASE: str = str(KF_TABLE["default_ease"])
MIN_GAP_S: float = float(KF_TABLE["min_gap_s"])
PLAYHEAD_TOL_S: float = float(KF_TABLE["playhead_tol_s"])


@dataclass(frozen=True)
class KeyframeState:
    x: float
    y: float
    scale: float
    opacity: float


@dataclass(frozen=True)
class StickerState:
    cx_px: float
    cy_px: float
    size_px: float
    opacity: float


def _check_ease(name: str) -> str:
    if name not in KEYFRAME_EASES:
        raise ValueError(f"Kurva keyframe '{name}' tidak dikenal.")
    return name


def keyframe_state(keyframes: list[dict], u: float) -> KeyframeState:
    """Evaluate interpolated sticker keyframe state at relative time ``u = t - start``."""
    if not keyframes:
        raise ValueError("Daftar keyframe stiker kosong.")
    ordered = sorted(keyframes, key=lambda item: float(item["t"]))
    first = ordered[0]
    if u <= float(first["t"]):
        return KeyframeState(
            x=float(first["x"]),
            y=float(first["y"]),
            scale=float(first["scale"]),
            opacity=float(first["opacity"]),
        )
    last = ordered[-1]
    if u >= float(last["t"]):
        return KeyframeState(
            x=float(last["x"]),
            y=float(last["y"]),
            scale=float(last["scale"]),
            opacity=float(last["opacity"]),
        )
    for k0, k1 in zip(ordered, ordered[1:]):
        t0 = float(k0["t"])
        t1 = float(k1["t"])
        if t0 <= u < t1:
            span = t1 - t0
            raw_p = (u - t0) / span if span > 0.0 else 1.0
            ease_name = _check_ease(str(k0.get("ease", DEFAULT_EASE)))
            p = ease(ease_name, raw_p)
            return KeyframeState(
                x=float(k0["x"]) + (float(k1["x"]) - float(k0["x"])) * p,
                y=float(k0["y"]) + (float(k1["y"]) - float(k0["y"])) * p,
                scale=float(k0["scale"]) + (float(k1["scale"]) - float(k0["scale"])) * p,
                opacity=float(k0["opacity"]) + (float(k1["opacity"]) - float(k0["opacity"])) * p,
            )
    return KeyframeState(
        x=float(last["x"]),
        y=float(last["y"]),
        scale=float(last["scale"]),
        opacity=float(last["opacity"]),
    )


def _anim_deltas(start: float, end: float, anim: dict | None, t: float) -> tuple[float, float, float, float]:
    if not isinstance(anim, dict):
        return (0.0, 0.0, 1.0, 1.0)
    in_type = str(anim.get("in") or "none")
    out_type = str(anim.get("out") or "none")
    shown = max(0.0, end - start)
    if shown <= ANIM_EPS_S or (in_type == "none" and out_type == "none"):
        return (0.0, 0.0, 1.0, 1.0)
    d_in, d_out = fit_in_out(shown, in_type, out_type)
    if in_type != "none" and d_in > ANIM_EPS_S and t < start + d_in:
        full_in = duration("in", in_type)
        u = max(0.0, min(1.0, (t - start) / d_in))
        st = state_at("in", in_type, u * full_in)
        return (st.dx, st.dy, st.scale, st.opacity)
    if out_type != "none" and d_out > ANIM_EPS_S and t >= end - d_out:
        full_out = duration("out", out_type)
        u = max(0.0, min(1.0, (t - (end - d_out)) / d_out))
        st = state_at("out", out_type, u * full_out)
        return (st.dx, st.dy, st.scale, st.opacity)
    return (0.0, 0.0, 1.0, 1.0)


def sticker_state(overlay: dict, t: float, canvas: Canvas = DEFAULT_CANVAS) -> StickerState:
    """Evaluate stacked sticker state (keyframes + V15c in/out animation) at clip time ``t``."""
    start = float(overlay["start"])
    end = float(overlay["end"])
    style = overlay.get("style") or {}
    base_size = float(style.get("size", 160))
    base_opacity = float(style.get("opacity", 1.0))
    kfs = style.get("keyframes")
    if isinstance(kfs, list) and kfs:
        kf = keyframe_state(kfs, float(t) - start)
        x, y, kf_scale, kf_op = kf.x, kf.y, kf.scale, kf.opacity
    else:
        x = float(overlay["x"])
        y = float(overlay["y"])
        kf_scale = 1.0
        kf_op = 1.0

    dx, dy, anim_scale, anim_op = _anim_deltas(start, end, style.get("animation"), float(t))
    return StickerState(
        cx_px=x * canvas.width + dx,
        cy_px=y * canvas.height + dy,
        size_px=base_size * kf_scale * anim_scale,
        opacity=base_opacity * kf_op * anim_op,
    )
