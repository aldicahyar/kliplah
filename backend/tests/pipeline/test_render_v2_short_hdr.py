"""Where the render command converts HDR and guards short silence, and that nothing else changes."""
from pathlib import Path

import pytest

from app.pipeline.render_v2 import (
    PieceInput,
    PreviewWindow,
    RenderSpec,
    SecondaryInput,
    SegmentSpec,
    build_render_command_v2,
)

CONTRAST = {"brightness": 0, "contrast": 40, "saturation": 0, "temperature": 0}
HLG = "arib-std-b67"


def graph(spec: RenderSpec, **options) -> list[str]:
    command = build_render_command_v2(spec, Path("o.mp4"), **options)
    return command[command.index("-filter_complex") + 1].split(";")


def one_piece(length: float, transfer: str | None = None, **segment) -> RenderSpec:
    piece = PieceInput(Path("s.mp4"), 0.0, length, 1920, 1080, hdr_transfer=transfer)
    return RenderSpec([piece], segments=[SegmentSpec(0.0, length, 0, "fit_blur", **segment)])


@pytest.mark.parametrize("window", [None, PreviewWindow(0.0, 5.0)], ids=["render", "preview"])
def test_hdr_is_converted_before_the_color_filter(window):
    source = graph(one_piece(5.0, HLG, color=CONTRAST), window=window)[0]
    assert source.index(f"color_trc={HLG}") < source.index("tonemap=") < source.index("lutyuv")


def test_only_the_hdr_input_is_converted():
    spec = RenderSpec(
        [PieceInput(Path("a.mp4"), 0.0, 5.0, 1920, 1080)],
        [SecondaryInput(Path("b.mp4"), 0.0, 1920, 1080, hdr_transfer="smpte2084")],
        [SegmentSpec(0.0, 5.0, 0, "stack", secondary_index=0)])
    converted = [part for part in graph(spec) if "tonemap" in part]
    assert len(converted) == 1 and converted[0].startswith("[1:v]")


@pytest.mark.parametrize("length, guarded", [(1.5, True), (2.99, True), (5.0, False), (60.0, False)])
def test_only_short_clips_get_the_guard_against_broken_samples(length, guarded):
    sound = next(part for part in graph(one_piece(length)) if "loudnorm" in part)
    assert ("isnan" in sound) is guarded
