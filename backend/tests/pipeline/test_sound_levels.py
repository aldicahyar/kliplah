"""Level of the clip's own sound every 0.1 s, and the quiet parts found in it (V24b)."""
import subprocess
from pathlib import Path

import pytest

from app.core.errors import AppError
from app.domain.auto_level import quiet_parts
from app.pipeline import loudness
from app.pipeline.render_v2 import PieceInput
from app.pipeline.sound_levels import build_levels_command, measure_levels, parse_levels


def piece(path: Path, start: float = 0.0, end: float = 8.0, has_audio: bool = True) -> PieceInput:
    return PieceInput(path, start, end, 1920, 1080, has_audio)


def test_parse_levels():
    text = ("frame:0 pts:0 pts_time:0\nlavfi.astats.Overall.RMS_level=-20.5\nframe:1 pts:1600 pts_time:0.1\n"
            "lavfi.astats.Overall.RMS_level=-inf\n")
    assert parse_levels(text) == [-20.5, float("-inf")] and parse_levels("") == []


def test_command_joins_the_pieces_and_measures_tenths_of_a_second():
    cmd = build_levels_command([piece(Path("a.mp4"), 1.5, 4.0), piece(Path("b.mp4"), 0, 2, has_audio=False)])
    graph = cmd[cmd.index("-filter_complex") + 1]
    assert cmd.count("-i") == 2 and "1.500" in cmd and "2.000" in cmd
    assert "concat=n=2:v=0:a=1" in graph and "asetnsamples=n=1600:p=0" in graph


def test_no_audio_track_needs_no_ffmpeg(monkeypatch):
    monkeypatch.setattr(loudness.subprocess, "run", lambda *a, **k: pytest.fail("ffmpeg tidak perlu dijalankan"))
    assert measure_levels([piece(Path("a.mp4"), has_audio=False)]) == []


def test_failure_names_what_failed(monkeypatch):
    def broken(cmd, **kwargs):
        raise subprocess.CalledProcessError(1, cmd, stderr="rusak")
    monkeypatch.setattr(loudness.subprocess, "run", broken)
    with pytest.raises(AppError, match="Bagian sepi klip tidak bisa diukur. Coba lagi."):
        measure_levels([piece(Path("a.mp4"))])


@pytest.mark.slow
def test_finds_the_quiet_part_across_pieces(tmp_path):
    path = tmp_path / "a.wav"
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i",
                    "aevalsrc='0.3*sin(2*PI*300*t)*(lt(t,3)+gt(t,5))':s=48000:d=8", str(path)], check=True)
    levels = measure_levels([piece(path)])
    assert len(levels) == 80
    [(start, end)] = quiet_parts(levels, 8.0)
    assert (start, end) == (pytest.approx(3.0, abs=0.11), pytest.approx(5.0, abs=0.11))
    joined = measure_levels([piece(path, 1.0, 4.0), piece(path, 4.0, 8.0, has_audio=False)])
    [(start, end)] = quiet_parts(joined, 7.0)
    assert (start, end) == (pytest.approx(2.0, abs=0.11), 7.0)


@pytest.mark.slow
def test_sound_that_ends_before_the_picture_does_not_move_the_next_piece(tmp_path):
    """The render fills the missing 2 s with silence, so the quiet parts have to be counted with it."""
    short, second = tmp_path / "pendek.mp4", tmp_path / "b.wav"
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "color=s=64x64:r=10:d=8", "-f", "lavfi", "-i",
                    "aevalsrc='0.3*sin(2*PI*300*t)':s=48000:d=6", str(short)], check=True)
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i",
                    "aevalsrc='0.3*sin(2*PI*300*t)*(lt(t,3)+gt(t,6))':s=48000:d=12", str(second)], check=True)
    parts = quiet_parts(measure_levels([piece(short), piece(second, 0.0, 12.0)]), 20.0)
    assert [pytest.approx(p, abs=0.11) for p in parts] == [(6.0, 8.0), (11.0, 14.0)]
