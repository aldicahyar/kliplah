"""System RAM estimation for Ollama + Whisper models."""
import re

import psutil

from app.core.config import Settings

_SIZE_B_RE = re.compile(r"(\d+(?:\.\d+)?)\s*b\b", re.IGNORECASE)

_WHISPER_RAM_GB = {
    "tiny": 0.5,
    "base": 0.5,
    "small": 1.0,
    "medium": 2.5,
    "large": 4.5,
    "large-v2": 4.5,
    "large-v3": 4.5,
}


def estimate_ollama_ram_gb(model: str) -> float:
    """Rough RAM needed for an Ollama model + KV cache (qwen3:4b ~ 4.0 GB)."""
    m = _SIZE_B_RE.search(model or "")
    if m:
        params_b = float(m.group(1))
        if params_b <= 1.5:
            return 2.0
        if params_b <= 3.0:
            return 3.0
        if params_b <= 4.5:
            return 4.0
        if params_b <= 9.0:
            return 6.5
        if params_b <= 16.0:
            return 10.0
        return round(params_b * 0.65, 1)
    return 4.0


def estimate_whisper_ram_gb(whisper_model: str) -> float:
    key = (whisper_model or "small").strip().lower()
    if key in _WHISPER_RAM_GB:
        return _WHISPER_RAM_GB[key]
    if "large" in key:
        return 4.5
    if "medium" in key:
        return 2.5
    return 1.0


def required_ram_gb(settings: Settings) -> float:
    """Peak RAM of a run: Whisper is released before the Momen stage (V2), so the larger model, not the sum."""
    return round(max(estimate_ollama_ram_gb(settings.ollama_model), estimate_whisper_ram_gb(settings.whisper_model)), 1)


def free_ram_gb() -> float:
    return round(psutil.virtual_memory().available / 1024**3, 1)


def ram_warning(settings: Settings, *, available_gb: float | None = None) -> str | None:
    avail = free_ram_gb() if available_gb is None else float(available_gb)
    req = required_ram_gb(settings)
    if avail < req:
        return (
            f"RAM bebas ({avail:.1f} GB) kurang dari perkiraan kebutuhan "
            f"{settings.ollama_model} ({req:.1f} GB); tutup aplikasi lain agar analisis AI tidak gagal."
        )
    return None
