"""V22: a cover flashes in the first frames of the video, without moving anything else in the command."""
from dataclasses import replace
from pathlib import Path

import pytest

from app.domain.canvas import CANVASES
from app.pipeline.audio_mix import AudioMix, SfxInput
from app.pipeline.render_v2 import PieceInput, PreviewWindow, RenderSpec, SegmentSpec, build_render_command_v2

COVER = Path("cover.jpg")
OUT = Path("out.mp4")
SOUNDS = (Path("musik.mp3"), Path("klik.wav"))


def _spec(**changes) -> RenderSpec:
    piece = PieceInput(Path("source.mp4"), 10.0, 22.5, 1920, 1080)
    spec = RenderSpec([piece], segments=[SegmentSpec(0.0, 12.5, 0, "face_crop")], ass_path=Path("clip.ass"),
                      fonts_dir=Path("fonts"), audio_mix=AudioMix(1.0, SOUNDS, None, (SfxInput(1, 2.0, 1.0),)))
    return replace(spec, **changes)


def _inputs(command: list[str]) -> list[str]:
    return [command[i + 1] for i, part in enumerate(command) if part == "-i"]


def _graph(command: list[str]) -> list[str]:
    return command[command.index("-filter_complex") + 1].split(";")


@pytest.mark.parametrize("changes, index, size", [
    ({}, 3, "1080:1920"), ({"audio_mix": None}, 1, "1080:1920"), ({"canvas": CANVASES["16:9"]}, 3, "1920:1080"),
])
def test_cover_is_the_last_input_and_the_top_layer(changes, index, size):
    plain = build_render_command_v2(_spec(**changes), OUT)
    command = build_render_command_v2(_spec(cover_path=COVER, **changes), OUT)
    assert _inputs(command) == [*_inputs(plain), "cover.jpg"]
    added = [part for part in _graph(command) if part not in _graph(plain)]
    assert added == [
        f"[{index}:v]scale={size}:out_color_matrix=bt709:out_range=tv,format=yuv420p[cv]",
        "[vo][cv]overlay=enable='lt(n,3)'[vcover]",
    ]
    assert [part for part in _graph(plain) if part not in _graph(command)] == []  # sound keeps its input numbers
    assert command[command.index("-map") + 1] == "[vcover]"


def test_cover_without_subtitles():
    assert "[vc][cv]overlay=enable='lt(n,3)'[vcover]" in _graph(
        build_render_command_v2(_spec(cover_path=COVER, ass_path=None), OUT))


def test_preview_shows_the_cover_only_from_the_start():
    start, later = PreviewWindow(0.0, 8.0), PreviewWindow(0.1, 8.1)
    command = build_render_command_v2(_spec(cover_path=COVER), OUT, window=start)
    assert _inputs(command) == ["source.mp4", "cover.jpg"]
    assert _graph(command)[-2:] == [
        "[vo][cv]overlay=enable='lt(n,3)'[vcover]", "[vcover]setpts=PTS-STARTPTS,scale=540:960[vp]"]
    assert build_render_command_v2(_spec(cover_path=COVER), OUT, window=later) == build_render_command_v2(
        _spec(), OUT, window=later)
