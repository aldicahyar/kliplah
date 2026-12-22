"""Tests for shared sticker keyframes table and state evaluator (V15e Task 1)."""
import json

import pytest

from app.core.config import REPO_DIR
from app.domain.sticker_keyframes import (
    DEFAULT_EASE,
    KF_TABLE,
    KEYFRAME_EASES,
    MAX_KEYFRAMES,
    MIN_GAP_S,
    PLAYHEAD_TOL_S,
    keyframe_state,
    sticker_state,
)
from app.domain.video_effects import CANVAS

CASES_PATH = REPO_DIR / "shared" / "sticker_keyframe_cases.json"


def _load_cases() -> dict:
    return json.loads(CASES_PATH.read_text(encoding="utf-8"))


def test_table_constants():
    assert MAX_KEYFRAMES == 20
    assert KEYFRAME_EASES == ("linear", "easeInOutSine")
    assert DEFAULT_EASE == "easeInOutSine"
    assert MIN_GAP_S == pytest.approx(KF_TABLE["min_gap_s"], abs=1e-9)
    assert PLAYHEAD_TOL_S == pytest.approx(KF_TABLE["playhead_tol_s"], abs=1e-9)
    assert MIN_GAP_S == pytest.approx(1.0 / 30.0 - 0.001, abs=1e-6)


def test_sticker_keyframe_cases_match_fixture():
    data = _load_cases()
    tol = data["tolerance"]
    for case in data["cases"]:
        st = sticker_state(case["overlay"], case["t"])
        exp = case["expected"]
        assert st.cx_px == pytest.approx(exp["cx_px"], abs=tol), case["name"]
        assert st.cy_px == pytest.approx(exp["cy_px"], abs=tol), case["name"]
        assert st.size_px == pytest.approx(exp["size_px"], abs=tol), case["name"]
        assert st.opacity == pytest.approx(exp["opacity"], abs=tol), case["name"]


def test_anchor_values():
    data = _load_cases()
    anchors = data["anchors"]
    # Independent hand-calculated: easeInOutSine(0.5) = 0.5
    # two_kf_smooth: x 0.2 -> 0.8, scale 0.6 -> 1.4, size 200 -> mid x=0.5*1080=540, scale=1.0 -> size=200
    kfs = [
        {"t": 0.0, "x": 0.2, "y": 0.5, "scale": 0.6, "opacity": 1.0, "ease": "easeInOutSine"},
        {"t": 2.0, "x": 0.8, "y": 0.5, "scale": 1.4, "opacity": 1.0, "ease": "easeInOutSine"},
    ]
    mid = keyframe_state(kfs, 1.0)
    assert mid.x == pytest.approx(anchors["two_kf_smooth_mid_x"], abs=1e-6)
    assert mid.x == pytest.approx(0.5, abs=1e-6)
    assert mid.scale == pytest.approx(anchors["two_kf_smooth_mid_scale"], abs=1e-6)
    assert mid.scale == pytest.approx(1.0, abs=1e-6)
    # easeInOutSine(0.25) = 0.5 - cos(pi/4)/2 ≈ 0.1464466
    q = keyframe_state(kfs, 0.5)
    assert q.x == pytest.approx(0.2 + 0.6 * 0.1464466094067262, abs=1e-6)


def test_unknown_ease_raises():
    kfs = [
        {"t": 0.0, "x": 0.2, "y": 0.5, "scale": 1.0, "opacity": 1.0, "ease": "bounce"},
        {"t": 1.0, "x": 0.8, "y": 0.5, "scale": 1.0, "opacity": 1.0, "ease": "linear"},
    ]
    with pytest.raises(ValueError):
        keyframe_state(kfs, 0.5)


def test_empty_keyframes_raises():
    with pytest.raises(ValueError):
        keyframe_state([], 0.0)


def test_no_keyframes_matches_v15c_state():
    ov = {
        "id": "s1",
        "type": "sticker",
        "start": 1.0,
        "end": 4.0,
        "x": 0.3,
        "y": 0.6,
        "rotation": 15.0,
        "source": {"kind": "emoji", "emoji": "😀"},
        "style": {"size": 200, "opacity": 0.8, "animation": {"in": "none", "out": "none"}},
    }
    st = sticker_state(ov, 2.0)
    assert st.cx_px == pytest.approx(0.3 * CANVAS[0], abs=1e-6)
    assert st.cy_px == pytest.approx(0.6 * CANVAS[1], abs=1e-6)
    assert st.size_px == pytest.approx(200.0, abs=1e-6)
    assert st.opacity == pytest.approx(0.8, abs=1e-6)
