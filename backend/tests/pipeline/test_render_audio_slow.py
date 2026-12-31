"""Real renders with the audio mix: timing, looping, fades, levels and very long graphs (V17a Task 5)."""
import subprocess
from pathlib import Path

import numpy as np
import pytest

from app.domain.audio_mix import db_to_gain, voice_gain_db
from app.domain.auto_level import auto_level_gain
from app.domain.video_effects import effective_transitions
from app.pipeline.audio_mix import AudioMix, MusicInput, SfxInput, audio_mix_filters
from app.pipeline.command_file import MAX_COMMAND_CHARS
from app.pipeline.loudness import measure_voice_lufs, parse_loudness
from app.pipeline.render_v2 import (
    PieceInput,
    RenderSpec,
    SegmentSpec,
    VideoFx,
    build_render_command_v2,
    render_clip_v2,
)

pytestmark = pytest.mark.slow
RATE = 48_000
DURATION = 12.0
CLICK_S = 0.004


def ffmpeg(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run(["ffmpeg", "-hide_banner", "-nostats", "-y", *args], capture_output=True, check=True)


def make_source(path: Path, sound: str, fps: str = "25") -> PieceInput:
    ffmpeg("-f", "lavfi", "-i", f"testsrc2=s=320x180:r={fps}:d={DURATION + 1}", "-f", "lavfi", "-i",
           f"aevalsrc='{sound}':s={RATE}:d={DURATION + 1}", "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac",
           "-b:a", "192k", "-ac", "2", str(path))
    return PieceInput(path, 0.0, DURATION, 320, 180, True)


def make_sound(path: Path, expr: str, seconds: float) -> Path:
    ffmpeg("-f", "lavfi", "-i", f"aevalsrc='{expr}':s={RATE}:d={seconds}", "-ac", "2", str(path))
    return path


def one_part(piece: PieceInput, **fields) -> RenderSpec:
    return RenderSpec(pieces=[piece], segments=[SegmentSpec(0.0, DURATION, 0, "fit_blur", {})], **fields)


def decode(path: Path) -> np.ndarray:
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", str(path), "-map", "0:a", "-ac", "1", "-ar", str(RATE), "-f",
                          "f32le", "-"], capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.float32)


def level(samples: np.ndarray, at: float, hz: float, seconds: float = 0.2) -> float:
    """Amplitude of one tone in a short window."""
    window = samples[int(at * RATE):int((at + seconds) * RATE)]
    t = np.arange(len(window)) / RATE
    return float(2 * abs(np.mean(window * np.exp(-2j * np.pi * hz * t))))


def onset(samples: np.ndarray, near: float, hz: float) -> float:
    """Second where the envelope of a click of ``hz`` peaks, searched 0.2 s around ``near``."""
    first = max(0, int((near - 0.2) * RATE))
    window = samples[first:int((near + 0.2) * RATE)]
    carrier = np.exp(-2j * np.pi * hz * np.arange(len(window)) / RATE)
    size = int(CLICK_S * RATE)
    envelope = np.abs(np.convolve(window * carrier, np.hanning(size), mode="same"))
    return (first + int(envelope.argmax())) / RATE


def loudness(path: Path):
    return parse_loudness(ffmpeg("-i", str(path), "-af", "ebur128=peak=true", "-f", "null", "-").stderr.decode())


def test_render_mix_end_to_end(tmp_path):
    piece = make_source(tmp_path / "s.mp4", "0.2*sin(2*PI*300*t)")
    song = make_sound(tmp_path / "song.flac", "0.5*sin(2*PI*1000*t)", 3.0)
    click = make_sound(tmp_path / "click.flac", "0.9*sin(2*PI*6000*t)", CLICK_S)
    mix = AudioMix(voice_gain=1.0, files=(song, click),
                   music=MusicInput(0, 0.0, 10.0, 0.5, 0.2, 0.5, 1.5),
                   sfx=(SfxInput(1, 0.0, 0.8), SfxInput(1, 4.2, 0.8), SfxInput(1, 11.95, 0.8)))
    out = render_clip_v2(one_part(piece, audio_mix=mix), tmp_path / "out")
    samples = decode(out)
    assert len(samples) / RATE == pytest.approx(DURATION, abs=0.05)
    assert onset(samples, 4.2, 6000) == pytest.approx(4.2 + CLICK_S / 2, abs=0.005)
    assert level(samples, 8.0, 1000) == pytest.approx(0.1, rel=0.1)  # third pass of the song
    assert level(samples, 9.15, 1000) == pytest.approx(0.05, rel=0.15)  # half way down the fade
    assert level(samples, 10.3, 1000) < 0.002
    result = loudness(out)
    assert result is not None and result.peak_db is not None and result.peak_db <= -1.0
    assert sorted(p.name for p in (tmp_path / "out").iterdir()) == ["final.mp4"]


def test_effects_stay_on_the_words_across_many_parts(tmp_path):
    """25 fps source, uneven cuts: a click in the voice and an effect on the same second stay together."""
    piece = make_source(tmp_path / "s.mp4", f"0.8*lt(mod(t,1),{CLICK_S})*sin(2*PI*2000*t)")
    click = make_sound(tmp_path / "click.flac", "0.8*sin(2*PI*7000*t)", CLICK_S)
    cuts = [0.0, 1.337, 2.671, 4.013, 5.459, 6.787, 8.123, 9.541, 10.877, DURATION]
    segments = [SegmentSpec(a, b, 0, "fit_blur", {}) for a, b in zip(cuts, cuts[1:])]
    mix = AudioMix(1.0, (click,), None, tuple(SfxInput(0, float(t), 1.0) for t in range(1, 12)))
    samples = decode(render_clip_v2(RenderSpec([piece], segments=segments, audio_mix=mix), tmp_path / "out"))
    gaps = [abs(onset(samples, t, 2000) - onset(samples, t, 7000)) for t in range(1, 12)]
    assert max(gaps) <= 0.005, gaps


def test_voice_volume_changes_level(tmp_path):
    piece = make_source(tmp_path / "s.mp4", "0.2*sin(2*PI*300*t)")
    levels = []
    for gain in (1.0, 0.5):
        spec = one_part(piece, audio_mix=AudioMix(gain, (), None, ()))
        result = loudness(render_clip_v2(spec, tmp_path / str(gain)))
        assert result is not None
        levels.append(result.lufs)
    assert levels[0] - levels[1] == pytest.approx(6.0, abs=0.5)


def test_very_long_graph_renders(tmp_path):
    """30 zooms and 60 effects: longer than Windows accepts on one command line."""
    piece = make_source(tmp_path / "s.mp4", "0.2*sin(2*PI*300*t)")
    click = make_sound(tmp_path / "click.flac", "0.9*sin(2*PI*6000*t)", CLICK_S)
    zooms = [{"id": f"z{i}", "type": "zoom", "start": i * 0.4, "end": i * 0.4 + 0.39, "scale": 1.3, "x": 0.2, "y": 0.3,
              "end_x": 0.8, "end_y": 0.7, "motion": "smooth"} for i in range(30)]
    parts = [{"start": 0.0, "end": DURATION, "layout": "fit_blur", "params": {}}]
    spec = one_part(piece, video_fx=VideoFx(tuple(zooms), tuple(effective_transitions(parts, zooms))),
                    audio_mix=AudioMix(1.0, (click,), None, tuple(SfxInput(0, i * 0.19, 0.5) for i in range(60))))
    assert len(subprocess.list2cmdline(build_render_command_v2(spec, tmp_path / "x.mp4"))) > MAX_COMMAND_CHARS
    out = render_clip_v2(spec, tmp_path / "out")
    assert len(decode(out)) / RATE == pytest.approx(DURATION, abs=0.05)
    assert sorted(p.name for p in out.parent.iterdir()) == ["final.mp4"]


def make_uneven(path: Path, video_s: float, audio_s: float, sound: str, color: str) -> PieceInput:
    """Source whose picture and sound tracks end at different times; the piece still asks for 4 s of both."""
    ffmpeg("-f", "lavfi", "-i", f"color={color}:s=320x180:r=30:d={video_s}", "-f", "lavfi", "-i",
           f"aevalsrc='{sound}':s={RATE}:d={audio_s}", "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac",
           "-ac", "2", str(path))
    return PieceInput(path, 0.0, 4.0, 320, 180, True)


def first_white(path: Path) -> float:
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", str(path), "-vf", "scale=1:1,format=gray", "-f",
                          "rawvideo", "-"], capture_output=True, check=True).stdout
    return next(i for i, value in enumerate(raw) if value > 128) / 30


def test_short_tracks_do_not_shift_what_follows(tmp_path):
    song = make_sound(tmp_path / "song.flac", "0.5*sin(2*PI*1000*t)", 3.0)
    mix = AudioMix(1.0, (song,), MusicInput(0, 0.0, 8.0, 0.0, 0.2, 0.0, 0.0), ())
    late_tone = make_uneven(tmp_path / "b.mp4", 4.0, 4.0, f"0.8*between(t,1,1+{CLICK_S})*sin(2*PI*5000*t)", "white")
    segments = [SegmentSpec(0.0, 4.0, 0, "fit_blur", {}), SegmentSpec(4.0, 8.0, 1, "fit_blur", {})]
    short_sound = make_uneven(tmp_path / "a.mp4", 4.0, 3.4, "0.1*sin(2*PI*300*t)", "black")
    short_picture = make_uneven(tmp_path / "c.mp4", 3.4, 4.0, "0.1*sin(2*PI*300*t)", "black")
    for name, first in (("sound", short_sound), ("picture", short_picture)):
        out = render_clip_v2(RenderSpec([first, late_tone], segments=segments, audio_mix=mix), tmp_path / name)
        assert onset(decode(out), 5.0, 5000) == pytest.approx(5.0, abs=0.01), name
        assert first_white(out) == pytest.approx(4.0, abs=0.04), name
    last = render_clip_v2(RenderSpec([late_tone, short_sound], segments=segments, audio_mix=mix), tmp_path / "last")
    assert level(decode(last), 7.7, 1000) == pytest.approx(0.1, rel=0.1)


@pytest.mark.parametrize("channels", [1, 2])
def test_measured_gain_brings_the_voice_to_the_target(tmp_path, channels):
    source = make_source(tmp_path / "s.mp4", "0.05*sin(2*PI*1000*t)")
    ffmpeg("-i", str(source.path), "-c:v", "copy", "-c:a", "aac", "-ac", str(channels), str(tmp_path / "v.mp4"))
    piece = PieceInput(tmp_path / "v.mp4", 0.0, DURATION, 320, 180, True)
    gain = db_to_gain(voice_gain_db(measure_voice_lufs([piece])))
    segments = [SegmentSpec(0.0, 5.0, 0, "fit_blur", {}), SegmentSpec(5.0, DURATION, 0, "fit_blur", {})]
    spec = RenderSpec([piece], segments=segments, audio_mix=AudioMix(gain, (), None, ()))
    result = loudness(render_clip_v2(spec, tmp_path / "out"))
    assert result is not None and result.lufs == pytest.approx(-14.0, abs=1.0)
    assert result.peak_db is not None and result.peak_db <= -1.0


@pytest.mark.parametrize("start", [0.0, 2.0])
def test_auto_level_matches_the_shared_formula(tmp_path, start):
    """A constant as the song, so that the output is the level itself; the limiter is left out."""
    quiet, length = ((0.0, 1.5), (4.0, 5.0), (6.2, 9.0), (10.5, DURATION)), DURATION - start
    song = make_sound(tmp_path / "rata.wav", "0.2", DURATION)
    music = MusicInput(0, start, DURATION, 0.0, 1.0, 0.0, 0.0, quiet=quiet, boost=2.25, clip_duration=DURATION)
    graph = audio_mix_filters(AudioMix(1.0, (song,), music, ()), 0, "ac", "ao")[1]
    raw = ffmpeg("-i", str(song), "-filter_complex", graph, "-map", "[amm]", "-ac", "1", "-f", "f32le", "-").stdout
    samples = np.frombuffer(raw, np.float32)
    assert len(samples) / RATE == pytest.approx(start + length, abs=0.01)
    for t in np.arange(start + 0.01, DURATION - 0.02, 0.013):
        assert samples[int(t * RATE)] / 0.2 == pytest.approx(auto_level_gain(t, quiet, DURATION, 2.25), abs=0.02)


def test_music_rises_only_in_the_quiet_part_of_a_render(tmp_path):
    source = make_source(tmp_path / "a.mp4", "0.3*sin(2*PI*300*t)*(lt(t,4)+gt(t,8))")
    song = make_sound(tmp_path / "lagu.wav", "0.3*sin(2*PI*440*t)", DURATION)
    music = MusicInput(0, 0.0, DURATION, 0.0, 0.2, 0.0, 0.0, quiet=((4.0, 8.0),), boost=2.25, clip_duration=DURATION)
    out = decode(render_clip_v2(one_part(source, audio_mix=AudioMix(1.0, (song,), music, ())), tmp_path / "out"))
    speaking, quiet = level(out, 2.0, 440), level(out, 6.0, 440)
    assert 20 * np.log10(quiet / speaking) == pytest.approx(7.0, abs=0.5)
    assert level(out, 8.05, 440) == pytest.approx(speaking, rel=0.1)


def test_many_quiet_parts_render(tmp_path):
    """In one expression ffmpeg refuses this many."""
    song = make_sound(tmp_path / "lagu.wav", "0.2", 5.0)
    quiet = tuple((float(i), i + 1.2) for i in range(1, 241, 2))
    music = MusicInput(0, 0.0, 245.0, 0.0, 1.0, 0.0, 0.0, quiet=quiet, boost=2.25, clip_duration=245.0)
    graph = tmp_path / "graph.txt"
    graph.write_text(audio_mix_filters(AudioMix(1.0, (song,), music, ()), 0, "ac", "ao")[1], encoding="utf-8")
    raw = ffmpeg("-i", str(song), "-/filter_complex", str(graph), "-map", "[amm]", "-ac", "1", "-ar", "1000", "-f",
                 "f32le", "-").stdout
    samples = np.frombuffer(raw, np.float32)
    for t in (0.5, 1.8, 2.5, 239.8, 241.0):
        assert samples[int(t * 1000)] / 0.2 == pytest.approx(auto_level_gain(t, quiet, 245.0, 2.25), abs=0.03)
