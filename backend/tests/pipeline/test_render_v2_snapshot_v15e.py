"""Byte-identical snapshot test for V15e: clips without keyframes/pan match 852ab3c exactly."""
import json
from pathlib import Path

from app.core.models import SubtitleLine
from app.domain.clip_doc import Overlay
from app.domain.style import default_style
from app.domain.video_effects import effective_transitions
from app.pipeline.ass_v2 import build_ass_v2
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

SNAP_PATH = Path(__file__).resolve().parent / "snapshots" / "v15e_no_kf_no_pan_cmd.json"


def _norm(cmd: list[str]) -> list[str]:
    return [arg.replace("\\", "/") for arg in cmd]


def _base_spec() -> RenderSpec:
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
            PngOverlay(
                Path("assets/emoji/1f600.png"),
                x=0.5,
                y=0.8,
                size=120,
                start=2.0,
                end=4.0,
                rotation=5.0,
                legacy=True,
            ),
        ],
        logo=LogoInput(Path("assets/logo.png"), anchor="top-right", size=140, opacity=0.85),
    )


def test_no_keyframes_no_pan_byte_identical():
    snap = json.loads(SNAP_PATH.read_text(encoding="utf-8"))
    spec_no_fx = _base_spec()
    eff = [{"id": "z1", "type": "zoom", "start": 1.0, "end": 3.5, "scale": 1.4, "x": 0.3, "y": 0.6, "motion": "smooth"}]
    segs_raw = [
        {"start": 0.0, "end": 5.0, "layout": "face_crop"},
        {"start": 5.0, "end": 10.0, "layout": "fit_blur", "transition": {"type": "dip_black", "duration": 0.4}},
        {"start": 10.0, "end": 15.0, "layout": "stack", "transition": {"type": "zoom_through", "duration": 0.4}},
    ]
    fx = VideoFx(effects=tuple(eff), transitions=tuple(effective_transitions(segs_raw, eff)))
    spec_fx = RenderSpec(**{**spec_no_fx.__dict__, "video_fx": fx})

    assert _norm(build_render_command_v2(spec_no_fx, Path("out/final.partial.mp4"))) == _norm(snap["no_fx_full"])
    assert _norm(build_render_command_v2(spec_no_fx, Path("out/p0.partial.mp4"), window=PreviewWindow(0.0, 8.0))) == _norm(snap["no_fx_prev_0"])
    assert _norm(build_render_command_v2(spec_no_fx, Path("out/p3.partial.mp4"), window=PreviewWindow(3.457, 11.457))) == _norm(snap["no_fx_prev_3457"])
    assert _norm(build_render_command_v2(spec_fx, Path("out/fx.partial.mp4"))) == _norm(snap["fx_full"])
    assert _norm(build_render_command_v2(spec_fx, Path("out/fxp0.partial.mp4"), window=PreviewWindow(0.0, 8.0))) == _norm(snap["fx_prev_0"])
    assert _norm(build_render_command_v2(spec_fx, Path("out/fxp3.partial.mp4"), window=PreviewWindow(3.457, 11.457))) == _norm(snap["fx_prev_3457"])

    ass_text = build_ass_v2(
        lines=[SubtitleLine(id=1, start=0.5, end=2.5, text="Halo dunia", words=[])],
        hook="Uji",
        hook_duration=3.0,
        style=default_style(),
        overlays=[
            Overlay(
                id="sh1",
                type="shape",
                start=0.5,
                end=3.0,
                x=0.5,
                y=0.5,
                style={
                    "shape": "rect",
                    "w": 200,
                    "h": 100,
                    "fill": "#FFD400",
                    "outline_color": "#FFFFFF",
                    "outline_width": 4,
                    "opacity": 1.0,
                },
            )
        ],
        clip_duration=15.0,
    )
    assert ass_text == snap["ass_text"]
