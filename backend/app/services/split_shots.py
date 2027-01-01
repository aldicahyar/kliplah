"""Camera pictures of one clip for the split screen (V25b), kept as files in the clip's folder.

Times are seconds of the finished clip. The result belongs to the clip's pieces; after a trim it is searched again.
"""
import logging
from dataclasses import dataclass, replace
from pathlib import Path
from typing import TYPE_CHECKING

from sqlalchemy import Engine

from app.core.config import Settings
from app.core.fs import atomic_write_json, read_json
from app.db.engine import session_scope
from app.db.tables import Clip
from app.domain.cover import CoverFace
from app.domain.render_spec import DiskSourceResolver, split_dir
from app.domain.timeline import Piece, output_duration, piece_offsets, round_ms
from app.pipeline.camera_shots import find_shots, middle_frame, picture_sign, similar_shots
from app.pipeline.cover_frames import face_finder
from app.pipeline.cover_image import read_picture
from app.pipeline.people_finder import find_people
from app.pipeline.render import _probe
from app.pipeline.render_v2 import PieceInput
from app.services._common import err
from app.services.clip_sound import playback_piece
from app.services.cover import digest
from app.services.cover_materials import encode_small_picture, save_encoded_picture, source_picture

if TYPE_CHECKING:
    import numpy as np

log = logging.getLogger(__name__)

FAILED = "Pergantian kamera gagal dicari. Coba lagi."
SHOTS_FILE = "shots.json"
PICTURE_WIDTH = 240


@dataclass(frozen=True)
class ClipShot:
    """One camera picture; ``similar`` holds the ids of shots from the same camera, most alike first."""

    id: int
    start: float
    end: float
    similar: tuple[int, ...]


@dataclass(frozen=True)
class _Found:
    """A shot with what is kept of its middle frame; both are ``None`` when that frame cannot be read."""

    shot: ClipShot
    sign: "np.ndarray | None"
    picture: "np.ndarray | None"


def shots_key(clip: Clip) -> str:
    return digest(clip.pieces)


def _picture_path(folder: Path, key: str, shot_id: int) -> Path:
    return folder / f"shot_{key}_{shot_id}.jpg"


def shot_picture(clip: Clip, settings: Settings, shot_id: int) -> Path | None:
    path = _picture_path(split_dir(clip, settings), shots_key(clip), shot_id)
    return path if path.is_file() else None


def stored_shots(clip: Clip, settings: Settings) -> list[ClipShot] | None:
    """Shots for the clip as it is now; ``None`` when they still have to be searched."""
    path = split_dir(clip, settings) / SHOTS_FILE
    if not path.is_file():
        return None
    stored = read_json(path)
    try:
        if stored["key"] != shots_key(clip):
            return None
        return [
            ClipShot(int(row["id"]), float(row["start"]), float(row["end"]), tuple(int(i) for i in row["similar"]))
            for row in stored["shots"]
        ]
    except (KeyError, TypeError, ValueError) as exc:
        log.warning("Daftar gambar kamera di %s tidak bisa dibaca: %r", path, exc)
        return None


def _piece_shots(video: PieceInput, clip_start: float, clip_end: float, first_id: int) -> list[_Found]:
    """Shots of one piece, which takes up ``clip_start`` to ``clip_end`` of the clip."""
    shots = find_shots(video.path, video.start, video.end)
    edges = [clip_start, *(round_ms(clip_start + shot.start - video.start) for shot in shots[1:]), clip_end]
    found = []
    for index, shot in enumerate(shots):
        frame = middle_frame(video.path, shot)
        found.append(_Found(
            ClipShot(first_id + index, edges[index], edges[index + 1], ()),
            None if frame is None else picture_sign(frame),
            None if frame is None else encode_small_picture(frame, PICTURE_WIDTH),
        ))
    return found


def _find_all(videos: list[PieceInput], pieces: list[Piece]) -> list[_Found]:
    edges = [*(round_ms(offset) for offset in piece_offsets(pieces)), output_duration(pieces)]
    found: list[_Found] = []
    for index, video in enumerate(videos):
        found += _piece_shots(video, edges[index], edges[index + 1], len(found))
    neighbours = similar_shots([item.sign for item in found])
    return [
        replace(item, shot=replace(item.shot, similar=tuple(alike)))
        for item, alike in zip(found, neighbours, strict=True)
    ]


def _store(folder: Path, key: str, found: list[_Found]) -> None:
    """Pictures first, so a stored list never points at pictures that are still to come."""
    folder.mkdir(parents=True, exist_ok=True)
    names = set()
    for item in found:
        if item.picture is not None:
            path = _picture_path(folder, key, item.shot.id)
            save_encoded_picture(path, item.picture)
            names.add(path.name)
    atomic_write_json(folder / SHOTS_FILE, {
        "key": key,
        "shots": [
            {"id": item.shot.id, "start": item.shot.start, "end": item.shot.end, "similar": list(item.shot.similar)}
            for item in found
        ],
    })
    for old in folder.glob("shot_*.jpg"):
        if old.name not in names:
            try:
                old.unlink(missing_ok=True)
            except OSError:  # still being sent to the browser; the next search removes it
                log.debug("Gambar kamera %s masih dipakai", old.name)


def find_clip_shots(engine: Engine, settings: Settings, clip_id: str) -> None:
    """Search the camera pictures of a clip and store them (background work)."""
    with session_scope(engine) as session:
        clip = session.get(Clip, clip_id)
        if clip is None:
            return
        resolver = DiskSourceResolver(session, settings, probe=_probe)
        videos = [playback_piece(resolver.piece(p["project_id"], p["start"], p["end"])) for p in clip.pieces]
        pieces = [Piece.model_validate(piece) for piece in clip.pieces]
        key, folder = shots_key(clip), split_dir(clip, settings)
    found = _find_all(videos, pieces)
    with session_scope(engine) as session:
        if session.get(Clip, clip_id) is None:
            return
    _store(folder, key, found)


def people_on(clip: Clip, settings: Settings, key: str) -> list[CoverFace]:
    """Hints for where people are on source picture ``key``; empty when the face model is unavailable."""
    path = source_picture(clip, settings, key)
    if path is None:
        raise err("NOT_FOUND", "Gambar frame tidak ditemukan. Buka lagi jendela Bagi layar.")
    with face_finder(Path(settings.data_dir) / "models") as find_faces:
        return find_people(read_picture(path), find_faces)
