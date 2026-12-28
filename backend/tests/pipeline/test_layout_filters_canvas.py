"""V20: layout filtergraphs for canvases other than 9:16, and focus_y on 9:16."""
import re

import pytest

from app.domain.canvas import CANVASES, DEFAULT_CANVAS
from app.domain.framing import fit_box
from app.pipeline.layout_filters import SegmentGeometry, layout_filter

WIDE = CANVASES["16:9"]
SRC = (1920, 1080)
SQUARE_BOX = {"x": 0.1, "y": 0.1, "w": 400 / 1920, "h": 400 / 1080}
NEW_CANVASES = [canvas for canvas in CANVASES.values() if not canvas.legacy_framing]


def chain(layout, params, canvas, src=SRC, **kwargs):
    if layout == "stack":
        kwargs = {"secondary_label": "s", "secondary_size": (1280, 720), **kwargs}
    geo = SegmentGeometry(layout, params, *src, facecam_box=SQUARE_BOX,
                          background={"type": "solid", "color": "#0A0B0C"})
    return layout_filter(geo, "a", "b", canvas=canvas, **kwargs)


@pytest.mark.parametrize("layout", ["face_crop", "gameplay_full"])
def test_fill_layouts_crop_top_and_bottom_of_a_narrower_source(layout):
    assert chain(layout, {}, CANVASES["21:9"]) == "[a]crop=1920:822:0:86,scale=2520:1080,setsar=1[b]"
    assert chain(layout, {"focus_y": 1.0}, CANVASES["21:9"]) == "[a]crop=1920:822:0:258,scale=2520:1080,setsar=1[b]"


def test_tall_source_fills_a_wide_canvas_without_blur():
    assert chain("face_crop", {}, WIDE, src=(1080, 1920)) == "[a]crop=1080:608:0:437,scale=1920:1080,setsar=1[b]"


def test_fit_blur_graph():
    assert chain("fit_blur", {}, CANVASES["4:5"], uid="3") == (
        "[a]split[bg3][fg3];"
        "[bg3]scale=1080:1350:force_original_aspect_ratio=increase,crop=1080:1350,boxblur=20:2,setsar=1[bgb3];"
        "[fg3]scale=1080:608,setsar=1[fgs3];"
        "[bgb3][fgs3]overlay=0:371[b]"
    )


def test_fit_solid_graph():
    assert chain("fit_solid", {"scale": 1.5}, WIDE) == (
        "[a]scale=2880:1620,setsar=1[fgs0];"
        "color=c=#0A0B0C:s=1920x1080:r=30[bg0];"
        "[bg0][fgs0]overlay=-480:-432:shortest=1[b]"
    )


@pytest.mark.parametrize("canvas", NEW_CANVASES, ids=lambda c: c.id)
@pytest.mark.parametrize("params", [{}, {"y": 0.5, "scale": 0.5}, {"y": -0.4, "scale": 1.5}])
@pytest.mark.parametrize("src", [(1920, 1080), (1080, 1920), (1283, 719)])
def test_fit_layouts_use_fit_box(canvas, params, src):
    for layout, default_y in (("fit_blur", 0.0), ("fit_solid", -0.15)):
        box = fit_box(*src, canvas, params.get("y", default_y), params.get("scale", 1.0))
        out = chain(layout, params, canvas, src=src)
        assert f"scale={box.w}:{box.h},setsar=1[fgs0]" in out
        assert f"overlay={box.x}:{box.y}" in out


@pytest.mark.parametrize("aspect, blur", [("16:9", "480:270"), ("4:5", "270:338"), ("2.39:1", "644:270")])
def test_fast_blur_background_is_a_quarter_of_the_canvas(aspect, blur):
    canvas = CANVASES[aspect]
    for layout in ("fit_blur", "facecam_full"):
        assert (f"scale={blur}:force_original_aspect_ratio=increase,crop={blur},boxblur=5:2,"
                f"scale={canvas.width}:{canvas.height},setsar=1") in chain(layout, {}, canvas, fast_blur=True)


def test_facecam_full_fits_the_box_not_the_source():
    out = chain("facecam_full", {}, WIDE)
    assert out.startswith("[a]crop=400:400:192:108,split[bg0][fg0];")
    assert "[fg0]scale=1080:1080,setsar=1[fgs0]" in out
    assert out.endswith("overlay=420:0[b]")


def test_facecam_gameplay_is_side_by_side_on_a_wide_canvas():
    assert chain("facecam_gameplay", {"split": 0.34}, WIDE) == (
        "[a]split[top0][bot0];"
        "[top0]crop=400:400:192:108,"
        "scale=652:1080:force_original_aspect_ratio=increase,crop=652:1080,setsar=1[tops0];"
        "[bot0]crop=1268:1080:326:0,scale=1268:1080,setsar=1[bots0];"
        "[tops0][bots0]hstack[b]"
    )


def test_facecam_gameplay_stays_stacked_on_a_square_canvas():
    out = chain("facecam_gameplay", {"split": 0.34}, CANVASES["1:1"])
    assert "crop=1080:368,setsar=1[tops0]" in out
    assert "scale=1080:712,setsar=1[bots0]" in out
    assert out.endswith("vstack[b]")


def test_gameplay_of_a_tall_source_keeps_headroom():
    out = chain("facecam_gameplay", {"split": 0.34}, WIDE, src=(1080, 1920))
    # 1080 wide at 1268:1080 is 920 tall; one third of the 1000 px left is above it.
    assert "[bot0]crop=1080:920:0:333,scale=1268:1080,setsar=1[bots0]" in out


def test_stack_direction_follows_the_canvas():
    params = {"split": 0.45}
    wide = chain("stack", params, WIDE)
    assert "scale=864:1080,setsar=1[top0]" in wide and "scale=1056:1080,setsar=1[bot0]" in wide
    assert wide.endswith("[top0][bot0]hstack[b]")
    tall = chain("stack", params, CANVASES["4:5"])
    assert "scale=1080:608,setsar=1[top0]" in tall and "scale=1080:742,setsar=1[bot0]" in tall
    assert tall.endswith("[top0][bot0]vstack[b]")


def test_stack_crops_stay_vertically_centred():
    out = chain("stack", {"split": 0.5}, WIDE, src=(1080, 1920))
    # 1080 wide at 960:1080 is 1215 -> 1216 tall (even), so 704 px are left: half of them above.
    assert out.startswith("[a]crop=1080:1216:0:352,")


@pytest.mark.parametrize("canvas", NEW_CANVASES, ids=lambda c: c.id)
@pytest.mark.parametrize("layout", [
    "face_crop", "gameplay_full", "fit_blur", "fit_solid", "facecam_gameplay", "facecam_full", "stack"])
def test_every_size_is_even_and_no_portrait_size_leaks(canvas, layout):
    for src in ((1920, 1080), (1080, 1920), (1283, 719)):
        out = chain(layout, {}, canvas, src=src, fast_blur=True)
        sizes = re.findall(r"(?:scale|crop)=(\d+):(\d+)", out) + re.findall(r":s=(\d+)x(\d+)", out)
        assert sizes and all(int(w) % 2 == int(h) % 2 == 0 for w, h in sizes)
        assert not re.search(r"scale=1080:1920|s=1080x1920", out)


def test_portrait_focus_y_moves_only_the_vertical_crop():
    assert chain("face_crop", {"zoom": 2.0}, DEFAULT_CANVAS) == "[a]crop=304:540:808:270,scale=1080:1920[b]"
    assert chain("face_crop", {"zoom": 2.0, "focus_y": 0.0}, DEFAULT_CANVAS) == (
        "[a]crop=304:540:808:0,scale=1080:1920[b]")
    assert chain("gameplay_full", {"zoom": 2.0, "focus_y": 1.0}, DEFAULT_CANVAS) == (
        "[a]crop=304:540:808:540,scale=1080:1920[b]")


@pytest.mark.parametrize("src", [(1920, 1080), (1080, 1920), (600, 1920)])
@pytest.mark.parametrize("focus_y", [0.0, 0.5, 1.0])
def test_portrait_focus_y_has_no_effect_without_vertical_room(src, focus_y):
    assert chain("face_crop", {"focus_y": focus_y}, DEFAULT_CANVAS, src=src) == chain("face_crop", {}, DEFAULT_CANVAS, src=src)


def test_canvas_defaults_to_portrait():
    geo = SegmentGeometry("fit_blur", {}, *SRC)
    assert layout_filter(geo, "a", "b") == layout_filter(geo, "a", "b", canvas=DEFAULT_CANVAS)
