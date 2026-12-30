"""Cards with somebody cut out of the picture (V23)."""
import math

import cv2
import numpy as np

from app.domain.cover import FrameBase
from app.pipeline import bumper_art as art
from app.pipeline.ass_bumper import TextArea, TextLook
from app.pipeline.bumper_scenes.common import (
    WHITE,
    area,
    by_shape,
    faces,
    flat,
    main_color,
    moving,
    readable_on,
    shade,
    short_side,
    write,
    written_shade,
)
from app.pipeline.bumper_scenes.types import CardInput, CardScene, Layer, PicturePlace
from app.pipeline.caption_layout import cap_height
from app.pipeline.person_cutout import sticker
from app.pipeline.text_box import BoxRect

_OUTLINE_DIVISOR = 70
_VISIBLE = 0.16  # alpha from which a pixel counts as the person
_MAX_WIDTH = 1.6  # of the canvas: wider cut-outs, such as only the lower edge of somebody, stay lower
_HIDDEN_EDGE_PX = 4  # kept outside the canvas, so that a cut edge never shows
_OVERLAP = 0.3  # part of a capital that the head may hide in "text behind"
_DARK_EDGE = "#140003"
_DISCS = ((0.9, 0.08), (0.6, 0.18), (0.3, 0.32))  # radius in shorter sides, share of white


def _extent(marked: np.ndarray) -> slice:
    found = np.flatnonzero(marked)
    return slice(int(found[0]), int(found[-1]) + 1)


def _visible_columns(cutout: np.ndarray, columns: slice, scale: float, left: float, limits: tuple[float, float]) -> slice:
    """``columns`` without the part that ends outside ``limits`` on the canvas: a person enlarged three times would
    otherwise need gigabytes. ``left`` is where the first column is drawn."""
    first = max(columns.start, columns.start + math.floor((limits[0] - left) / scale))
    last = min(columns.stop, columns.start + math.ceil((limits[1] - left) / scale))
    marked = (cutout[:, max(0, first):last] > _VISIBLE).any(axis=0)
    if not marked.any():
        return columns
    found = _extent(marked)
    return slice(first + found.start, first + found.stop)


def _person(inp: CardInput, height: float, centre_x: float, outline_px: int) -> tuple[Layer, BoxRect | None]:
    """The person standing on the lower edge, ``height`` tall and around ``centre_x`` (shares of the canvas).
    The zoom of the picture makes the person larger, its horizontal position moves them."""
    canvas, base = inp.canvas, inp.spec.pictures[0]
    marked = inp.cutout > _VISIBLE
    rows, columns = _extent(marked.any(axis=1)), _extent(marked.any(axis=0))
    fit = min(height * canvas.height / (rows.stop - rows.start), _MAX_WIDTH * canvas.width / (columns.stop - columns.start))
    scale = fit * base.zoom
    middle = (centre_x if base.x is None else base.x) * canvas.width
    start, whole_left = columns.start, middle - (columns.stop - columns.start) * scale / 2
    outside = outline_px + _HIDDEN_EDGE_PX
    columns = _visible_columns(inp.cutout, columns, scale, whole_left, (-outside, canvas.width + outside))
    size = max(1, round((columns.stop - columns.start) * scale)), max(1, round((rows.stop - rows.start) * scale))
    way = cv2.INTER_AREA if scale < 1 else cv2.INTER_CUBIC
    picture = cv2.resize(inp.pictures[0][rows, columns], size, interpolation=way)
    alpha = np.clip(cv2.resize(inp.cutout[rows, columns], size, interpolation=way), 0, 1)
    cut = sticker(picture, alpha, outline_px)
    edge = (cut.shape[1] - size[0]) / 2
    x = whole_left + (columns.start - start) * scale
    y = canvas.height - size[1]
    face = base.face if isinstance(base, FrameBase) else None
    placed = None
    if face is not None:
        source_h, source_w = inp.cutout.shape
        placed = BoxRect(x + (face.x0 * source_w - columns.start) * scale, y + (face.y0 * source_h - rows.start) * scale,
                         (face.x1 - face.x0) * source_w * scale, (face.y1 - face.y0) * source_h * scale)
    source = PicturePlace(0, middle / canvas.width, 0.5, can_move_x=True, can_move_y=False)
    return Layer(cut, x - edge, y - edge, moving(inp, "slide", 0.0, 0.4, dy=height), source), placed


def stiker_orang(inp: CardInput) -> CardScene:
    canvas, color = inp.canvas, main_color(inp)
    centre = by_shape(canvas, (0.5, 0.62), (0.5, 0.62), (0.72, 0.55))
    rays = art.sunburst((canvas.width, canvas.height), (centre[0] * canvas.width, centre[1] * canvas.height), color)
    person, face = _person(inp, by_shape(canvas, 0.58, 0.62, 0.9), centre[0], short_side(canvas) // _OUTLINE_DIVISOR)
    box = area(canvas, by_shape(canvas, (0.0, 0.08, 1.0, 0.38), (0.0, 0.05, 1.0, 0.35), (0.06, 0.12, 0.47, 0.88)))
    text = write(inp, TextArea(box, by_shape(canvas, "center", "center", "left"), "middle", 0.6 * canvas.height, 3),
                 TextLook(color=readable_on(color), small_color=readable_on(color), shadow=False), 0.15)
    return CardScene(layers=(Layer(rays, 0, 0), person, *text.logo), text_ass=text.ass, text_rect=text.rect,
                     faces=faces(face))


def teks_belakang(inp: CardInput) -> CardScene:
    canvas = inp.canvas
    person, face = _person(inp, by_shape(canvas, 0.55, 0.6, 0.68), 0.5, 0)
    top = area(canvas, (0.0, 0.0, 1.0, 1.0))
    # The person may be made so large that nothing is left above the head; the text then stays at the top.
    room = max(0.15 * canvas.height, person.y - top.y)
    place = TextArea(BoxRect(top.x, top.y, top.w, room), "center", "bottom", 0.42 * canvas.height, by_shape(canvas, 3, 2, 1))
    text = write(inp, place, delay=0.0, small=False, brand=False)
    if text.placed.main is not None:
        down = _OVERLAP * cap_height(text.placed.main.family, text.placed.main.size)
        if face is not None:
            down = min(down, max(0.0, face.y - person.y))
        lower = TextArea(BoxRect(top.x, top.y + down, top.w, room), "center", "bottom", place.main_h, place.rows)
        text = write(inp, lower, TextLook(shadow=False), 0.0, small=False, brand=False)
    note_box = area(canvas, by_shape(canvas, (0.0, 0.69, 1.0, 0.95), (0.0, 0.78, 1.0, 1.0), (0.0, 0.76, 1.0, 1.0)))
    note = write(inp, TextArea(note_box, "center", "bottom", 0.0), delay=0.4, main=False)
    layers = (Layer(flat(canvas, main_color(inp)), 0, 0), shade(canvas, 0.3, 1.1, 0.9, _DARK_EDGE))
    return CardScene(layers=layers, text_ass=text.ass, text_rect=text.rect or note.rect, faces=faces(face),
                     front_layers=(person, *written_shade(inp, note, 0.6, 1.0, 0.9), *note.logo), front_ass=note.ass)


def part_dua(inp: CardInput) -> CardScene:
    canvas, color, short = inp.canvas, main_color(inp), short_side(inp.canvas)
    centre = by_shape(canvas, (0.5, 0.7), (0.5, 0.7), (0.72, 0.62))
    background = art.discs((canvas.width, canvas.height), (centre[0] * canvas.width, centre[1] * canvas.height),
                           [(radius * short, art.mixed(color, WHITE, share)) for radius, share in _DISCS], color)
    person, face = _person(inp, by_shape(canvas, 0.53, 0.58, 0.86), centre[0], short // _OUTLINE_DIVISOR)
    box = area(canvas, by_shape(canvas, (0.0, 0.08, 1.0, 0.43), (0.0, 0.05, 1.0, 0.39), (0.06, 0.12, 0.47, 0.88)))
    text = write(inp, TextArea(box, by_shape(canvas, "center", "center", "left"), "middle", 0.38 * canvas.height, 2),
                 TextLook(color=readable_on(color), small_color=readable_on(color)), 0.15)
    return CardScene(layers=(Layer(background, 0, 0), person, *text.logo), text_ass=text.ass, text_rect=text.rect,
                     faces=faces(face))
