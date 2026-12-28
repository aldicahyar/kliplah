"""Shared vector geometry for rounded text background boxes (V19a)."""
from __future__ import annotations

import json
from dataclasses import dataclass
from functools import lru_cache

from app.core.config import REPO_DIR
from app.domain.canvas import DEFAULT_CANVAS, Canvas
from app.domain.shapes import SHAPES_PATH, _round_half_up
from app.pipeline.caption_layout import line_height, text_width

# Drawing command ("m" | "l" | "b") followed by its integer coordinates.
PathCommand = tuple[str | int, ...]
TEXT_BOX_CONFIG_PATH = REPO_DIR / "shared" / "text_box.json"


@dataclass(frozen=True)
class TextRow:
    text: str
    size: int | float
    center_y: float


@dataclass(frozen=True)
class BoxRect:
    x: float
    y: float
    w: float
    h: float


@lru_cache
def _load_text_box_config() -> dict[str, float]:
    raw = json.loads(TEXT_BOX_CONFIG_PATH.read_text(encoding="utf-8"))
    return {
        "pad_v_ratio": float(raw["pad_v_ratio"]),
        "size_tolerance_px": float(raw["size_tolerance_px"]),
        "animated_original_offset_rows": float(raw["animated_original_offset_rows"]),
    }


@lru_cache
def _ellipse_kappa() -> float:
    raw = json.loads(SHAPES_PATH.read_text(encoding="utf-8"))
    return float(raw["ellipse_kappa"])


def pad_v_ratio() -> float:
    """Return vertical-to-horizontal padding ratio calibrated against libass."""
    return _load_text_box_config()["pad_v_ratio"]


def size_tolerance_px() -> float:
    """Return measured max edge tolerance in canvas pixels between geometry and libass."""
    return _load_text_box_config()["size_tolerance_px"]


def animated_original_offset_rows() -> float:
    """Return how far an unboxed, animated original ends above the center of the first main row, in main rows."""
    return _load_text_box_config()["animated_original_offset_rows"]


def union_bounds(rects: list[BoxRect]) -> BoxRect:
    """Return the enclosing bounding rectangle of non-empty ``rects``."""
    if not rects:
        raise ValueError("rects tidak boleh kosong.")
    x0 = min(r.x for r in rects)
    y0 = min(r.y for r in rects)
    x1 = max(r.x + r.w for r in rects)
    y1 = max(r.y + r.h for r in rects)
    return BoxRect(x=x0, y=y0, w=x1 - x0, h=y1 - y0)


def text_box_rects(
    rows: list[TextRow],
    family: str,
    padding: int,
    width_mode: str,
    center_x: float | None = None,
    canvas: Canvas = DEFAULT_CANVAS,
) -> list[BoxRect]:
    """Compute canvas-space background box rectangles for explicit ``rows``, centered on ``canvas`` by default."""
    if not rows:
        return []
    pad_v = _round_half_up(padding * pad_v_ratio())
    if width_mode == "full":
        top = min(row.center_y - (line_height(family, row.size) + 2 * pad_v) / 2.0 for row in rows)
        bottom = max(row.center_y + (line_height(family, row.size) + 2 * pad_v) / 2.0 for row in rows)
        return [BoxRect(x=0.0, y=top, w=float(canvas.width), h=bottom - top)]
    middle_x = canvas.width / 2.0 if center_x is None else center_x
    rects: list[BoxRect] = []
    for row in rows:
        w = text_width(row.text, family, row.size) + 2 * padding
        h = line_height(family, row.size) + 2 * pad_v
        rects.append(BoxRect(x=middle_x - w / 2.0, y=row.center_y - h / 2.0, w=w, h=h))
    return rects


def _rounded_rect_cw(x0: int, y0: int, x1: int, y1: int, radius: float, kappa: float) -> list[PathCommand]:
    rad = min(max(0.0, radius), min(x1 - x0, y1 - y0) / 2.0)
    if rad == 0.0:
        return [("m", x0, y0), ("l", x1, y0), ("l", x1, y1), ("l", x0, y1)]
    r = _round_half_up
    ctrl = rad * (1.0 - kappa)
    return [
        ("m", r(x0 + rad), y0),
        ("l", r(x1 - rad), y0),
        ("b", r(x1 - ctrl), y0, x1, r(y0 + ctrl), x1, r(y0 + rad)),
        ("l", x1, r(y1 - rad)),
        ("b", x1, r(y1 - ctrl), r(x1 - ctrl), y1, r(x1 - rad), y1),
        ("l", r(x0 + rad), y1),
        ("b", r(x0 + ctrl), y1, x0, r(y1 - ctrl), x0, r(y1 - rad)),
        ("l", x0, r(y0 + rad)),
        ("b", x0, r(y0 + ctrl), r(x0 + ctrl), y0, r(x0 + rad), y0),
    ]


def _rounded_rect_ccw(x0: int, y0: int, x1: int, y1: int, radius: float, kappa: float) -> list[PathCommand]:
    rad = min(max(0.0, radius), min(x1 - x0, y1 - y0) / 2.0)
    if rad == 0.0:
        return [("m", x0, y0), ("l", x0, y1), ("l", x1, y1), ("l", x1, y0)]
    r = _round_half_up
    ctrl = rad * (1.0 - kappa)
    return [
        ("m", r(x0 + rad), y0),
        ("b", r(x0 + ctrl), y0, x0, r(y0 + ctrl), x0, r(y0 + rad)),
        ("l", x0, r(y1 - rad)),
        ("b", x0, r(y1 - ctrl), r(x0 + ctrl), y1, r(x0 + rad), y1),
        ("l", r(x1 - rad), y1),
        ("b", r(x1 - ctrl), y1, x1, r(y1 - ctrl), x1, r(y1 - rad)),
        ("l", x1, r(y0 + rad)),
        ("b", x1, r(y0 + ctrl), r(x1 - ctrl), y0, r(x1 - rad), y0),
    ]


def box_contours(
    rects: list[BoxRect],
    radius: int,
    filled: bool,
    outline_width: int,
) -> list[list[PathCommand]]:
    """Return integer contours relative to ``union_bounds(rects)``; clamps ``radius`` per rect to ``min(w, h) / 2``."""
    if not rects:
        return []
    r = _round_half_up
    kappa = _ellipse_kappa()
    bounds = union_bounds(rects)
    if filled:
        return [
            _rounded_rect_cw(
                r(rect.x - bounds.x),
                r(rect.y - bounds.y),
                r(rect.x + rect.w - bounds.x),
                r(rect.y + rect.h - bounds.y),
                float(radius),
                kappa,
            )
            for rect in rects
        ]
    uw = r(bounds.w)
    uh = r(bounds.h)
    outer_r = min(max(0.0, float(radius)), min(uw, uh) / 2.0)
    contours = [_rounded_rect_cw(0, 0, uw, uh, outer_r, kappa)]
    thickness = max(0, int(outline_width))
    # Reverse-wound inner contour punches out the ring under the nonzero fill rule.
    if thickness > 0 and uw - 2 * thickness > 0 and uh - 2 * thickness > 0:
        inner_r = max(0.0, outer_r - thickness)
        contours.append(_rounded_rect_ccw(thickness, thickness, uw - thickness, uh - thickness, inner_r, kappa))
    return contours
