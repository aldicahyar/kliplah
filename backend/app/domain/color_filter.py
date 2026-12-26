"""Shared color filter table, YUV tv-range math, and ffmpeg lutyuv chain builder (V15b)."""
from __future__ import annotations

import json
import math
from dataclasses import dataclass
from functools import lru_cache

from app.core.config import REPO_DIR

COLOR_FILTERS_PATH = REPO_DIR / "shared" / "color_filters.json"
FILTER_KEYS = ("brightness", "contrast", "saturation", "temperature")
NEUTRAL: dict[str, int] = dict.fromkeys(FILTER_KEYS, 0)


@dataclass(frozen=True)
class Preset:
    id: str
    label: str
    values: dict[str, int]


@lru_cache
def _load_table() -> dict:
    return json.loads(COLOR_FILTERS_PATH.read_text(encoding="utf-8"))


_TABLE = _load_table()
_CONSTS = _TABLE["constants"]
K_BRIGHTNESS: float = float(_CONSTS["k_brightness"])
K_CONTRAST: float = float(_CONSTS["k_contrast"])
K_TEMPERATURE: float = float(_CONSTS["k_temperature"])

PRESETS: tuple[Preset, ...] = tuple(
    Preset(
        id=str(p["id"]),
        label=str(p["label"]),
        values={k: int(p["values"][k]) for k in FILTER_KEYS},
    )
    for p in _TABLE["presets"]
)


def _round_half_away(x: float) -> int:
    return math.floor(x + 0.5) if x >= 0 else -math.floor(-x + 0.5)


def is_neutral(values: dict | None) -> bool:
    """Return True when ``values`` is None or all four filter channels are 0."""
    if values is None:
        return True
    return all(int(values.get(k, 0)) == 0 for k in FILTER_KEYS)


def resolve_filter(seg_color: dict | None, clip_filter: dict) -> dict | None:
    """Resolve effective filter values for a segment, returning None when neutral."""
    if seg_color is None:
        resolved = {k: int(clip_filter.get(k, 0)) for k in FILTER_KEYS}
    else:
        mode = seg_color.get("mode")
        if mode == "none":
            return None
        if mode == "custom":
            resolved = {k: int(seg_color.get(k, 0)) for k in FILTER_KEYS}
        else:
            raise ValueError(f"Mode warna bagian tidak dikenal: {mode!r}")
    return None if is_neutral(resolved) else resolved


def _channel_affine(values: dict) -> tuple[float, float, float, float, float]:
    b = float(values.get("brightness", 0)) / 100.0
    c = float(values.get("contrast", 0)) / 100.0
    s = float(values.get("saturation", 0)) / 100.0
    t = float(values.get("temperature", 0)) / 100.0

    scale_y = 1.0 + K_CONTRAST * c
    off_y = 219.0 * K_BRIGHTNESS * b
    scale_uv = 1.0 + s
    off_u = -224.0 * K_TEMPERATURE * t
    off_v = 224.0 * K_TEMPERATURE * t
    return scale_y, off_y, scale_uv, off_u, off_v


def apply_yuv_raw(y: int, u: int, v: int, values: dict) -> tuple[int, int, int]:
    """Compute unclipped rounded 8-bit YUV values for ``values``."""
    scale_y, off_y, scale_uv, off_u, off_v = _channel_affine(values)
    y_val = _round_half_away((y - 125.5) * scale_y + 125.5 + off_y)
    u_val = _round_half_away((u - 128.0) * scale_uv + 128.0 + off_u)
    v_val = _round_half_away((v - 128.0) * scale_uv + 128.0 + off_v)
    return y_val, u_val, v_val


def apply_yuv(y: int, u: int, v: int, values: dict) -> tuple[int, int, int]:
    """Apply 8-bit tv-range color filter and clip to nominal bounds (16..235 / 16..240)."""
    yr, ur, vr = apply_yuv_raw(y, u, v, values)
    return (
        max(16, min(235, yr)),
        max(16, min(240, ur)),
        max(16, min(240, vr)),
    )


def _fmt_num(x: float) -> str:
    clean = 0.0 if abs(x) < 1e-12 else x
    return f"{clean:.10g}"


def _fmt_signed(x: float) -> str:
    clean = 0.0 if abs(x) < 1e-12 else x
    return f"{clean:+.10g}"


def lutyuv_filter(values: dict) -> str:
    """Build ffmpeg ``lutyuv=y='...':u='...':v='...'`` matching ``apply_yuv``."""
    scale_y, off_y, scale_uv, off_u, off_v = _channel_affine(values)
    y_expr = f"clip(round((val-125.5)*{_fmt_num(scale_y)}+125.5{_fmt_signed(off_y)}),16,235)"
    u_expr = f"clip(round((val-128)*{_fmt_num(scale_uv)}+128{_fmt_signed(off_u)}),16,240)"
    v_expr = f"clip(round((val-128)*{_fmt_num(scale_uv)}+128{_fmt_signed(off_v)}),16,240)"
    return f"lutyuv=y='{y_expr}':u='{u_expr}':v='{v_expr}'"
