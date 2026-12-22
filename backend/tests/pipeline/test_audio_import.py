"""Uploaded audio becomes a levelled 48 kHz stereo FLAC (V17a Task 3)."""
import json
import re
import subprocess
from pathlib import Path

import pytest

from app.core.errors import AppError
from app.pipeline.audio_import import import_audio

pytestmark = pytest.mark.slow
UNSUPPORTED = "Format audio tidak didukung. Pakai MP3, WAV, M4A, OGG, atau FLAC."


def make(path: Path, source: str, *args: str) -> Path:
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", source, *args, str(path)], check=True)
    return path


def measure(path: Path) -> tuple[float, float]:
    log = subprocess.run(["ffmpeg", "-hide_banner", "-nostats", "-i", str(path), "-af",
                          "apad=pad_dur=1,ebur128=peak=true", "-f", "null", "-"],
                         capture_output=True, text=True, check=True).stderr
    summary = log[log.rindex("Summary"):]
    return (float(re.search(r"I:\s+(-?[\d.]+)", summary)[1]), float(re.search(r"Peak:\s+(-?[\d.]+)", summary)[1]))


def stream(path: Path) -> dict:
    out = subprocess.run(["ffprobe", "-v", "error", "-show_streams", "-of", "json", str(path)],
                         capture_output=True, text=True, check=True).stdout
    return json.loads(out)["streams"][0]


def test_music_is_levelled(tmp_path):
    raw = make(tmp_path / "a.wav", "sine=440:r=44100:d=5", "-af", "volume=-12dB", "-ac", "2")
    out = tmp_path / "a.flac"
    assert import_audio(raw, out, "music") == pytest.approx(5.0, abs=0.001)
    info = stream(out)
    assert (info["codec_name"], info["sample_rate"]) == ("flac", "48000")
    assert (info["channels"], info["sample_fmt"]) == (2, "s16")
    assert float(info["duration"]) == pytest.approx(5.0, abs=0.001)
    assert measure(out)[0] == pytest.approx(-14.0, abs=0.5)


def test_peaky_music_keeps_its_dynamics_below_the_peak_limit(tmp_path):
    raw = make(tmp_path / "a.wav", "aevalsrc='if(lt(mod(t,1),0.01),0.9,0.01)*sin(2*PI*440*t)':s=48000:d=5")
    import_audio(raw, tmp_path / "a.flac", "music")
    loudness, peak = measure(tmp_path / "a.flac")
    assert peak == pytest.approx(-1.0, abs=0.3) and loudness < -16


def test_short_sfx_is_levelled(tmp_path):
    raw = make(tmp_path / "a.wav", "sine=1000:r=48000:d=0.1")
    assert import_audio(raw, tmp_path / "a.flac", "sfx") == pytest.approx(0.1, abs=0.001)
    assert measure(tmp_path / "a.flac")[1] <= -0.9


def test_mono_keeps_level(tmp_path):
    levels = []
    for channels in ("1", "2"):
        raw = make(tmp_path / f"{channels}.wav", "sine=440:r=48000:d=4", "-ac", channels)
        import_audio(raw, tmp_path / f"{channels}.flac", "music")
        levels.append(measure(tmp_path / f"{channels}.flac")[0])
    assert levels[0] == pytest.approx(levels[1], abs=0.2)


def test_cover_art_is_ignored(tmp_path):
    cover = make(tmp_path / "c.png", "color=red:s=64x64", "-frames:v", "1")
    raw = tmp_path / "a.mp3"
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "sine=440:d=4", "-i", str(cover), "-map", "0:a",
                    "-map", "1:v", "-c:v", "copy", "-disposition:v", "attached_pic", str(raw)], check=True)
    import_audio(raw, tmp_path / "a.flac", "music")
    assert stream(tmp_path / "a.flac")["codec_type"] == "audio"


@pytest.mark.parametrize("ext", ["mp3", "wav", "m4a", "aac", "ogg", "opus", "flac"])
def test_every_accepted_format(tmp_path, ext):
    codec = ("-c:a", "libopus") if ext == "ogg" else ()
    raw = make(tmp_path / f"a.{ext}", "sine=440:r=48000:d=4", *codec)
    assert import_audio(raw, tmp_path / "out.flac", "music") == pytest.approx(4.0, abs=0.1)


def test_raw_aac_uses_decoded_length(tmp_path):
    raw = make(tmp_path / "a.aac", "sine=440:r=48000:d=28")
    assert import_audio(raw, tmp_path / "a.flac", "sfx") == pytest.approx(28.0, abs=0.1)


@pytest.mark.parametrize(("source", "kind", "message"), [
    ("sine=440:d=31", "sfx", "Efek suara maksimal 30 detik."),
    ("sine=440:d=0.02", "sfx", "Efek suara minimal 0,05 detik."),
    ("sine=440:d=2", "music", "Musik minimal 3 detik."),
    ("sine=440:d=0.2", "music", "Musik minimal 3 detik."),
    ("sine=440:r=8000:d=361.5", "music", "Musik maksimal 6 menit."),
    ("anullsrc=r=48000:d=5", "music", "Berkas ini tidak berisi suara."),
])
def test_rejects(tmp_path, source, kind, message):
    raw = make(tmp_path / "a.wav", source)
    with pytest.raises(AppError, match=re.escape(message)) as e:
        import_audio(raw, tmp_path / "a.flac", kind)
    assert e.value.status == 422


def test_file_without_audio_stream(tmp_path):
    raw = make(tmp_path / "v.m4a", "color=red:s=64x64:d=1", "-c:v", "mpeg4", "-f", "mp4")
    with pytest.raises(AppError, match="Berkas ini tidak berisi suara."):
        import_audio(raw, tmp_path / "a.flac", "music")


def test_disguised_files_are_not_opened(tmp_path):
    make(tmp_path / "a.wav", "sine=440:d=4")
    for name, text in (("m3u.mp3", "#EXTM3U\nfile:///C:/Windows/win.ini\n"),
                       ("concat.mp3", "ffconcat version 1.0\nfile 'a.wav'\n"), ("teks.mp3", "bukan audio")):
        (tmp_path / name).write_text(text, encoding="utf-8")
        with pytest.raises(AppError, match=re.escape(UNSUPPORTED)):
            import_audio(tmp_path / name, tmp_path / "a.flac", "music")


def test_length_matches_the_stored_file_when_timestamps_have_a_gap(tmp_path):
    raw = make(tmp_path / "a.m4a", "sine=440:r=48000:d=5", "-af", "asetpts='PTS+if(gte(T,2),3/TB,0)'", "-c:a", "aac")
    length = import_audio(raw, tmp_path / "a.flac", "music")
    assert length == pytest.approx(float(stream(tmp_path / "a.flac")["duration"]), abs=0.03)
    assert length < 5.2


def test_a_failed_write_is_not_blamed_on_the_format(tmp_path):
    raw = make(tmp_path / "a.wav", "sine=440:r=48000:d=4")
    with pytest.raises(AppError, match="Audio tidak bisa disimpan") as e:
        import_audio(raw, tmp_path / "tidak-ada" / "a.flac", "music")
    assert e.value.status == 500
