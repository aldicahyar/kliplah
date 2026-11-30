"""Tests for initial layout proposals per content profile."""
import pytest

from app.core.models import ReframeSegment
from app.domain.layouts import validate_layout_params
from app.pipeline.layout_proposals import propose_layout_segments
from app.pipeline.signals import Signals

BOX = {"x": 0.75, "y": 0.70, "w": 0.22, "h": 0.26}


def _assert_tiles(segs: list[dict], duration: float) -> None:
    assert segs
    assert segs[0]["start"] == 0.0
    assert segs[-1]["end"] == pytest.approx(duration, abs=1e-9)
    for a, b in zip(segs, segs[1:]):
        assert a["end"] == b["start"]
    for seg in segs:
        assert seg["piece_index"] == 0
        assert seg["params"] == validate_layout_params(seg["layout"], seg["params"])


def test_stream_with_box_uses_facecam_gameplay_with_full_windows_at_peaks():
    signals = Signals(
        chat=[
            {"start": 110.0, "end": 110.0, "value": 0.85},  # rel center 10.0 -> [8.0, 12.0]
            {"start": 115.0, "end": 115.0, "value": 0.79},  # below 0.8 threshold -> ignored
        ],
        audio=[
            {"start": 119.0, "end": 121.0, "value": 0.80},  # rel center 20.0 -> [18.0, 22.0]
        ],
    )
    out = propose_layout_segments(
        content_type="stream",
        style={},
        facecam_box=BOX,
        reframe=[ReframeSegment(start=0.0, end=30.0, mode="track", x=0.4)],
        signals=signals,
        clip_start=100.0,
        clip_end=130.0,
    )
    _assert_tiles(out, 30.0)
    assert [(s["start"], s["end"], s["layout"]) for s in out] == [
        (0.0, 8.0, "facecam_gameplay"),
        (8.0, 12.0, "facecam_full"),
        (12.0, 18.0, "facecam_gameplay"),
        (18.0, 22.0, "facecam_full"),
        (22.0, 30.0, "facecam_gameplay"),
    ]
    assert out[0]["params"] == {"split": 0.34, "game_x": 0.5}
    assert out[1]["params"] == {}

    # No signals at all -> single facecam_gameplay covering full clip
    no_sig = propose_layout_segments(
        content_type="stream",
        style={},
        facecam_box=BOX,
        reframe=[],
        signals=None,
        clip_start=100.0,
        clip_end=120.0,
    )
    _assert_tiles(no_sig, 20.0)
    assert [(s["start"], s["end"], s["layout"]) for s in no_sig] == [
        (0.0, 20.0, "facecam_gameplay"),
    ]


def test_peak_windows_clipped_merged_and_short_ones_dropped():
    signals = Signals(
        chat=[
            # Outside clip -> ignored
            {"start": 95.0, "end": 99.9, "value": 1.0},
            # Near clip start: midpoint 100.0 -> rel [-2.0, 2.0] -> clipped [0.0, 2.0] (2.0s kept)
            {"start": 100.0, "end": 100.0, "value": 0.95},
            # Overlapping pair: centers 106.0 -> [4.0, 8.0] and 109.0 -> [7.0, 11.0] => merged [4.0, 11.0]
            {"start": 106.0, "end": 106.0, "value": 0.90},
            {"start": 109.0, "end": 109.0, "value": 0.85},
            # Touching pair: centers 114.0 -> [12.0, 16.0] and 118.0 -> [16.0, 20.0] => merged [12.0, 20.0]
            {"start": 114.0, "end": 114.0, "value": 0.82},
            # Peak overlaps clip_end=125.0 at 124.5..128.0 -> midpoint 126.25 -> rel 26.25 -> [24.25, 28.25]
            # Clipped to [24.25, 25.0] => 0.75s < 1.0s -> dropped!
            {"start": 124.5, "end": 128.0, "value": 0.99},
        ],
        audio=[
            # Audio peak completes touching merge at 18.0 -> [16.0, 20.0]
            {"start": 118.0, "end": 118.0, "value": 0.88},
        ],
    )
    out = propose_layout_segments(
        content_type="stream",
        style={},
        facecam_box=BOX,
        reframe=[],
        signals=signals,
        clip_start=100.0,
        clip_end=125.0,
    )
    _assert_tiles(out, 25.0)
    assert [(s["start"], s["end"], s["layout"]) for s in out] == [
        (0.0, 2.0, "facecam_full"),
        (2.0, 4.0, "facecam_gameplay"),
        (4.0, 11.0, "facecam_full"),
        (11.0, 12.0, "facecam_gameplay"),
        (12.0, 20.0, "facecam_full"),
        (20.0, 25.0, "facecam_gameplay"),
    ]

    # Exact 1.0 s clipped window is kept; 0.9 s window is dropped
    edge_signals = Signals(
        chat=[
            # midpoint 99.0 -> rel -1.0 -> [-3.0, 1.0] -> clipped [0.0, 1.0] (exact 1.0s kept)
            {"start": 98.0, "end": 100.0, "value": 0.9},
            # midpoint 111.1 -> rel 11.1 -> [9.1, 13.1] -> clipped [9.1, 10.0] (0.9s dropped)
            {"start": 109.2, "end": 113.0, "value": 0.9},
        ]
    )
    edge_out = propose_layout_segments(
        content_type="stream",
        style={},
        facecam_box=BOX,
        reframe=[],
        signals=edge_signals,
        clip_start=100.0,
        clip_end=110.0,
    )
    _assert_tiles(edge_out, 10.0)
    assert [(s["start"], s["end"], s["layout"]) for s in edge_out] == [
        (0.0, 1.0, "facecam_full"),
        (1.0, 10.0, "facecam_gameplay"),
    ]


def test_stream_without_box_falls_back_to_reframe_layouts():
    reframe = [
        ReframeSegment(start=0.0, end=8.0, mode="track", x=0.3, zoom=1.2, user_override=True),
        ReframeSegment(start=8.0, end=15.0, mode="wide", x=0.5),
    ]
    signals = Signals(chat=[{"start": 5.0, "end": 5.0, "value": 1.0}])

    for empty_box in (None, {}):
        out = propose_layout_segments(
            content_type="stream",
            style={},
            facecam_box=empty_box,
            reframe=reframe,
            signals=signals,
            clip_start=0.0,
            clip_end=15.0,
        )
        _assert_tiles(out, 15.0)
        assert [(s["start"], s["end"], s["layout"]) for s in out] == [
            (0.0, 8.0, "face_crop"),
            (8.0, 15.0, "fit_blur"),
        ]
        assert out[0]["params"] == {"x": 0.3, "zoom": 1.2}
        assert out[0]["user_override"] is True
        assert out[1]["params"] == {"y": 0.0, "scale": 1.0}
        assert out[1]["user_override"] is False


def test_podcast_profile_keeps_reframe_layouts():
    reframe = [
        ReframeSegment(start=0.0, end=12.0, mode="track", x=0.65, zoom=1.1, user_override=True),
        ReframeSegment(start=12.0, end=20.0, mode="general", x=0.5),
    ]
    signals = Signals(
        chat=[{"start": 10.0, "end": 10.0, "value": 1.0}],
        audio=[{"start": 15.0, "end": 16.0, "value": 0.95}],
    )
    out = propose_layout_segments(
        content_type="podcast",
        style={},
        facecam_box=BOX,
        reframe=reframe,
        signals=signals,
        clip_start=0.0,
        clip_end=20.0,
    )
    _assert_tiles(out, 20.0)
    assert [(s["start"], s["end"], s["layout"]) for s in out] == [
        (0.0, 12.0, "face_crop"),
        (12.0, 20.0, "fit_blur"),
    ]
    assert out[0]["params"] == {"x": 0.65, "zoom": 1.1}
    assert out[0]["user_override"] is True
    assert out[1]["params"] == {"y": 0.0, "scale": 1.0}


def test_solid_background_style_proposes_fit_solid_instead_of_fit_blur():
    reframe = [
        ReframeSegment(start=0.0, end=5.0, mode="track", x=0.4, zoom=1.0),
        ReframeSegment(start=5.0, end=12.0, mode="wide", x=0.5, user_override=True),
        ReframeSegment(start=12.0, end=18.0, mode="general", x=0.5),
    ]
    out = propose_layout_segments(
        content_type="variety",
        style={"background": {"type": "solid", "color": "#112233"}},
        facecam_box=None,
        reframe=reframe,
        signals=None,
        clip_start=0.0,
        clip_end=18.0,
    )
    _assert_tiles(out, 18.0)
    assert [(s["start"], s["end"], s["layout"]) for s in out] == [
        (0.0, 5.0, "face_crop"),
        (5.0, 12.0, "fit_solid"),
        (12.0, 18.0, "fit_solid"),
    ]
    assert out[0]["params"] == {"x": 0.4, "zoom": 1.0}
    assert out[1]["params"] == {"y": -0.15, "scale": 1.0, "color": None}
    assert out[1]["user_override"] is True
    assert out[2]["params"] == {"y": -0.15, "scale": 1.0, "color": None}

    # Empty reframe fallback under solid background also yields fit_solid
    empty_solid = propose_layout_segments(
        content_type="general",
        style={"background": {"type": "solid"}},
        facecam_box=None,
        reframe=[],
        signals=None,
        clip_start=0.0,
        clip_end=10.0,
    )
    _assert_tiles(empty_solid, 10.0)
    assert empty_solid[0]["layout"] == "fit_solid"
    assert empty_solid[0]["params"] == {"y": -0.15, "scale": 1.0, "color": None}
