"""V20: a 9:16 clip renders exactly as it did at fd7cd16 (ASS text and every ffmpeg argument).

The snapshot was written from fd7cd16 before any V20 code existed. Never regenerate it: a difference is a bug.
"""
import json
from pathlib import Path

import pytest

from app.core.models import SubtitleLine, Word
from app.domain.clip_doc import Overlay
from app.domain.shapes import SHAPE_KINDS
from app.domain.style import deep_merge, default_style
from app.domain.video_effects import effective_transitions
from app.pipeline.ass_v2 import build_ass_v2
from app.pipeline.audio_mix import AudioMix, MusicInput, SfxInput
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

SNAP_PATH = Path(__file__).resolve().parent / "snapshots" / "v20_portrait.json"
FACECAM_BOX = {"x": 0.7, "y": 0.05, "w": 0.25, "h": 0.4}
SOURCE_SIZES = {"wide": (1920, 1080), "tall": (1080, 1920), "odd": (1283, 719)}
LAYOUT_PARAMS = {
    "face_crop": {"x": 0.3, "zoom": 1.0},
    "face_crop_zoom": {"x": 0.92, "zoom": 1.7},
    "gameplay_full": {"x": 0.3, "zoom": 1.0},
    "gameplay_full_zoom": {"x": 0.08, "zoom": 1.7},
    "fit_blur": {},
    "fit_blur_moved": {"y": 0.2, "scale": 1.3},
    "fit_solid": {},
    "fit_solid_moved": {"y": 0.2, "scale": 1.3, "color": "#123456"},
    "facecam_gameplay": {"split": 0.34, "game_x": 0.4},
    "facecam_full": {},
    "stack": {"split": 0.45, "top": {"x": 0.2, "zoom": 1.0}, "bottom": {"x": 0.7, "zoom": 1.4}},
}


def _layout_spec(case: str, size: tuple[int, int]) -> RenderSpec:
    layout = case.removesuffix("_zoom").removesuffix("_moved")
    is_stack = layout == "stack"
    return RenderSpec(
        pieces=[PieceInput(Path("media/p0.mp4"), 1.0, 11.0, *size, True)],
        secondaries=[SecondaryInput(Path("media/sec.mp4"), 1.5, 1280, 720)] if is_stack else [],
        segments=[
            SegmentSpec(
                0.0, 10.0, 0, layout, LAYOUT_PARAMS[case],
                facecam_box=FACECAM_BOX,
                secondary_index=0 if is_stack else None,
            )
        ],
        ass_path=Path("out/subs.ass"),
        fonts_dir=Path("assets/fonts"),
    )


def _full_spec() -> RenderSpec:
    """Every renderer feature in one clip: stickers, keyframes, logo, moving zoom, transitions, music."""
    zooms = [
        {"id": "z1", "type": "zoom", "start": 1.0, "end": 3.5, "scale": 1.4, "x": 0.3, "y": 0.6, "motion": "smooth"},
        {"id": "z2", "type": "zoom", "start": 4.0, "end": 7.0, "scale": 1.6, "x": 0.2, "y": 0.3,
         "end_x": 0.8, "end_y": 0.7, "motion": "slow"},
    ]
    layouts = ["face_crop", "fit_blur", "fit_solid", "facecam_gameplay", "gameplay_full"]
    kinds = [None, "dip_black", "dip_white", "flash", "zoom_through"]
    raw = [
        {"start": i * 4.0, "end": (i + 1) * 4.0, "layout": layout,
         **({"transition": {"type": kind, "duration": 0.4}} if kind else {})}
        for i, (layout, kind) in enumerate(zip(layouts, kinds))
    ]
    keyframes = (
        {"t": 0.0, "x": 0.25, "y": 0.4, "scale": 0.7, "opacity": 0.3, "ease": "easeInOutSine"},
        {"t": 1.5, "x": 0.75, "y": 0.5, "scale": 1.3, "opacity": 1.0, "ease": "linear"},
    )
    sticker = {"path": Path("assets/s.png"), "size": 180, "height": 120, "legacy": False}
    return RenderSpec(
        pieces=[PieceInput(Path("media/p0.mp4"), 2.0, 22.0, 1920, 1080, True)],
        segments=[
            SegmentSpec(i * 4.0, (i + 1) * 4.0, 0, layout, LAYOUT_PARAMS[layout], facecam_box=FACECAM_BOX)
            for i, layout in enumerate(layouts)
        ],
        ass_path=Path("out/subs.ass"),
        fonts_dir=Path("assets/fonts"),
        png_overlays=[
            PngOverlay(x=0.3, y=0.4, start=1.2, end=6.0, rotation=15.0, opacity=0.9,
                       in_type="pop", out_type="zoom", **sticker),
            PngOverlay(x=0.5, y=0.5, start=2.0, end=5.0, keyframes=keyframes, **sticker),
            PngOverlay(Path("assets/e.png"), x=0.5, y=0.8, size=120, start=2.0, end=4.0, rotation=5.0),
        ],
        logo=LogoInput(Path("assets/logo.png"), anchor="bottom-left", size=140, opacity=0.85),
        video_fx=VideoFx(effects=tuple(zooms), transitions=tuple(effective_transitions(raw, zooms))),
        audio_mix=AudioMix(
            voice_gain=1.0,
            files=(Path("media/music.mp3"), Path("media/sfx.wav")),
            music=MusicInput(0, 0.0, 20.0, 1.0, 0.3, 0.5, 1.0),
            sfx=(SfxInput(1, 3.0, 0.8),),
        ),
    )


def _lines() -> list[SubtitleLine]:
    words = "halo semua kabar kalian bagaimana hari ini".split()
    timed = [Word(w=w, start=round(0.5 + i * 0.4, 3), end=round(0.9 + i * 0.4, 3)) for i, w in enumerate(words)]
    first, second = timed[:4], timed[4:]
    return [
        SubtitleLine(id=1, start=first[0].start, end=first[-1].end, text="halo semua kabar kalian", words=first),
        SubtitleLine(id=2, start=second[0].start, end=second[-1].end, text="bagaimana hari ini", words=second),
        SubtitleLine(id=3, start=4.0, end=6.0, text="how are you today my friend\napa kabar kamu", words=[]),
    ]


def _overlays() -> list[Overlay]:
    label_box = {"enabled": True, "color": "#112233", "opacity": 0.7, "padding": 14, "radius": 10}
    base = {"start": 0.5, "end": 5.0}
    shapes = [
        Overlay(id=f"s{i}", type="shape", x=0.2 + i * 0.1, y=0.6, rotation=12.0 * i, **base,
                style={"shape": kind, "w": 300, "h": 40 if kind == "line" else 160, "fill": "#FFD400",
                       "outline_color": "#FFFFFF", "outline_width": 4, "opacity": 0.8,
                       "animation": {"in": "pop", "out": "fade"}})
        for i, kind in enumerate(SHAPE_KINDS)
    ]
    return [
        *shapes,
        Overlay(id="l1", type="label", x=0.3, y=0.25, text="Label polos", style={}, **base),
        Overlay(id="l2", type="label", x=0.7, y=0.35, rotation=8.0, text="Label\nkotak",
                style={"size": 60, "box": label_box, "animation": {"in": "rise", "out": "fade"}}, **base),
        Overlay(id="a1", type="arrow", x=0.5, y=0.5, rotation=45.0, style={}, **base),
    ]


SUBTITLE_MODES: dict[str, dict] = {
    "plain": {},
    "highlight": {"mode": "highlight_word"},
    "box": {"box": {"enabled": True}},
    "box_full": {"box": {"enabled": True, "width": "full"}},
    "word": {"animation": {"mode": "word", "type": "pop"}},
    "active": {"animation": {"mode": "active", "type": "bounce"}, "box": {"enabled": True}},
    "emphasis": {"mode": "highlight_word", "highlight_scale": 1.4, "highlight_font": "Bangers",
                 "highlight_box": {"enabled": True}},
    "glow_shadow": {"glow": {"enabled": True}, "shadow": {"enabled": True, "softness": 8}},
    "bilingual": {"language_mode": "bilingual", "box": {"enabled": True}},
}
OFFSETS = {"top": 260, "middle": -120, "bottom": 420}


def _ass(mode: str, anchor: str) -> str:
    position = {"position": {"anchor": anchor, "offset_y": OFFSETS[anchor]}}
    hook = {**position, "size": 120, "box": {"enabled": mode != "plain", "width": "full" if anchor == "top" else "text"}}
    if mode in ("word", "active"):
        hook["animation"] = {"in": "rise", "out": "fade"}
    if mode == "glow_shadow":
        hook.update(glow={"enabled": True}, shadow={"enabled": True, "softness": 6})
    style = deep_merge(default_style(), {"subtitle": {**SUBTITLE_MODES[mode], **position}, "hook": hook})
    overlays = _overlays() if anchor == "bottom" else []
    return build_ass_v2(_lines(), "Ini hook yang cukup panjang untuk dua baris", 3.0, style, overlays, 8.0, language="id")


def _command(spec: RenderSpec, window: PreviewWindow | None = None) -> list[str]:
    return [arg.replace("\\", "/") for arg in build_render_command_v2(spec, Path("out/x.partial.mp4"), window=window)]


CASES = {
    **{
        f"layout/{case}/{size_name}/{kind}": (lambda c=case, s=size, w=window: _command(_layout_spec(c, s), w))
        for case in LAYOUT_PARAMS
        for size_name, size in SOURCE_SIZES.items()
        for kind, window in (("full", None), ("preview", PreviewWindow(1.0, 9.0)))
    },
    "all/full": lambda: _command(_full_spec()),
    "all/preview": lambda: _command(_full_spec(), PreviewWindow(3.457, 11.457)),
    **{
        f"ass/{mode}/{anchor}": (lambda m=mode, a=anchor: _ass(m, a))
        for mode in SUBTITLE_MODES
        for anchor in OFFSETS
    },
}


@pytest.mark.parametrize("case", list(CASES))
def test_portrait_output_is_unchanged(case):
    snapshot = json.loads(SNAP_PATH.read_text(encoding="utf-8"))
    assert CASES[case]() == snapshot[case]
