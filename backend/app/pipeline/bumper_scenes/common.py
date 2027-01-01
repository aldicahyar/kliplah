"""Building blocks shared by the card designs. Places are shares of the canvas, so one design fits every shape."""
import math
from collections.abc import Callable
from dataclasses import dataclass, replace
from typing import TypeVar

import cv2
import numpy as np

from app.core.errors import AppError
from app.domain.bumper_layout import Slot, face_in_slot, shape_of, slot_crop
from app.domain.canvas import Canvas
from app.domain.cover import crop_pixel_rect
from app.domain.framing import PixelRect
from app.pipeline import bumper_art as art
from app.pipeline.ass_bumper import (
    MOVES_END_S,
    CardText,
    TextArea,
    TextLook,
    TextParts,
    card_text,
    card_text_ass,
    last_move_end,
)
from app.pipeline.bumper_scenes.types import CardInput, Layer, Motion, PicturePlace
from app.pipeline.text_box import BoxRect

T = TypeVar("T")
Shares = tuple[float, float, float, float]  # left, top, right, bottom

WHITE, INK = "#FFFFFF", "#111111"
MIN_MARGIN_PCT = 5.0
SLOW_ZOOM = 0.05
_DEEP_TO_BYTE = 257  # 65535 / 255, for PNG files with 16 bits per channel
_BRIGHT = 0.55  # brightness (0..1) from which dark text reads better than white


def by_shape(canvas: Canvas, tall: T, square: T, wide: T) -> T:
    return {"tall": tall, "square": square, "wide": wide}[shape_of(canvas)]


def short_side(canvas: Canvas) -> int:
    return min(canvas.width, canvas.height)


def readable_on(color: str) -> str:
    blue, green, red = art.bgr(color)
    return INK if (0.299 * red + 0.587 * green + 0.114 * blue) / 255 > _BRIGHT else WHITE


def area(canvas: Canvas, shares: Shares) -> BoxRect:
    """``shares`` of the canvas without the edges that the apps cover; equal margins left and right."""
    safe = canvas.safe_area_pct
    side, top, bottom = (max(MIN_MARGIN_PCT, value) / 100 for value in (
        max(safe.left, safe.right), safe.top, safe.bottom))
    left, right = max(shares[0], side), min(shares[2], 1 - side)
    upper, lower = max(shares[1], top), min(shares[3], 1 - bottom)
    return BoxRect(left * canvas.width, upper * canvas.height, (right - left) * canvas.width,
                   (lower - upper) * canvas.height)


def moving(inp: CardInput, kind: str, delay: float = 0.0, duration: float = 0.35, **values: float) -> Motion:
    """A movement, shortened on short cards so that everything still stands still in time."""
    pace = last_move_end(inp.duration) / MOVES_END_S
    return Motion(kind=kind, delay=delay * pace, duration=duration * pace, **values)


def slot(canvas: Canvas, shares: Shares, face: tuple[float, float, float]) -> Slot:
    """The place ``shares``; ``face`` is the height of the face in it and where its middle should be."""
    left, top, right, bottom = (round(value) for value in (
        shares[0] * canvas.width, shares[1] * canvas.height, shares[2] * canvas.width, shares[3] * canvas.height))
    height, x, y = face
    return Slot(left, top, right - left, bottom - top, face_x=x, face_y=y, face_h=height)


FULL: Shares = (0.0, 0.0, 1.0, 1.0)


def _zoomed(face: BoxRect, place: Slot, amount: float) -> BoxRect:
    """``face`` after its picture was enlarged around the middle of ``place``."""
    grow, centre_x, centre_y = 1 + amount, place.x + place.w / 2, place.y + place.h / 2
    return BoxRect(centre_x + (face.x - centre_x) * grow, centre_y + (face.y - centre_y) * grow,
                   face.w * grow, face.h * grow)


def _shown_part(index: int, crop: PixelRect, width: int, height: int) -> PicturePlace:
    room_x, room_y = width - crop.w, height - crop.h
    return PicturePlace(index, crop.x / room_x if room_x else 0.5, crop.y / room_y if room_y else 0.5,
                        can_move_x=room_x > 0, can_move_y=room_y > 0)


def photo(
    inp: CardInput, index: int, place: Slot, motion: Motion = Motion(),
    treat: Callable[[np.ndarray], np.ndarray] | None = None,
) -> tuple[Layer, BoxRect | None]:
    """Picture ``index`` in ``place``, and where its face is once every movement has ended."""
    picture, base = inp.pictures[index], inp.spec.pictures[index]
    height, width = picture.shape[:2]
    if base.crop is not None:
        crop = crop_pixel_rect(base.crop, width, height)
        shown = art.contain_with_blur(picture, crop, (place.w, place.h))
        layer = Layer(
            treat(shown) if treat else shown,
            place.x,
            place.y,
            motion,
            PicturePlace(index, 0.5, 0.5, can_move_x=False, can_move_y=False),
        )
        return layer, None
    grow = 1 + (motion.amount if motion.kind == "zoom" else 0.0)
    start = replace(place, face_h=place.face_h / grow, face_x=0.5 + (place.face_x - 0.5) / grow,
                    face_y=0.5 + (place.face_y - 0.5) / grow)
    crop = slot_crop(base, width, height, start)
    face = face_in_slot(base, crop, width, height, start)
    shown = art.cut(picture, crop, (place.w, place.h))
    layer = Layer(treat(shown) if treat else shown, place.x, place.y, motion,
                  _shown_part(index, crop, width, height))
    return layer, None if face is None else _zoomed(face, place, grow - 1)


def slow_zoom(amount: float = SLOW_ZOOM) -> Motion:
    return Motion("zoom", 0.0, 0.0, amount=amount)


def flat(canvas: Canvas, color: str) -> np.ndarray:
    return np.full((canvas.height, canvas.width, 3), art.bgr(color), np.uint8)


def shade(canvas: Canvas, top: float, bottom: float, strength: float, color: str = "#000000") -> Layer:
    return Layer(art.gradient((canvas.width, canvas.height), top, bottom, color, strength), 0, 0)


def main_color(inp: CardInput) -> str:
    return inp.spec.color or inp.preset.color


def accent_color(inp: CardInput) -> str:
    return inp.spec.accent_color or inp.preset.accent_color


@dataclass(frozen=True)
class Written:
    """Finished text; ``logo`` is a layer because ASS cannot show pictures."""

    placed: CardText
    ass: str | None
    logo: tuple[Layer, ...]

    @property
    def rect(self) -> BoxRect | None:
        return self.placed.text_rect

    def __bool__(self) -> bool:
        return self.ass is not None or bool(self.logo)


def _logo_picture(inp: CardInput) -> np.ndarray:
    picture = cv2.imdecode(np.fromfile(inp.logo.path, np.uint8), cv2.IMREAD_UNCHANGED)
    if picture is None:
        raise AppError("VALIDATION", "Logo tidak bisa dibaca; unggah ulang.", status=422)
    if picture.dtype == np.uint16:
        picture = np.round(picture / _DEEP_TO_BYTE).astype(np.uint8)
    if picture.ndim == 2:
        picture = cv2.cvtColor(picture, cv2.COLOR_GRAY2BGR)
    if picture.shape[2] == 3:
        picture = cv2.cvtColor(picture, cv2.COLOR_BGR2BGRA)
    picture[..., 3] = np.round(picture[..., 3] * inp.logo.opacity).astype(np.uint8)
    return picture


def write(
    inp: CardInput, place: TextArea, look: TextLook | None = None, delay: float = 0.1, *,
    main: bool = True, small: bool = True, brand: bool = True,
) -> Written:
    """The card's texts in ``place``; ``brand`` adds the logo above and the source label below them."""
    spec, preset, look = inp.spec, inp.preset, look or TextLook()
    logo = _logo_picture(inp) if brand and inp.logo is not None else None
    text = spec.text.upper() if preset.uppercase else spec.text
    placed = card_text(
        TextParts(main=text if main else "", main_font=spec.font_family or preset.font_family,
                  small=spec.small_text if small else "", small_font=preset.small_font,
                  label=inp.label if brand else None, logo_size=None if logo is None else logo.shape[1::-1]),
        place, inp.canvas)
    look = replace(look, accent_color=look.accent_color or accent_color(inp), accent_word=spec.accent_word)
    layers = ()
    if logo is not None and placed.logo_box is not None:
        box = placed.logo_box
        size = max(1, round(box.w)), max(1, round(box.h))
        layers = (Layer(cv2.resize(logo, size, interpolation=cv2.INTER_AREA), box.x, box.y, moving(inp, "fade")),)
    return Written(placed, card_text_ass(placed, look, inp.canvas, inp.duration, delay, place.align), layers)


def corner_brand(inp: CardInput) -> Written:
    """Logo and label in the upper left corner, for designs without room for them near the text."""
    place = TextArea(area(inp.canvas, (0.0, 0.0, 0.3, 0.17)), "left", "top", 0.0)
    return write(inp, place, main=False, small=False)


def faces(*found: BoxRect | None) -> tuple[BoxRect, ...]:
    return tuple(face for face in found if face is not None)


def written_shade(inp: CardInput, written: Written, top: float, bottom: float, strength: float) -> tuple[Layer, ...]:
    """A dark lower edge, only when there is something to read on it."""
    return (shade(inp.canvas, top, bottom, strength),) if written else ()


def full_picture(canvas: Canvas) -> tuple[int, int]:
    return canvas.width, canvas.height


def turned_around(picture: np.ndarray, corner: tuple[float, float], angle: float, pivot: tuple[float, float]) -> Layer:
    """A BGRA picture whose top left corner was at ``corner``, turned by ``angle`` degrees around ``pivot``."""
    middle = corner[0] + picture.shape[1] / 2 - pivot[0], corner[1] + picture.shape[0] / 2 - pivot[1]
    cos, sin = math.cos(math.radians(angle)), math.sin(math.radians(angle))
    centre = pivot[0] + middle[0] * cos + middle[1] * sin, pivot[1] - middle[0] * sin + middle[1] * cos
    result = art.turned(picture, angle)
    return Layer(result, centre[0] - result.shape[1] / 2, centre[1] - result.shape[0] / 2)


def middle_of(rect: BoxRect) -> tuple[float, float]:
    return rect.x + rect.w / 2, rect.y + rect.h / 2


def band(rect: BoxRect, width: float, padding: float, color: str, angle: float = 0.0) -> Layer:
    """A colored strip of ``width`` behind the text in ``rect``."""
    height = round(rect.h + 2 * padding)
    x, y = middle_of(rect)
    strip = np.full((height, round(width), 4), (*art.bgr(color), 255), np.uint8)
    return turned_around(strip, (x - width / 2, y - height / 2), angle, (x, y))
