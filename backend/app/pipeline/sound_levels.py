"""Level of the clip's own sound in short windows, to find its quiet parts (V24b)."""
from __future__ import annotations

import re
import tempfile
from collections.abc import Sequence
from pathlib import Path

from app.domain.auto_level import WINDOW_S
from app.pipeline.command_file import runnable_command
from app.pipeline.loudness import joined_voice, run_audio_tool
from app.pipeline.render_v2 import PieceInput

_RATE = 16_000  # enough to tell speech from quiet, and much less to read
_KEY = "lavfi.astats.Overall.RMS_level"
_LEVEL_RE = re.compile(rf"^{re.escape(_KEY)}=(\S+)", re.MULTILINE)


def parse_levels(stdout: str) -> list[float]:
    """dB per window; ``-inf`` for digital silence."""
    return [float(value) for value in _LEVEL_RE.findall(stdout)]


def build_levels_command(pieces: Sequence[PieceInput]) -> list[str]:
    inputs, parts = joined_voice(pieces)
    window = round(_RATE * WINDOW_S)
    parts.append(f"[voice]aresample={_RATE},aformat=channel_layouts=mono,asetnsamples=n={window}:p=0,"
                 f"astats=metadata=1:reset=1,ametadata=mode=print:key={_KEY}:file=-[out]")
    return ["ffmpeg", "-hide_banner", "-nostats", *inputs, "-filter_complex", ";".join(parts), "-map", "[out]",
            "-f", "null", "-"]


def measure_levels(pieces: Sequence[PieceInput]) -> list[float]:
    """One level per ``WINDOW_S`` over all pieces; empty when the clip has no audio track."""
    if not any(piece.has_audio for piece in pieces):
        return []
    with (tempfile.TemporaryDirectory(prefix="kliplah-") as folder,
          runnable_command(build_levels_command(pieces), Path(folder) / "graph.txt") as cmd):
        return parse_levels(run_audio_tool(cmd, "Bagian sepi klip tidak bisa diukur. Coba lagi.").stdout)
