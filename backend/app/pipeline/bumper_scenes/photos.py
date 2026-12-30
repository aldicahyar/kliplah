"""Cards that are one large picture with text on it (V23)."""
from dataclasses import replace

import cv2

from app.domain.bumper_layout import shape_of
from app.domain.canvas import Canvas
from app.pipeline import bumper_art as art
from app.pipeline.ass_bumper import TextArea, TextLook
from app.pipeline.bumper_scenes.common import (
    FULL,
    accent_color,
    area,
    band,
    by_shape,
    corner_brand,
    faces,
    main_color,
    middle_of,
    moving,
    photo,
    readable_on,
    short_side,
    slot,
    slow_zoom,
    turned_around,
    write,
    written_shade,
)
from app.pipeline.bumper_scenes.types import CardInput, CardScene, Layer
from app.pipeline.text_box import BoxRect

_BAND_ANGLE = 4.0
_BAND_WIDTH = 1.2  # of the canvas, so that its turned ends stay outside
_BAND_PADDING = 0.05  # of the shorter side
_QUICK_ZOOM = 0.35
_DUOTONE_DARK, _DUOTONE_LIGHT = "#18084A", "#FFE2BE"
_RING_WIDTH_DIVISOR = 55
_LOWEST_TEXT = 0.66  # of the height, where the text below a ring starts at the latest
_FACE_WIDTH = 0.75  # of its height, when nobody was found
_BUBBLE_ANGLE = -2.0
_BUBBLE_PADDING, _BUBBLE_RADIUS, _BUBBLE_TAIL = 0.07, 0.07, 0.08  # of the shorter side
_BUBBLE_TAIL_AT = 0.67
_BUBBLE_DIM = 0.85
_BUBBLE_LOWEST, _BUBBLE_MIN_ROOM = 0.8, 0.18  # of the height, for a bubble below the face
_EYES = 0.4  # of the height of a face
_MIN_BRAND_HEIGHT = 0.1  # of the shorter side


def foto_penuh(inp: CardInput) -> CardScene:
    canvas = inp.canvas
    place = slot(canvas, FULL, by_shape(canvas, (0.33, 0.5, 0.29), (0.33, 0.5, 0.3), (0.42, 0.72, 0.4)))
    picture, face = photo(inp, 0, place, slow_zoom())
    box = area(canvas, by_shape(canvas, (0.0, 0.5, 1.0, 1.0), (0.0, 0.54, 1.0, 1.0), (0.0, 0.63, 1.0, 1.0)))
    text = write(inp, TextArea(box, "center", "bottom", 0.3 * canvas.height, by_shape(canvas, 3, 3, 2)),
                 TextLook(color=main_color(inp)))
    return CardScene(layers=(picture, *written_shade(inp, text, 0.4, 0.85, 0.95), *text.logo), text_ass=text.ass,
                     text_rect=text.rect, faces=faces(face))


def zoom_wajah(inp: CardInput) -> CardScene:
    canvas, short = inp.canvas, short_side(inp.canvas)
    place = slot(canvas, FULL, by_shape(canvas, (0.42, 0.5, 0.31), (0.48, 0.5, 0.35), (0.52, 0.72, 0.38)))
    picture, face = photo(inp, 0, place, moving(inp, "zoom", 0.05, 0.45, amount=_QUICK_ZOOM))
    color, padding = main_color(inp), _BAND_PADDING * short
    box = area(canvas, by_shape(canvas, (0.0, 0.55, 1.0, 1.0), (0.0, 0.66, 1.0, 1.0), (0.0, 0.7, 1.0, 1.0)))
    text = write(inp, TextArea(box, "center", "bottom", 0.16 * canvas.height, 2, padding),
                 TextLook(color=readable_on(color), small_color=readable_on(color), shadow=False, angle=_BAND_ANGLE), 0.3,
                 brand=shape_of(canvas) == "tall")
    corner = None if shape_of(canvas) == "tall" else corner_brand(inp)
    strips = ()
    if text.rect is not None:
        strip = band(text.rect, _BAND_WIDTH * canvas.width, padding, color, _BAND_ANGLE)
        strips = (Layer(strip.picture, strip.x, strip.y, moving(inp, "slide", 0.1, 0.35, dx=1.0)),)
    logo, corner_ass = (text.logo, None) if corner is None else (corner.logo, corner.ass)
    return CardScene(layers=(picture, *strips, *logo), text_ass=text.ass, front_ass=corner_ass, text_rect=text.rect,
                     faces=faces(face))


def dua_warna(inp: CardInput) -> CardScene:
    canvas = inp.canvas
    place = slot(canvas, FULL, by_shape(canvas, (0.38, 0.5, 0.3), (0.4, 0.5, 0.31), (0.5, 0.72, 0.45)))
    picture, face = photo(inp, 0, place, slow_zoom(),
                          lambda shown: art.duotone(shown, _DUOTONE_DARK, main_color(inp), _DUOTONE_LIGHT))
    box = area(canvas, by_shape(canvas, (0.0, 0.53, 1.0, 1.0), (0.0, 0.56, 1.0, 1.0), (0.06, 0.12, 0.48, 0.9)))
    text = write(inp, TextArea(box, by_shape(canvas, "center", "center", "left"),
                               by_shape(canvas, "bottom", "bottom", "middle"), 0.6 * canvas.height, 3))
    return CardScene(layers=(picture, *text.logo), text_ass=text.ass, text_rect=text.rect, faces=faces(face))


def majalah(inp: CardInput) -> CardScene:
    canvas = inp.canvas
    place = slot(canvas, FULL, by_shape(canvas, (0.33, 0.5, 0.5), (0.32, 0.5, 0.53), (0.46, 0.7, 0.5)))
    picture, face = photo(inp, 0, place, slow_zoom(0.03))
    align = by_shape(canvas, "center", "center", "left")
    title_box = area(canvas, by_shape(canvas, (0.08, 0.08, 0.92, 0.32), (0.08, 0.08, 0.92, 0.35), (0.07, 0.14, 0.48, 0.62)))
    title = write(inp, TextArea(title_box, align, by_shape(canvas, "top", "top", "middle"), title_box.h, 2),
                  TextLook(color=main_color(inp)), small=False, brand=False)
    note_box = area(canvas, by_shape(canvas, (0.08, 0.7, 0.92, 0.93), (0.08, 0.72, 0.92, 0.93), (0.07, 0.65, 0.48, 0.92)))
    note = write(inp, TextArea(note_box, align, "bottom", 0.0), TextLook(small_color=accent_color(inp)), 0.4, main=False)
    line = Layer(art.frame_line((canvas.width, canvas.height), short_side(canvas) // 28,
                                max(3, short_side(canvas) // 160), main_color(inp)), 0, 0, moving(inp, "fade", 0.0, 0.3))
    return CardScene(layers=(picture, *written_shade(inp, note, 0.55, 1.0, 0.85), line, *note.logo),
                     text_ass=title.ass, front_ass=note.ass, text_rect=title.rect or note.rect, faces=faces(face))


def lingkar_sorot(inp: CardInput) -> CardScene:
    canvas = inp.canvas
    place = slot(canvas, FULL, by_shape(canvas, (0.28, 0.5, 0.33), (0.28, 0.5, 0.33), (0.36, 0.7, 0.45)))
    picture, face = photo(inp, 0, place)
    ring_px = max(5, short_side(canvas) // _RING_WIDTH_DIVISOR)
    # A picture from a file has no known face: the ring stays at its usual place and the picture can be moved.
    height = place.face_h * place.h
    target = face or BoxRect(place.face_x * place.w - _FACE_WIDTH * height / 2, place.face_y * place.h - height / 2,
                             _FACE_WIDTH * height, height)
    start = by_shape(canvas, (0.12, 0.09), (0.1, 0.08), (0.42, 0.84))
    ring = art.ring_and_arrow((canvas.width, canvas.height), target,
                              (start[0] * canvas.width, start[1] * canvas.height), main_color(inp), ring_px)
    _x, ring_y, radius = art.ring_circle(target)
    # The text starts below the ring, but a face low in the picture may not squeeze it to nothing.
    below = min(_LOWEST_TEXT, max(0.6, (ring_y + radius + 2 * ring_px) / canvas.height))
    box = area(canvas, by_shape(canvas, (0.0, below, 1.0, 1.0), (0.0, below, 1.0, 1.0), (0.06, 0.12, 0.46, 0.76)))
    text = write(inp, TextArea(box, by_shape(canvas, "center", "center", "left"),
                               by_shape(canvas, "bottom", "bottom", "middle"), 0.4 * canvas.height, 2), delay=0.2)
    background = replace(picture, picture=art.spotlight(picture.picture, target, ring_px))
    return CardScene(layers=(background, Layer(ring, 0, 0, moving(inp, "fade", 0.15, 0.35)), *text.logo),
                     text_ass=text.ass, text_rect=text.rect, faces=faces(face))


def _bubble(rect: BoxRect, short: int, color: str, *, points_up: bool) -> Layer:
    padding, tail = _BUBBLE_PADDING * short, _BUBBLE_TAIL * short
    size = round(rect.w + 2 * padding), round(rect.h + 2 * padding)
    radius = min(round(_BUBBLE_RADIUS * short), size[1] // 2 - 1)
    shape = art.bubble(size, radius, (_BUBBLE_TAIL_AT, tail), color)
    top = rect.y - padding
    if points_up:
        shape, top = shape[::-1], top - tail
    return turned_around(shape, (rect.x - padding, top), _BUBBLE_ANGLE, middle_of(rect))


def _under_the_chin(canvas: Canvas, face: BoxRect | None, above: BoxRect) -> BoxRect | None:
    """Room for the bubble below a face that is too large to leave any above its eyes."""
    if face is None or shape_of(canvas) == "wide" or face.y + _EYES * face.h >= above.y + above.h:
        return None
    top = face.y + face.h + _BUBBLE_TAIL * short_side(canvas)
    room = _BUBBLE_LOWEST * canvas.height - top
    return BoxRect(above.x, top, above.w, room) if room >= _BUBBLE_MIN_ROOM * canvas.height else None


def kotak_pesan(inp: CardInput) -> CardScene:
    canvas, short = inp.canvas, short_side(inp.canvas)
    place = slot(canvas, FULL, by_shape(canvas, (0.26, 0.5, 0.54), (0.32, 0.5, 0.63), (0.46, 0.74, 0.52)))
    picture, face = photo(inp, 0, place, slow_zoom(0.04),
                          lambda shown: cv2.convertScaleAbs(shown, alpha=_BUBBLE_DIM))
    color, padding = main_color(inp), _BUBBLE_PADDING * short
    box = area(canvas, by_shape(canvas, (0.08, 0.08, 0.92, 0.35), (0.08, 0.05, 0.92, 0.39), (0.05, 0.08, 0.52, 0.55)))
    below = _under_the_chin(canvas, face, box)
    text = write(inp, TextArea(below or box, "center", "middle" if below is None else "top", 0.13 * canvas.height, 3,
                               padding),
                 TextLook(color=readable_on(color), small_color=readable_on(color), shadow=False, angle=_BUBBLE_ANGLE),
                 0.25, brand=False)
    brand_box = area(canvas, by_shape(canvas, (0.0, 0.8, 1.0, 1.0), (0.0, 0.8, 1.0, 1.0), (0.0, 0.7, 0.5, 1.0)))
    if brand_box.h < _MIN_BRAND_HEIGHT * short:  # the apps cover the lower edge; the logo and label move up
        brand_box = BoxRect(brand_box.x, brand_box.y - 2 * _MIN_BRAND_HEIGHT * short, brand_box.w,
                            2 * _MIN_BRAND_HEIGHT * short)
    brand = write(inp, TextArea(brand_box, "center", "bottom", 0.0), main=False, small=False)
    bubbles = ()
    if text.rect is not None:
        bubble = _bubble(text.rect, short, color, points_up=below is not None)
        bubbles = (Layer(bubble.picture, bubble.x, bubble.y, moving(inp, "pop", 0.1, 0.35)),)
    return CardScene(layers=(picture, *bubbles, *brand.logo), text_ass=text.ass, front_ass=brand.ass,
                     text_rect=text.rect, faces=faces(face))

