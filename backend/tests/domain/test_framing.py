"""V20: crop window and fitted box in canvas pixels."""
from dataclasses import astuple
from itertools import product

import pytest

from app.domain.canvas import CANVASES
from app.domain.framing import area_cut, centre_window, crop_window, fit_box, split_first_size, split_part_sizes

SOURCES = [(1920, 1080), (1280, 719), (1283, 719), (1080, 1920), (607, 1081), (1440, 1080)]


@pytest.mark.parametrize("src, out, x, zoom, focus, expected", [
    ((1920, 1080), (1080, 1350), 0.5, 1.0, None, (864, 1080, 528, 0)),
    ((1920, 1080), (1920, 1080), 0.2, 1.0, None, (1920, 1080, 0, 0)),
    ((1920, 1080), (1920, 1080), 0.5, 2.0, None, (960, 540, 480, 270)),
    ((1920, 1080), (1920, 1080), 0.5, 2.0, 0.0, (960, 540, 480, 0)),
    ((1920, 1080), (2520, 1080), 0.5, 1.0, None, (1920, 822, 0, 86)),
    ((1920, 1080), (2520, 1080), 0.5, 1.0, 1.0, (1920, 822, 0, 258)),
    ((1920, 1080), (2580, 1080), 0.5, 1.0, None, (1920, 804, 0, 92)),
    ((1080, 1920), (1920, 1080), 0.5, 1.0, None, (1080, 608, 0, 437)),
    ((1080, 1920), (1080, 1080), 0.5, 1.0, None, (1080, 1080, 0, 280)),
])
def test_crop_window(src, out, x, zoom, focus, expected):
    assert astuple(crop_window(*src, *out, x, zoom, focus)) == expected


def test_source_barely_narrower_than_canvas_stays_centred():
    # 1912x1080 is 0.4% narrower than 16:9: rounding noise, not a portrait source that needs headroom.
    barely = crop_window(1912, 1080, 1920, 1080, 0.5, 2.0)
    clearly = crop_window(1440, 1080, 1920, 1080, 0.5, 2.0)
    assert barely.y == round((1080 - barely.h) / 2)
    assert clearly.y == round((1080 - clearly.h) * 0.3333)


@pytest.mark.parametrize("canvas", CANVASES.values(), ids=CANVASES)
@pytest.mark.parametrize("src", SOURCES)
def test_crop_window_stays_inside_source_and_keeps_shape(canvas, src):
    for x in (0.0, 0.37, 1.0):
        for zoom in (1.0, 1.7, 3.0):
            for focus in (None, 0.0, 1.0):
                rect = crop_window(*src, canvas.width, canvas.height, x, zoom, focus)
                assert rect.w % 2 == rect.h % 2 == 0
                assert 0 <= rect.x <= src[0] - rect.w and 0 <= rect.y <= src[1] - rect.h
                # Even rounding moves each side by at most 2 px.
                assert abs(rect.w - rect.h * canvas.width / canvas.height) <= 2 + 2 * canvas.width / canvas.height


@pytest.mark.parametrize("src, aspect, y, scale, expected", [
    ((1920, 1080), "4:5", -0.15, 1.0, (1080, 608, 0, 169)),
    ((1920, 1080), "16:9", -0.15, 1.0, (1920, 1080, 0, 0)),
    ((1920, 1080), "4:3", -0.15, 1.0, (1440, 810, 0, 0)),
    ((1920, 1080), "21:9", 0.5, 1.0, (1920, 1080, 300, 0)),
    ((1920, 1080), "16:9", -0.15, 1.5, (2880, 1620, -480, -432)),
    ((1080, 1920), "16:9", 0.0, 1.0, (608, 1080, 656, 0)),
])
def test_fit_box(src, aspect, y, scale, expected):
    assert astuple(fit_box(*src, CANVASES[aspect], y, scale)) == expected


@pytest.mark.parametrize("canvas", CANVASES.values(), ids=CANVASES)
@pytest.mark.parametrize("src", SOURCES)
def test_fit_box_never_cuts_a_picture_that_fits_nor_leaves_a_gap_beside_one_that_does_not(canvas, src):
    for y in (-0.5, -0.15, 0.0, 0.5):
        for scale in (0.5, 1.0, 1.5):
            box = fit_box(*src, canvas, y, scale)
            if box.h <= canvas.height:
                assert 0 <= box.y and box.y + box.h <= canvas.height
            else:
                assert box.y <= 0 and box.y + box.h >= canvas.height
            if scale <= 1.0:
                assert 0 <= box.x and box.x + box.w <= canvas.width


@pytest.mark.parametrize("split, total, expected", [
    (0.34, 1920, 652), (0.34, 1080, 368), (0.45, 1920, 864), (0.5, 2580, 1290), (1.0, 1080, 1078)])
def test_split_first_size(split, total, expected):
    assert split_first_size(split, total) == expected


def test_three_people_fill_the_canvas_without_gaps():
    assert split_part_sizes(3, CANVASES["9:16"]) == [(1080, 640)] * 3
    assert split_part_sizes(3, CANVASES["16:9"]) == [(640, 1080)] * 3
    for canvas, count in product(CANVASES.values(), (2, 3)):
        sizes = split_part_sizes(count, canvas)
        axis = 0 if canvas.is_wide else 1
        assert sum(size[axis] for size in sizes) == (canvas.width, canvas.height)[axis]
        assert {size[1 - axis] for size in sizes} == {(canvas.width, canvas.height)[1 - axis]}


def test_window_near_the_edge_stays_inside_the_source():
    win = centre_window(1280, 720, 1080, 960, 1.0, 0.0, 2.0)
    assert (win.x + win.w, win.y) == (1280, 0)


def test_window_is_centred_on_the_point():
    # Zoom 1 is the full 1080 px height: 1215 wide, rounded to 1216; zoom 2 halves both.
    assert astuple(centre_window(1920, 1080, 1080, 960, 0.5, 0.5, 2.0)) == (608, 540, 656, 270)


def test_picture_keeps_its_height_and_widens():
    from app.domain.framing import PixelRect

    full = PixelRect(608, 1080, 656, 0)
    cut = area_cut(full, PixelRect(1920, 1080, 0, 0), 1080, 1506)
    assert (cut.crop.h, cut.crop.y, cut.crop.w) == (1080, 0, 774)
    assert cut.box == PixelRect(1080, 1506, 0, 0)


def test_narrow_source_gets_side_bars():
    from app.domain.framing import PixelRect

    cut = area_cut(PixelRect(1080, 1920, 0, 0), PixelRect(1080, 1920, 0, 0), 1080, 1506)
    assert cut.box == PixelRect(848, 1506, 116, 0)


def test_area_cut_stays_inside_facecam_bounds():
    from app.domain.framing import PixelRect

    bounds = PixelRect(400, 300, 1000, 50)
    window = PixelRect(200, 300, 1100, 50)
    cut = area_cut(window, bounds, 1080, 500)
    assert cut.crop.x >= bounds.x and cut.crop.x + cut.crop.w <= bounds.x + bounds.w
    assert cut.crop.y >= bounds.y and cut.crop.y + cut.crop.h <= bounds.y + bounds.h
    assert cut.box.x + cut.box.w <= 1080 and cut.box.y + cut.box.h <= 500
