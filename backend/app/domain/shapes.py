"""Shared vector shape geometry for ASS rendering and fixture export (V15c)."""
from __future__ import annotations

import json
import math
from functools import lru_cache
from typing import Any

from app.core.config import REPO_DIR

SHAPES_PATH = REPO_DIR / "shared" / "shapes.json"

SHAPE_KINDS: tuple[str, ...] = ("rect", "ellipse", "line", "arrow", "check", "cross", "star")
HOLLOW_KINDS: tuple[str, ...] = ("rect", "ellipse")


@lru_cache
def _load_table() -> dict[str, Any]:
    return json.loads(SHAPES_PATH.read_text(encoding="utf-8"))


_TABLE = _load_table()
SHAPE_DEFAULTS: dict[str, dict[str, Any]] = {
    k: dict(v) for k, v in _TABLE["defaults"].items()
}


def _round_half_up(value: float) -> int:
    """Round half toward +infinity to match JavaScript Math.round on non-negative coords."""
    return int(math.floor(value + 0.5))


def shape_contours(
    kind: str,
    w: int,
    h: int,
    *,
    hollow: bool = False,
    outline_width: int = 0,
) -> list[list[tuple[Any, ...]]]:
    """Return integer contours in box ``0..w x 0..h`` using ``m``/``l``/``b`` commands."""
    if kind not in SHAPE_KINDS:
        raise ValueError(f"Bentuk tidak dikenal: '{kind}'.")
    if hollow and kind not in HOLLOW_KINDS:
        raise ValueError(f"Bentuk '{kind}' tidak mendukung mode tanpa isi.")
    if w < 1 or h < 1:
        raise ValueError("Ukuran bentuk harus positif.")
    if outline_width < 0:
        raise ValueError("Tebal tepi tidak boleh negatif.")

    r = _round_half_up
    t = int(outline_width)
    has_inner = hollow and (w - 2 * t > 0) and (h - 2 * t > 0)

    if kind in ("rect", "line"):
        outer: list[tuple[Any, ...]] = [
            ("m", 0, 0),
            ("l", w, 0),
            ("l", w, h),
            ("l", 0, h),
        ]
        if has_inner:
            inner: list[tuple[Any, ...]] = [
                ("m", t, t),
                ("l", t, h - t),
                ("l", w - t, h - t),
                ("l", w - t, t),
            ]
            return [outer, inner]
        return [outer]

    if kind == "ellipse":
        kappa = float(_TABLE["ellipse_kappa"])
        cx, cy = w / 2.0, h / 2.0
        rx, ry = w / 2.0, h / 2.0
        kx, ky = rx * kappa, ry * kappa
        outer = [
            ("m", r(cx), 0),
            ("b", r(cx + kx), 0, w, r(cy - ky), w, r(cy)),
            ("b", w, r(cy + ky), r(cx + kx), h, r(cx), h),
            ("b", r(cx - kx), h, 0, r(cy + ky), 0, r(cy)),
            ("b", 0, r(cy - ky), r(cx - kx), 0, r(cx), 0),
        ]
        if has_inner:
            rx_in, ry_in = rx - t, ry - t
            kx_in, ky_in = rx_in * kappa, ry_in * kappa
            inner = [
                ("m", r(cx), t),
                ("b", r(cx - kx_in), t, t, r(cy - ky_in), t, r(cy)),
                ("b", t, r(cy + ky_in), r(cx - kx_in), h - t, r(cx), h - t),
                ("b", r(cx + kx_in), h - t, w - t, r(cy + ky_in), w - t, r(cy)),
                ("b", w - t, r(cy - ky_in), r(cx + kx_in), t, r(cx), t),
            ]
            return [outer, inner]
        return [outer]

    pts = _TABLE["polygons"][kind]
    scaled = [(r(float(px) * w), r(float(py) * h)) for px, py in pts]
    contour: list[tuple[Any, ...]] = [("m", scaled[0][0], scaled[0][1])]
    contour.extend(("l", x, y) for x, y in scaled[1:])
    return [contour]


def ass_drawing(contours: list[list[tuple[Any, ...]]]) -> str:
    """Serialize contours into an ASS ``\\p1`` drawing string."""
    tokens: list[str] = []
    for contour in contours:
        prev_op: str | None = None
        for cmd in contour:
            op = cmd[0]
            if op != prev_op:
                tokens.append(op)
                prev_op = op
            tokens.extend(str(int(v)) for v in cmd[1:])
    return " ".join(tokens)
