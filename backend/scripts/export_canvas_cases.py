"""Generate shared/canvas_cases.json: canvas-dependent values the editor must reproduce (V20a).

Run from ``backend/``: ``uv run python -m scripts.export_canvas_cases``. One function per group of cases.
"""
from __future__ import annotations

import json
import math
import re
from collections.abc import Iterator
from itertools import product

from app.core.config import REPO_DIR
from app.domain.canvas import CANVASES, Canvas, hook_max_chars, scale_offset_y
from app.domain.sticker_keyframes import sticker_state
from app.domain.video_effects import zoom_window
from app.pipeline.ass_v2 import _hook_max_width
from app.pipeline.layout_filters import SegmentGeometry, layout_filter

OUT_PATH = REPO_DIR / "shared" / "canvas_cases.json"

OFFSETS_Y = (-900, -333, 0, 146, 260, 420, 800)
HOOK_SIZES = (60, 84, 126, 160)
SOURCES = ((1920, 1080), (1280, 720), (1080, 1920), (1440, 1080))
# Narrower than 9:16, so the pre-V20 "face_crop" falls back to the whole picture on a blurred background.
LEGACY_FALLBACK_SOURCE = (600, 1920)
# 9:16 effects and stickers have their own files (video_effect_cases, sticker_keyframe_cases).
EFFECT_ASPECTS = ("1:1", "16:9", "2.39:1")
ZOOM_INPUTS = ((1.0, 0.5, 0.5), (1.3, 0.5, 0.5), (1.6, 0.2, 0.8), (2.0, 0.0, 1.0))
STICKERS = (
    {"start": 1.0, "end": 5.0, "x": 0.25, "y": 0.5, "style": {"size": 160, "opacity": 1.0}},
    {"start": 1.0, "end": 5.0, "x": 0.8, "y": 0.1,
     "style": {"size": 160, "opacity": 1.0, "animation": {"in": "rise", "out": "slide_left"}}},
    {"start": 1.0, "end": 5.0, "x": 0.5, "y": 0.5, "style": {"size": 160, "opacity": 1.0, "keyframes": [
        {"t": 0.0, "x": 0.1, "y": 0.9, "scale": 1.0, "opacity": 1.0, "ease": "linear"},
        {"t": 3.0, "x": 0.9, "y": 0.2, "scale": 1.0, "opacity": 1.0, "ease": "linear"}]}},
)
STICKER_TIMES = (1.1, 2.5, 4.9)
FIT_PARAMS = ({}, {"y": 0.5}, {"y": 0.5, "scale": 0.5}, {"y": 0.5, "scale": 1.5})
# Float error leaves these sizes a hair off a rounding tie, so any tie tolerance on the editor side picks another size.
NEAR_TIE_FRAMING = (
    ("4:3", "fit_blur", {"y": 0.0, "scale": 0.7}, 1920, 1080),
    ("3:4", "fit_blur", {"y": 0.1, "scale": 1.14}, 1080, 1350),
    ("21:9", "face_crop", {"x": 0.4, "zoom": 2.0}, 1078, 1920),
)

SPLIT_SOURCES = ((1920, 1080), (1280, 720), (1080, 1920))
SPLIT_PEOPLE = (
    ((0.25, 0.4, 1.5), (1.0, 0.0, 6.0)),
    ((0.1, 0.5, 1.0), (0.5, 0.45, 2.5), (0.93, 0.6, 3.0)),
)

_CROP_RE = re.compile(r"crop=(\d+):(\d+):(\d+):(\d+),scale=\d+:\d+")
_FIT_RE = re.compile(r"scale=(\d+):(-?\d+)(?:,setsar=1)?\[fgs0\]")
_OVERLAY_RE = re.compile(r"overlay=([^:\[]+):([^:\[]+)")
_PART_RE = re.compile(r"crop=(\d+):(\d+):(\d+):(\d+),scale=(\d+):(\d+)")
_CENTRED_RE = re.compile(r"\((?:W-w|H-h)\)/2([+-]\d+)?")


def _r6(value: float) -> float:
    return round(value, 6) + 0.0


def _scaled_height(value: str, width: int, src_w: int, src_h: int) -> int:
    """Height ffmpeg gives ``scale=width:value``; ``-2`` is the nearest even height, ties rounded up."""
    if value != "-2":
        return int(value)
    return math.floor(width * src_h / (2 * src_w) + 0.5) * 2


def _overlay_offset(expr: str, canvas_side: int, picture_side: int) -> float:
    centred = _CENTRED_RE.fullmatch(expr)
    if centred is None:
        return float(expr)
    return (canvas_side - picture_side) / 2 + int(centred.group(1) or 0)


def picture_placement(canvas: Canvas, layout: str, params: dict, src_w: int, src_h: int) -> dict:
    """Canvas position of the whole source picture, read back from the filter string the renderer uses."""
    chain = layout_filter(SegmentGeometry(layout, params, src_w, src_h), "in", "out", canvas=canvas)
    crop = _CROP_RE.fullmatch(chain.removeprefix("[in]").removesuffix("[out]").removesuffix(",setsar=1"))
    if crop is not None:
        cw, ch, cx, cy = (int(group) for group in crop.groups())
        scale_x, scale_y = canvas.width / cw, canvas.height / ch
        return {"kind": "crop", "x": _r6(-cx * scale_x), "y": _r6(-cy * scale_y),
                "w": _r6(src_w * scale_x), "h": _r6(src_h * scale_y)}
    size, position = _FIT_RE.search(chain), _OVERLAY_RE.search(chain)
    if size is None or position is None:
        raise ValueError(f"Filter tidak dikenali: {chain}")
    width = int(size.group(1))
    height = _scaled_height(size.group(2), width, src_w, src_h)
    return {"kind": "fit", "x": _r6(_overlay_offset(position.group(1), canvas.width, width)),
            "y": _r6(_overlay_offset(position.group(2), canvas.height, height)),
            "w": float(width), "h": float(height)}


def _offset_cases() -> list[dict]:
    return [
        {"aspect": canvas.id, "offset_y": offset, "expected": scale_offset_y(offset, canvas)}
        for canvas, offset in product(CANVASES.values(), OFFSETS_Y)
    ]


def _hook_cases() -> list[dict]:
    return [
        {"aspect": canvas.id, "size": size, "expected": hook_max_chars(_hook_max_width(size), canvas)}
        for canvas, size in product(CANVASES.values(), HOOK_SIZES)
    ]


def _framing_inputs() -> Iterator[tuple[str, dict]]:
    for x, zoom, focus_y in product((0.0, 0.37, 1.0), (1.0, 1.7), (None, 0.0, 1.0)):
        yield "face_crop", {"x": x, "zoom": zoom, **({} if focus_y is None else {"focus_y": focus_y})}
    for layout, params in product(("fit_blur", "fit_solid"), FIT_PARAMS):
        yield layout, params


def _framing_cases() -> list[dict]:
    inputs = []
    for canvas in CANVASES.values():
        sources = (*SOURCES, LEGACY_FALLBACK_SOURCE) if canvas.legacy_framing else SOURCES
        for (src_w, src_h), (layout, params) in product(sources, _framing_inputs()):
            inputs.append((canvas.id, layout, params, src_w, src_h))
    return [
        {"aspect": aspect, "layout": layout, "params": params, "src_w": src_w, "src_h": src_h,
         "expected": picture_placement(CANVASES[aspect], layout, params, src_w, src_h)}
        for aspect, layout, params, src_w, src_h in (*inputs, *NEAR_TIE_FRAMING)
    ]


def _zoom_cases() -> list[dict]:
    return [
        {"aspect": aspect, "scale": scale, "cx": cx, "cy": cy,
         "expected": [_r6(value) for value in zoom_window(scale, cx, cy, CANVASES[aspect])]}
        for aspect, (scale, cx, cy) in product(EFFECT_ASPECTS, ZOOM_INPUTS)
    ]


def _sticker_cases() -> list[dict]:
    out = []
    for aspect, overlay, t in product(EFFECT_ASPECTS, STICKERS, STICKER_TIMES):
        state = sticker_state(overlay, t, CANVASES[aspect])
        out.append({"aspect": aspect, "overlay": overlay, "t": t, "expected": [_r6(state.cx_px), _r6(state.cy_px)]})
    return out


def _split_parts(canvas: Canvas, people: list[dict], src_w: int, src_h: int) -> list[dict]:
    """Canvas box and source window of every person, read back from the filter string the renderer uses."""
    chain = layout_filter(SegmentGeometry("people_split", {"people": people}, src_w, src_h), "in", "out", canvas=canvas)
    parts, offset = [], 0
    for found in _PART_RE.finditer(chain):
        cw, ch, cx, cy, part_w, part_h = (int(group) for group in found.groups())
        corner = [offset, 0] if canvas.is_wide else [0, offset]
        parts.append({"part": [*corner, part_w, part_h], "crop": [cx, cy, cw, ch]})
        offset += part_w if canvas.is_wide else part_h
    return parts


def _people_split_cases() -> list[dict]:
    out = []
    for canvas, (src_w, src_h), rows in product(CANVASES.values(), SPLIT_SOURCES, SPLIT_PEOPLE):
        people = [{"x": x, "y": y, "zoom": zoom} for x, y, zoom in rows]
        out.append({"aspect": canvas.id, "people": people, "src_w": src_w, "src_h": src_h,
                    "expected": _split_parts(canvas, people, src_w, src_h)})
    return out


def build_cases() -> dict[str, list[dict]]:
    return {
        "offset_y": _offset_cases(),
        "hook_max_chars": _hook_cases(),
        "framing": _framing_cases(),
        "zoom_window": _zoom_cases(),
        "sticker_center": _sticker_cases(),
        "people_split": _people_split_cases(),
    }


def _dump(groups: dict[str, list[dict]]) -> str:
    """One case per line: hundreds of cases stay readable and diffs stay small."""
    blocks = (
        f"  {json.dumps(name)}: [\n" + ",\n".join(f"    {json.dumps(case)}" for case in cases) + "\n  ]"
        for name, cases in groups.items()
    )
    return "{\n" + ",\n".join(blocks) + "\n}\n"


def main() -> None:
    OUT_PATH.write_text(_dump(build_cases()), encoding="utf-8", newline="\n")


if __name__ == "__main__":
    main()
