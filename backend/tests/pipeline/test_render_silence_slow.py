"""Real renders of short silent clips: loudnorm alone gives samples that are not numbers there."""
from pathlib import Path

import numpy as np
import pytest

from app.pipeline.render_v2 import PieceInput, RenderSpec, SegmentSpec, render_clip_v2
from tests.pipeline.test_render_audio_slow import decode, ffmpeg

pytestmark = pytest.mark.slow
SILENT_TRACK = ("-f", "lavfi", "-t", "4", "-i", "anullsrc=r=44100:cl=stereo")


@pytest.mark.parametrize("has_track", [False, True], ids=["no_track", "silent_track"])
@pytest.mark.parametrize("length", [0.5, 1.5, 2.9, 3.2])
def test_a_short_silent_clip_renders_as_silence(tmp_path: Path, length: float, has_track: bool):
    source = tmp_path / "s.mp4"
    ffmpeg("-f", "lavfi", "-i", "color=red:s=320x180:r=30:d=4", *(SILENT_TRACK if has_track else ()), "-c:v",
           "libx264", "-preset", "ultrafast", str(source))
    piece = PieceInput(source, 0.0, length, 320, 180, has_track)
    out = render_clip_v2(RenderSpec([piece], segments=[SegmentSpec(0.0, length, 0, "fit_solid")]), tmp_path / "out")
    sound = decode(out)
    assert len(sound) / 48_000 == pytest.approx(length, abs=0.15)
    assert np.abs(sound).max() < 1e-4
