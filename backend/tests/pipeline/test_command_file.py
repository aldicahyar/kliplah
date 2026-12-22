"""Windows refuses commands above 32,767 characters, so long graphs go through a file (V17a Task 5)."""
import subprocess

import pytest

from app.pipeline.command_file import MAX_COMMAND_CHARS, runnable_command


def command(total_chars: int) -> list[str]:
    cmd = ["ffmpeg", "-filter_complex", "", "-y", "out.mp4"]
    cmd[2] = "x" * (total_chars - len(subprocess.list2cmdline(["ffmpeg", "-filter_complex", "x", "-y", "out.mp4"])) + 1)
    assert len(subprocess.list2cmdline(cmd)) == total_chars
    return cmd


def test_short_command_is_untouched(tmp_path):
    cmd = command(MAX_COMMAND_CHARS)
    with runnable_command(cmd, tmp_path / "g.txt") as runnable:
        assert runnable is cmd
        assert not (tmp_path / "g.txt").exists()


def test_long_command_reads_the_graph_from_a_file(tmp_path):
    cmd, graph = command(MAX_COMMAND_CHARS + 1), tmp_path / "g.txt"
    with pytest.raises(RuntimeError), runnable_command(cmd, graph) as runnable:
        assert runnable == ["ffmpeg", "-/filter_complex", str(graph), "-y", "out.mp4"]
        assert graph.read_text(encoding="utf-8") == cmd[2]
        raise RuntimeError("ffmpeg gagal")
    assert not graph.exists()
