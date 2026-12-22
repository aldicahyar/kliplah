"""Loudness of the clip's own sound (V17a Task 4)."""
import subprocess
from pathlib import Path

import pytest

from app.core.errors import AppError
from app.pipeline import loudness
from app.pipeline.loudness import all_mono, build_voice_command, measure_voice_lufs, parse_loudness
from app.pipeline.render_v2 import PieceInput


def piece(path: Path, start: float = 0.0, end: float = 6.0, has_audio: bool = True) -> PieceInput:
    return PieceInput(path, start, end, 1920, 1080, has_audio)


def tone(path: Path, db: float, channels: int = 2) -> Path:
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "sine=1000:r=48000:d=8", "-af",
                    f"volume={db}dB", "-ac", str(channels), str(path)], check=True)
    return path


def test_parse_loudness():
    text = "t: 1 M: -20 I: -3.0 LUFS\nSummary:\n\n  Integrated loudness:\n    I:  -21.5 LUFS\n  Peak:  -3.2 dBFS\n"
    result = parse_loudness(text)
    assert result is not None and (result.lufs, result.peak_db) == (-21.5, -3.2)
    assert parse_loudness("Summary:\n I: -70.0 LUFS") is None and parse_loudness("") is None


def test_command_has_one_input_per_piece():
    cmd = build_voice_command([piece(Path("a.mp4"), 1.5, 4.0), piece(Path("b.mp4"), 0, 2, has_audio=False)])
    assert cmd.count("-i") == 2
    assert cmd[cmd.index("-ss"):cmd.index("-ss") + 7] == ["-ss", "1.500", "-to", "4.000", "-vn", "-i", "a.mp4"]
    assert "anullsrc=r=48000:cl=stereo" in cmd and cmd[cmd.index("anullsrc=r=48000:cl=stereo") - 2] == "2.000"
    assert "concat=n=2:v=0:a=1" in cmd[cmd.index("-filter_complex") + 1]


def test_no_audio_track_needs_no_ffmpeg(monkeypatch):
    monkeypatch.setattr(loudness.subprocess, "run", lambda *a, **k: pytest.fail("ffmpeg tidak perlu dijalankan"))
    assert measure_voice_lufs([piece(Path("a.mp4"), has_audio=False)]) is None
    assert all_mono([piece(Path("a.mp4"), has_audio=False)]) is False


@pytest.mark.slow
def test_measures_tone(tmp_path):
    base = measure_voice_lufs([piece(tone(tmp_path / "a.wav", 0))])
    quiet = measure_voice_lufs([piece(tone(tmp_path / "b.wav", -10))])
    assert base is not None and quiet == pytest.approx(base - 10, abs=0.3)


@pytest.mark.slow
def test_two_pieces_measured_together(tmp_path):
    loud, quiet = piece(tone(tmp_path / "a.wav", 0)), piece(tone(tmp_path / "b.wav", -6, channels=1))
    alone = measure_voice_lufs([loud])
    both = measure_voice_lufs([loud, quiet])
    assert alone is not None and both is not None and alone - 6 < both < alone


@pytest.mark.slow
def test_silent_audio_is_none_and_broken_file_is_an_error(tmp_path):
    silent = tmp_path / "s.wav"
    subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "anullsrc=d=8", str(silent)], check=True)
    assert measure_voice_lufs([piece(silent)]) is None
    broken = tmp_path / "x.mp4"
    broken.write_text("bukan video", encoding="utf-8")
    with pytest.raises(AppError, match="Keras suara klip tidak bisa diukur."):
        measure_voice_lufs([piece(broken)])


@pytest.mark.slow
def test_all_mono(tmp_path):
    mono, stereo = piece(tone(tmp_path / "m.wav", 0, channels=1)), piece(tone(tmp_path / "s.wav", 0))
    assert all_mono([mono]) and not all_mono([stereo]) and not all_mono([mono, stereo])


@pytest.mark.slow
def test_two_hundred_pieces_fit_on_the_command_line(tmp_path):
    path = tone(tmp_path / "a.wav", 0)
    assert measure_voice_lufs([piece(path, i * 0.03, i * 0.03 + 0.03) for i in range(200)]) is not None
