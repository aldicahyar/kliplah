"""Adjust sticker keyframe relative times when blocks are front-trimmed or pieces change (V15e)."""
from __future__ import annotations

from app.domain.timeline import Piece, map_range_with_anchor, round_ms

_SHIFT_EPS_S = 1e-9


def _has_sticker_keyframes(overlay: dict) -> bool:
    if overlay.get("type") != "sticker":
        return False
    style = overlay.get("style")
    if not isinstance(style, dict):
        return False
    kfs = style.get("keyframes")
    return isinstance(kfs, list) and len(kfs) > 0


def shift_keyframes(overlay: dict, front_trim_s: float) -> dict:
    """Shift all keyframe ``t`` values backward by ``front_trim_s`` without mutating ``overlay``."""
    if not _has_sticker_keyframes(overlay) or abs(front_trim_s) <= _SHIFT_EPS_S:
        return overlay
    style = dict(overlay["style"])
    style["keyframes"] = [
        {**kf, "t": round_ms(float(kf["t"]) - front_trim_s)}
        for kf in style["keyframes"]
    ]
    return {**overlay, "style": style}


def adjust_after_remap(
    before: list[dict],
    after: list[dict],
    old: list[Piece],
    new: list[Piece],
) -> list[dict]:
    """Shift sticker keyframes by the front-trim delta of the range chosen by ``map_range_with_anchor``."""
    old_by_id = {
        item["id"]: item
        for item in before
        if isinstance(item, dict) and item.get("id") and _has_sticker_keyframes(item)
    }
    if not old_by_id:
        return after

    out: list[dict] = []
    for item in after:
        item_id = item.get("id") if isinstance(item, dict) else None
        old_item = old_by_id.get(item_id) if item_id else None
        if old_item is None or not _has_sticker_keyframes(item):
            out.append(item)
            continue
        mapped = map_range_with_anchor(float(old_item["start"]), float(old_item["end"]), old, new)
        if mapped is None:
            out.append(item)
            continue
        _, _, old_anchor = mapped
        front_trim = round_ms(old_anchor - float(old_item["start"]))
        out.append(shift_keyframes(item, front_trim))
    return out
