"""V23: the command that joins intro, clip and outro."""
import json
import subprocess
from pathlib import Path
from types import SimpleNamespace

import pytest

from app.pipeline import bumper_join
from app.pipeline.bumper_join import JoinPart, join_command, join_list, join_parts
from app.pipeline.render import RenderError

PARTS = [JoinPart(Path("C:/a/it's.mp4"), 60), JoinPart(Path("C:/a/main.mp4"), 100, 0.03), JoinPart(Path("C:/a/o.mp4"), 90)]


def test_the_list_names_every_length_and_escapes_quotes():
    lines = join_list(PARTS).splitlines()
    assert lines[0] == "ffconcat version 1.0" and "it'\\''s.mp4'" in lines[1]
    assert [line for line in lines if line.startswith("duration")] == [
        "duration 2.000000", "duration 3.333333", "duration 3.000000"]


def test_the_picture_is_copied_and_the_sound_encoded_once():
    command = join_command(PARTS, Path("l.txt"), Path("o.mp4"))
    graph = command[command.index("-filter_complex") + 1]
    assert command[command.index("-c:v") + 1] == "copy" and command[command.index("-b:a") + 1] == "160k"
    assert ("[1:a]aresample=48000:async=1:min_hard_comp=0.001:first_pts=0,aformat=channel_layouts=stereo,"
            "apad=whole_dur=2.000000,atrim=duration=2.000000,asetpts=PTS-STARTPTS[a1]") in graph
    assert graph.endswith("[a1][a2][a3]concat=n=3:v=0:a=1[a]") and "N/SR" not in graph
    assert graph.count("afade") == 1 and "afade=t=out:st=3.303" in graph


@pytest.mark.parametrize("frames, sound_s, fails", [(250, 8.34, False), (249, 8.34, True), (250, 7.0, True)])
def test_only_a_checked_result_replaces_the_old_video(monkeypatch, tmp_path, frames, sound_s, fails):
    def run(command, **_options):
        if command[0] == "ffmpeg":
            Path(command[-1]).write_bytes(b"baru")
        streams = [{"codec_type": "video", "nb_read_packets": str(frames), "duration": str(frames / 30)},
                   {"codec_type": "audio", "duration": str(sound_s)}]
        return subprocess.CompletedProcess(command, 0, json.dumps({"streams": streams}), "")

    monkeypatch.setattr(bumper_join.subprocess, "run", run)
    final, work = tmp_path / "final.mp4", tmp_path / "parts"
    work.mkdir()
    final.write_bytes(b"lama")
    if fails:
        with pytest.raises(RenderError):
            join_parts(PARTS, work, final)
    else:
        join_parts(PARTS, work, final)
    assert final.read_bytes() == (b"lama" if fails else b"baru") and list(work.iterdir()) == []


def test_a_crash_of_ffmpeg_keeps_the_old_video(monkeypatch, tmp_path):
    def run(command, **_options):
        raise subprocess.CalledProcessError(1, command, stderr="rusak")

    monkeypatch.setattr(bumper_join.subprocess, "run", run)
    (tmp_path / "final.mp4").write_bytes(b"lama")
    with pytest.raises(RenderError):
        join_parts(PARTS, tmp_path, tmp_path / "final.mp4")
    assert [path.name for path in tmp_path.iterdir()] == ["final.mp4"]


def test_a_part_may_last_longer_than_its_frames():
    longer = [PARTS[0], JoinPart(Path("C:/a/main.mp4"), 100, 0.03, length_s=3.5), PARTS[2]]
    assert "duration 3.500000" in join_list(longer)
    graph = " ".join(join_command(longer, Path("l.txt"), Path("o.mp4")))
    assert "atrim=duration=3.500000" in graph and "afade=t=out:st=3.47" in graph


@pytest.fixture
def in_use(monkeypatch):
    """The old video is open in a player; ``waits`` tells how often the join waited for it."""
    state = SimpleNamespace(waits=0, free_after=None)
    real = bumper_join.os.replace

    def replace(source, target):
        if state.free_after is None or state.waits < state.free_after:
            raise PermissionError(13, "in use")
        real(source, target)

    def wait(_seconds):
        state.waits += 1

    monkeypatch.setattr(bumper_join.os, "replace", replace)
    monkeypatch.setattr(bumper_join.time, "sleep", wait)
    monkeypatch.setattr(bumper_join, "_check", lambda *_args: None)
    monkeypatch.setattr(bumper_join.subprocess, "run",
                        lambda command, **_options: Path(command[-1]).write_bytes(b"baru"))
    return state


def test_the_join_waits_until_the_old_video_is_free(in_use, tmp_path):
    in_use.free_after = 2
    join_parts(PARTS, tmp_path, tmp_path / "final.mp4")
    assert (tmp_path / "final.mp4").read_bytes() == b"baru" and in_use.waits == 2


def test_an_old_video_that_stays_open_is_named_as_the_reason(in_use, tmp_path):
    with pytest.raises(RenderError, match="Video lama sedang dipakai. Tutup pemutarnya lalu render lagi."):
        join_parts(PARTS, tmp_path, tmp_path / "final.mp4")
    assert 0 < in_use.waits <= 20 and list(tmp_path.iterdir()) == []


def test_technical_details_stay_in_the_log(monkeypatch, caplog):
    monkeypatch.setattr(bumper_join.subprocess, "run",
                        lambda command, **_options: subprocess.CompletedProcess(command, 1, "", "moov atom not found"))
    with pytest.raises(RenderError) as error:
        bumper_join.read_color_tags(Path("a.mp4"))
    assert "moov" not in str(error.value) and "moov atom not found" in caplog.text
