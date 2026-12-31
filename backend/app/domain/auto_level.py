"""Music that rises by itself where the clip's own sound is quiet (V24b).

The numbers live in ``shared/audio_mix.json``; ``frontend/src/editor/audio/autoLevel.ts`` implements the same level and
both sides are checked against ``shared/audio_mix_cases.json``.
"""
from __future__ import annotations

import math
from collections.abc import Sequence

from app.domain.audio_mix import TABLE, VOLUME_MAX

QuietPart = tuple[float, float]  # start and end, in seconds of the clip

_TABLE: dict = TABLE["auto_level"]
QUIET_BELOW_DB: float = float(_TABLE["quiet_below_db"])
ACTIVE_RANGE_DB: float = float(_TABLE["active_range_db"])
QUIET_MIN_S: float = float(_TABLE["quiet_min_s"])
WINDOW_S: float = float(_TABLE["window_s"])
BOOST: float = float(_TABLE["boost"])
RISE_S: float = float(_TABLE["rise_s"])
FALL_S: float = float(_TABLE["fall_s"])
SILENT_CLIP_DB = -70.0  # nothing louder than this in the whole clip: it has no sound to follow
_EDGE_S: float = float(_TABLE["edge_s"])


def _mean_db(levels_db: Sequence[float]) -> float:
    return 10.0 * math.log10(sum(10.0 ** (db / 10.0) for db in levels_db) / len(levels_db))


def quiet_parts(levels_db: Sequence[float], duration: float) -> list[QuietPart]:
    """Parts that stay well below the usual loudness of the clip; ``levels_db`` has one value per ``WINDOW_S``."""
    loudest = max(levels_db, default=SILENT_CLIP_DB)
    if loudest <= SILENT_CLIP_DB:
        return []
    # Silence is left out: long silences would lower the reference, and then no part would count as quiet.
    limit = _mean_db([db for db in levels_db if db > loudest - ACTIVE_RANGE_DB]) - QUIET_BELOW_DB
    min_windows = round(QUIET_MIN_S / WINDOW_S)
    parts: list[QuietPart] = []
    first: int | None = None
    for i, db in enumerate([*levels_db, math.inf]):
        if db < limit:
            first = i if first is None else first
            continue
        if first is not None and i - first >= min_windows:
            end = duration if i == len(levels_db) else min(duration, i * WINDOW_S)
            parts.append((round(first * WINDOW_S, 3), round(end, 3)))
        first = None
    return parts


def auto_level_boost(music_volume: int) -> float:
    """How many times louder the music gets; the result never passes full volume."""
    return 1.0 if music_volume <= 0 else min(BOOST, VOLUME_MAX / music_volume)


def rises_at(part: QuietPart) -> bool:
    """A part at the very start of the clip starts high: nothing was heard before it."""
    return part[0] > _EDGE_S


def falls_at(part: QuietPart, duration: float) -> bool:
    return part[1] < duration - _EDGE_S


def auto_level_gain(t: float, quiet: Sequence[QuietPart], duration: float, boost: float) -> float:
    """Factor on the music volume at clip time ``t``; back at 1 when the quiet part ends."""
    for part in quiet:
        start, end = part
        if start <= t <= end:
            rise = (t - start) / RISE_S if rises_at(part) else 1.0
            fall = (end - t) / FALL_S if falls_at(part, duration) else 1.0
            return 1.0 + (boost - 1.0) * min(1.0, rise, fall)
    return 1.0
