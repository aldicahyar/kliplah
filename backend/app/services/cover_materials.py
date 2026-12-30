"""Frames suggested for a clip's cover, kept as files in its cover folder. The user's pick goes to ``clip.cover``."""
import logging
from collections.abc import Iterable
from contextlib import closing
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from statistics import median
from typing import TYPE_CHECKING

from pydantic import ValidationError
from sqlalchemy import Engine
from sqlmodel import Session

from app.core.config import Settings
from app.core.fs import atomic_write_json, read_json
from app.db.engine import session_scope
from app.db.tables import Clip
from app.domain.canvas import canvas_for
from app.domain.cover import COVER_LIMITS, CoverFace, CoverSpec, FrameBase, cover_crop, cover_moment, output_moment
from app.domain.render_spec import DiskSourceResolver, cover_dir
from app.pipeline.cover_frames import (
    FaceFinder,
    FrameSample,
    face_finder,
    main_face,
    moment_gap,
    pick_frames,
    read_frames,
    refine_face,
    sample_interval,
    sample_offsets,
    score_samples,
    sharpness,
)
from app.pipeline.cover_image import picture_size, read_picture
from app.pipeline.render import _probe
from app.pipeline.render_v2 import PieceInput
from app.services.clip_sound import playback_piece
from app.services.cover import CoverInputs, CoverUnavailable, cover_inputs, digest, ensure_base
from app.services.materials import _fetch_editable_clip

if TYPE_CHECKING:
    import numpy as np

log = logging.getLogger(__name__)

FRAMES_FILE = "frames.json"
CANDIDATE_WIDTH = 480
CANDIDATE_JPEG_QUALITY = 85
DETECTION_WIDTH = 1280


@dataclass(frozen=True)
class Candidate:
    """A suggested frame; its place stays automatic, so it is right for every canvas. ``size`` is the source's."""

    id: str
    base: FrameBase
    size: tuple[int, int]


@dataclass(frozen=True)
class _Search:
    """What a search needs from the database; ``pieces`` are the clip's own, ``videos`` the files to read."""

    pieces: list[dict]
    videos: list[PieceInput]
    crop_share: float
    taken: list[float]

    @property
    def duration(self) -> float:
        return sum(video.end - video.start for video in self.videos)


def candidate_picture(folder: Path, candidate_id: str) -> Path:
    return folder / f"cand_{candidate_id}.jpg"


def written_at(clip: Clip, settings: Settings, file_name: str) -> datetime | None:
    """When a file with suggestions was last written; ``None`` before the first time."""
    try:
        return datetime.fromtimestamp((cover_dir(clip, settings) / file_name).stat().st_mtime, UTC)
    except FileNotFoundError:
        return None


def _stored_candidates(folder: Path) -> list[Candidate]:
    stored = read_json(folder / FRAMES_FILE)
    try:
        return [
            Candidate(item["id"], FrameBase.model_validate(item["base"]), (item["size"][0], item["size"][1]))
            for item in (stored or {"items": []})["items"]
        ]
    except (KeyError, IndexError, TypeError, ValidationError) as exc:
        log.warning("Daftar kandidat di %s tidak bisa dibaca: %s", folder, exc)
        return []


def write_candidates(folder: Path, items: list[Candidate]) -> None:
    atomic_write_json(folder / FRAMES_FILE, {
        "items": [{"id": item.id, "base": item.base.model_dump(mode="json"), "size": item.size} for item in items]})


def candidates(clip: Clip, settings: Settings) -> list[Candidate]:
    """Newest first, without moments that are trimmed away; those return when the piece is made longer again."""
    folder = cover_dir(clip, settings)
    return [
        candidate for candidate in _stored_candidates(folder)
        if cover_moment(candidate.base, clip.pieces) is not None and candidate_picture(folder, candidate.id).is_file()
    ]


def _output_times(found: Iterable[Candidate], pieces: list[dict]) -> list[float]:
    moments = (cover_moment(candidate.base, pieces) for candidate in found)
    return [moment.output_t for moment in moments if moment is not None]


def _plan_search(session: Session, settings: Settings, clip: Clip) -> _Search:
    resolver = DiskSourceResolver(session, settings, probe=_probe)
    videos = [playback_piece(resolver.piece(p["project_id"], p["start"], p["end"])) for p in clip.pieces]
    first = videos[0]
    whole = FrameBase(kind="frame", project_id=clip.pieces[0]["project_id"], source_t=clip.pieces[0]["start"])
    crop = cover_crop(whole, first.width, first.height, canvas_for(clip.aspect))
    taken = _output_times(_stored_candidates(cover_dir(clip, settings)), clip.pieces)
    return _Search(clip.pieces, videos, crop.w / first.width, taken)


def _sample(search: _Search, find_faces: FaceFinder) -> list[FrameSample]:
    lengths = [video.end - video.start for video in search.videos]
    interval, clip_t = sample_interval(sum(lengths)), 0.0
    samples: list[FrameSample] = []
    for piece, video, length, offsets in zip(
        search.pieces, search.videos, lengths, sample_offsets(lengths), strict=True
    ):
        if offsets:
            size = (video.width, video.height)
            # Closed also after an error: until then ffmpeg keeps the video, and Windows cannot delete it.
            with closing(read_frames(video.path, video.start + offsets[0], interval, len(offsets), size)) as pictures:
                samples += [
                    FrameSample(piece["project_id"], piece["start"] + offset, clip_t + offset, sharpness(picture),
                                find_faces(picture))
                    for offset, picture in zip(offsets, pictures, strict=False)  # sound may outlast the picture
                ]
        clip_t += length
    return samples


def _faces_on(path: Path, find_faces: FaceFinder) -> tuple["np.ndarray", list[CoverFace]]:
    import cv2

    picture = read_picture(path)
    height, width = picture.shape[:2]
    if width > DETECTION_WIDTH:
        size = (DETECTION_WIDTH, round(DETECTION_WIDTH * height / width))
        picture = cv2.resize(picture, size, interpolation=cv2.INTER_AREA)
    return picture, [face.box for face in find_faces(picture)]


def _write_candidate_picture(path: Path, picture: "np.ndarray") -> None:
    import cv2

    height, width = picture.shape[:2]
    size = (CANDIDATE_WIDTH, round(CANDIDATE_WIDTH * height / width))
    small = cv2.resize(picture, size, interpolation=cv2.INTER_AREA)
    cv2.imencode(".jpg", small, [cv2.IMWRITE_JPEG_QUALITY, CANDIDATE_JPEG_QUALITY])[1].tofile(path)


def _frame_base(sample: FrameSample) -> FrameBase:
    main = main_face(sample)
    return FrameBase(
        kind="frame", project_id=sample.project_id, source_t=round(sample.source_t, 3), face=main and main.box)


def _inputs_for(
    engine: Engine, settings: Settings, clip_id: str, bases: list[FrameBase]
) -> list[tuple[FrameBase, CoverInputs]]:
    """Ready to take pictures of ``bases``, except of moments trimmed away in the meantime."""
    with session_scope(engine) as session:
        clip = session.get(Clip, clip_id)
        if clip is None:
            return []
        return [
            (base, cover_inputs(session, settings, clip, CoverSpec(base=base)))
            for base in bases if cover_moment(base, clip.pieces) is not None
        ]


def _make_candidate(
    base: FrameBase, inputs: CoverInputs, find_faces: FaceFinder, usual_x: float | None
) -> Candidate | None:
    try:
        path = ensure_base(inputs)
    except CoverUnavailable as exc:
        log.warning("Kandidat sampul di detik %s dilewati: %s", base.source_t, exc.message)
        return None
    picture, found = _faces_on(path, find_faces)
    candidate = Candidate(
        digest([base.project_id, base.source_t]),
        base.model_copy(update={"face": refine_face(found, base.face, usual_x)}),
        picture_size(path),
    )
    _write_candidate_picture(candidate_picture(inputs.folder, candidate.id), picture)
    return candidate


def _store_candidates(engine: Engine, settings: Settings, clip_id: str, new: list[Candidate], gap: float) -> None:
    """Put ``new`` in front; older ones of nearly the same moment, and those over the limit, go away."""
    with session_scope(engine) as session:
        clip = session.get(Clip, clip_id)
        if clip is None:
            return
        folder, pieces = cover_dir(clip, settings), clip.pieces
    new_times = _output_times(new, pieces)
    kept = [
        old for old in _stored_candidates(folder)
        if all(abs(t - taken) >= gap for t in _output_times([old], pieces) for taken in new_times)
    ]
    items = [*new, *kept][:COVER_LIMITS["frames"]]
    folder.mkdir(parents=True, exist_ok=True)
    write_candidates(folder, items)
    names = {candidate_picture(folder, item.id).name for item in items}
    for picture in folder.glob("cand_*.jpg"):
        if picture.name not in names:
            try:
                picture.unlink(missing_ok=True)
            except OSError:  # still being sent to the browser; the next search removes it
                log.debug("Gambar kandidat %s masih dipakai", picture.name)


def find_frames(engine: Engine, settings: Settings, clip_id: str) -> None:
    """Look through the clip and store the best moments as candidates (background work)."""
    with session_scope(engine) as session:
        clip = session.get(Clip, clip_id)
        if clip is None:
            return
        search = _plan_search(session, settings, clip)
    with face_finder(Path(settings.data_dir) / "models") as find_faces:
        samples = _sample(search, find_faces)
        scores = score_samples(samples, search.crop_share)
        picked = [samples[i] for i in pick_frames(samples, scores, search.duration, search.taken)]
        centres = [(face.box.x0 + face.box.x1) / 2 for face in map(main_face, samples) if face is not None]
        usual_x = median(centres) if centres else None
        made = [
            _make_candidate(base, inputs, find_faces, usual_x)
            for base, inputs in _inputs_for(engine, settings, clip_id, [_frame_base(sample) for sample in picked])
        ]
    new = [candidate for candidate in made if candidate is not None]
    _store_candidates(engine, settings, clip_id, new, moment_gap(search.duration))


def frame_at(engine: Engine, settings: Settings, clip_id: str, at: float) -> FrameBase:
    """The frame shown at output second ``at``, with its main face."""
    with session_scope(engine) as session:
        clip = _fetch_editable_clip(session, clip_id)
        project_id, source_t = output_moment(at, clip.pieces)
        base = FrameBase(kind="frame", project_id=project_id, source_t=source_t)
        moment = cover_moment(base, clip.pieces)
        if moment is not None:
            base = base.model_copy(update={"source_t": moment.source_t})
        inputs = cover_inputs(session, settings, clip, CoverSpec(base=base))
    picture = ensure_base(inputs)
    with face_finder(Path(settings.data_dir) / "models") as find_faces:
        _, found = _faces_on(picture, find_faces)
    return base.model_copy(update={"face": refine_face(found, None, None)})
