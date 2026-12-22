"""Generate shared/audio_mix_cases.json from the audio mix formulas (V17a Task 1).

Run from ``backend/``: ``uv run python -m scripts.export_audio_mix_cases``
"""
from __future__ import annotations

import json

from app.core.config import REPO_DIR
from app.domain.audio_mix import music_state, sfx_gain, voice_gain_db

OUT_PATH = REPO_DIR / "shared" / "audio_mix_cases.json"

VOICE_LUFS: tuple[float | None, ...] = (-20.0, -10.0, -40.0, 0.0, -14.0, None)
SFX_VOLUMES = ((80, 100), (80, 50), (100, 100), (0, 100), (100, 0), (33, 67))
# (music, song duration, times): the loop point, both edges, both fades, offset 0 and fade 0.
MUSIC_CASES = (
    ({"start": 2.0, "end": 14.0, "offset": 7.25, "fade_in": 0.5, "fade_out": 1.5}, 10.0,
     (1.999, 2.0, 2.25, 2.5, 4.5, 4.75, 7.5, 12.5, 13.25, 13.999, 14.0)),
    ({"start": 0.0, "end": 10.0, "offset": 0.0, "fade_in": 0.0, "fade_out": 0.0}, 3.0,
     (0.0, 2.999, 3.0, 5.5, 9.0, 9.999, 10.0)),
    ({"start": 0.0, "end": 2.0, "offset": 0.0, "fade_in": 5.0, "fade_out": 5.0}, 9.0,
     (0.0, 0.5, 1.0, 1.5, 1.999)),
    ({"start": 1.5, "end": 8.0, "offset": 30.0, "fade_in": 1.0, "fade_out": 0.0}, 180.0,
     (1.0, 1.5, 2.0, 2.5, 7.999)),
)


def _r6(value: float) -> float:
    return round(value, 6) + 0.0


def _music_case(music: dict[str, float], song_duration: float, t: float) -> dict:
    state = music_state(t, **music, song_duration=song_duration)
    expected = None if state is None else {"song_t": _r6(state[0]), "gain": _r6(state[1])}
    return {"music": music, "song_duration": song_duration, "t": t, "expected": expected}


def build_cases() -> dict[str, list[dict]]:
    return {
        "voice": [{"lufs": lufs, "db": _r6(voice_gain_db(lufs))} for lufs in VOICE_LUFS],
        "music": [_music_case(music, song, t) for music, song, times in MUSIC_CASES for t in times],
        "sfx": [{"sfx_volume": s, "volume": v, "gain": _r6(sfx_gain(s, v))} for s, v in SFX_VOLUMES],
    }


def main() -> None:
    OUT_PATH.write_text(json.dumps(build_cases(), indent=2) + "\n", encoding="utf-8", newline="\n")


if __name__ == "__main__":
    main()
