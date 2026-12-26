"""Shared text animation table and evaluator (V15a)."""
from __future__ import annotations

import json
import math
from dataclasses import dataclass
from functools import lru_cache
from typing import Literal

from app.core.config import REPO_DIR

ANIMATIONS_PATH = REPO_DIR / "shared" / "text_animations.json"

AnimKind = Literal["word", "active", "in", "out"]


@lru_cache
def _load_table() -> dict:
    return json.loads(ANIMATIONS_PATH.read_text(encoding="utf-8"))


_TABLE = _load_table()
WORD_TYPES: tuple[str, ...] = tuple(_TABLE["lists"]["word"])
ACTIVE_TYPES: tuple[str, ...] = tuple(_TABLE["lists"]["active"])
IN_TYPES: tuple[str, ...] = tuple(_TABLE["lists"]["in"])
OUT_TYPES: tuple[str, ...] = tuple(_TABLE["lists"]["out"])


@dataclass(frozen=True)
class AnimState:
    scale: float = 1.0
    dx: float = 0.0
    dy: float = 0.0
    rotate: float = 0.0
    opacity: float = 1.0
    blur: float = 0.0
    chars: int | None = None
    sweep: float | None = None


_DEFAULTS: dict[str, float] = {
    "scale": 1.0,
    "dx": 0.0,
    "dy": 0.0,
    "rotate": 0.0,
    "opacity": 1.0,
    "blur": 0.0,
}


def ease_curve(name: str, u: float) -> float:
    """Evaluate a named easing curve clamped to ``[0, 1]`` (unknown names fall back to linear)."""
    u = max(0.0, min(1.0, u))
    if name == "easeOutCubic":
        return 1.0 - (1.0 - u) ** 3
    if name == "easeInCubic":
        return u ** 3
    if name == "easeInOutSine":
        return 0.5 - math.cos(math.pi * u) / 2.0
    if name == "bounce":
        return 1.0 - (1.0 - u) ** 2
    return u


def duration(
    kind: AnimKind,
    type: str,
    *,
    chars: int = 0,
    gap: float | None = None,
) -> float:
    """Return animation duration in seconds for ``kind`` and ``type``."""
    if type == "none":
        return 0.0
    spec = _TABLE[kind][type]
    special = spec.get("special")
    if special == "typewriter":
        d = max(0, chars) * float(spec["per_char"])
        if "max" in spec:
            d = min(d, float(spec["max"]))
        if gap is not None:
            d = min(d, max(0.0, gap))
        return d
    if special == "sweep":
        return max(0.0, gap) if gap is not None else float(spec["duration"])
    d = float(spec["duration"])
    if kind == "active" and gap is not None:
        d = min(d, max(0.0, gap))
    return d


def _typewriter_state(t: float, d: float, chars: int) -> AnimState:
    if t < 0:
        visible = 0
    elif d <= 0 or t >= d:
        visible = max(0, chars)
    else:
        visible = int((t / d) * max(0, chars))
    return AnimState(chars=visible)


def _sweep_state(t: float, d: float) -> AnimState:
    if t < 0:
        progress = 0.0
    elif d <= 0 or t >= d:
        progress = 1.0
    else:
        progress = t / d
    return AnimState(sweep=progress)


def _interp_keyframes(kfs: list[dict], prop: str, default: float, u: float, easing: str) -> float:
    pts = [(float(kf["at"]), float(kf[prop])) for kf in kfs if prop in kf]
    if not pts:
        return default
    if u <= pts[0][0]:
        return pts[0][1]
    if u >= pts[-1][0]:
        return pts[-1][1]
    for (a0, v0), (a1, v1) in zip(pts, pts[1:]):
        if a0 <= u <= a1:
            seg_u = (u - a0) / (a1 - a0) if a1 > a0 else 1.0
            return v0 + (v1 - v0) * ease_curve(easing, seg_u)
    return default


def _eval_keyframe_state(spec: dict, kind: AnimKind, t: float, d: float) -> AnimState:
    if d <= 0 or t >= d:
        if kind != "out":
            return AnimState()
        u = 1.0
    elif t < 0:
        u = 0.0
    else:
        u = t / d
    kfs = spec["keyframes"]
    easing = spec["easing"]
    values = {prop: _interp_keyframes(kfs, prop, default, u, easing) for prop, default in _DEFAULTS.items()}
    return AnimState(**values)


def state_at(
    kind: AnimKind,
    type: str,
    t: float,
    *,
    chars: int = 0,
    gap: float | None = None,
) -> AnimState:
    """Evaluate animation state at ``t`` seconds since animation start."""
    if type == "none":
        return AnimState()
    spec = _TABLE[kind][type]
    special = spec.get("special")
    d = duration(kind, type, chars=chars, gap=gap)

    if special == "typewriter":
        return _typewriter_state(t, d, chars)
    if special == "sweep":
        return _sweep_state(t, d)
    if special == "dim":
        return AnimState(opacity=1.0)
    return _eval_keyframe_state(spec, kind, t, d)


def fit_in_out(
    shown: float,
    in_type: str,
    out_type: str,
    in_chars: int = 0,
) -> tuple[float, float]:
    """Scale in/out durations proportionally if their sum exceeds ``shown``."""
    d_in = duration("in", in_type, chars=in_chars)
    d_out = duration("out", out_type)
    total = d_in + d_out
    if total <= 0 or total <= shown:
        return d_in, d_out
    ratio = max(0.0, shown) / total
    return d_in * ratio, d_out * ratio
