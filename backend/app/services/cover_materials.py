"""Frames suggested for a clip's cover, kept as files in its cover folder. The user's pick goes to ``clip.cover``."""
import logging
import os
from collections.abc import Callable, Iterable
from contextlib import AbstractContextManager, closing
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from pathlib import Path
from statistics import median
from typing import TYPE_CHECKING
from uuid import uuid4

from pydantic import ValidationError
from sqlalchemy import Engine
from sqlmodel import Session

from app.core.config import Settings
from app.core.errors import AppError
from app.core.fs import atomic_write_json, read_json
from app.core.keyed_lock import KeyedLock
from app.db.engine import session_scope
from app.db.tables import Clip
from app.domain.canvas import canvas_for
from app.domain.color_filter import resolve_filter
from app.domain.cover import (
    COVER_LIMITS,
    ClassicCoverSpec,
    CoverFace,
    CropRect,
    FrameBase,
    cover_crop,
    cover_moment,
    crop_pixel_rect,
    layout_crop_rect,
    output_moment,
)
from app.domain.render_spec import DiskSourceResolver, bumper_dir, cover_dir
from app.domain.style import effective_style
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
from app.services._common import err, fetch
from app.services.bumper_refs import OTHER_PROJECT
from app.services.clip_sound import playback_piece
from app.services.cover import (
    BasePicture,
    CoverInputs,
    CoverUnavailable,
    color_at,
    cover_inputs,
    digest,
    ensure_base,
    ensure_picture,
    frame_name,
    segment_at,
    still_there,
)
from app.services.materials import _fetch_editable_clip
from app.services.styles import clip_base_style

if TYPE_CHECKING:
    import numpy as np

log = logging.getLogger(__name__)

FRAMES_FILE = "frames.json"
CANDIDATE_WIDTH = 480
CANDIDATE_JPEG_QUALITY = 85
DETECTION_WIDTH = 1280
_LOCKS = KeyedLock()


@dataclass(frozen=True)
class Candidate:
    """A suggested frame; its place stays automatic, so it is right for every canvas. ``size`` is the source's."""

    id: str
    base: FrameBase
    size: tuple[int, int]
    pinned: bool = False


@dataclass(frozen=True)
class SourceFrame:
    """Uncropped PNG cached as ``base_{key}.png`` in the clip's cover or bumper folder."""

    key: str
    width: int
    height: int


@dataclass(frozen=True)
class FrameResult:
    """Frame at the playhead together with its uncropped source picture metadata."""

    base: FrameBase
    source: SourceFrame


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


def written_at(path: Path) -> datetime | None:
    """When a file with suggestions was last written; ``None`` before the first time."""
    try:
        return datetime.fromtimestamp(path.stat().st_mtime, UTC)
    except FileNotFoundError:
        return None


def candidate_id_for(base: FrameBase) -> str:
    """Keep uncropped IDs backwards-compatible while giving distinct crops at the same moment distinct IDs."""
    if base.crop is None:
        return digest([base.project_id, base.source_t])
    return digest([base.project_id, base.source_t, base.crop.model_dump(mode="json")])


def source_key_from_name(name: str) -> str:
    return name.removeprefix("base_").removesuffix(".png")


def _parse_candidate(item: object) -> Candidate:
    if not isinstance(item, dict):
        raise TypeError("Item kandidat tidak valid.")
    pinned = item.get("pinned", False)
    if not isinstance(pinned, bool):
        raise TypeError("Field pinned harus boolean.")
    return Candidate(
        item["id"], FrameBase.model_validate(item["base"]), (item["size"][0], item["size"][1]), pinned=pinned
    )


def stored_candidates(folder: Path) -> list[Candidate]:
    stored = read_json(folder / FRAMES_FILE)
    try:
        return [_parse_candidate(item) for item in (stored or {"items": []})["items"]]
    except (KeyError, IndexError, TypeError, ValidationError) as exc:
        log.warning("Daftar kandidat di %s tidak bisa dibaca: %s", folder, exc)
        return []


def write_candidates(folder: Path, items: list[Candidate]) -> None:
    atomic_write_json(folder / FRAMES_FILE, {
        "items": [
            {
                "id": item.id,
                "base": item.base.model_dump(mode="json"),
                "size": item.size,
                "pinned": item.pinned,
            }
            for item in items
        ]
    })


def candidates(clip: Clip, settings: Settings) -> list[Candidate]:
    """Pinned first, then newest first, skipping trimmed moments and missing thumbnails."""
    folder = cover_dir(clip, settings)
    visible = [
        candidate for candidate in stored_candidates(folder)
        if cover_moment(candidate.base, clip.pieces) is not None and candidate_picture(folder, candidate.id).is_file()
    ]
    return sorted(visible, key=lambda candidate: not candidate.pinned)


def _output_times(found: Iterable[Candidate], pieces: list[dict]) -> list[float]:
    moments = (cover_moment(candidate.base, pieces) for candidate in found)
    return [moment.output_t for moment in moments if moment is not None]


def _plan_search(session: Session, settings: Settings, clip: Clip) -> _Search:
    resolver = DiskSourceResolver(session, settings, probe=_probe)
    videos = [playback_piece(resolver.piece(p["project_id"], p["start"], p["end"])) for p in clip.pieces]
    first = videos[0]
    whole = FrameBase(kind="frame", project_id=clip.pieces[0]["project_id"], source_t=clip.pieces[0]["start"])
    crop = cover_crop(whole, first.width, first.height, canvas_for(clip.aspect))
    taken = _output_times(stored_candidates(cover_dir(clip, settings)), clip.pieces)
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


def _candidate_thumbnail(picture: "np.ndarray", crop: CropRect | None) -> "np.ndarray":
    if crop is None:
        return picture
    height, width = picture.shape[:2]
    rect = crop_pixel_rect(crop, width, height)
    return picture[rect.y : rect.y + rect.h, rect.x : rect.x + rect.w]


def encode_small_picture(picture: "np.ndarray", new_width: int) -> "np.ndarray":
    """JPEG data of ``picture`` scaled to ``new_width``."""
    import cv2

    height, width = picture.shape[:2]
    size = (new_width, max(1, round(new_width * height / width)))
    small = cv2.resize(picture, size, interpolation=cv2.INTER_AREA)
    ok, encoded = cv2.imencode(".jpg", small, [cv2.IMWRITE_JPEG_QUALITY, CANDIDATE_JPEG_QUALITY])
    if not ok:
        raise AppError("UNKNOWN", "Gambar kecil gagal dibuat. Coba lagi.", status=500)
    return encoded


def save_encoded_picture(path: Path, encoded: "np.ndarray") -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(f"tmp_{uuid4().hex}.jpg")
    try:
        encoded.tofile(temporary)
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)


def _write_candidate_picture(path: Path, picture: "np.ndarray") -> None:
    save_encoded_picture(path, encode_small_picture(picture, CANDIDATE_WIDTH))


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
            (base, cover_inputs(session, settings, clip, ClassicCoverSpec(base=base)))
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
        candidate_id_for(base),
        base.model_copy(update={"face": refine_face(found, base.face, usual_x)}),
        picture_size(path),
    )
    _write_candidate_picture(candidate_picture(inputs.folder, candidate.id), _candidate_thumbnail(picture, base.crop))
    return candidate


def _store_candidates(engine: Engine, settings: Settings, clip_id: str, new: list[Candidate], gap: float) -> None:
    """Keep pinned items at the front; put ``new`` ahead of older unpinned items within the unpinned limit."""
    with session_scope(engine) as session:
        clip = session.get(Clip, clip_id)
        if clip is None:
            return
        folder, pieces = cover_dir(clip, settings), clip.pieces
    with _LOCKS.hold(str(folder)):
        stored = stored_candidates(folder)
        pinned_items = [old for old in stored if old.pinned]
        pinned_ids = {item.id for item in pinned_items}
        fresh_new = [item for item in new if item.id not in pinned_ids]
        fresh_ids = {item.id for item in fresh_new}
        new_times = _output_times(fresh_new, pieces)
        kept_unpinned = [
            old for old in stored
            if not old.pinned
            and old.id not in fresh_ids
            and all(abs(t - taken) >= gap for t in _output_times([old], pieces) for taken in new_times)
        ]
        items = [*pinned_items, *[*fresh_new, *kept_unpinned][:COVER_LIMITS["frames"]]]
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


def frame_at(engine: Engine, settings: Settings, clip_id: str, at: float) -> FrameResult:
    """The frame shown at output second ``at``, with its face, active layout crop, and source PNG metadata."""
    with session_scope(engine) as session:
        clip = _fetch_editable_clip(session, clip_id)
        project_id, source_t = output_moment(at, clip.pieces)
        base = FrameBase(kind="frame", project_id=project_id, source_t=source_t)
        moment = cover_moment(base, clip.pieces)
        if moment is not None:
            base = base.model_copy(update={"source_t": moment.source_t})
        active_segment = segment_at(clip, moment.output_t) if moment is not None else None
        canvas = canvas_for(clip.aspect)
        inputs = cover_inputs(session, settings, clip, ClassicCoverSpec(base=base))
    picture = ensure_base(inputs)
    src_w, src_h = picture_size(picture)
    crop = layout_crop_rect(active_segment, src_w, src_h, canvas)
    with face_finder(Path(settings.data_dir) / "models") as find_faces:
        _, found = _faces_on(picture, find_faces)
    updated = base.model_copy(update={"face": refine_face(found, None, None), "crop": crop})
    return FrameResult(base=updated, source=SourceFrame(source_key_from_name(picture.name), src_w, src_h))


def _cached_source_in(folder: Path, base_name: str) -> SourceFrame | None:
    path = folder / base_name
    try:
        if still_there(path):
            return SourceFrame(source_key_from_name(base_name), *picture_size(path))
    except FileNotFoundError:  # pruned between still_there and picture_size; fall through to re-extract
        return None
    return None


def _lookup_cached_source(
    cover_folder: Path,
    bumper_folder: Path,
    base_name: str,
    *,
    bumper_first: bool,
    bumper_lock: Callable[[str], AbstractContextManager[None]],
) -> SourceFrame | None:
    def check_cover() -> SourceFrame | None:
        return _cached_source_in(cover_folder, base_name)

    def check_bumper() -> SourceFrame | None:
        with bumper_lock(str(bumper_folder)):
            return _cached_source_in(bumper_folder, base_name)

    for check in (check_bumper, check_cover) if bumper_first else (check_cover, check_bumper):
        found = check()
        if found is not None:
            return found
    return None


def _extract_in_clip_source(inputs: CoverInputs) -> SourceFrame:
    for _ in range(2):
        path = ensure_base(inputs)
        try:
            return SourceFrame(source_key_from_name(path.name), *picture_size(path))
        except FileNotFoundError:  # pruned right after ensure_base; recreate once
            continue
    raise AppError("UNKNOWN", "Gambar frame asli tidak bisa dibaca. Coba lagi.", status=500)


def source_picture(clip: Clip, settings: Settings, key: str) -> Path | None:
    """Locate ``base_{key}.png`` inside the clip's cover or bumper folder, guarding against traversal."""
    filename = f"base_{key}.png"
    for folder in (cover_dir(clip, settings), bumper_dir(clip, settings)):
        root = folder.resolve()
        candidate = (root / filename).resolve()
        if candidate.is_relative_to(root) and candidate.is_file():
            return candidate
    return None


def ensure_source(engine: Engine, settings: Settings, clip_id: str, base: FrameBase) -> SourceFrame:
    """Return the uncropped source PNG for ``base``, including trimmed bumper frames outside ``clip.pieces``."""
    # Imported lazily because ``bumper`` imports ``cover_jobs``, which imports this module.
    from app.services import bumper

    with session_scope(engine) as session:
        clip = fetch(session, Clip, clip_id, "Klip")
        style = effective_style(clip_base_style(session, clip), clip.style_override)
        cover_folder, bumper_folder = cover_dir(clip, settings), bumper_dir(clip, settings)
        moment = cover_moment(base, clip.pieces)
        if moment is not None:
            base_name = frame_name(base.project_id, moment.source_t, color_at(clip, style, moment.output_t))
            cached = _lookup_cached_source(
                cover_folder, bumper_folder, base_name, bumper_first=False, bumper_lock=bumper.hold_lock
            )
            if cached is not None:
                return cached
            inputs = cover_inputs(session, settings, clip, ClassicCoverSpec(base=base))
            bumper_picture = None
        else:
            if clip.project_id is None or base.project_id != clip.project_id:
                raise err("VALIDATION", OTHER_PROJECT)
            base_name = frame_name(base.project_id, base.source_t, resolve_filter(None, style["color_filter"]))
            cached = _lookup_cached_source(
                cover_folder, bumper_folder, base_name, bumper_first=True, bumper_lock=bumper.hold_lock
            )
            if cached is not None:
                return cached
            source = bumper.frame_for(session, settings, clip, style, base)
            spared = bumper.saved_names(clip, style)
            bumper_picture = BasePicture(bumper_folder, base_name, source, spared, bumper.FAILED)
            inputs = None
    if bumper_picture is None:
        return _extract_in_clip_source(inputs)
    with bumper.hold_lock(str(bumper_picture.folder)):
        path = ensure_picture(bumper_picture)
        size = picture_size(path)
    return SourceFrame(source_key_from_name(path.name), *size)


def save_frame(engine: Engine, settings: Settings, clip_id: str, base: FrameBase) -> Candidate:
    """Save ``base`` (with optional crop) to ``frames.json`` without evicting existing unpinned items."""
    with session_scope(engine) as session:
        clip = _fetch_editable_clip(session, clip_id)
        moment = cover_moment(base, clip.pieces)
        if moment is None:
            raise CoverUnavailable("Momen sampul sudah terpangkas dari klip. Pilih frame lagi.")
        normalized = base.model_copy(update={"source_t": moment.source_t})
        inputs = cover_inputs(session, settings, clip, ClassicCoverSpec(base=normalized))
    base_path = ensure_base(inputs)
    src_size = picture_size(base_path)
    candidate_id = candidate_id_for(normalized)
    thumb_path = candidate_picture(inputs.folder, candidate_id)
    encoded = (
        None
        if thumb_path.is_file()
        else encode_small_picture(_candidate_thumbnail(read_picture(base_path), normalized.crop), CANDIDATE_WIDTH)
    )
    with _LOCKS.hold(str(inputs.folder)):
        # Check and write inside the folder lock so concurrent ``_store_candidates`` cannot unlink it before save.
        if not thumb_path.is_file():
            data = (
                encoded
                if encoded is not None
                else encode_small_picture(_candidate_thumbnail(read_picture(base_path), normalized.crop), CANDIDATE_WIDTH)
            )
            save_encoded_picture(thumb_path, data)
        stored = stored_candidates(inputs.folder)
        existing = next((item for item in stored if item.id == candidate_id), None)
        pinned = existing.pinned if existing is not None else False
        candidate = Candidate(candidate_id, normalized, src_size, pinned=pinned)
        others = [item for item in stored if item.id != candidate_id]
        pinned_items = [item for item in others if item.pinned]
        unpinned_items = [item for item in others if not item.pinned]
        items = [candidate, *pinned_items, *unpinned_items] if pinned else [*pinned_items, candidate, *unpinned_items]
        inputs.folder.mkdir(parents=True, exist_ok=True)
        write_candidates(inputs.folder, items)
    return candidate


def pin_frame(engine: Engine, settings: Settings, clip_id: str, candidate_id: str, pinned: bool) -> Candidate:
    """Toggle ``pinned`` on an existing candidate in ``frames.json`` and keep pinned items first."""
    with session_scope(engine) as session:
        folder = cover_dir(_fetch_editable_clip(session, clip_id), settings)
    with _LOCKS.hold(str(folder)):
        stored = stored_candidates(folder)
        target = next((item for item in stored if item.id == candidate_id), None)
        if target is None:
            raise AppError("NOT_FOUND", "Kandidat frame sampul tidak ditemukan.", status=404)
        updated = replace(target, pinned=pinned)
        replaced = [updated if item.id == candidate_id else item for item in stored]
        items = [item for item in replaced if item.pinned] + [item for item in replaced if not item.pinned]
        write_candidates(folder, items)
    return updated
