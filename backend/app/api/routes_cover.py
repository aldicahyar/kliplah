"""Cover of a clip: suggestions made in the background, a preview of unsaved choices, and the finished picture."""
import re
from pathlib import Path

from fastapi import APIRouter, Depends
from fastapi.responses import FileResponse
from sqlalchemy import Engine

from app.api.deps import file_or_404, get_cover_jobs_dep, get_engine_dep, get_settings_dep
from app.api.schemas import ERROR_RESPONSES
from app.api.schemas_cover import (
    CoverCandidateOut,
    CoverFrameOut,
    CoverFramePinIn,
    CoverFrameSaveIn,
    CoverMaterialsOut,
    CoverMomentIn,
    CoverPreviewOut,
    CoverSourceOut,
)
from app.core.config import Settings
from app.core.errors import AppError
from app.db.tables import Clip
from app.domain.canvas import canvas_for
from app.domain.cover import CoverSpec, FrameBase, cover_position
from app.domain.render_spec import cover_dir
from app.services import clips, cover, cover_jobs, cover_materials, cover_texts
from app.services.cover_jobs import CoverJobs, JobKind

router = APIRouter(prefix="/clips/{clip_id}/cover", tags=["cover"], responses=ERROR_RESPONSES)

_PICTURE_NAME = re.compile(r"[0-9a-f]{16}")
JPEG = "image/jpeg"
_PNG = "image/png"
JPEG_RESPONSE = {200: {"content": {JPEG: {"schema": {"type": "string", "format": "binary"}}}}}
_PNG_RESPONSE = {200: {"content": {_PNG: {"schema": {"type": "string", "format": "binary"}}}}}
_ALWAYS_ASK = {"Cache-Control": "no-cache"}  # the picture may change while its address stays the same


def job_part(jobs: CoverJobs, kind: JobKind, clip_id: str, path: Path) -> dict:
    """What a ``CoverPartOut`` says about work that writes ``path``."""
    status = jobs.status(kind, clip_id)
    return {"state": status.state, "message": status.message, "updated_at": cover_materials.written_at(path)}


def check_picture_name(name: str) -> None:
    if not _PICTURE_NAME.fullmatch(name):
        raise AppError("NOT_FOUND", "Gambar sampul tidak ditemukan.", status=404)


def _candidate_out(clip: Clip, candidate: cover_materials.Candidate) -> dict:
    x, y = cover_position(candidate.base, *candidate.size, canvas_for(clip.aspect))
    return {
        "id": candidate.id, "base": candidate.base, "object_x": x, "object_y": y,
        "url": f"/api/clips/{clip.id}/cover/candidates/{candidate.id}",
        "pinned": candidate.pinned,
    }


def _source_out(clip_id: str, source: cover_materials.SourceFrame) -> dict:
    return {
        "source_url": f"/api/clips/{clip_id}/cover/source/{source.key}",
        "source_w": source.width,
        "source_h": source.height,
    }


def _materials_out(engine: Engine, settings: Settings, jobs: CoverJobs, clip_id: str) -> dict:
    clip = clips.get_clip(engine, clip_id)

    def part(kind: JobKind, file_name: str) -> dict:
        return job_part(jobs, kind, clip_id, cover_dir(clip, settings) / file_name)

    # Every state is read before its files: "idle" ends the asking, so it must not come with what there was before.
    text_part = part("texts", cover_texts.TEXTS_FILE)
    texts = cover_texts.stored_texts(clip, settings)
    return {
        "frames": {
            **part("frames", cover_materials.FRAMES_FILE),
            "items": [_candidate_out(clip, candidate) for candidate in cover_materials.candidates(clip, settings)],
        },
        "texts": {**text_part, "main": texts.main, "small": texts.small, "note": texts.note},
        "image_prompt": {
            **part("image_prompt", cover_texts.SCENE_FILE), "text": cover_texts.stored_image_prompt(clip, settings),
        },
    }


@router.get("", response_model=CoverMaterialsOut, summary="Bahan sampul klip dan keadaan pembuatannya")
def get_materials(
    clip_id: str,
    engine: Engine = Depends(get_engine_dep),
    settings: Settings = Depends(get_settings_dep),
    jobs: CoverJobs = Depends(get_cover_jobs_dep),
):
    return _materials_out(engine, settings, jobs, clip_id)


def _start(engine: Engine, settings: Settings, jobs: CoverJobs, clip_id: str, kind: JobKind) -> dict:
    cover_jobs.start_job(jobs, engine, settings, clip_id, kind)
    return _materials_out(engine, settings, jobs, clip_id)


@router.post("/frames", status_code=202, response_model=CoverMaterialsOut, summary="Cari frame untuk sampul")
def start_frames(
    clip_id: str,
    engine: Engine = Depends(get_engine_dep),
    settings: Settings = Depends(get_settings_dep),
    jobs: CoverJobs = Depends(get_cover_jobs_dep),
):
    return _start(engine, settings, jobs, clip_id, "frames")


@router.post("/texts", status_code=202, response_model=CoverMaterialsOut, summary="Buat pilihan teks sampul")
def start_texts(
    clip_id: str,
    engine: Engine = Depends(get_engine_dep),
    settings: Settings = Depends(get_settings_dep),
    jobs: CoverJobs = Depends(get_cover_jobs_dep),
):
    return _start(engine, settings, jobs, clip_id, "texts")


@router.post(
    "/image-prompt", status_code=202, response_model=CoverMaterialsOut, summary="Buat prompt gambar latar sampul")
def start_image_prompt(
    clip_id: str,
    engine: Engine = Depends(get_engine_dep),
    settings: Settings = Depends(get_settings_dep),
    jobs: CoverJobs = Depends(get_cover_jobs_dep),
):
    return _start(engine, settings, jobs, clip_id, "image_prompt")


@router.post("/frame", response_model=CoverFrameOut, summary="Frame di posisi pemutar beserta wajah dan gambar asli")
def frame_at_playhead(
    clip_id: str,
    body: CoverMomentIn,
    engine: Engine = Depends(get_engine_dep),
    settings: Settings = Depends(get_settings_dep),
):
    result = cover_materials.frame_at(engine, settings, clip_id, body.at)
    return {"base": result.base, **_source_out(clip_id, result.source)}


@router.post("/source", response_model=CoverSourceOut, summary="Gambar frame asli tanpa potong untuk crop sampul")
def ensure_source_frame(
    clip_id: str,
    body: FrameBase,
    engine: Engine = Depends(get_engine_dep),
    settings: Settings = Depends(get_settings_dep),
):
    source = cover_materials.ensure_source(engine, settings, clip_id, body)
    return _source_out(clip_id, source)


@router.get("/source/{key}", response_class=FileResponse, responses=_PNG_RESPONSE, summary="Gambar frame asli sampul")
def source_frame_picture(
    clip_id: str,
    key: str,
    engine: Engine = Depends(get_engine_dep),
    settings: Settings = Depends(get_settings_dep),
):
    check_picture_name(key)
    clip = clips.get_clip(engine, clip_id)
    path = cover_materials.source_picture(clip, settings, key)
    return file_or_404(path, "frame asli sampul", media_type=_PNG)


@router.post("/frames/save", response_model=CoverCandidateOut, summary="Simpan frame sampul ke galeri kandidat")
def save_frame_candidate(
    clip_id: str,
    body: CoverFrameSaveIn,
    engine: Engine = Depends(get_engine_dep),
    settings: Settings = Depends(get_settings_dep),
):
    candidate = cover_materials.save_frame(engine, settings, clip_id, body.base)
    return _candidate_out(clips.get_clip(engine, clip_id), candidate)


@router.post(
    "/frames/pin", response_model=CoverCandidateOut, summary="Sematkan atau lepas sematan kandidat frame sampul")
def pin_frame_candidate(
    clip_id: str,
    body: CoverFramePinIn,
    engine: Engine = Depends(get_engine_dep),
    settings: Settings = Depends(get_settings_dep),
):
    candidate = cover_materials.pin_frame(engine, settings, clip_id, body.candidate_id, body.pinned)
    return _candidate_out(clips.get_clip(engine, clip_id), candidate)


@router.post("/preview", response_model=CoverPreviewOut, summary="Pratinjau sampul tanpa menyimpannya")
def make_preview(
    clip_id: str,
    body: CoverSpec,
    engine: Engine = Depends(get_engine_dep),
    settings: Settings = Depends(get_settings_dep),
):
    image = cover.preview_cover(engine, settings, clip_id, body)
    return {
        "url": f"/api/clips/{clip_id}/cover/preview/{image.key}",
        "text_covers_face": image.covers_face,
        "x": image.x,
        "focus_y": image.focus_y,
        "can_move_x": image.can_move_x,
        "can_move_y": image.can_move_y,
        "pictures": [
            {"x": place.x, "focus_y": place.focus_y, "can_move_x": place.can_move_x, "can_move_y": place.can_move_y}
            for place in image.pictures
        ],
    }


@router.get("/preview/{key}", response_class=FileResponse, responses=JPEG_RESPONSE, summary="Gambar pratinjau sampul")
def preview_picture(
    clip_id: str,
    key: str,
    engine: Engine = Depends(get_engine_dep),
    settings: Settings = Depends(get_settings_dep),
):
    check_picture_name(key)
    folder = cover_dir(clips.get_clip(engine, clip_id), settings)
    return file_or_404(folder / f"preview_{key}.jpg", "pratinjau sampul", media_type=JPEG)


@router.get(
    "/candidates/{candidate_id}", response_class=FileResponse, responses=JPEG_RESPONSE,
    summary="Gambar kandidat frame sampul")
def candidate_picture(
    clip_id: str,
    candidate_id: str,
    engine: Engine = Depends(get_engine_dep),
    settings: Settings = Depends(get_settings_dep),
):
    check_picture_name(candidate_id)
    folder = cover_dir(clips.get_clip(engine, clip_id), settings)
    path = cover_materials.candidate_picture(folder, candidate_id)
    return file_or_404(path, "kandidat sampul", media_type=JPEG, headers=_ALWAYS_ASK)


@router.get("/image", response_class=FileResponse, responses=JPEG_RESPONSE, summary="Unduh sampul ukuran penuh")
def download_cover(
    clip_id: str,
    engine: Engine = Depends(get_engine_dep),
    settings: Settings = Depends(get_settings_dep),
):
    image = cover.saved_cover(engine, settings, clip_id)
    clip = clips.get_clip(engine, clip_id)
    return file_or_404(
        image.path, "sampul", media_type=JPEG, filename=f"{clip.rank}_{clip.id}_sampul.jpg", headers=_ALWAYS_ASK)
