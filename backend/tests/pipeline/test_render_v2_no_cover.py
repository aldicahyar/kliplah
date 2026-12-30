"""Clips without a cover must keep the exact ffmpeg command they had before covers existed (V22)."""
import hashlib
import json
from pathlib import Path

import pytest

from app.domain.canvas import CANVASES
from app.pipeline.render_v2 import (
    LogoInput,
    PieceInput,
    PngOverlay,
    PreviewWindow,
    RenderSpec,
    SegmentSpec,
    build_render_command_v2,
)

# Relative names without a folder: the same text on every machine and operating system.
OUT = Path("out.mp4")
PIECE = PieceInput(Path("source.mp4"), 10.0, 22.5, 1920, 1080)


def _portrait() -> RenderSpec:
    return RenderSpec(
        [PIECE], segments=[SegmentSpec(0.0, 12.5, 0, "face_crop")], ass_path=Path("clip.ass"), fonts_dir=Path("fonts")
    )


def _wide_with_logo_and_sticker() -> RenderSpec:
    return RenderSpec(
        [PIECE],
        segments=[SegmentSpec(0.0, 12.5, 0, "fit_blur")],
        fonts_dir=Path("fonts"),
        png_overlays=[PngOverlay(Path("sticker.png"), 0.5, 0.4, 200, 1.0, 3.0)],
        logo=LogoInput(Path("logo.png"), "top-right", 120, 0.9),
        canvas=CANVASES["16:9"],
    )


@pytest.mark.parametrize("spec, window, digest", [
    (_portrait(), None, "7dbb5d54f8fa76006f92992899c5b194720c2360"),
    (_wide_with_logo_and_sticker(), None, "4c6f3fb12e67d18a17d934d8ea3f96d76692bccc"),
    (_portrait(), PreviewWindow(0.0, 8.0), "814569b5deff8b1e3aa625397a8d994625245a48"),
])
def test_command_without_a_cover_is_unchanged(spec, window, digest):
    command = build_render_command_v2(spec, OUT, window=window)
    assert hashlib.sha1(json.dumps(command).encode("utf-8")).hexdigest() == digest
