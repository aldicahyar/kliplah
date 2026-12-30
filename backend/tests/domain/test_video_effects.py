"""Tests for shared video effects table and state evaluator (V15d Task 1)."""
import json

import pytest

from app.core.config import REPO_DIR
from app.domain.video_effects import (
    CANVAS,
    FPS,
    TABLE,
    TRANSITION_TYPES,
    ZOOM_MOTIONS,
    ease,
    effective_transitions,
    join_time,
    video_effect_state,
    zoom_block_scale,
    zoom_center,
    zoom_window,
)

CASES_DATA = json.loads((REPO_DIR / "shared" / "video_effect_cases.json").read_text(encoding="utf-8"))
TOL = CASES_DATA["tolerance"]


@pytest.mark.parametrize("case", CASES_DATA["cases"], ids=lambda c: c["name"])
def test_state_matches_fixture(case):
    st = video_effect_state(case["t"], case["effects"], case["segments"])
    exp = case["expected"]
    assert st.scale == pytest.approx(exp["scale"], abs=TOL)
    assert st.x0 == pytest.approx(exp["x0"], abs=TOL)
    assert st.y0 == pytest.approx(exp["y0"], abs=TOL)
    assert st.color == exp["color"]
    assert st.alpha == pytest.approx(exp["alpha"], abs=TOL)
    assert st.blur == pytest.approx(exp.get("blur", 0.0), abs=TOL)
    assert st.glitch == pytest.approx(exp.get("glitch", 0.0), abs=TOL)


def test_anchor_values():
    anchors = CASES_DATA["anchors"]
    assert ease("easeInOutSine", 0.25) == pytest.approx(anchors["easeInOutSine_0_25"], abs=1e-6)
    assert ease("easeInOutSine", 0.25) == pytest.approx(0.1464466, abs=1e-6)
    assert ease("easeInCubic", 0.5) == pytest.approx(anchors["easeInCubic_0_5"], abs=1e-6)
    assert ease("easeInCubic", 0.5) == pytest.approx(0.125, abs=1e-6)
    assert ease("easeOutCubic", 0.5) == pytest.approx(anchors["easeOutCubic_0_5"], abs=1e-6)
    assert ease("easeOutCubic", 0.5) == pytest.approx(0.875, abs=1e-6)
    eff = {"id": "z", "type": "zoom", "start": 1.0, "end": 3.0, "scale": 1.3, "x": 0.5, "y": 0.5, "motion": "smooth"}
    r = TABLE["zoom"]["smooth_ramp"]
    assert zoom_block_scale(eff, 1.0 + r / 2.0) == pytest.approx(anchors["smooth_scale_at_half_ramp"], abs=1e-6)
    assert zoom_block_scale(eff, 1.0 + r / 2.0) == pytest.approx(1.2625, abs=1e-6)


def test_unknown_easing_raises():
    with pytest.raises(ValueError):
        ease("unknown_curve", 0.5)


def test_all_shared_eases_covered_and_rejected_consistently():
    from app.domain.text_animation import ease_curve
    from app.pipeline.sticker_anim import ease_ff_expr
    from app.pipeline.video_effects import eval_effect_expr

    for curve in TABLE["eases"]:
        assert ease(curve, 0.0) == pytest.approx(0.0, abs=1e-6)
        assert ease(curve, 1.0) == pytest.approx(1.0, abs=1e-6)
        mid = ease(curve, 0.35)
        assert ease_curve(curve, 0.35) == pytest.approx(mid, abs=1e-6)
        assert eval_effect_expr(ease_ff_expr(curve, "0.35"), 0.0) == pytest.approx(mid, abs=1e-6)

    with pytest.raises(ValueError):
        ease("unknown_curve", 0.35)
    with pytest.raises(ValueError):
        ease_ff_expr("unknown_curve", "0.35")
    # V15a ease_curve retains linear fallback for legacy text animations
    assert ease_curve("unknown_curve", 0.35) == pytest.approx(0.35, abs=1e-6)


def test_first_segment_transition_ignored():
    segs = [
        {"start": 0.0, "end": 2.0, "layout": "fit_blur", "transition": {"type": "dip_black", "duration": 0.4}},
        {"start": 2.0, "end": 4.0, "layout": "fit_blur"},
    ]
    assert effective_transitions(segs, []) == []
    st = video_effect_state(0.0, [], segs)
    assert st.color is None and st.alpha == 0.0 and st.scale == 1.0


def test_effective_h_shortened_by_neighbours():
    segs = [
        {"start": 0.0, "end": 0.3, "layout": "fit_blur"},
        {"start": 0.3, "end": 0.6, "layout": "fit_blur", "transition": {"type": "dip_black", "duration": 1.0}},
        {"start": 0.6, "end": 0.9, "layout": "fit_blur", "transition": {"type": "dip_white", "duration": 1.0}},
    ]
    trs = effective_transitions(segs, [])
    assert len(trs) == 2
    assert trs[0].h == pytest.approx(0.15, abs=1e-6)
    assert trs[1].h == pytest.approx(0.15, abs=1e-6)


def test_zoom_window_never_leaves_canvas():
    assert CANVAS == (1080, 1920)
    assert FPS == 30
    assert ZOOM_MOTIONS == ("instant", "smooth", "slow", "zoom_out", "breathe", "crash", "pulse")
    assert TRANSITION_TYPES == (
        "dip_black",
        "dip_white",
        "flash",
        "zoom_through",
        "flash_zoom",
        "double_flash",
        "warm_flash",
        "dip_snap",
        "blur_through",
        "glitch",
    )
    for s in [1.1, 1.25, 1.5, 2.0, 2.5]:
        for c in [0.0, 0.05, 0.2, 0.5, 0.8, 0.95, 1.0]:
            x0, y0 = zoom_window(s, c, c)
            assert 0.0 - 1e-9 <= x0 <= 1080.0 - 1080.0 / s + 1e-9
            assert 0.0 - 1e-9 <= y0 <= 1920.0 - 1920.0 / s + 1e-9


def test_zoom_through_center_fixed_per_transition():
    segs = [
        {"start": 0.0, "end": 3.0, "layout": "fit_blur"},
        {"start": 3.0, "end": 6.0, "layout": "fit_blur", "transition": {"type": "zoom_through", "duration": 0.4}},
    ]
    eff = [
        {"id": "z", "type": "zoom", "start": 2.9, "end": 4.5, "scale": 1.3, "x": 0.2, "y": 0.8, "motion": "smooth"}
    ]
    trs = effective_transitions(segs, eff)
    assert len(trs) == 1
    assert trs[0].center == (0.2, 0.8)
    # Even at t=2.85 (before zoom block starts at 2.9), zoom_through uses the fixed center (0.2, 0.8)
    st_before = video_effect_state(2.85, eff, segs)
    exp_x0, exp_y0 = zoom_window(st_before.scale, 0.2, 0.8)
    assert st_before.x0 == pytest.approx(exp_x0, abs=1e-6)
    assert st_before.y0 == pytest.approx(exp_y0, abs=1e-6)


def test_join_time_rounds_to_frame_grid():
    assert join_time(2.016) == pytest.approx(2.0, abs=1e-9)
    assert join_time(2.017) == pytest.approx(61 / 30, abs=1e-9)
    # Tie .5 cases: 0.75*30 = 22.5 -> 23, 2.15*30 = 64.5 -> 65 (same in Python & TS)
    assert join_time(0.75) == pytest.approx(23 / 30, abs=1e-9)
    assert join_time(2.15) == pytest.approx(65 / 30, abs=1e-9)


def test_effective_h_uses_grid_lengths_so_adjacent_off_grid_never_overlap():
    # Stored bounds: 0.29 (grid 9/30 = 0.30), 0.61 (grid 18/30 = 0.60).
    # Stored middle len = 0.32 -> half 0.16 would overlap; grid len = 0.30 -> h = 0.15 (0.30+0.15 == 0.60-0.15).
    segs = [
        {"start": 0.0, "end": 0.29, "layout": "fit_blur"},
        {"start": 0.29, "end": 0.61, "layout": "fit_blur", "transition": {"type": "dip_black", "duration": 1.0}},
        {"start": 0.61, "end": 1.2, "layout": "fit_blur", "transition": {"type": "dip_white", "duration": 1.0}},
    ]
    trs = effective_transitions(segs, [])
    assert len(trs) == 2
    assert trs[0].h == pytest.approx(0.15, abs=1e-9)
    assert trs[1].h == pytest.approx(0.15, abs=1e-9)
    assert trs[0].j + trs[0].h <= trs[1].j - trs[1].h + 1e-9


def test_pan_cases_match_fixture():
    pan_cases = [c for c in CASES_DATA["cases"] if c["name"].startswith("pan_")]
    assert len(pan_cases) > 0
    for case in pan_cases:
        st = video_effect_state(case["t"], case["effects"], case["segments"])
        exp = case["expected"]
        assert st.scale == pytest.approx(exp["scale"], abs=TOL), case["name"]
        assert st.x0 == pytest.approx(exp["x0"], abs=TOL), case["name"]
        assert st.y0 == pytest.approx(exp["y0"], abs=TOL), case["name"]
        assert st.color == exp["color"], case["name"]
        assert st.alpha == pytest.approx(exp["alpha"], abs=TOL), case["name"]
        assert st.blur == pytest.approx(exp.get("blur", 0.0), abs=TOL), case["name"]
        assert st.glitch == pytest.approx(exp.get("glitch", 0.0), abs=TOL), case["name"]


def test_zoom_without_pan_unchanged():
    eff = {"id": "z", "type": "zoom", "start": 1.0, "end": 3.0, "scale": 1.4, "x": 0.25, "y": 0.75, "motion": "smooth"}
    assert zoom_center(eff, 1.0) == (0.25, 0.75)
    assert zoom_center(eff, 2.0) == (0.25, 0.75)
    assert zoom_center(eff, 2.99) == (0.25, 0.75)
    # Pan smooth midpoint hand-calculated: easeInOutSine(0.5) = 0.5 -> (0.5, 0.5)
    pan_eff = {**eff, "x": 0.3, "y": 0.5, "end_x": 0.7, "end_y": 0.5}
    cx, cy = zoom_center(pan_eff, 2.0)
    assert cx == pytest.approx(0.5, abs=1e-6)
    assert cy == pytest.approx(0.5, abs=1e-6)


def test_new_zoom_motions_anchors_and_bounds():
    base = {"id": "zn", "type": "zoom", "start": 1.0, "end": 3.0, "scale": 1.3, "x": 0.5, "y": 0.5}

    zoom_out = {**base, "motion": "zoom_out"}
    assert zoom_block_scale(zoom_out, 1.0) == pytest.approx(1.3, abs=1e-6)
    assert zoom_block_scale(zoom_out, 2.0) == pytest.approx(1.0375, abs=1e-6)
    assert zoom_block_scale(zoom_out, 3.0) == pytest.approx(1.0, abs=1e-6)

    breathe = {**base, "motion": "breathe"}
    assert zoom_block_scale(breathe, 1.0) == pytest.approx(1.0, abs=1e-6)
    assert zoom_block_scale(breathe, 1.5) == pytest.approx(1.15, abs=1e-6)
    assert zoom_block_scale(breathe, 2.0) == pytest.approx(1.3, abs=1e-6)
    assert zoom_block_scale(breathe, 2.5) == pytest.approx(1.15, abs=1e-6)
    assert zoom_block_scale(breathe, 2.9999) == pytest.approx(1.0, abs=1e-5)
    assert zoom_block_scale(breathe, 3.0) == pytest.approx(1.0, abs=1e-6)

    crash = {**base, "motion": "crash"}
    assert zoom_block_scale(crash, 1.0) == pytest.approx(1.0, abs=1e-6)
    assert zoom_block_scale(crash, 1.10) == pytest.approx(1.381, abs=1e-6)
    assert zoom_block_scale(crash, 1.22) == pytest.approx(1.3, abs=1e-6)
    assert zoom_block_scale(crash, 2.0) == pytest.approx(1.3, abs=1e-6)
    assert zoom_block_scale(crash, 2.91) == pytest.approx(1.2625, abs=1e-6)
    assert zoom_block_scale(crash, 3.0) == pytest.approx(1.0, abs=1e-6)

    short_crash = {**base, "end": 1.2, "scale": 2.0, "motion": "crash"}
    for step in range(21):
        t = 1.0 + step * 0.01
        val = zoom_block_scale(short_crash, t)
        assert 1.0 - 1e-9 <= val <= 2.0 + 1e-9

    pulse = {**base, "motion": "pulse"}
    assert zoom_block_scale(pulse, 1.0) == pytest.approx(1.0, abs=1e-6)
    assert zoom_block_scale(pulse, 1.0 + 0.22 * 2.0) == pytest.approx(1.3, abs=1e-6)
    assert zoom_block_scale(pulse, 1.0 + 0.61 * 2.0) == pytest.approx(1.15, abs=1e-6)
    assert zoom_block_scale(pulse, 3.0) == pytest.approx(1.0, abs=1e-6)


def test_new_transitions_behavior_and_zoom_overlap():
    def _segs(tr_type: str, duration: float) -> list[dict]:
        return [
            {"start": 0.0, "end": 3.0, "layout": "fit_blur"},
            {"start": 3.0, "end": 6.0, "layout": "fit_blur", "transition": {"type": tr_type, "duration": duration}},
        ]

    # flash_zoom: fixed center + multiplies active zoom scale + white peak 0.72
    fz_segs = _segs("flash_zoom", 0.4)
    fz_eff = [
        {"id": "zf", "type": "zoom", "start": 2.9, "end": 4.5, "scale": 1.3, "x": 0.2, "y": 0.8, "motion": "instant"}
    ]
    trs = effective_transitions(fz_segs, fz_eff)
    assert len(trs) == 1
    assert trs[0].center == (0.2, 0.8)
    fz_peak = video_effect_state(3.0, fz_eff, fz_segs)
    assert fz_peak.scale == pytest.approx(1.3 * 1.25, abs=1e-6)
    assert fz_peak.color == "#FFFFFF"
    assert fz_peak.alpha == pytest.approx(0.72, abs=1e-6)
    fz_before = video_effect_state(2.85, fz_eff, fz_segs)
    exp_x0, exp_y0 = zoom_window(fz_before.scale, 0.2, 0.8)
    assert fz_before.x0 == pytest.approx(exp_x0, abs=1e-6)
    assert fz_before.y0 == pytest.approx(exp_y0, abs=1e-6)

    # double_flash: two distinct peaks and valley at join
    df_segs = _segs("double_flash", 0.35)
    h_df = 0.175
    df_p1 = video_effect_state(3.0 - 0.48 * h_df, [], df_segs)
    df_valley = video_effect_state(3.0, [], df_segs)
    df_p2 = video_effect_state(3.0 + 0.43 * h_df, [], df_segs)
    assert df_p1.color == "#FFFFFF" and df_p1.alpha == pytest.approx(1.0, abs=1e-6)
    assert df_valley.color is None and df_valley.alpha == pytest.approx(0.0, abs=1e-6)
    assert df_p2.color == "#FFFFFF" and df_p2.alpha == pytest.approx(0.92, abs=1e-6)

    # warm_flash: #FFE8B5 with peak 0.88
    wf_segs = _segs("warm_flash", 0.35)
    wf_peak = video_effect_state(3.0, [], wf_segs)
    assert wf_peak.color == "#FFE8B5"
    assert wf_peak.alpha == pytest.approx(0.88, abs=1e-6)

    # dip_snap: 0 before j - 0.17*h, 1.0 in [j - 0.17*h, j), easeOutCubic falloff after j
    ds_segs = _segs("dip_snap", 0.35)
    h_ds = 0.175
    ds_pre = video_effect_state(3.0 - 0.25 * h_ds, [], ds_segs)
    ds_hold = video_effect_state(3.0 - 0.1 * h_ds, [], ds_segs)
    ds_mid_out = video_effect_state(3.0 + 0.5 * h_ds, [], ds_segs)
    assert ds_pre.alpha == pytest.approx(0.0, abs=1e-6) and ds_pre.color is None
    assert ds_hold.alpha == pytest.approx(1.0, abs=1e-6) and ds_hold.color == "#000000"
    assert ds_mid_out.alpha == pytest.approx(0.125, abs=1e-6) and ds_mid_out.color == "#000000"

    # blur_through: blur=9.0, scale=block_scale * 1.06, clamped (x0, y0)
    bt_segs = _segs("blur_through", 0.45)
    bt_eff = [
        {"id": "zb", "type": "zoom", "start": 2.0, "end": 4.0, "scale": 1.3, "x": 0.95, "y": 0.05, "motion": "instant"}
    ]
    bt_peak = video_effect_state(3.0, bt_eff, bt_segs)
    exp_bt_scale = 1.3 * 1.06
    exp_bt_x0, exp_bt_y0 = zoom_window(exp_bt_scale, 0.95, 0.05)
    assert bt_peak.blur == pytest.approx(9.0, abs=1e-6)
    assert bt_peak.scale == pytest.approx(exp_bt_scale, abs=1e-6)
    assert bt_peak.x0 == pytest.approx(exp_bt_x0, abs=1e-6)
    assert bt_peak.y0 == pytest.approx(exp_bt_y0, abs=1e-6)
    assert 0.0 <= bt_peak.x0 <= 1080.0 - 1080.0 / bt_peak.scale + 1e-9
    assert 0.0 <= bt_peak.y0 <= 1920.0 - 1920.0 / bt_peak.scale + 1e-9

    # glitch: peak flash at p > 0.72, no flash at p=0.5
    gl_segs = _segs("glitch", 0.3)
    gl_peak = video_effect_state(3.0, [], gl_segs)
    gl_mid = video_effect_state(3.0 - 0.5 * 0.15, [], gl_segs)
    assert gl_peak.glitch == pytest.approx(1.0, abs=1e-6)
    assert gl_peak.color == "#FFFFFF" and gl_peak.alpha == pytest.approx(0.32, abs=1e-6)
    assert gl_mid.glitch == pytest.approx(0.5, abs=1e-6)
    assert gl_mid.color is None and gl_mid.alpha == pytest.approx(0.0, abs=1e-6)

