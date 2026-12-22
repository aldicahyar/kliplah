"""Audio mix formulas shared by the renderer and the editor (V17).

The numbers live in ``shared/audio_mix.json``; ``frontend/src/editor/audio/mixMath.ts`` implements the same formulas
and both sides are checked against ``shared/audio_mix_cases.json``.
"""
from __future__ import annotations

import json
from functools import lru_cache

from app.core.config import REPO_DIR

AUDIO_MIX_PATH = REPO_DIR / "shared" / "audio_mix.json"


@lru_cache
def _load_table() -> dict:
    return json.loads(AUDIO_MIX_PATH.read_text(encoding="utf-8"))


TABLE: dict = _load_table()
VOLUME_MAX: int = int(TABLE["limits"]["volume_max"])
SONG_MIN_LEFT_S: float = float(TABLE["limits"]["song_min_left"])  # of the song, after the chosen start
VOICE_TARGET_LUFS: float = float(TABLE["voice"]["target_lufs"])
VOICE_GAIN_MIN_DB: float = float(TABLE["voice"]["gain_min_db"])
VOICE_GAIN_MAX_DB: float = float(TABLE["voice"]["gain_max_db"])


def db_to_gain(db: float) -> float:
    return 10.0 ** (db / 20.0)


def voice_gain_db(lufs: float | None) -> float:
    """Gain that brings the clip's own sound to the target loudness; 0 dB when it has no measurable sound."""
    if lufs is None:
        return 0.0
    return max(VOICE_GAIN_MIN_DB, min(VOICE_GAIN_MAX_DB, VOICE_TARGET_LUFS - lufs))


def _fade(distance_from_edge: float, fade: float, length: float) -> float:
    if fade <= 0:
        return 1.0
    return min(1.0, distance_from_edge / min(fade, length))


def music_state(
    t: float, *, start: float, end: float, offset: float, fade_in: float, fade_out: float, song_duration: float,
) -> tuple[float, float] | None:
    """``(second of the song, fade multiplier)`` at clip time ``t``; ``None`` outside ``[start, end)``.

    A song that is too short starts again from ``offset``, not from its beginning.
    """
    if t < start or t >= end:
        return None
    length, elapsed = end - start, t - start
    song_t = offset + elapsed % (song_duration - offset)
    return song_t, _fade(elapsed, fade_in, length) * _fade(length - elapsed, fade_out, length)


def sfx_gain(sfx_volume: int, volume: int) -> float:
    return (sfx_volume / VOLUME_MAX) * (volume / VOLUME_MAX)
