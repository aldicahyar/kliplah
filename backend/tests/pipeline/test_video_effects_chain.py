"""Tests for V15d ffmpeg video effects chain, zoom expressions, and exact frame grid (Task 3)."""
import json
from pathlib import Path

import pytest

from app.core.config import REPO_DIR
from app.domain.video_effects import effective_transitions, video_effect_state
from app.pipeline.render_v2 import (
    LogoInput,
    PieceInput,
    PngOverlay,
    PreviewWindow,
    RenderSpec,
    SecondaryInput,
    SegmentSpec,
    VideoFx,
    build_render_command_v2,
)
from app.pipeline.video_effects import _build_slices, eval_effect_expr, video_fx_filters, zoom_exprs

CASES_DATA = json.loads((REPO_DIR / "shared" / "video_effect_cases.json").read_text(encoding="utf-8"))
SNAP_PATH = Path(__file__).resolve().parent / "snapshots" / "v15d_no_effect_cmd.json"


def _fc(cmd: list[str]) -> str:
    return cmd[cmd.index("-filter_complex") + 1]


def _no_fx_spec() -> RenderSpec:
    return RenderSpec(
        pieces=[
            PieceInput(Path("media/p0_25.mp4"), 1.0, 6.0, 1920, 1080, True),
            PieceInput(Path("media/p1_25.mp4"), 2.0, 7.0, 1280, 720, False),
            PieceInput(Path("media/p2_25.mp4"), 0.5, 5.5, 1920, 1080, True),
        ],
        secondaries=[SecondaryInput(Path("media/sec.mp4"), 1.5, 1280, 720)],
        segments=[
            SegmentSpec(
                0.0,
                5.0,
                0,
                "face_crop",
                {"x": 0.45, "zoom": 1.2},
                color={"brightness": 10, "contrast": -5, "saturation": 15, "temperature": -10},
            ),
            SegmentSpec(5.0, 10.0, 1, "fit_blur", {"y": 0.0, "scale": 1.0}),
            SegmentSpec(
                10.0,
                15.0,
                2,
                "stack",
                {"split": 0.5, "top": {"x": 0.5, "zoom": 1.0}, "bottom": {"x": 0.5, "zoom": 1.1}},
                secondary_index=0,
            ),
        ],
        ass_path=Path("out/subs_with_shape.ass"),
        fonts_dir=Path("assets/fonts"),
        png_overlays=[
            PngOverlay(
                Path("assets/emoji/1f525.png"),
                x=0.3,
                y=0.4,
                size=180,
                height=180,
                start=1.2,
                end=6.0,
                rotation=15.0,
                opacity=0.9,
                in_type="pop",
                out_type="fade",
                legacy=False,
            ),
            PngOverlay(
                Path("assets/shapes/badge.png"),
                x=0.7,
                y=0.2,
                size=240,
                height=120,
                start=0.5,
                end=12.0,
                rotation=-10.0,
                opacity=0.8,
                in_type="fade",
                out_type="none",
                legacy=False,
            ),
        ],
        logo=LogoInput(Path("assets/logo.png"), anchor="top-right", size=140, opacity=0.85),
    )


def test_no_effect_commands_byte_identical():
    snap = json.loads(SNAP_PATH.read_text(encoding="utf-8"))
    spec = _no_fx_spec()
    assert spec.video_fx is None
    assert [a.replace("\\", "/") for a in build_render_command_v2(spec, Path("out/final.partial.mp4"))] == [
        s.replace("\\", "/") for s in snap["full"]
    ]
    assert [
        a.replace("\\", "/")
        for a in build_render_command_v2(spec, Path("out/p0.partial.mp4"), window=PreviewWindow(0.0, 8.0))
    ] == [s.replace("\\", "/") for s in snap["preview_0"]]
    assert [
        a.replace("\\", "/")
        for a in build_render_command_v2(spec, Path("out/p3.partial.mp4"), window=PreviewWindow(3.457, 11.457))
    ] == [s.replace("\\", "/") for s in snap["preview_3457"]]


@pytest.mark.parametrize("case", CASES_DATA["cases"], ids=lambda c: c["name"])
def test_zoom_exprs_match_state(case):
    effects = case["effects"]
    segments = case["segments"]
    trs = effective_transitions(segments, effects)
    fx = VideoFx(effects=tuple(effects), transitions=tuple(trs))
    exprs = zoom_exprs(fx)
    # Also sample at frame grid t = n/30 nearest to case["t"]
    n = round(case["t"] * 30)
    for t in (case["t"], n / 30.0):
        st = video_effect_state(t, effects, segments)
        if exprs is None:
            assert st.scale == pytest.approx(1.0, abs=1e-6)
            assert st.x0 == pytest.approx(0.0, abs=1e-6)
            assert st.y0 == pytest.approx(0.0, abs=1e-6)
        else:
            s_expr, x_expr, y_expr = exprs
            assert eval_effect_expr(s_expr, t) == pytest.approx(st.scale, abs=1e-6)
            assert eval_effect_expr(x_expr, t) == pytest.approx(st.x0, abs=1e-6)
            assert eval_effect_expr(y_expr, t) == pytest.approx(st.y0, abs=1e-6)


def test_fx_chain_after_concat_before_overlays():
    segs_raw = [
        {"start": 0.0, "end": 5.0, "layout": "fit_blur"},
        {"start": 5.0, "end": 10.0, "layout": "fit_blur", "transition": {"type": "dip_black", "duration": 0.4}},
    ]
    eff = [{"id": "z1", "type": "zoom", "start": 1.0, "end": 3.0, "scale": 1.3, "x": 0.5, "y": 0.5, "motion": "smooth"}]
    fx = VideoFx(effects=tuple(eff), transitions=tuple(effective_transitions(segs_raw, eff)))
    spec = RenderSpec(
        pieces=[PieceInput(Path("s.mp4"), 0.0, 10.0, 1920, 1080, True)],
        segments=[SegmentSpec(0.0, 5.0, 0, "fit_blur", {}), SegmentSpec(5.0, 10.0, 0, "fit_blur", {})],
        ass_path=Path("subs.ass"),
        png_overlays=[PngOverlay(Path("st.png"), 0.5, 0.5, 160, 1.0, 4.0, legacy=False)],
        logo=LogoInput(Path("logo.png"), "top-right", 120, 0.9),
        video_fx=fx,
    )
    fc = _fc(build_render_command_v2(spec, Path("out.partial.mp4")))
    idx_concat = fc.index("concat=n=2:v=1:a=1[vc][ac]")
    idx_scale = fc.index("eval=frame")
    idx_logo = fc.index("[logo]")
    idx_stk = fc.index("[ov0]")
    idx_ass = fc.index("ass=filename=")
    assert idx_concat < idx_scale < idx_logo < idx_stk < idx_ass


def test_exact_frames_only_with_fx():
    spec_plain = RenderSpec(
        pieces=[PieceInput(Path("s.mp4"), 0.0, 4.0, 1920, 1080, True)],
        segments=[
            SegmentSpec(0.0, 2.016, 0, "fit_blur", {}),
            SegmentSpec(2.016, 4.0, 0, "fit_blur", {}),
        ],
    )
    fc_plain = _fc(build_render_command_v2(spec_plain, Path("plain.partial.mp4")))
    assert "trim=end_frame=" not in fc_plain

    fx = VideoFx(
        effects=({"id": "z1", "type": "zoom", "start": 0.5, "end": 1.5, "scale": 1.3, "x": 0.5, "y": 0.5, "motion": "instant"},),
        transitions=(),
    )
    spec_fx = RenderSpec(
        pieces=spec_plain.pieces,
        segments=spec_plain.segments,
        video_fx=fx,
    )
    fc_fx = _fc(build_render_command_v2(spec_fx, Path("fx.partial.mp4")))
    # round(2.016*30) = 60 frames for seg 0, round(4*30)-60 = 60 frames for seg 1
    assert "trim=end_frame=60" in fc_fx


def test_preview_window_snapped_only_with_fx():
    spec_plain = RenderSpec(
        pieces=[PieceInput(Path("s.mp4"), 0.0, 12.0, 1920, 1080, True)],
        segments=[SegmentSpec(0.0, 12.0, 0, "fit_blur", {})],
    )
    fc_plain = _fc(build_render_command_v2(spec_plain, Path("p.partial.mp4"), window=PreviewWindow(3.457, 11.457)))
    assert "setpts=PTS+3.457/TB" in fc_plain

    fx = VideoFx(
        effects=({"id": "z1", "type": "zoom", "start": 1.0, "end": 5.0, "scale": 1.3, "x": 0.5, "y": 0.5, "motion": "smooth"},),
        transitions=(),
    )
    spec_fx = RenderSpec(pieces=spec_plain.pieces, segments=spec_plain.segments, video_fx=fx)
    fc_fx = _fc(build_render_command_v2(spec_fx, Path("pfx.partial.mp4"), window=PreviewWindow(3.457, 11.457)))
    # floor(3.457 * 30) = 103
    assert "settb=1/30,setpts=N+103" in fc_fx
    assert "/30/TB" not in fc_fx


def test_zoom_through_multiplies_block():
    segs_raw = [
        {"start": 0.0, "end": 3.0, "layout": "fit_blur"},
        {"start": 3.0, "end": 6.0, "layout": "fit_blur", "transition": {"type": "zoom_through", "duration": 0.4}},
    ]
    eff = [{"id": "z", "type": "zoom", "start": 2.0, "end": 4.0, "scale": 1.4, "x": 0.2, "y": 0.8, "motion": "instant"}]
    fx = VideoFx(effects=tuple(eff), transitions=tuple(effective_transitions(segs_raw, eff)))
    exprs = zoom_exprs(fx)
    assert exprs is not None
    s_expr, x_expr, y_expr = exprs
    # At join t=3.0: 1.4 * 1.25 = 1.75
    assert eval_effect_expr(s_expr, 3.0) == pytest.approx(1.75, abs=1e-6)
    st = video_effect_state(3.0, eff, segs_raw)
    assert eval_effect_expr(x_expr, 3.0) == pytest.approx(st.x0, abs=1e-6)
    assert eval_effect_expr(y_expr, 3.0) == pytest.approx(st.y0, abs=1e-6)


def test_fx_chain_output_1080x1920_sar1():
    eff = [{"id": "z1", "type": "zoom", "start": 1.0, "end": 2.0, "scale": 1.3, "x": 0.5, "y": 0.5, "motion": "instant"}]
    fx = VideoFx(effects=tuple(eff), transitions=())
    parts = video_fx_filters("vc", "vfx", fx, total_frames=90)
    joined = ";".join(parts)
    assert "crop=1080:1920:" in joined
    assert "setsar=1" in joined
    assert joined.endswith("[vfx]")


def _extract_slice_scale_crop_exprs(parts: list[str]) -> tuple[str, str, str]:
    scale_part = next(p for p in parts if "eval=frame" in p)
    w_marker = "scale=w='"
    h_marker = "':h='"
    eval_marker = "':eval=frame"
    i0 = scale_part.index(w_marker) + len(w_marker)
    i1 = scale_part.index(h_marker, i0)
    w_expr = scale_part[i0:i1]
    cx_marker = "crop=1080:1920:x='"
    cy_marker = "':y='"
    sar_marker = "':exact=1,setsar=1"
    j0 = scale_part.index(cx_marker) + len(cx_marker)
    j1 = scale_part.index(cy_marker, j0)
    j2 = scale_part.index(sar_marker, j1)
    return w_expr, scale_part[j0:j1], scale_part[j1 + len(cy_marker) : j2]


@pytest.mark.parametrize("start", [3.7, 6.9, 7.4, 7.9])
def test_per_slice_punch_in_first_frame_with_ffmpeg_time(start: float):
    end = round(start + 1.0, 3)
    eff = [{"id": "zp", "type": "zoom", "start": start, "end": end, "scale": 1.4, "x": 0.5, "y": 0.5, "motion": "instant"}]
    fx = VideoFx(effects=tuple(eff), transitions=())
    total_frames = round((end + 1.0) * 30)
    parts = video_fx_filters("vc", "vfx", fx, total_frames=total_frames)
    w_expr, _, _ = _extract_slice_scale_crop_exprs(parts)
    f0 = round(start * 30)
    t_ffmpeg = f0 * (1.0 / 30.0)
    # ffmpeg computes t = n * (1/30) which is 1 ulp below start (e.g. 111 * (1/30) = 3.6999999999999997)
    st = video_effect_state(f0 / 30.0, eff, [])
    exp_w = round(1080 * st.scale / 2) * 2
    assert eval_effect_expr(w_expr, t_ffmpeg) == exp_w
    # Pre-block frame (f0 - 1) must still be unzoomed if inside expression
    t_prev = (f0 - 1) * (1.0 / 30.0)
    assert eval_effect_expr(w_expr, t_prev) == 1080.0


def test_per_slice_scale_uses_nearest_even_rounding():
    # S = 1.15 -> 1080 * 1.15 = 1242 -> round(1242/2)*2 = 1242; pick S=1.135 -> 1080*1.135 = 1225.8 -> nearest even 1226 (trunc gave 1224)
    eff = [{"id": "z", "type": "zoom", "start": 1.0, "end": 2.0, "scale": 1.135, "x": 0.5, "y": 0.5, "motion": "instant"}]
    fx = VideoFx(effects=tuple(eff), transitions=())
    parts = video_fx_filters("vc", "vfx", fx, total_frames=90)
    w_expr, _, _ = _extract_slice_scale_crop_exprs(parts)
    assert eval_effect_expr(w_expr, 45 * (1.0 / 30.0)) == 1226.0


def test_build_slices_off_grid():
    eff = [{"id": "z1", "type": "zoom", "start": 1.016, "end": 2.516, "scale": 1.3, "x": 0.5, "y": 0.5, "motion": "instant"}]
    segs = [
        {"start": 0.0, "end": 0.75, "layout": "fit_blur"},
        {"start": 0.75, "end": 3.5, "layout": "fit_blur", "transition": {"type": "dip_black", "duration": 0.4}},
    ]
    trs = effective_transitions(segs, eff)
    fx = VideoFx(effects=tuple(eff), transitions=tuple(trs))
    slices = _build_slices(fx, 0, 105)
    # Transition join at floor(0.75*30+0.5)=23 -> 23/30, h=0.2 -> lo=17/30 (f0=17), hi=29/30 (f1=29).
    # Zoom [1.016..2.516] -> ceil(30.48)=31 .. ceil(75.48)=76.
    assert [(s.f0, s.f1, s.zoom, len(s.color_trs)) for s in slices] == [
        (0, 17, False, 0),
        (17, 29, False, 1),
        (29, 31, False, 0),
        (31, 76, True, 0),
        (76, 105, False, 0),
    ]


def test_setpts_uses_integer_ticks_without_tb():
    eff = [{"id": "z1", "type": "zoom", "start": 4.1, "end": 5.5, "scale": 1.4, "x": 0.5, "y": 0.5, "motion": "instant"}]
    segs = [
        {"start": 0.0, "end": 4.1, "layout": "fit_blur"},
        {"start": 4.1, "end": 17.0, "layout": "fit_blur", "transition": {"type": "dip_black", "duration": 0.4}},
    ]
    trs = effective_transitions(segs, eff)
    fx = VideoFx(effects=tuple(eff), transitions=tuple(trs))

    # Multi-slice active filters must use integer ticks setpts=N+0 / setpts=N+{n_base}, never /TB
    parts = video_fx_filters("vc", "vfx", fx, total_frames=540)
    joined = ";".join(parts)
    assert "settb=1/30,setpts=N+0" in joined
    assert "/TB" not in joined

    # Passthrough window filters also must not contain /TB
    parts_idle = video_fx_filters("vc", "vfx", fx, win=(10.0, 12.0), total_frames=60)
    assert parts_idle == ["[vc]settb=1/30,setpts=N+300[vfx]"]

    # Affected frame indices under old setpts=(N+n)/30/TB must evaluate active at exact pts*(1/30)
    w_expr, _, _ = _extract_slice_scale_crop_exprs(parts)
    for idx in (123,):
        assert eval_effect_expr(w_expr, idx * (1.0 / 30.0)) == round(1080 * 1.4 / 2) * 2

    # Additional affected boundaries from sub-60s table: 245, 490, 505, 965
    for idx in (245, 490, 505, 965):
        start_s = idx / 30.0
        eff2 = [{"id": "zp", "type": "zoom", "start": start_s, "end": start_s + 0.5, "scale": 1.3, "x": 0.5, "y": 0.5, "motion": "instant"}]
        parts2 = video_fx_filters("vc", "vfx", VideoFx(effects=tuple(eff2), transitions=()), total_frames=idx + 30)
        assert "/TB" not in ";".join(parts2)
        w2, _, _ = _extract_slice_scale_crop_exprs(parts2)
        assert eval_effect_expr(w2, idx * (1.0 / 30.0)) == round(1080 * 1.3 / 2) * 2


def test_eval_effect_expr_half_away_from_zero():
    # ffmpeg round() rounds half away from zero: 540*1.375 = 742.5 -> 743 (Python round gave 742)
    assert eval_effect_expr("round(540*1.375)", 0.0) == 743.0
    assert eval_effect_expr("round(-2.5)", 0.0) == -3.0
    assert eval_effect_expr("round(2.5)", 0.0) == 3.0


def test_effected_preview_sticker_uses_integer_ticks_no_tb():
    fx = VideoFx(
        effects=({"id": "z", "type": "zoom", "start": 0.2, "end": 1.0, "scale": 1.2, "motion": "instant", "x": 0.5, "y": 0.5},),
        transitions=(),
    )
    spec = RenderSpec(
        pieces=[PieceInput(Path("media/p0.mp4"), 0.0, 6.0, 1080, 1920, True)],
        segments=[SegmentSpec(0.0, 6.0, 0, "face_crop", {"x": 0.5, "zoom": 1.0})],
        png_overlays=[
            PngOverlay(
                Path("assets/emoji/1f525.png"),
                x=0.5,
                y=0.5,
                size=180,
                height=180,
                start=3.06,
                end=4.5,
                in_type="pop",
                out_type="none",
                legacy=False,
            ),
            PngOverlay(
                Path("assets/shapes/badge.png"),
                x=0.5,
                y=0.3,
                size=160,
                start=3.03,
                end=4.5,
                legacy=True,
            ),
        ],
        video_fx=fx,
    )
    fc = _fc(build_render_command_v2(spec, Path("out/prev.partial.mp4"), window=PreviewWindow(3.034, 5.0)))
    sticker_chains = [seg for seg in fc.split(";") if seg.endswith("[ov0]") or seg.endswith("[ov1]")]
    assert len(sticker_chains) == 2
    for ch in sticker_chains:
        assert "/TB" not in ch, f"Effected preview sticker chain used /TB: {ch}"
    assert "setpts=PTS+92" in sticker_chains[0]
    assert "setpts=PTS+91" in sticker_chains[1]


def test_pan_center_expr_matches_state():
    eff = [
        {
            "id": "zp1",
            "type": "zoom",
            "start": 1.0,
            "end": 3.0,
            "scale": 1.4,
            "x": 0.3,
            "y": 0.5,
            "end_x": 0.7,
            "end_y": 0.2,
            "motion": "smooth",
        }
    ]
    fx = VideoFx(effects=tuple(eff), transitions=())
    exprs = zoom_exprs(fx)
    assert exprs is not None
    s_e, x_e, y_e = exprs
    for t in (1.0, 1.25, 1.5, 2.0, 2.5, 2.99):
        st = video_effect_state(t, eff, [])
        assert eval_effect_expr(s_e, t) == pytest.approx(st.scale, abs=1e-6)
        assert eval_effect_expr(x_e, t) == pytest.approx(st.x0, abs=1e-6)
        assert eval_effect_expr(y_e, t) == pytest.approx(st.y0, abs=1e-6)


def test_zoom_through_on_pan_block_uses_locked_center():
    eff = [
        {
            "id": "zp2",
            "type": "zoom",
            "start": 2.0,
            "end": 4.0,
            "scale": 1.3,
            "x": 0.2,
            "y": 0.3,
            "end_x": 0.8,
            "end_y": 0.7,
            "motion": "instant",
        }
    ]
    segs = [
        {"start": 0.0, "end": 3.0, "layout": "fit_blur"},
        {"start": 3.0, "end": 6.0, "layout": "fit_blur", "transition": {"type": "zoom_through", "duration": 0.4}},
    ]
    trs = effective_transitions(segs, eff)
    assert trs[0].center == pytest.approx((0.5, 0.5), abs=1e-6)
    fx = VideoFx(effects=tuple(eff), transitions=tuple(trs))
    exprs = zoom_exprs(fx)
    assert exprs is not None
    _, x_e, y_e = exprs
    for t in (2.8, 2.9, 3.0, 3.1, 3.19):
        st = video_effect_state(t, eff, segs)
        assert eval_effect_expr(x_e, t) == pytest.approx(st.x0, abs=1e-6)
        assert eval_effect_expr(y_e, t) == pytest.approx(st.y0, abs=1e-6)

