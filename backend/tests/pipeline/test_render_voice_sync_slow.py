"""Real renders without music or effects: the voice keeps its time until the end of the clip."""
import subprocess
from pathlib import Path

import numpy as np
import pytest

from app.pipeline.render_v2 import PieceInput, RenderSpec, SegmentSpec, render_clip_v2
from tests.pipeline.test_render_audio_slow import CLICK_S, RATE, ffmpeg, onset

pytestmark = pytest.mark.slow
SOURCE_S = 9.0
CLICK_HZ = 2000
AAC_FRAME_S = 1024 / RATE
GAP_AT_S, GAP_S = 3.5, 0.4


def make_clicks(path: Path, *sound_filter: str) -> Path:
    """Plain picture with one click on every whole second."""
    ffmpeg("-f", "lavfi", "-i", f"color=black:s=320x180:r=30:d={SOURCE_S}", "-f", "lavfi", "-i",
           f"aevalsrc='0.8*lt(mod(t,1),{CLICK_S})*sin(2*PI*{CLICK_HZ}*t)':s={RATE}:d={SOURCE_S}", *sound_filter,
           "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", "-b:a", "192k", "-ac", "2", str(path))
    return path


def render(source: Path, cuts: list[float], out_dir: Path) -> Path:
    """``fit_solid`` because blurring the background takes most of the render time."""
    piece = PieceInput(source, 0.0, cuts[-1], 320, 180, True)
    segments = [SegmentSpec(a, b, 0, "fit_solid", {}) for a, b in zip(cuts, cuts[1:])]
    return render_clip_v2(RenderSpec([piece], segments=segments), out_dir)


def packet_jumps(path: Path) -> list[tuple[float, float]]:
    """(second, size) of every place where a sound packet does not follow the one before it."""
    raw = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "a", "-show_entries", "packet=pts_time", "-of",
                          "csv=p=0", str(path)], capture_output=True, text=True, check=True).stdout
    times = [float(line.strip(",")) for line in raw.split()]
    steps = [(a, b - a - AAC_FRAME_S) for a, b in zip(times, times[1:])]
    return [(at, size) for at, size in steps if abs(size) > 0.001]


def decode_as_played(path: Path) -> np.ndarray:
    """Sound at the time a player puts it: jumps in the timestamps become silence instead of disappearing."""
    raw = ffmpeg("-i", str(path), "-map", "0:a", "-af", "aresample=async=1:min_hard_comp=0.005:first_pts=0", "-ac", "1",
                 "-ar", str(RATE), "-f", "f32le", "-").stdout
    return np.frombuffer(raw, np.float32)


# loudnorm works in blocks of 100 ms: only lengths with an incomplete last block showed the jump. 2.345 s is
# shorter than its 3 s window, which is a separate path inside the filter.
@pytest.mark.parametrize("cuts", [
    [0.0, 8.345], [0.0, 2.345], [0.0, 3.337, 5.671, 8.345],
], ids=["one_part", "short", "three_parts"])
def test_voice_stays_on_the_source_until_the_end(tmp_path, cuts):
    source = make_clicks(tmp_path / "s.mp4")
    out = render(source, cuts, tmp_path / "out")
    assert packet_jumps(out) == []
    played, original = decode_as_played(out), decode_as_played(source)
    delays = [onset(played, t, CLICK_HZ) - onset(original, t, CLICK_HZ) for t in range(1, int(cuts[-1]) + 1)]
    middle = delays[len(delays) // 2]
    assert max(abs(delay - middle) for delay in delays[-3:]) <= 0.025, delays


def test_a_gap_in_the_source_sound_stays(tmp_path):
    """A cut live stream: numbering the samples again would move the voice ahead of the picture after the gap."""
    source = make_clicks(tmp_path / "s.mp4", "-af", f"asetpts='PTS+if(gte(T,{GAP_AT_S}),{GAP_S}/TB,0)'")
    out = render(source, [0.0, 8.345], tmp_path / "out")
    assert [size for _, size in packet_jumps(out)] == pytest.approx([GAP_S], abs=0.03)
    played = decode_as_played(out)
    for second in (2, 5, 6, 7):
        expected = second + (GAP_S if second > GAP_AT_S else 0.0) + CLICK_S / 2
        assert onset(played, expected, CLICK_HZ) == pytest.approx(expected, abs=0.025)
