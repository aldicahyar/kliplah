"""V20: the render command, effects, stickers and preview follow the clip's canvas."""
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from pathlib import Path

import pytest

from app.domain.canvas import CANVASES, DEFAULT_CANVAS, Canvas
from app.domain.framing import preview_size
from app.domain.sticker_keyframes import sticker_state
from app.domain.video_effects import effective_transitions, video_effect_state, zoom_window
from app.pipeline.render_v2 import PngOverlay, PreviewWindow, RenderSpec, VideoFx, build_render_command_v2
from app.pipeline.sticker_anim import sticker_filter_chain
from app.pipeline.video_effects import eval_effect_expr, zoom_exprs
from tests.pipeline.test_v20_portrait_snapshot import _full_spec, _layout_spec

OUT = Path("out/x.partial.mp4")
WINDOW = PreviewWindow(3.457, 11.457)
WIDE = CANVASES["16:9"]
OTHER_ASPECTS = [aspect for aspect in CANVASES if aspect != DEFAULT_CANVAS.id]


def full_spec(canvas: Canvas) -> RenderSpec:
    return replace(_full_spec(), canvas=canvas)


def _graph(spec: RenderSpec, window: PreviewWindow | None = None) -> str:
    cmd = build_render_command_v2(spec, OUT, window=window)
    return cmd[cmd.index("-filter_complex") + 1]


@pytest.mark.parametrize("aspect", OTHER_ASPECTS)
@pytest.mark.parametrize("window", [None, WINDOW])
def test_command_has_no_portrait_size(aspect, window):
    graph = _graph(full_spec(CANVASES[aspect]), window)
    size = "{0.width}:{0.height}".format(CANVASES[aspect])
    assert "1080:1920" not in graph and "1080x1920" not in graph and "540:960" not in graph
    assert f"crop={size}:x=" in graph  # zoom
    assert f"scale={size}:flags=neighbor" in graph  # colour transition


@pytest.mark.parametrize("layout", ["face_crop", "fit_blur", "fit_solid", "facecam_gameplay", "facecam_full", "stack"])
@pytest.mark.parametrize("window", [None, PreviewWindow(1.0, 9.0)])
def test_layouts_are_built_for_the_canvas(layout, window):
    graph = _graph(replace(_layout_spec(layout, (1920, 1080)), canvas=WIDE), window)
    assert "1080:1920" not in graph and "1080x1920" not in graph
    assert "vstack" not in graph


def test_preview_size():
    assert preview_size(DEFAULT_CANVAS) == (540, 960)
    assert preview_size(WIDE) == (960, 540)
    assert preview_size(CANVASES["4:5"]) == (540, 676)
    assert _graph(full_spec(WIDE), WINDOW).endswith("scale=960:540[vp]")


def test_zoom_window_uses_canvas():
    assert zoom_window(2.0, 0.5, 0.5, WIDE) == (480.0, 270.0)
    assert zoom_window(2.0, 1.0, 1.0, WIDE) == (960.0, 540.0)


@pytest.mark.parametrize("aspect", OTHER_ASPECTS)
def test_zoom_expressions_match_the_shared_state(aspect):
    canvas = CANVASES[aspect]
    effects = [{"id": "z", "type": "zoom", "start": 1.0, "end": 4.0, "scale": 1.6, "x": 0.2, "y": 0.3,
                "end_x": 0.8, "end_y": 0.7, "motion": "smooth"}]
    segments = [{"start": 0.0, "end": 6.0}, {"start": 6.0, "end": 12.0,
                                             "transition": {"type": "zoom_through", "duration": 0.4}}]
    fx = VideoFx(effects=tuple(effects), transitions=tuple(effective_transitions(segments, effects)))
    exprs = zoom_exprs(fx, canvas)
    assert exprs is not None
    for t in (0.5, 1.1, 2.5, 3.9, 5.9, 6.1):
        state = video_effect_state(t, effects, segments, canvas)
        values = [eval_effect_expr(expr, t) for expr in exprs]
        assert values == pytest.approx([state.scale, state.x0, state.y0], abs=0.01), t


def test_sticker_center_uses_canvas():
    sticker = {"start": 0.0, "end": 3.0, "x": 0.25, "y": 0.5, "style": {"size": 100}}
    st = sticker_state(sticker, 1.0, WIDE)
    assert (st.cx_px, st.cy_px, st.size_px) == (480.0, 540.0, 100.0)


@pytest.mark.parametrize("keyframes", [(), (
    {"t": 0.0, "x": 0.25, "y": 0.5, "scale": 1.0, "opacity": 1.0, "ease": "linear"},
    {"t": 2.0, "x": 0.75, "y": 0.25, "scale": 1.0, "opacity": 1.0, "ease": "linear"},
)])
def test_sticker_expressions_match_the_shared_state(keyframes):
    png = PngOverlay(Path("s.png"), x=0.25, y=0.5, size=100, height=60, start=0.0, end=3.0, legacy=False,
                     keyframes=keyframes)
    overlay = {"start": 0.0, "end": 3.0, "x": 0.25, "y": 0.5, "style": {"size": 100, "keyframes": list(keyframes)}}
    _, _, x_expr, y_expr = sticker_filter_chain(1, 0, png, canvas=WIDE)
    for t in (0.0, 1.0, 2.5):
        state = sticker_state(overlay, t, WIDE)
        x, y = (eval_effect_expr(expr.replace("-w/2", "-50").replace("-h/2", "-30"), t) for expr in (x_expr, y_expr))
        assert (x + 50, y + 30) == pytest.approx((state.cx_px, state.cy_px), abs=0.5), t


def test_emoji_position_and_size_in_the_command():
    graph = _graph(full_spec(WIDE))
    assert "overlay=x=960-w/2:y=864-h/2" in graph  # x 0.5, y 0.8
    assert "scale=120:-1" in graph  # stickers keep their pixel size on every canvas


def test_two_specs_with_different_canvases_do_not_mix():
    alone = [build_render_command_v2(full_spec(CANVASES[a]), OUT) for a in ("9:16", "16:9")]
    with ThreadPoolExecutor(2) as pool:
        mixed = list(pool.map(lambda a: build_render_command_v2(full_spec(CANVASES[a]), OUT), ["9:16", "16:9"] * 20))
    assert mixed == alone * 20
