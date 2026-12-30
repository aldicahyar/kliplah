"""V23: which uploaded files are accepted as a bumper video. ffprobe is replaced; the slow file runs the real one."""
import subprocess

import pytest

from app.core.errors import AppError
from app.pipeline import audio_import
from app.pipeline.video_import import import_video

VIDEO = "stream|codec_type=video|width=1920|height=1080|color_space=bt709|disposition:attached_pic=0\n"
SOUND = "stream|codec_type=audio|channels=2|disposition:attached_pic=0\n"
COVER = "stream|codec_type=video|width=600|height=600|disposition:attached_pic=1\n"


@pytest.fixture
def ffmpeg(monkeypatch):
    """Answers for ffprobe and a log of every command."""
    class Fake:
        probe, code = "", 0

        def __init__(self):
            self.commands = []

        def run(self, cmd, **_options):
            self.commands.append(cmd)
            return subprocess.CompletedProcess(cmd, self.code, self.probe, "")

    fake = Fake()
    monkeypatch.setattr(audio_import.subprocess, "run", fake.run)
    return fake


@pytest.mark.parametrize("probe, code, message", [
    ("", 1, "Video harus berupa MP4, MOV, atau WEBM."),
    (SOUND, 0, "Berkas ini tidak berisi gambar bergerak."),
    (COVER + SOUND, 0, "Berkas ini tidak berisi gambar bergerak."),
    (VIDEO + "format|duration=31.2\n", 0, "Panjang video harus 1 sampai 30 detik."),
    (VIDEO.replace("|dis", "|duration=31.2|dis") + "format|duration=N/A\n", 0,
     "Panjang video harus 1 sampai 30 detik."),
    (VIDEO + "format|duration=0.4\n", 0, "Panjang video harus 1 sampai 30 detik."),
])
def test_unusable_files_are_refused_before_converting(tmp_path, ffmpeg, probe, code, message):
    ffmpeg.probe, ffmpeg.code = probe, code
    with pytest.raises(AppError) as exc:
        import_video(tmp_path / "a.upload", tmp_path / "a.mp4")
    assert (exc.value.status, exc.value.message) == (422, message)
    assert len(ffmpeg.commands) == 1


def test_only_plain_video_containers_are_opened(tmp_path, ffmpeg):
    """A playlist renamed to .mp4 must not make ffmpeg open other files of this computer."""
    ffmpeg.probe = SOUND
    with pytest.raises(AppError):
        import_video(tmp_path / "a.upload", tmp_path / "a.mp4")
    command = ffmpeg.commands[0]
    assert command[command.index("-format_whitelist") + 1] == "mov,matroska"


def test_slow_conversion_has_its_own_message(tmp_path, monkeypatch):
    def run(cmd, **options):
        raise subprocess.TimeoutExpired(cmd, options["timeout"])

    monkeypatch.setattr(audio_import.subprocess, "run", run)
    with pytest.raises(AppError) as exc:
        import_video(tmp_path / "a.upload", tmp_path / "a.mp4")
    assert exc.value.message == "Memproses video terlalu lama. Coba lagi."
