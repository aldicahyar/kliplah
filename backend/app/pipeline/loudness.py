"""Integrated loudness and true peak through ffmpeg's ``ebur128`` filter (V17)."""
from __future__ import annotations

import logging
import re
import subprocess
import tempfile
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path

from app.core.errors import AppError
from app.pipeline.command_file import runnable_command
from app.pipeline.render_v2 import AUDIO_RATE, PieceInput

log = logging.getLogger(__name__)

SILENCE_LUFS = -70.0  # the gate of EBU R128: nothing measurable below it
MEASURE_TIMEOUT_S = 120
_LOUDNESS_RE = re.compile(r"\bI:\s+(-?[\d.]+) LUFS")
_PEAK_RE = re.compile(r"\bPeak:\s+(-?[\d.]+) dBFS")


@dataclass(frozen=True)
class Loudness:
    lufs: float
    peak_db: float | None  # None when the filter ran without ``peak=true``


def parse_loudness(stderr: str) -> Loudness | None:
    """Read the summary ``ebur128`` prints at the end; ``None`` for silence or a missing summary."""
    _, found, summary = stderr.rpartition("Summary:")
    lufs = _LOUDNESS_RE.search(summary) if found else None
    if lufs is None or float(lufs[1]) <= SILENCE_LUFS:
        return None
    peak = _PEAK_RE.search(summary)
    return Loudness(float(lufs[1]), float(peak[1]) if peak else None)


def joined_voice(pieces: Sequence[PieceInput]) -> tuple[list[str], list[str]]:
    """Inputs and graph parts that join all pieces into ``[voice]``, in stereo the same way as in the render."""
    inputs: list[str] = []
    parts: list[str] = []
    for i, piece in enumerate(pieces):
        if piece.has_audio:
            inputs += ["-ss", f"{piece.start:.3f}", "-to", f"{piece.end:.3f}", "-vn", "-i", str(piece.path)]
        else:
            inputs += ["-f", "lavfi", "-t", f"{piece.end - piece.start:.3f}",
                       "-i", f"anullsrc=r={AUDIO_RATE}:cl=stereo"]
        length = f"{piece.end - piece.start:.3f}"
        # The sound can end before the picture. The render fills that with silence; without it the next piece moves.
        parts.append(f"[{i}:a]asetpts=PTS-STARTPTS,aresample={AUDIO_RATE},aformat=channel_layouts=stereo,"
                     f"apad=whole_dur={length},atrim=duration={length}[p{i}]")
    labels = "".join(f"[p{i}]" for i in range(len(pieces)))
    parts.append(f"{labels}concat=n={len(pieces)}:v=0:a=1[voice]")
    return inputs, parts


def build_voice_command(pieces: Sequence[PieceInput]) -> list[str]:
    """Measure all pieces as one sound."""
    inputs, parts = joined_voice(pieces)
    parts.append("[voice]ebur128[out]")
    return ["ffmpeg", "-hide_banner", "-nostats", *inputs, "-filter_complex", ";".join(parts), "-map", "[out]", "-f", "null", "-"]


def run_audio_tool(cmd: list[str], failed: str = "Keras suara klip tidak bisa diukur. Coba lagi.",
                   ) -> subprocess.CompletedProcess[str]:
    try:
        return subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace", check=True,
                              timeout=MEASURE_TIMEOUT_S)
    except FileNotFoundError as exc:
        raise AppError("FFMPEG_MISSING", "ffmpeg tidak ditemukan. Jalankan scripts/check_setup.py.",
                       status=503) from exc
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired) as exc:
        log.warning("%s %s", failed, (exc.stderr or "")[-500:])
        raise AppError("UNKNOWN", failed, status=500) from exc


def measure_voice_lufs(pieces: Sequence[PieceInput]) -> float | None:
    """Loudness of the clip's own sound; ``None`` when it has no audio track or is silent."""
    if not any(piece.has_audio for piece in pieces):
        return None
    with (tempfile.TemporaryDirectory(prefix="kliplah-") as folder,
          runnable_command(build_voice_command(pieces), Path(folder) / "graph.txt") as cmd):
        loudness = parse_loudness(run_audio_tool(cmd).stderr)
    return None if loudness is None else loudness.lufs


def all_mono(pieces: Sequence[PieceInput]) -> bool:
    """Whether every piece with sound has a single channel."""
    paths = {piece.path for piece in pieces if piece.has_audio}
    counts = [run_audio_tool(["ffprobe", "-v", "error", "-select_streams", "a:0", "-show_entries",
                              "stream=channels", "-of", "csv=p=0", str(path)]).stdout.strip().rstrip(",") for path in paths]
    return bool(counts) and all(count == "1" for count in counts)
