"""Unit tests for V15e sticker keyframe ffmpeg expressions."""
import json
from pathlib import Path

import pytest

from app.core.config import REPO_DIR
from app.core.errors import AppError
from app.domain.sticker_keyframes import sticker_state
from app.domain.video_effects import CANVAS
from app.pipeline.render_v2 import PngOverlay
from app.pipeline.sticker_anim import sticker_filter_chain
from app.pipeline.sticker_keyframe_exprs import keyframe_prop_expr, opacity_changing_spans
from app.pipeline.video_effects import eval_effect_expr

CASES_DATA = json.loads((REPO_DIR / "shared" / "sticker_keyframe_cases.json").read_text(encoding="utf-8"))


def _ov_from_dict(raw: dict) -> PngOverlay:
    st = raw["style"]
    anim = st.get("animation") or {}
    return PngOverlay(
        path=Path("stk.png"),
        x=float(raw["x"]),
        y=float(raw["y"]),
        size=int(st["size"]),
        height=int(st["size"]),
        start=float(raw["start"]),
        end=float(raw["end"]),
        rotation=float(raw.get("rotation", 0.0)),
        opacity=float(st.get("opacity", 1.0)),
        in_type=str(anim.get("in") or "none"),
        out_type=str(anim.get("out") or "none"),
        legacy=False,
        keyframes=tuple(st.get("keyframes") or ()),
    )


@pytest.mark.parametrize("case", CASES_DATA["cases"], ids=lambda c: c["name"])
def test_keyframe_exprs_match_state(case):
    raw_ov = case["overlay"]
    t = float(case["t"])
    ov = _ov_from_dict(raw_ov)
    st = sticker_state(raw_ov, t)

    # Check individual keyframe expressions combined with base + animation
    kf_x = keyframe_prop_expr("x", ov, "t")
    kf_y = keyframe_prop_expr("y", ov, "t")
    kf_s = keyframe_prop_expr("scale", ov, "t")
    kf_o = keyframe_prop_expr("opacity", ov, "T")

    x_val = eval_effect_expr(kf_x, t) if kf_x is not None else float(ov.keyframes[0]["x"])
    y_val = eval_effect_expr(kf_y, t) if kf_y is not None else float(ov.keyframes[0]["y"])
    s_val = eval_effect_expr(kf_s, t) if kf_s is not None else float(ov.keyframes[0]["scale"])
    o_val = eval_effect_expr(kf_o, t) if kf_o is not None else float(ov.keyframes[0]["opacity"])

    from app.pipeline.sticker_anim import sticker_prop_expr

    dx_e = sticker_prop_expr("dx", ov.start, ov.end, ov.in_type, ov.out_type, time_var="t")
    dy_e = sticker_prop_expr("dy", ov.start, ov.end, ov.in_type, ov.out_type, time_var="t")
    as_e = sticker_prop_expr("scale", ov.start, ov.end, ov.in_type, ov.out_type, time_var="t")
    ao_e = sticker_prop_expr("opacity", ov.start, ov.end, ov.in_type, ov.out_type, time_var="T")

    dx = eval_effect_expr(dx_e, t) if dx_e else 0.0
    dy = eval_effect_expr(dy_e, t) if dy_e else 0.0
    anim_s = eval_effect_expr(as_e, t) if as_e else 1.0
    anim_o = eval_effect_expr(ao_e, t) if ao_e else 1.0

    got_cx = x_val * CANVAS[0] + dx
    got_cy = y_val * CANVAS[1] + dy
    got_size = ov.size * s_val * anim_s
    got_op = ov.opacity * o_val * anim_o

    assert got_cx == pytest.approx(st.cx_px, abs=0.5)
    assert got_cy == pytest.approx(st.cy_px, abs=0.5)
    assert got_size == pytest.approx(st.size_px, abs=0.5)
    assert got_op == pytest.approx(st.opacity, abs=1.0 / 255.0)


def test_constant_opacity_folded_no_geq():
    ov = PngOverlay(
        path=Path("stk.png"),
        x=0.5,
        y=0.5,
        size=200,
        height=200,
        start=1.0,
        end=4.0,
        opacity=0.8,
        legacy=False,
        keyframes=(
            {"t": 0.0, "x": 0.2, "y": 0.5, "scale": 0.6, "opacity": 0.5, "ease": "linear"},
            {"t": 2.0, "x": 0.8, "y": 0.5, "scale": 1.4, "opacity": 0.5, "ease": "linear"},
        ),
    )
    parts, _, _, _ = sticker_filter_chain(1, 0, ov)
    chain = parts[0]
    assert "geq=" not in chain
    assert "colorchannelmixer=aa=0.4" in chain
    assert opacity_changing_spans(ov) == []


def test_geq_enable_only_on_changing_spans():
    ov = PngOverlay(
        path=Path("stk.png"),
        x=0.5,
        y=0.5,
        size=200,
        height=200,
        start=1.0,
        end=4.0,
        opacity=1.0,
        legacy=False,
        keyframes=(
            {"t": 0.0, "x": 0.5, "y": 0.5, "scale": 1.0, "opacity": 1.0, "ease": "linear"},
            {"t": 1.0, "x": 0.5, "y": 0.5, "scale": 1.0, "opacity": 1.0, "ease": "linear"},
            {"t": 2.0, "x": 0.5, "y": 0.5, "scale": 1.0, "opacity": 0.2, "ease": "linear"},
            {"t": 3.0, "x": 0.5, "y": 0.5, "scale": 1.0, "opacity": 1.0, "ease": "linear"},
        ),
    )
    spans = opacity_changing_spans(ov)
    assert spans == [(2.0, 4.0)]
    parts, _, _, _ = sticker_filter_chain(1, 0, ov)
    chain = parts[0]
    assert "geq=" in chain
    assert "enable='" in chain
    assert "between(t,1," not in chain


def test_scale_eval_frame_only_when_scale_changes():
    ov_const = PngOverlay(
        path=Path("stk.png"),
        x=0.5,
        y=0.5,
        size=200,
        height=200,
        start=1.0,
        end=4.0,
        legacy=False,
        keyframes=(
            {"t": 0.0, "x": 0.2, "y": 0.5, "scale": 1.5, "opacity": 1.0, "ease": "linear"},
            {"t": 2.0, "x": 0.8, "y": 0.5, "scale": 1.5, "opacity": 1.0, "ease": "linear"},
        ),
    )
    parts_c, _, _, _ = sticker_filter_chain(1, 0, ov_const)
    assert "eval=frame" not in parts_c[0]
    assert "scale=300:300" in parts_c[0]

    ov_var = PngOverlay(**{**ov_const.__dict__, "keyframes": (
        {"t": 0.0, "x": 0.2, "y": 0.5, "scale": 0.6, "opacity": 1.0, "ease": "linear"},
        {"t": 2.0, "x": 0.8, "y": 0.5, "scale": 1.4, "opacity": 1.0, "ease": "linear"},
    )})
    parts_v, _, _, _ = sticker_filter_chain(1, 0, ov_var)
    assert "eval=frame" in parts_v[0]


def test_invalid_keyframes_render_422():
    ov_bad = PngOverlay(
        path=Path("stk.png"),
        x=0.5,
        y=0.5,
        size=200,
        height=200,
        start=1.0,
        end=4.0,
        legacy=False,
        keyframes=({"t": 0.0, "x": 0.5, "y": 0.5, "scale": 1.0, "opacity": 1.0, "ease": "bounce"},),
    )
    with pytest.raises(AppError) as exc:
        sticker_filter_chain(1, 0, ov_bad)
    assert exc.value.status == 422
    assert exc.value.message == "Data keyframe stiker tidak valid."
