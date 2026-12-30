"""Tests for V15d ffmpeg video effects chain, zoom expressions, and exact frame grid (Task 3)."""
import json
import re
from pathlib import Path

import pytest

from app.core.config import REPO_DIR
from app.domain.canvas import DEFAULT_CANVAS
from app.domain.video_effects import effective_transitions, video_effect_state, zoom_block_scale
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


def _extract_color_geq_exprs(parts: list[str]) -> dict[str, str]:
    geq_part = next(p for p in parts if "color=c=" in p and "geq=" in p)
    out: dict[str, str] = {}
    for ch in ("r", "g", "b", "a"):
        m = re.search(rf"(?:geq=|:){ch}='([^']+)'", geq_part)
        assert m is not None, f"Channel {ch} not found in {geq_part}"
        out[ch] = m.group(1)
    return out


@pytest.mark.parametrize(
    ("motion", "start", "end", "scale"),
    [
        ("zoom_out", 1.0, 3.0, 1.35),
        ("breathe", 0.5, 2.5, 1.4),
        ("crash", 1.0, 3.0, 1.5),
        ("crash", 1.0, 1.2, 2.0),
        ("pulse", 0.8, 2.8, 1.45),
    ],
)
def test_new_zoom_block_scale_expr_matches_domain(motion: str, start: float, end: float, scale: float):
    eff = [
        {
            "id": f"z_{motion}",
            "type": "zoom",
            "start": start,
            "end": end,
            "scale": scale,
            "x": 0.5,
            "y": 0.5,
            "motion": motion,
        }
    ]
    fx = VideoFx(effects=tuple(eff), transitions=())
    exprs = zoom_exprs(fx)
    assert exprs is not None
    s_expr, _, _ = exprs
    length = end - start
    samples = [start + (length * i) / 11.0 for i in range(11)] + [end - 0.001]
    for t in samples:
        expected = zoom_block_scale(eff[0], t)
        assert eval_effect_expr(s_expr, t) == pytest.approx(expected, abs=1e-5), f"{motion} t={t}"


def test_color_overlay_mixed_warm_flash_and_dip_black():
    from app.domain.video_effects import JoinTransition
    from app.pipeline.video_effects import _color_overlay_chain

    tr_warm = JoinTransition(index=1, j=1.0, h=0.2, type="warm_flash", center=(0.5, 0.5))
    tr_dip = JoinTransition(index=2, j=1.3, h=0.2, type="dip_black", center=(0.5, 0.5))
    chain = _color_overlay_chain("fxov0", 24, 45, (tr_warm, tr_dip), DEFAULT_CANVAS)
    exprs = _extract_color_geq_exprs([chain])

    # Single active transition points
    assert (
        eval_effect_expr(exprs["r"], 1.0),
        eval_effect_expr(exprs["g"], 1.0),
        eval_effect_expr(exprs["b"], 1.0),
    ) == pytest.approx((255.0, 232.0, 181.0), abs=1e-5)
    assert (
        eval_effect_expr(exprs["r"], 1.3),
        eval_effect_expr(exprs["g"], 1.3),
        eval_effect_expr(exprs["b"], 1.3),
    ) == pytest.approx((0.0, 0.0, 0.0), abs=1e-5)

    # Overlap at t=1.15: tr_warm alpha=0.22, tr_dip alpha=0.25 -> dip_black wins
    assert (
        eval_effect_expr(exprs["r"], 1.15),
        eval_effect_expr(exprs["g"], 1.15),
        eval_effect_expr(exprs["b"], 1.15),
    ) == pytest.approx((0.0, 0.0, 0.0), abs=1e-5)
    assert eval_effect_expr(exprs["a"], 1.15) / 255.0 == pytest.approx(0.25, abs=1e-5)

    # Overlap at t=1.12: tr_warm alpha=0.352, tr_dip alpha=0.10 -> warm_flash wins
    assert (
        eval_effect_expr(exprs["r"], 1.12),
        eval_effect_expr(exprs["g"], 1.12),
        eval_effect_expr(exprs["b"], 1.12),
    ) == pytest.approx((255.0, 232.0, 181.0), abs=1e-5)
    assert eval_effect_expr(exprs["a"], 1.12) / 255.0 == pytest.approx(0.352, abs=1e-5)

    # Glitch (#FFFFFF, alpha=0 when p<=0.72) overlapping warm_flash must not tint warm_flash white
    tr_glitch = JoinTransition(index=1, j=1.0, h=0.2, type="glitch", center=(0.5, 0.5))
    tr_warm_hi = JoinTransition(index=2, j=1.05, h=0.2, type="warm_flash", center=(0.5, 0.5))
    g_chain = _color_overlay_chain("fxov1", 25, 36, (tr_glitch, tr_warm_hi), DEFAULT_CANVAS)
    g_exprs = _extract_color_geq_exprs([g_chain])
    # At t=0.90: glitch p=0.5 (alpha=0), warm_flash p=0.25 (alpha=0.22) -> warm_flash wins
    assert (
        eval_effect_expr(g_exprs["r"], 0.90),
        eval_effect_expr(g_exprs["g"], 0.90),
        eval_effect_expr(g_exprs["b"], 0.90),
    ) == pytest.approx((255.0, 232.0, 181.0), abs=1e-5)

    # Tie: identical active alpha (1.0 at t=1.0) -> later transition wins (matching domain >= rule)
    tr_dip_tie = JoinTransition(index=1, j=1.0, h=0.2, type="dip_black", center=(0.5, 0.5))
    tr_flash_tie = JoinTransition(index=2, j=1.0, h=0.2, type="flash", center=(0.5, 0.5))
    tie_chain = _color_overlay_chain("fxov2", 24, 36, (tr_dip_tie, tr_flash_tie), DEFAULT_CANVAS)
    tie_exprs = _extract_color_geq_exprs([tie_chain])
    assert (
        eval_effect_expr(tie_exprs["r"], 1.0),
        eval_effect_expr(tie_exprs["g"], 1.0),
        eval_effect_expr(tie_exprs["b"], 1.0),
    ) == pytest.approx((255.0, 255.0, 255.0), abs=1e-5)

    tie_rev_chain = _color_overlay_chain("fxov3", 24, 36, (tr_flash_tie, tr_dip_tie), DEFAULT_CANVAS)
    tie_rev_exprs = _extract_color_geq_exprs([tie_rev_chain])
    assert (
        eval_effect_expr(tie_rev_exprs["r"], 1.0),
        eval_effect_expr(tie_rev_exprs["g"], 1.0),
        eval_effect_expr(tie_rev_exprs["b"], 1.0),
    ) == pytest.approx((0.0, 0.0, 0.0), abs=1e-5)

    # Also verify glitch peak (0.32) loses to warm_flash (0.88) even when glitch is later
    tr_warm_dom = JoinTransition(index=1, j=1.0, h=0.2, type="warm_flash", center=(0.5, 0.5))
    tr_glitch_late = JoinTransition(index=2, j=1.0, h=0.2, type="glitch", center=(0.5, 0.5))
    gw_chain = _color_overlay_chain("fxov4", 24, 36, (tr_warm_dom, tr_glitch_late), DEFAULT_CANVAS)
    gw_exprs = _extract_color_geq_exprs([gw_chain])
    assert (
        eval_effect_expr(gw_exprs["r"], 1.0),
        eval_effect_expr(gw_exprs["g"], 1.0),
        eval_effect_expr(gw_exprs["b"], 1.0),
    ) == pytest.approx((255.0, 232.0, 181.0), abs=1e-5)


def test_blur_through_and_glitch_slice_filters():
    # Blur through on join 2.0 (h=0.225 -> [1.775, 2.225)); untouched spans stay bypassed
    segs_blur = [
        {"start": 0.0, "end": 2.0, "layout": "fit_blur"},
        {"start": 2.0, "end": 4.0, "layout": "fit_blur", "transition": {"type": "blur_through", "duration": 0.45}},
    ]
    eff_blur = [{"id": "z1", "type": "zoom", "start": 1.0, "end": 3.0, "scale": 1.3, "x": 0.25, "y": 0.75, "motion": "instant"}]
    trs_blur = effective_transitions(segs_blur, eff_blur)
    fx_blur = VideoFx(effects=tuple(eff_blur), transitions=tuple(trs_blur))
    parts_blur = video_fx_filters("vc", "vfx", fx_blur, total_frames=120)
    joined_blur = ";".join(parts_blur)
    assert "gblur=" in joined_blur
    assert "alphamerge" in joined_blur
    assert "overlay=0:0:shortest=1" in joined_blur
    # Only the active blur slice (1 of 5 slices) should run gblur/alphamerge
    assert joined_blur.count("gblur=") == 1
    assert joined_blur.count("alphamerge") == 1
    # Untouched head slice [0, 30) should just trim without gblur/eval=frame
    head_slice = next(p for p in parts_blur if p.startswith("[fxsp0]"))
    assert "gblur=" not in head_slice and "eval=frame" not in head_slice
    # Blur through overlapping zoom block must preserve zoom block center
    exprs_blur = zoom_exprs(fx_blur)
    assert exprs_blur is not None
    st_blur = video_effect_state(2.0, eff_blur, segs_blur)
    assert eval_effect_expr(exprs_blur[0], 2.0) == pytest.approx(st_blur.scale, abs=1e-5)
    assert eval_effect_expr(exprs_blur[1], 2.0) == pytest.approx(st_blur.x0, abs=1e-5)
    assert eval_effect_expr(exprs_blur[2], 2.0) == pytest.approx(st_blur.y0, abs=1e-5)

    # Glitch on custom canvas width 1080 -> shift = max(2, round(8 * 1080 / 360)) = 24
    segs_glitch = [
        {"start": 0.0, "end": 2.0, "layout": "fit_blur"},
        {"start": 2.0, "end": 4.0, "layout": "fit_blur", "transition": {"type": "glitch", "duration": 0.3}},
    ]
    trs_glitch = effective_transitions(segs_glitch, [])
    fx_glitch = VideoFx(effects=(), transitions=tuple(trs_glitch))
    parts_glitch = video_fx_filters("vc", "vfx", fx_glitch, total_frames=120, canvas=DEFAULT_CANVAS)
    joined_glitch = ";".join(parts_glitch)
    rgbashifts = re.findall(r"rgbashift=rh=(-?\d+):bh=(-?\d+):edge=smear:enable='between\(t,[^)]+\)'", joined_glitch)
    assert len(rgbashifts) == 4
    rhs = [int(r) for r, _ in rgbashifts]
    bhs = [int(b) for _, b in rgbashifts]
    assert all(r == -b for r, b in zip(rhs, bhs))
    assert max(abs(r) for r in rhs) == max(2, round(8 * 1080 / 360))
    for r0, r1 in zip(rhs, rhs[1:]):
        assert (r0 > 0) != (r1 > 0), f"Expected alternating signs, got {rhs}"
    # Peak flash overlay must also be emitted for glitch
    assert "color=c=0xFFFFFF" in joined_glitch


def test_double_flash_and_dip_snap_alpha_exprs():
    segs_df = [
        {"start": 0.0, "end": 2.0, "layout": "fit_blur"},
        {"start": 2.0, "end": 4.0, "layout": "fit_blur", "transition": {"type": "double_flash", "duration": 0.4}},
    ]
    trs_df = effective_transitions(segs_df, [])
    fx_df = VideoFx(effects=(), transitions=tuple(trs_df))
    parts_df = video_fx_filters("vc", "vfx", fx_df, total_frames=120)
    a_df = _extract_color_geq_exprs(parts_df)["a"]
    j, h = trs_df[0].j, trs_df[0].h
    for t in (j - h, j - 0.48 * h, j, j + 0.43 * h, j + h - 0.001):
        st = video_effect_state(t, [], segs_df)
        assert eval_effect_expr(a_df, t) / 255.0 == pytest.approx(st.alpha, abs=1e-5), f"double_flash t={t}"

    segs_ds = [
        {"start": 0.0, "end": 2.0, "layout": "fit_blur"},
        {"start": 2.0, "end": 4.0, "layout": "fit_blur", "transition": {"type": "dip_snap", "duration": 0.35}},
    ]
    trs_ds = effective_transitions(segs_ds, [])
    fx_ds = VideoFx(effects=(), transitions=tuple(trs_ds))
    parts_ds = video_fx_filters("vc", "vfx", fx_ds, total_frames=120)
    a_ds = _extract_color_geq_exprs(parts_ds)["a"]
    j2, h2 = trs_ds[0].j, trs_ds[0].h
    for t in (j2 - h2, j2 - h2 * 0.17 - 0.002, j2 - 0.01, j2, j2 + h2 * 0.5, j2 + h2 - 0.001):
        st = video_effect_state(t, [], segs_ds)
        assert eval_effect_expr(a_ds, t) / 255.0 == pytest.approx(st.alpha, abs=1e-5), f"dip_snap t={t}"


def test_flash_zoom_emits_scale_and_color_overlay():
    segs_fz = [
        {"start": 0.0, "end": 2.0, "layout": "fit_blur"},
        {"start": 2.0, "end": 4.0, "layout": "fit_blur", "transition": {"type": "flash_zoom", "duration": 0.4}},
    ]
    trs_fz = effective_transitions(segs_fz, [])
    fx_fz = VideoFx(effects=(), transitions=tuple(trs_fz))
    exprs = zoom_exprs(fx_fz)
    assert exprs is not None
    st_mid = video_effect_state(2.0, [], segs_fz)
    assert eval_effect_expr(exprs[0], 2.0) == pytest.approx(st_mid.scale, abs=1e-5)
    parts = video_fx_filters("vc", "vfx", fx_fz, total_frames=120)
    joined = ";".join(parts)
    assert "eval=frame" in joined
    assert "color=c=0xFFFFFF" in joined
    a_fz = _extract_color_geq_exprs(parts)["a"]
    assert eval_effect_expr(a_fz, 2.0) / 255.0 == pytest.approx(st_mid.alpha, abs=1e-5)

