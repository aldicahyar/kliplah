"""Build the bundled sound effects and their catalogue (V17).

Nine sounds are cut from CC0 recordings of BigSoundBank, six are synthesised here. The site does not allow
automated downloads, so download the WAV files in a browser first, then run from ``backend/``:
    uv run python scripts/make_sfx.py <folder with the downloaded WAV files>
"""
from __future__ import annotations

import hashlib
import json
import re
import subprocess
import sys
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path

import numpy as np

BACKEND_DIR = Path(__file__).resolve().parents[1]
SFX_DIR = BACKEND_DIR / "assets" / "sfx"
CATALOG_PATH = BACKEND_DIR / "app" / "data" / "sfx_set.json"

SAMPLE_RATE = 48_000
TARGET_LUFS = -16.0
PEAK_DBTP = -1.0
LIMITER_MARGIN_DB = 0.2
MAX_LIMIT_DB = 10.0  # how far a sharp peak may be pressed down
FADE_IN_S = 0.002
SYNTH_FADE_OUT_S = 0.012
SYNTH_PEAK = 0.8
NOISE_SEED = 17  # fixed, so every run gives the same files
LICENSE_READ_ON = "2026-12-22"


@dataclass(frozen=True)
class Recording:
    """One cut from a downloaded recording."""

    id: str
    label: str
    number: str
    author: str
    start: float
    end: float
    fade_out: float


RECORDINGS = (
    Recording("whoosh", "Whoosh", "1800", "Joseph SARDIN", 0.17, 0.62, 0.10),
    Recording("pop", "Pop", "1074", "Joseph SARDIN", 10.76, 10.88, 0.03),
    Recording("ding", "Ding", "1631", "Joseph SARDIN", 0.02, 1.4, 0.5),
    Recording("pukulan", "Pukulan", "2460", "Joseph SARDIN", 0.06, 0.5, 0.15),
    Recording("kamera", "Kamera", "0307", "DenisChardonnet", 0.0, 0.354, 0.02),
    Recording("ketikan", "Ketikan", "1734", "Joseph SARDIN", 1.54, 3.05, 0.05),
    Recording("tepuk-tangan", "Tepuk tangan", "3519", "Joseph SARDIN", 1.42, 5.6, 1.2),
    Recording("gesekan-piringan", "Gesekan piringan", "2868", "Joseph SARDIN", 0.07, 0.95, 0.06),
    Recording("tawa", "Tawa", "2092", "Joseph SARDIN", 0.35, 2.95, 0.25),
)


def _run_ffmpeg(args: list[str], data: bytes | None = None) -> subprocess.CompletedProcess[bytes]:
    return subprocess.run(["ffmpeg", "-hide_banner", "-nostats", *args], input=data, capture_output=True, check=True)


def _times(duration: float) -> np.ndarray:
    return np.arange(int(SAMPLE_RATE * duration)) / SAMPLE_RATE


def _sweep(frequency: np.ndarray) -> np.ndarray:
    return np.sin(2 * np.pi * np.cumsum(frequency) / SAMPLE_RATE)


def _band_noise(rng: np.random.Generator, centre_hz: np.ndarray, damping: float) -> np.ndarray:
    """White noise through a state-variable band-pass whose centre may move over time."""
    noise = rng.standard_normal(len(centre_hz))
    coefficient = 2 * np.sin(np.pi * np.minimum(centre_hz, SAMPLE_RATE / 6.5) / SAMPLE_RATE)
    low = band = 0.0
    out = np.empty(len(centre_hz))
    for i in range(len(centre_hz)):
        low += coefficient[i] * band
        band += coefficient[i] * (noise[i] - low - damping * band)
        out[i] = band
    return out / np.abs(out).max()


def _low_pass(signal: np.ndarray, cutoff_hz: float) -> np.ndarray:
    spectrum = np.fft.rfft(signal)
    frequency = np.fft.rfftfreq(len(signal), 1 / SAMPLE_RATE)
    return np.fft.irfft(spectrum / np.sqrt(1 + (frequency / cutoff_hz) ** 6), len(signal))


def _notification() -> np.ndarray:
    t = _times(0.65)
    out = np.zeros(len(t))
    for start_s, pitch_hz in ((0.0, 880.0), (0.12, 1318.5)):
        first = int(start_s * SAMPLE_RATE)
        local = t[: len(t) - first]
        tone = np.sin(2 * np.pi * pitch_hz * local) + 0.25 * np.sin(4 * np.pi * pitch_hz * local)
        out[first:] += tone * np.exp(-local * 8)
    return out


def _boom(rng: np.random.Generator) -> np.ndarray:
    t = _times(1.6)
    low = _sweep(42 + 120 * np.exp(-t * 20)) * np.exp(-t * 3)
    mid = _sweep(95 + 230 * np.exp(-t * 28)) * np.exp(-t * 6)
    hit = _band_noise(rng, np.full(len(t), 520.0), 0.9) * np.exp(-t * 16)
    return np.tanh(2.4 * (low + 0.55 * mid + 0.45 * hit))


def _synthesised(rng: np.random.Generator) -> Iterator[tuple[str, str, np.ndarray]]:
    t = _times(0.045)
    click = np.sin(2 * np.pi * 1900 * t) * np.exp(-t * 190)
    yield "klik", "Klik", click + 0.35 * _band_noise(rng, np.full(len(t), 3500.0), 0.8) * np.exp(-t * 420)
    t = _times(0.24)
    yield "swipe", "Swipe", _band_noise(rng, 1200 + 4200 * t / 0.24, 0.5) * np.sin(np.pi * t / 0.24) ** 1.6
    yield "notifikasi", "Notifikasi", _notification()
    yield "boom", "Boom", _boom(rng)
    t = _times(1.8)
    rise = (t / 1.8) ** 2
    yield "riser", "Riser", _band_noise(rng, 350 + 5200 * rise, 0.4) * rise + 0.35 * _sweep(200 + 800 * rise) * rise
    t = _times(0.5)
    buzz = np.sign(np.sin(2 * np.pi * 150 * t)) + np.sign(np.sin(2 * np.pi * 159 * t))
    yield "salah", "Salah", _low_pass(buzz, 1800)


def _load_cut(source_dir: Path, rec: Recording) -> np.ndarray:
    path = next(source_dir.glob(f"*(ID {rec.number})*.wav"), None)
    if path is None:
        raise FileNotFoundError(f"Rekaman nomor {rec.number} ({rec.label}) tidak ada di {source_dir}")
    probe = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "stream=channels", "-of", "csv=p=0", str(path)],
        capture_output=True, text=True, check=True,
    )
    channels = int(probe.stdout)
    raw = _run_ffmpeg(["-v", "error", "-ss", str(rec.start), "-t", str(rec.end - rec.start), "-i", str(path),
                       "-ar", str(SAMPLE_RATE), "-f", "f32le", "-"]).stdout
    samples = np.frombuffer(raw, np.float32).reshape(-1, channels)
    return np.repeat(samples, 2, axis=1) if channels == 1 else samples


def _measure(stereo_f32: bytes) -> tuple[float, float]:
    """Integrated loudness and true peak; one second of padding because ebur128 needs at least 0.4 s."""
    log = _run_ffmpeg(["-f", "f32le", "-ar", str(SAMPLE_RATE), "-ac", "2", "-i", "-",
                       "-af", "apad=pad_dur=1,ebur128=peak=true", "-f", "null", "-"], stereo_f32).stderr.decode()
    summary = log[log.rindex("Summary"):]
    loudness = re.search(r"I:\s+(-?[\d.]+) LUFS", summary)
    peak = re.search(r"Peak:\s+(-?[\d.]+) dBFS", summary)
    if loudness is None or peak is None:
        raise ValueError("Keras suara tidak terukur; apakah potongannya hening?")
    return float(loudness[1]), float(peak[1])


def _write_flac(path: Path, stereo: np.ndarray, fade_out_s: float) -> None:
    samples = stereo.astype(np.float64).copy()
    head, tail = int(FADE_IN_S * SAMPLE_RATE), int(fade_out_s * SAMPLE_RATE)
    samples[:head] *= np.linspace(0, 1, head)[:, None]
    samples[-tail:] *= np.linspace(1, 0, tail)[:, None]
    loudness, peak = _measure(samples.astype("<f4").tobytes())
    gain_db = min(TARGET_LUFS - loudness, PEAK_DBTP - peak + MAX_LIMIT_DB)
    limit = 10 ** ((PEAK_DBTP - LIMITER_MARGIN_DB) / 20)
    limiter = (f"aresample=192000,alimiter=limit={limit:.4f}:attack=1:release=60:level=disabled:latency=1,"
               f"aresample={SAMPLE_RATE}")
    _run_ffmpeg(["-v", "error", "-y", "-f", "f64le", "-ar", str(SAMPLE_RATE), "-ac", "2", "-i", "-", "-af", limiter,
                 "-c:a", "flac", "-sample_fmt", "s16", str(path)],
                (samples * 10 ** (gain_db / 20)).astype("<f8").tobytes())


def _entry(sound_id: str, label: str, samples: np.ndarray, author: str, source_url: str, license_name: str) -> dict:
    path = SFX_DIR / f"{sound_id}.flac"
    return {
        "id": sound_id, "label": label, "file": path.name, "duration_sec": round(len(samples) / SAMPLE_RATE, 3),
        "author": author, "source_url": source_url, "license": license_name, "license_read_on": LICENSE_READ_ON,
        "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
    }


def build(source_dir: Path) -> list[dict]:
    SFX_DIR.mkdir(parents=True, exist_ok=True)
    entries: list[dict] = []
    for rec in RECORDINGS:
        samples = _load_cut(source_dir, rec)
        _write_flac(SFX_DIR / f"{rec.id}.flac", samples, rec.fade_out)
        url = f"https://bigsoundbank.com/s{rec.number}.html"
        entries.append(_entry(rec.id, rec.label, samples, rec.author, url, "CC0-1.0"))
    for sound_id, label, mono in _synthesised(np.random.default_rng(NOISE_SEED)):
        stereo = np.repeat((mono / np.abs(mono).max() * SYNTH_PEAK)[:, None], 2, axis=1)
        _write_flac(SFX_DIR / f"{sound_id}.flac", stereo, SYNTH_FADE_OUT_S)
        entries.append(_entry(sound_id, label, stereo, "Kliplah", "backend/scripts/make_sfx.py", "CC0-1.0"))
    return entries


def main() -> None:
    if len(sys.argv) != 2:
        raise SystemExit("Pakai: uv run python scripts/make_sfx.py <folder rekaman WAV>")
    entries = build(Path(sys.argv[1]))
    CATALOG_PATH.write_text(json.dumps(entries, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
    sys.stdout.write(f"{len(entries)} suara ditulis ke {SFX_DIR}\n")


if __name__ == "__main__":
    main()
