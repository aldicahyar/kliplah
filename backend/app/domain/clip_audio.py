"""Audio document of a clip: music, sound effects and the separate volumes (V17).

Music stays at its clip time when pieces change; a sound effect belongs to a moment of the source video and moves
(or disappears) with it. ``{}`` in the database means "never edited" and is kept as is.
"""
from __future__ import annotations

from typing import Annotated, Any, Literal

from pydantic import AfterValidator, BaseModel, BeforeValidator, ConfigDict, Field, StrictBool, StrictStr

from app.core.errors import AppError
from app.domain.audio_mix import TABLE, VOLUME_MAX
from app.domain.layouts import check_non_empty_str
from app.domain.timeline import Piece, output_to_source, piece_offsets, round_ms, strict_num

_DEFAULTS = TABLE["defaults"]
_LIMITS = TABLE["limits"]
MAX_SFX = int(_LIMITS["sfx_max"])
SFX_END_MARGIN_S = float(_LIMITS["sfx_end_margin"])
MUSIC_MIN_LEN_S = float(_LIMITS["music_min_len"])
SAME_TIME_S = 0.0005  # two times closer than this are the same time

SoundId = Annotated[StrictStr, AfterValidator(check_non_empty_str)]
Volume = Annotated[int, Field(strict=True, ge=0, le=VOLUME_MAX)]
_Seconds = Annotated[float, BeforeValidator(strict_num), Field(ge=0.0), AfterValidator(round_ms)]
_Fade = Annotated[float, BeforeValidator(strict_num), Field(ge=0.0, le=float(_LIMITS["fade_max"])),
                  AfterValidator(round_ms)]


class ClipMusic(BaseModel):
    model_config = ConfigDict(extra="forbid")

    asset_id: SoundId
    start: _Seconds = 0.0
    end: _Seconds | None = None  # None = until the end of the clip
    offset: _Seconds = 0.0  # second of the song where the music starts
    fade_in: _Fade = float(_DEFAULTS["fade_in"])
    fade_out: _Fade = float(_DEFAULTS["fade_out"])
    # Louder where the clip's own sound is quiet. Off for documents from before V24b, so old clips keep their sound.
    auto_level: StrictBool = False


class ClipSfx(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: SoundId
    source: Literal["builtin", "asset"]
    sound_id: SoundId
    start: _Seconds
    volume: Volume = int(_DEFAULTS["sfx_item_volume"])
    auto: StrictBool = False


class ClipAudio(BaseModel):
    model_config = ConfigDict(extra="forbid")

    voice_volume: Volume = int(_DEFAULTS["voice_volume"])
    music_volume: Volume = int(_DEFAULTS["music_volume"])
    sfx_volume: Volume = int(_DEFAULTS["sfx_volume"])
    music: ClipMusic | None = None
    sfx: list[ClipSfx] = Field(default_factory=list)


def normalize_audio(raw: dict[str, Any] | None) -> dict[str, Any]:
    """Complete document with every default filled in."""
    return ClipAudio.model_validate(raw or {}).model_dump()


def has_audio_edits(audio: dict[str, Any] | None) -> bool:
    """Whether the clip needs the audio mix; without it the render command stays the one from before V17."""
    doc = normalize_audio(audio)
    return doc["music"] is not None or bool(doc["sfx"]) or doc["voice_volume"] != _DEFAULTS["voice_volume"]


def _fit_music(music: dict[str, Any] | None, duration: float) -> dict[str, Any] | None:
    if music is None:
        return None
    end = music["end"]
    if end is not None and end >= duration - SAME_TIME_S:
        end = None
    length = (duration if end is None else end) - music["start"]
    if length < MUSIC_MIN_LEN_S - SAME_TIME_S:
        return {**music, "start": 0.0, "end": None}
    return {**music, "end": end}


def _fit_sfx(sfx: list[dict[str, Any]], duration: float) -> list[dict[str, Any]]:
    latest = max(0.0, duration - SFX_END_MARGIN_S)
    fitted = [{**item, "start": round_ms(min(item["start"], latest))} for item in sfx]
    return sorted(fitted, key=lambda item: (item["start"], item["id"]))


def validate_audio(raw: object, duration: float) -> dict[str, Any]:
    """Complete, sorted document clamped to the clip. Raises ``AppError`` or pydantic's ``ValidationError``."""
    if not isinstance(raw, dict):
        raise AppError("VALIDATION", "Data 'audio' harus berupa objek.", status=422)
    sfx = raw.get("sfx")
    if isinstance(sfx, list) and len(sfx) > MAX_SFX:
        raise AppError("VALIDATION", f"Batas {MAX_SFX} efek suara per klip.", status=422)
    doc = ClipAudio.model_validate(raw).model_dump()
    ids = [item["id"] for item in doc["sfx"]]
    if len(ids) != len(set(ids)):
        raise AppError("VALIDATION", "Id efek suara tidak boleh ganda.", status=422)
    return {**doc, "music": _fit_music(doc["music"], duration), "sfx": _fit_sfx(doc["sfx"], duration)}


def _pieces_to_search(old_index: int, old: list[Piece], new: list[Piece]) -> list[int]:
    """Where the footage of piece ``old_index`` went: the same piece when it still exists, otherwise any piece.
    Compilations can show the same footage twice, and a sound must not jump to the other copy."""
    by_place = sorted(range(len(new)), key=lambda i: i != old_index)
    was = old[old_index]
    unchanged = [i for i in by_place if new[i] == was]
    if unchanged:
        return unchanged[:1]
    if len(new) == len(old):
        now = new[old_index]
        if now.project_id == was.project_id and now.start < was.end and was.start < now.end:
            return [old_index]
    return by_place


def _remap_point(t: float, old: list[Piece], new: list[Piece]) -> float | None:
    """New clip time of the source moment at ``t``; ``None`` when that moment was cut away."""
    if t < SAME_TIME_S:
        return 0.0  # a sound on the very first moment belongs to the start of the clip, not to the footage
    found = output_to_source(old, t)
    if found is None:
        return None
    old_index, source_t = found
    offsets = piece_offsets(new)
    for i in _pieces_to_search(old_index, old, new):
        piece = new[i]
        if (piece.project_id == old[old_index].project_id
                and piece.start - SAME_TIME_S <= source_t < piece.end - SAME_TIME_S):
            return round_ms(max(0.0, offsets[i] + source_t - piece.start))
    return None


def remap_audio(audio: dict[str, Any], old: list[Piece], new: list[Piece], duration: float) -> dict[str, Any]:
    """Move a complete audio document from the ``old`` to the ``new`` pieces."""
    moved = [{**item, "start": start} for item in audio["sfx"]
             if (start := _remap_point(item["start"], old, new)) is not None]
    return {**audio, "music": _fit_music(audio["music"], duration), "sfx": _fit_sfx(moved, duration)}


def next_clip_audio(
    before: dict[str, Any], patch: dict[str, Any], pieces: tuple[list[Piece], list[Piece]] | None, duration: float,
) -> dict[str, Any]:
    """Audio document after ``patch``. ``pieces`` is ``(old, new)`` when they changed; audio sent in the patch is
    taken as already on the new timeline. Returns ``before`` itself when nothing really changed."""
    if "audio" in patch:
        after = validate_audio(patch["audio"], duration)
    elif pieces is not None:
        after = remap_audio(normalize_audio(before), *pieces, duration)
    else:
        return before
    return before if after == normalize_audio(before) else after
