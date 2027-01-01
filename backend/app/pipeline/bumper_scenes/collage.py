"""Cards that put one or more pictures beside or above their text (V23)."""
import math
from dataclasses import replace

import numpy as np

from app.domain.cover import crop_pixel_rect
from app.pipeline import bumper_art as art
from app.pipeline.ass_bumper import TextArea, TextLook, mark_ass
from app.pipeline.bumper_scenes.common import (
    FULL,
    WHITE,
    Written,
    accent_color,
    area,
    band,
    by_shape,
    corner_brand,
    faces,
    flat,
    main_color,
    moving,
    photo,
    readable_on,
    short_side,
    slot,
    slow_zoom,
    write,
    written_shade,
)
from app.pipeline.bumper_scenes.types import CardInput, CardScene, Layer
from app.pipeline.text_box import BoxRect

_BLACK = "#000000"
_GAP_DIVISOR = 60  # space between pictures, of the shorter side
_LINE_DIVISOR = 50
_SLANT = 1 / 14  # of the height, how far the dividing line of "belah dua" leans
_SLANT_WIDE = 1 / 16  # the same for pictures side by side, of the width
_BAND_PADDING = (0.06, 0.04)  # of the shorter side
_PHOTO_ANGLE = -5.0
_PAPER_RATIO = 1.12  # height / width of the printed photo
_PAPER_SIDE, _PAPER_BOTTOM = 0.062, 0.24  # white edges, in picture widths and heights
_PAPER_INK = "#222222"
_PLAY_COLOR, _PLAY_SIZE = "#E5191F", 0.14  # diameter, of the shorter side
_MARK, _MARK_FONT, _MARK_HEIGHT = "“", "Anton", 0.42  # capital height, of the shorter side
_MARK_SPACE = 0.19  # room the mark itself takes, of the shorter side
_BACKDROP_LIGHT, _BACKDROP_DARK = 0.6, 0.45


def _split_tall(inp: CardInput) -> tuple[tuple[Layer, ...], tuple[BoxRect, ...], float]:
    canvas = inp.canvas
    width, height, lean = canvas.width, canvas.height, _SLANT
    first, first_face = photo(inp, 0, slot(canvas, (0.0, 0.0, 1.0, 0.5 + lean), (0.36, 0.5, 0.36)))
    second, second_face = photo(inp, 1, slot(canvas, (0.0, 0.5 - lean, 1.0, 1.0), (0.36, 0.5, 0.56)),
                                moving(inp, "slide", dx=1.0))
    bottom = first.picture.shape[0]
    upper = bottom - 2 * lean * height
    shape = art.cut_shape(first.picture, [(0, 0), (width, 0), (width, upper), (0, bottom)])
    line = _line(inp, (0, bottom), (width, upper))
    layers = second, replace(first, picture=shape, motion=moving(inp, "slide", dx=-1.0)), line
    return layers, faces(first_face, second_face), math.degrees(math.atan2(2 * lean * height, width))


def _split_wide(inp: CardInput) -> tuple[tuple[Layer, ...], tuple[BoxRect, ...], float]:
    canvas = inp.canvas
    lean = _SLANT_WIDE
    first, first_face = photo(inp, 0, slot(canvas, (0.0, 0.0, 0.5 + lean, 1.0), (0.36, 0.45, 0.4)))
    second, second_face = photo(inp, 1, slot(canvas, (0.5 - lean, 0.0, 1.0, 1.0), (0.36, 0.56, 0.4)),
                                moving(inp, "slide", dy=1.0))
    right = first.picture.shape[1]
    lower = right - 2 * lean * canvas.width
    shape = art.cut_shape(first.picture, [(0, 0), (right, 0), (lower, canvas.height), (0, canvas.height)])
    line = _line(inp, (right, 0), (lower, canvas.height))
    return (second, replace(first, picture=shape, motion=moving(inp, "slide", dy=-1.0)), line), faces(first_face, second_face), 0.0


def _line(inp: CardInput, start: tuple[float, float], end: tuple[float, float]) -> Layer:
    """The white border between two pictures."""
    canvas = inp.canvas
    half = short_side(canvas) / _LINE_DIVISOR / 2
    length = math.dist(start, end)
    across = (start[1] - end[1]) / length * half, (end[0] - start[0]) / length * half
    points = [(start[0] + across[0], start[1] + across[1]), (end[0] + across[0], end[1] + across[1]),
              (end[0] - across[0], end[1] - across[1]), (start[0] - across[0], start[1] - across[1])]
    return Layer(art.drawn_shape((canvas.width, canvas.height), points, WHITE), 0, 0, moving(inp, "fade", 0.2, 0.2))


def belah_dua(inp: CardInput) -> CardScene:
    canvas, short, color = inp.canvas, short_side(inp.canvas), main_color(inp)
    layers, found, angle = by_shape(canvas, _split_tall, _split_wide, _split_wide)(inp)
    side, padding = (share * short for share in _BAND_PADDING)
    box = area(canvas, by_shape(canvas, (0.12, 0.37, 0.88, 0.6), (0.08, 0.68, 0.92, 1.0), (0.18, 0.68, 0.82, 1.0)))
    text = write(inp, TextArea(box, "center", by_shape(canvas, "middle", "bottom", "bottom"), 0.12 * canvas.height, 2,
                               padding),
                 TextLook(color=readable_on(color), small_color=readable_on(color), shadow=False, angle=angle), 0.35,
                 brand=False)
    corner = corner_brand(inp)
    strips = ()
    if text.rect is not None:
        strip = band(text.rect, text.rect.w + 2 * side, padding, color, angle)
        strips = (Layer(strip.picture, strip.x, strip.y, moving(inp, "pop", 0.25, 0.3)),)
    return CardScene(layers=(Layer(flat(canvas, _BLACK), 0, 0), *layers, *strips, *corner.logo), text_ass=text.ass,
                     front_ass=corner.ass, text_rect=text.rect, faces=found)


def _three_rows(inp: CardInput) -> CardScene:
    canvas, color = inp.canvas, main_color(inp)
    lower = area(canvas, FULL)
    lower_edge = (lower.y + lower.h) / canvas.height
    text = write(inp, TextArea(area(canvas, (0.0, lower_edge - 0.17, 1.0, 1.0)), "center", "middle",
                               0.16 * canvas.height, 2),
                 TextLook(color=readable_on(color), small_color=readable_on(color), shadow=False), 0.35)
    end = lower_edge - 0.19 if text else 1.0
    gap = short_side(canvas) / _GAP_DIVISOR / canvas.height
    height = (end - 2 * gap) / 3
    layers, found = [Layer(flat(canvas, WHITE), 0, 0)], []
    for i in range(3):
        top = i * (height + gap)
        picture, face = photo(inp, i, slot(canvas, (0.0, top, 1.0, top + height), (0.6, 0.5, 0.48)),
                              moving(inp, "slide", i * 0.12, 0.3, dx=(-1.0) ** i))
        layers.append(picture)
        found.append(face)
    if text:
        top = round((end + gap) * canvas.height)
        layers.append(Layer(flat(canvas, color)[top:], 0, top))
    return CardScene(layers=(*layers, *text.logo), text_ass=text.ass, text_rect=text.rect, faces=faces(*found))


def _three_columns(inp: CardInput) -> CardScene:
    canvas = inp.canvas
    gap = short_side(canvas) / _GAP_DIVISOR / canvas.width
    width = (1 - 2 * gap) / 3
    layers, found = [Layer(flat(canvas, WHITE), 0, 0)], []
    for i in range(3):
        left = i * (width + gap)
        picture, face = photo(inp, i, slot(canvas, (left, 0.0, left + width, 1.0), (0.34, 0.5, 0.4)),
                              moving(inp, "slide", i * 0.12, 0.3, dy=(-1.0) ** i))
        layers.append(picture)
        found.append(face)
    text = write(inp, TextArea(area(canvas, (0.0, 0.66, 1.0, 1.0)), "center", "bottom", 0.2 * canvas.height, 2),
                 delay=0.35)
    return CardScene(layers=(*layers, *written_shade(inp, text, 0.5, 0.95, 0.9), *text.logo), text_ass=text.ass,
                     text_rect=text.rect, faces=faces(*found))


def tiga_momen(inp: CardInput) -> CardScene:
    return by_shape(inp.canvas, _three_rows, _three_columns, _three_columns)(inp)


def kumpulan_momen(inp: CardInput) -> CardScene:
    canvas, color = inp.canvas, main_color(inp)
    box = area(canvas, by_shape(canvas, (0.0, 0.58, 1.0, 1.0), (0.0, 0.64, 1.0, 1.0), (0.55, 0.12, 0.95, 0.88)))
    text = write(inp, TextArea(box, by_shape(canvas, "center", "center", "left"), "middle", 0.3 * canvas.height, 2),
                 TextLook(color=readable_on(color), small_color=readable_on(color), shadow=False), 0.3)
    gap = short_side(canvas) / _GAP_DIVISOR
    end = by_shape(canvas, (1.0, 0.56), (1.0, 0.62), (0.5, 1.0)) if text else (1.0, 1.0)
    width, height = (end[0] * canvas.width - 3 * gap) / 2, (end[1] * canvas.height - 3 * gap) / 2
    layers, found = [Layer(flat(canvas, color), 0, 0)], []
    for i in range(4):
        left, top = gap + (i % 2) * (width + gap), gap + (i // 2) * (height + gap)
        shares = (left / canvas.width, top / canvas.height, (left + width) / canvas.width, (top + height) / canvas.height)
        picture, face = photo(inp, i, slot(canvas, shares, (0.42, 0.5, 0.45)), moving(inp, "pop", i * 0.08, 0.3))
        layers.append(picture)
        found.append(face)
    return CardScene(layers=(*layers, *text.logo), text_ass=text.ass, text_rect=text.rect, faces=faces(*found))


def _backdrop(inp: CardInput, brightness: float) -> Layer:
    canvas = inp.canvas
    picture, base = inp.pictures[0], inp.spec.pictures[0]
    if base.crop is not None:
        height, width = picture.shape[:2]
        crop = crop_pixel_rect(base.crop, width, height)
        picture = picture[crop.y : crop.y + crop.h, crop.x : crop.x + crop.w]
    return Layer(art.blurred_backdrop(picture, (canvas.width, canvas.height), brightness), 0, 0)


def polaroid(inp: CardInput) -> CardScene:
    canvas = inp.canvas
    paper_h = by_shape(canvas, min(0.5 * canvas.height, 0.78 * canvas.width * _PAPER_RATIO), 0.57 * canvas.height,
                       0.82 * canvas.height)
    paper_w = paper_h / _PAPER_RATIO
    picture_w = paper_w / (1 + 2 * _PAPER_SIDE)
    picture_h = (paper_h - _PAPER_SIDE * picture_w) / (1 + _PAPER_BOTTOM)
    x, y = by_shape(canvas, (0.5, 0.37), (0.5, 0.37), (0.29, 0.5))
    centre = x * canvas.width, y * canvas.height
    left, top = centre[0] - picture_w / 2, centre[1] - paper_h / 2 + _PAPER_SIDE * picture_w
    shares = (left / canvas.width, top / canvas.height, (left + picture_w) / canvas.width, (top + picture_h) / canvas.height)
    shown, face = photo(inp, 0, slot(canvas, shares, (0.45, 0.5, 0.45)))
    paper = art.polaroid(shown.picture, _PHOTO_ANGLE)
    print_layer = Layer(paper, centre[0] - paper.shape[1] / 2, centre[1] - paper.shape[0] / 2, moving(inp, "pop"),
                        shown.source)
    box = area(canvas, by_shape(canvas, (0.0, 0.64, 1.0, 1.0), (0.0, 0.7, 1.0, 1.0), (0.55, 0.12, 0.95, 0.88)))
    text = write(inp, TextArea(box, by_shape(canvas, "center", "center", "left"), "middle", 0.55 * canvas.height,
                               by_shape(canvas, 2, 2, 4)),
                 TextLook(color=main_color(inp)), 0.25, small=False)
    note = _handwriting(inp, centre, (paper_w, paper_h, _PAPER_BOTTOM * picture_h))
    return CardScene(layers=(_backdrop(inp, _BACKDROP_LIGHT), print_layer, *text.logo), text_ass=text.ass,
                     front_ass=note.ass, text_rect=text.rect or note.rect, faces=faces(face))


def _handwriting(inp: CardInput, centre: tuple[float, float], paper: tuple[float, float, float]) -> Written:
    """The small text on the lower edge of the paper, turned with it; ``paper`` is its width, height and lower edge."""
    width, height, edge = paper
    below, turn = (height - edge) / 2, math.radians(_PHOTO_ANGLE)
    x, y = centre[0] + below * math.sin(turn), centre[1] + below * math.cos(turn)
    # The size limit of small texts is a share of the area's height, so the area is taller than the paper edge.
    box = BoxRect(x - 0.4 * width, y - 1.2 * edge, 0.8 * width, 2.4 * edge)
    return write(inp, TextArea(box, "center", "middle", 0.0),
                 TextLook(small_color=_PAPER_INK, shadow=False, angle=_PHOTO_ANGLE), 0.4, main=False, brand=False)


def kutipan(inp: CardInput) -> CardScene:
    canvas, short, color = inp.canvas, short_side(inp.canvas), main_color(inp)
    mark_top = by_shape(canvas, 0.485, 0.42, 0.12)
    below = max(0.605, mark_top + _MARK_SPACE * short / canvas.height)
    box = area(canvas, by_shape(canvas, (0.07, below, 0.93, 1.0), (0.07, below, 0.93, 1.0), (0.05, 0.4, 0.45, 0.92)))
    text = write(inp, TextArea(box, "left", "top", 0.3 * canvas.height, 3),
                 TextLook(color=readable_on(color), small_color=readable_on(color), shadow=False), 0.2)
    if not text:
        picture, face = photo(inp, 0, slot(canvas, FULL, (0.36, 0.5, 0.4)), slow_zoom(0.04))
        return CardScene(layers=(picture,), text_ass=None, faces=faces(face))
    shares = by_shape(canvas, (0.0, 0.0, 1.0, 0.52), (0.0, 0.0, 1.0, 0.47), (0.5, 0.0, 1.0, 1.0))
    picture, face = photo(inp, 0, slot(canvas, shares, by_shape(canvas, (0.5, 0.5, 0.45), (0.5, 0.5, 0.45),
                                                                (0.42, 0.5, 0.42))), slow_zoom(0.04))
    mark = None
    if text.rect is not None:
        mark = mark_ass(_MARK, _MARK_FONT, _MARK_HEIGHT * short, (box.x, mark_top * canvas.height), accent_color(inp), canvas, inp.duration)
    return CardScene(layers=(Layer(flat(canvas, color), 0, 0), picture, *text.logo), text_ass=text.ass, front_ass=mark,
                     text_rect=text.rect, faces=faces(face))


def _with_play_button(picture: np.ndarray, short: int) -> np.ndarray:
    button = art.play_button(round(_PLAY_SIZE * short), _PLAY_COLOR)
    size, margin = button.shape[0], round(0.02 * short)
    place = slice(-size - margin, -margin), slice(-size - margin, -margin)
    share = button[..., 3:] / 255
    result = picture.copy()
    result[place] = np.round(result[place] * (1 - share) + button[..., :3] * share)
    return result


def tonton_lengkap(inp: CardInput) -> CardScene:
    canvas, short = inp.canvas, short_side(inp.canvas)
    x, y, width = by_shape(canvas, (0.5, 0.33, 0.8), (0.5, 0.29, 0.74), (0.29, 0.5, 0.46))
    height = width * canvas.width * 9 / 16 / canvas.height
    place = slot(canvas, (x - width / 2, y - height / 2, x + width / 2, y + height / 2), (0.5, 0.5, 0.46))
    shown, face = photo(inp, 0, place)
    card = art.rounded(_with_play_button(shown.picture, short), round(0.03 * short))
    box = area(canvas, by_shape(canvas, (0.0, 0.53, 1.0, 0.95), (0.0, 0.54, 1.0, 1.0), (0.56, 0.12, 0.95, 0.88)))
    text = write(inp, TextArea(box, by_shape(canvas, "center", "center", "left"), by_shape(canvas, "top", "middle", "middle"),
                               0.2 * canvas.height, 2), TextLook(color=main_color(inp)), 0.2)
    return CardScene(layers=(_backdrop(inp, _BACKDROP_DARK), replace(shown, picture=card, motion=moving(inp, "pop")), *text.logo),
                     text_ass=text.ass, text_rect=text.rect, faces=faces(face))


def _plain(inp: CardInput, background: Layer, color: str) -> CardScene:
    canvas = inp.canvas
    text = write(inp, TextArea(area(canvas, (0.08, 0.2, 0.92, 0.8)), "center", "middle", 0.3 * canvas.height, 3),
                 TextLook(color=color, small_color=color, shadow=False))
    return CardScene(layers=(background, *text.logo), text_ass=text.ass, text_rect=text.rect)


def polos_warna(inp: CardInput) -> CardScene:
    color = main_color(inp)
    return _plain(inp, Layer(flat(inp.canvas, color), 0, 0), readable_on(color))


def polos_buram(inp: CardInput) -> CardScene:
    return _plain(inp, _backdrop(inp, _BACKDROP_DARK), main_color(inp))
