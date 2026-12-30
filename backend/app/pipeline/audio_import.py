"""Turn an uploaded audio file into a levelled 48 kHz stereo FLAC (V17).

Uploads are untrusted: every ffmpeg call that reads one only accepts plain audio containers, because a file named
``.mp3`` may really be a playlist that makes ffmpeg open other files on this computer.
"""
from __future__ import annotations

import logging
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

from app.core.errors import AppError
from app.domain.audio_mix import TABLE
from app.pipeline.loudness import Loudness, parse_loudness

log = logging.getLogger(__name__)

AudioKind = Literal["music", "sfx"]

_UPLOAD = TABLE["upload"]
MIN_S: dict[str, float] = {"music": float(_UPLOAD["music_min_s"]), "sfx": float(_UPLOAD["sfx_min_s"])}
MAX_S: dict[str, float] = {"music": float(_UPLOAD["music_max_s"]), "sfx": float(_UPLOAD["sfx_max_s"])}
TOO_SHORT = {"music": "Musik minimal 3 detik.", "sfx": "Efek suara minimal 0,05 detik."}
TOO_LONG = {"music": "Musik maksimal 6 menit.", "sfx": "Efek suara maksimal 30 detik."}
UNSUPPORTED = "Format audio tidak didukung. Pakai MP3, WAV, M4A, OGG, atau FLAC."
TOO_SLOW = "Memproses audio terlalu lama. Coba lagi."
NOT_SAVED = "Audio tidak bisa disimpan. Periksa ruang disk lalu coba lagi."
NO_SOUND = "Berkas ini tidak berisi suara."

SAMPLE_RATE = 48_000
TARGET_LUFS = {"music": -14.0, "sfx": -16.0}
PEAK_DBTP = -1.0
SFX_MAX_LIMIT_DB = 10.0  # how far a sharp peak may be pressed down so that short hits are not too quiet
MEASURE_PAD_S = 1.0  # ebur128 needs at least 0.4 s of input
LENGTH_TOLERANCE_S = 0.05  # MP3 and AAC add some silence at the end of a file of exactly the maximum length
TIMEOUT_S = 120
SAVE_STEP = "simpan"
_FORMATS = "mp3,wav,mov,aac,ogg,flac"
# The limiter only sees samples; at 192 kHz they are close to the true peak. -1.2 dB leaves room for the resampler.
_SFX_LIMITER = (f"aresample=192000,alimiter=limit=0.8710:attack=1:release=60:level=disabled:latency=1,"
                f"aresample={SAMPLE_RATE}")


@dataclass(frozen=True)
class StepMessages:
    """What the user reads when a step of an import fails."""

    unsupported: str
    too_slow: str
    not_saved: str


_MESSAGES = StepMessages(UNSUPPORTED, TOO_SLOW, NOT_SAVED)


def _invalid(message: str) -> AppError:
    return AppError("VALIDATION", message, status=422)


def save_failed() -> AppError:
    return AppError("UNKNOWN", NOT_SAVED, status=500)


def run_step(cmd: list[str], step: str, messages: StepMessages = _MESSAGES) -> subprocess.CompletedProcess[str]:
    """Run one step. The caller's file is only blamed for a failure while reading it, not while writing the result."""
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace",
                              timeout=TIMEOUT_S)
    except FileNotFoundError as exc:
        raise AppError("FFMPEG_MISSING", "ffmpeg tidak ditemukan. Jalankan scripts/check_setup.py.",
                       status=503) from exc
    except subprocess.TimeoutExpired as exc:
        log.warning("Impor berkas berhenti di langkah %s: melewati %s detik", step, TIMEOUT_S)
        raise AppError("UNKNOWN", messages.too_slow, status=500) from exc
    if proc.returncode != 0:
        log.warning("Impor berkas gagal di langkah %s: %s", step, proc.stderr[-500:])
        if step == SAVE_STEP:
            raise AppError("UNKNOWN", messages.not_saved, status=500)
        raise _invalid(messages.unsupported)
    return proc


def channel_count(raw: Path, formats: str = _FORMATS, messages: StepMessages = _MESSAGES) -> int | None:
    """Channels of the first audio stream, ``None`` without one. Its duration is not used: ffprobe only guesses it for raw AAC."""
    out = run_step(["ffprobe", "-v", "error", "-format_whitelist", formats, "-select_streams", "a:0", "-show_entries",
                    "stream=channels", "-of", "csv=p=0", str(raw)], "periksa", messages).stdout.strip()
    return int(out.splitlines()[0].rstrip(",")) if out else None


def _read_args(raw: Path, kind: AudioKind, formats: str = _FORMATS) -> list[str]:
    # One second above the limit is enough to know that a file is too long.
    return ["ffmpeg", "-hide_banner", "-nostats", "-y", "-format_whitelist", formats, "-t", str(MAX_S[kind] + 1),
            "-i", str(raw), "-map", "0:a:0", "-vn", "-sn", "-dn"]


def measure_loudness(
    raw: Path, kind: AudioKind, to_stereo: str, formats: str = _FORMATS, messages: StepMessages = _MESSAGES,
) -> tuple[Loudness | None, float]:
    """Loudness and decoded length."""
    proc = run_step([*_read_args(raw, kind, formats), "-af", f"{to_stereo},apad=pad_dur={MEASURE_PAD_S},ebur128=peak=true",
                 "-progress", "pipe:1", "-f", "null", "-"], "ukur", messages)
    times = [line.partition("=")[2] for line in proc.stdout.splitlines() if line.startswith("out_time_us=")]
    decoded_s = int(times[-1]) / 1_000_000 - MEASURE_PAD_S if times and times[-1].isdigit() else 0.0
    return parse_loudness(proc.stderr), decoded_s


def level_filter(kind: AudioKind, loudness: Loudness) -> str:
    peak_db = 0.0 if loudness.peak_db is None else loudness.peak_db
    to_target, to_peak = TARGET_LUFS[kind] - loudness.lufs, PEAK_DBTP - peak_db
    if kind == "music":
        return f"volume={min(to_target, to_peak):.3f}dB"
    return f"volume={min(to_target, to_peak + SFX_MAX_LIMIT_DB):.3f}dB,{_SFX_LIMITER}"


def import_audio(raw: Path, out_flac: Path, kind: AudioKind) -> float:
    """Write ``out_flac`` and return its length in seconds. Raises ``AppError`` with a message for the user."""
    channels = channel_count(raw)
    if channels is None:
        raise _invalid(NO_SOUND)
    # ffmpeg's own mono to stereo conversion lowers the level by 3 dB; copying the channel does not.
    to_stereo = "pan=stereo|c0=c0|c1=c0" if channels == 1 else "aformat=channel_layouts=stereo"
    # asetpts closes gaps in the timestamps (cut live streams), so the measured length is the stored length.
    to_stereo += f",aresample={SAMPLE_RATE},asetpts=N/SR/TB"
    loudness, length = measure_loudness(raw, kind, to_stereo)
    if length > MAX_S[kind] + LENGTH_TOLERANCE_S:
        raise _invalid(TOO_LONG[kind])
    if length < MIN_S[kind]:
        raise _invalid(TOO_SHORT[kind])
    if loudness is None:
        raise _invalid(NO_SOUND)
    run_step([*_read_args(raw, kind), "-af", f"{to_stereo},{level_filter(kind, loudness)}", "-map_metadata", "-1",
          "-c:a", "flac", "-sample_fmt", "s16", "-f", "flac", str(out_flac)], SAVE_STEP)
    return round(length, 3)
