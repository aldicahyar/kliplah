"""Run ffmpeg commands that are too long for Windows (V17)."""
from __future__ import annotations

import subprocess
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

MAX_COMMAND_CHARS = 30_000  # Windows stops at 32,767; many zooms and sound effects can pass that
_GRAPH_FLAG = "-filter_complex"


@contextmanager
def runnable_command(cmd: list[str], graph_file: Path) -> Iterator[list[str]]:
    """Yield ``cmd``, or for a long one a copy that reads its filter graph from ``graph_file`` (removed afterwards)."""
    if len(subprocess.list2cmdline(cmd)) <= MAX_COMMAND_CHARS or _GRAPH_FLAG not in cmd:
        yield cmd
        return
    at = cmd.index(_GRAPH_FLAG)
    graph_file.write_text(cmd[at + 1], encoding="utf-8", newline="")
    try:
        yield [*cmd[:at], f"-/{_GRAPH_FLAG[1:]}", str(graph_file), *cmd[at + 2:]]
    finally:
        graph_file.unlink(missing_ok=True)
