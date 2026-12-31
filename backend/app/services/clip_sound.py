"""Sound files, mix and voice loudness behind a clip's audio document (V17)."""
from __future__ import annotations

from collections.abc import Sequence
from dataclasses import replace
from pathlib import Path
from typing import Any, NamedTuple

from sqlalchemy import Engine
from sqlmodel import Session, select

from app.core.config import Settings
from app.core.errors import AppError
from app.db.engine import session_scope
from app.db.tables import Asset, Clip, Project
from app.domain.audio_mix import SONG_MIN_LEFT_S, VOLUME_MAX, db_to_gain, sfx_gain, voice_gain_db
from app.domain.auto_level import QuietPart, auto_level_boost, quiet_parts
from app.domain.clip_audio import has_audio_edits, normalize_audio
from app.domain.render_spec import DiskSourceResolver
from app.domain.sfx_set import sfx_path
from app.pipeline.audio_mix import AudioMix, MusicInput, SfxInput
from app.pipeline.loudness import all_mono, measure_voice_lufs
from app.pipeline.render import _probe
from app.pipeline.render_v2 import PieceInput, RenderSpec
from app.pipeline.sound_levels import measure_levels
from app.services._common import err, fetch
from app.services.storage import ensure_source_available

# A browser plays a mono track at full level in both ears; the render makes it stereo 3 dB lower and measures that.
MONO_PLAYBACK_DB = 3.0103
_EPS_S = 0.0005


class VoiceLoudness(NamedTuple):
    lufs: float | None
    gain_db: float
    quiet: list[QuietPart]


def _uploaded_sfx(session: Session, audio: dict[str, Any]) -> dict[str, Asset]:
    """Uploaded sound effects used by ``audio``, by id, in one query."""
    ids = {item["sound_id"] for item in audio["sfx"] if item["source"] == "asset"}
    if not ids:
        return {}
    return {a.id: a for a in session.exec(select(Asset).where(Asset.type == "sfx", Asset.id.in_(ids))).all()}


def check_audio_refs(session: Session, audio: dict[str, Any]) -> None:
    """Reject a document that points to a missing sound. Hidden uploads stay valid for clips that use them."""
    music = audio["music"]
    if music is not None:
        song = session.get(Asset, music["asset_id"])
        if song is None or song.type != "music":
            raise err("VALIDATION", "Berkas musik tidak ditemukan; hapus atau ganti musiknya.")
        if song.duration_sec is not None and music["offset"] > song.duration_sec - SONG_MIN_LEFT_S + _EPS_S:
            raise err("VALIDATION", "Bagian lagu melewati panjang lagunya.")
    uploaded = _uploaded_sfx(session, audio)
    for item in audio["sfx"]:
        known = item["sound_id"] in uploaded if item["source"] == "asset" else sfx_path(item["sound_id"]) is not None
        if not known:
            raise err("VALIDATION", "Berkas efek suara tidak ditemukan; hapus atau ganti efeknya.")


class _SoundFiles:
    """Collects each sound file once, in order of first use."""

    def __init__(self) -> None:
        self.paths: list[Path] = []

    def index_of(self, path: Path | None) -> int:
        if path is None or not path.is_file():
            raise AppError("INVALID_STATE", "Berkas suara tidak ditemukan; hapus atau ganti musik/efeknya.", status=409)
        if path not in self.paths:
            self.paths.append(path)
        return self.paths.index(path)


def _with_auto_level(music: MusicInput, music_volume: int, spec: RenderSpec) -> MusicInput:
    boost = auto_level_boost(music_volume)
    if boost <= 1:  # already as loud as it goes, or muted
        return music
    return replace(music, quiet=tuple(clip_quiet_parts(spec.pieces)), clip_duration=spec.duration, boost=boost)


def resolve_audio_mix(clip: Clip, spec: RenderSpec, session: Session, settings: Settings) -> AudioMix | None:
    """Mix for a final render; ``None`` keeps the command from before V17 for clips without audio settings."""
    if not has_audio_edits(clip.audio):
        return None
    audio, files, data_dir = normalize_audio(clip.audio), _SoundFiles(), Path(settings.data_dir)
    music: MusicInput | None = None
    if (doc := audio["music"]) is not None:
        song = session.get(Asset, doc["asset_id"])
        music = MusicInput(
            file_index=files.index_of(data_dir / song.path if song is not None else None), start=doc["start"],
            end=spec.duration if doc["end"] is None else min(doc["end"], spec.duration), offset=doc["offset"],
            gain=audio["music_volume"] / VOLUME_MAX, fade_in=doc["fade_in"], fade_out=doc["fade_out"])
    uploaded = _uploaded_sfx(session, audio)
    sfx: list[SfxInput] = []
    for item in audio["sfx"]:
        if item["source"] == "asset":
            asset = uploaded.get(item["sound_id"])
            path = data_dir / asset.path if asset is not None else None
        else:
            path = sfx_path(item["sound_id"])
        sfx.append(SfxInput(files.index_of(path), item["start"], sfx_gain(audio["sfx_volume"], item["volume"])))
    voice_lufs = measure_voice_lufs(spec.pieces)
    if music is not None and audio["music"]["auto_level"] and audio["voice_volume"] > 0 and voice_lufs is not None:
        music = _with_auto_level(music, audio["music_volume"], spec)
    voice = db_to_gain(voice_gain_db(voice_lufs)) * audio["voice_volume"] / VOLUME_MAX
    return AudioMix(voice_gain=voice, files=tuple(files.paths), music=music, sfx=tuple(sfx))


def playback_piece(piece: PieceInput) -> PieceInput:
    """The proxy the editor plays (same times, much faster to read), or the source when there is none."""
    proxy = piece.path.with_name(piece.path.name.replace("source", "proxy", 1))
    return replace(piece, path=proxy) if proxy.is_file() else piece


def clip_quiet_parts(pieces: Sequence[PieceInput]) -> list[QuietPart]:
    """Quiet parts in seconds of the clip, measured on what the editor plays so that the render makes the same ones."""
    return quiet_parts(measure_levels([playback_piece(p) for p in pieces]), sum(p.end - p.start for p in pieces))


def voice_loudness(engine: Engine, settings: Settings, clip_id: str) -> VoiceLoudness:
    """Loudness of the clip's own sound and the gain the editor should play it with."""
    with session_scope(engine) as s:
        clip = fetch(s, Clip, clip_id, "Klip")
        for project_id in {p["project_id"] for p in clip.pieces}:
            ensure_source_available(fetch(s, Project, project_id, "Project"))
        resolver = DiskSourceResolver(s, settings, probe=_probe)
        pieces = [playback_piece(resolver.piece(p["project_id"], p["start"], p["end"])) for p in clip.pieces]
    lufs = measure_voice_lufs(pieces)
    if lufs is None:
        return VoiceLoudness(None, 0.0, [])
    gain_db = voice_gain_db(lufs) - (MONO_PLAYBACK_DB if all_mono(pieces) else 0.0)
    return VoiceLoudness(round(lufs, 2), round(gain_db, 2), clip_quiet_parts(pieces))
