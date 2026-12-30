"""Where pictures sit on an intro or outro card, and which part of them shows there (V23)."""
from dataclasses import dataclass, replace
from typing import Literal

from app.domain.canvas import Canvas
from app.domain.cover import AssetBase, FrameBase
from app.domain.framing import PixelRect, clamp_pos, crop_window
from app.pipeline.text_box import BoxRect

Shape = Literal["tall", "square", "wide"]
MAX_AUTO_ZOOM = 4.0  # a small face enlarged further would only show its pixels
_SQUARE_FROM, _WIDE_FROM = 0.9, 1.2  # width / height


@dataclass(frozen=True)
class Slot:
    """A place on the card in canvas pixels, and where in it (as shares) the middle of the face should be."""

    x: int
    y: int
    w: int
    h: int
    face_x: float = 0.5
    face_y: float = 0.42
    face_h: float = 0.3


def shape_of(canvas: Canvas) -> Shape:
    ratio = canvas.width / canvas.height
    if ratio < _SQUARE_FROM:
        return "tall"
    return "square" if ratio <= _WIDE_FROM else "wide"


def _auto_zoom(base: FrameBase | AssetBase, src_w: int, src_h: int, slot: Slot) -> float:
    """Zoom that gives the face the height the design asks for."""
    face = base.face if isinstance(base, FrameBase) else None
    if face is None:
        return 1.0
    fill = max(slot.w / src_w, slot.h / src_h)
    wanted = slot.face_h * slot.h / ((face.y1 - face.y0) * src_h * fill)
    return max(1.0, min(MAX_AUTO_ZOOM, wanted))


def _offset(chosen: float | None, face_centre: float | None, face_place: float, size: int, room: int) -> int:
    """Left or top edge of the crop: the user's choice, else the face at its place, else the middle."""
    if chosen is not None:
        return clamp_pos(round(chosen * room), room)
    if face_centre is not None:
        return clamp_pos(round(face_centre - face_place * size), room)
    return room // 2


def slot_crop(base: FrameBase | AssetBase, src_w: int, src_h: int, slot: Slot) -> PixelRect:
    """Part of the picture that fills ``slot``."""
    zoom = _auto_zoom(base, src_w, src_h, slot) * base.zoom
    size = crop_window(src_w, src_h, slot.w, slot.h, 0.5, zoom, 0.5)
    face = base.face if isinstance(base, FrameBase) else None
    face_x = None if face is None else (face.x0 + face.x1) / 2 * src_w
    face_y = None if face is None else (face.y0 + face.y1) / 2 * src_h
    return replace(
        size,
        x=_offset(base.x, face_x, slot.face_x, size.w, src_w - size.w),
        y=_offset(base.focus_y, face_y, slot.face_y, size.h, src_h - size.h),
    )


def face_in_slot(
    base: FrameBase | AssetBase, crop: PixelRect, src_w: int, src_h: int, slot: Slot
) -> BoxRect | None:
    """The main face on the canvas, or ``None`` when there is none or it is outside the crop."""
    face = base.face if isinstance(base, FrameBase) else None
    if face is None:
        return None
    centre_x, centre_y = (face.x0 + face.x1) / 2 * src_w, (face.y0 + face.y1) / 2 * src_h
    if not (crop.x <= centre_x <= crop.x + crop.w and crop.y <= centre_y <= crop.y + crop.h):
        return None
    scale_x, scale_y = slot.w / crop.w, slot.h / crop.h
    return BoxRect(
        x=slot.x + (face.x0 * src_w - crop.x) * scale_x,
        y=slot.y + (face.y0 * src_h - crop.y) * scale_y,
        w=(face.x1 - face.x0) * src_w * scale_x,
        h=(face.y1 - face.y0) * src_h * scale_y,
    )
