"""Intro and outro of a clip: complete cards per preset, and previews of unsaved choices."""
import re
from dataclasses import asdict

from fastapi import APIRouter, Depends
from fastapi.responses import FileResponse
from sqlalchemy import Engine

from app.api.deps import file_or_404, get_cover_jobs_dep, get_engine_dep, get_settings_dep
from app.api.routes_cover import job_part
from app.api.schemas import ERROR_RESPONSES
from app.api.schemas_bumper import (
    BumperFromSavedIn,
    BumperPreviewOut,
    BumperRandomIn,
    BumperSuggestIn,
    BumperVideoPromptsOut,
)
from app.core.config import Settings
from app.core.errors import AppError
from app.domain.bumper import FRAME_RATE, BumperSpec, CardBumper, Position, VideoBumper
from app.domain.render_spec import bumper_dir
from app.services import bumper, bumper_presets, bumper_prompts, bumper_random, bumper_suggest, clips, cover_jobs
from app.services.cover_jobs import CoverJobs

router = APIRouter(prefix="/clips/{clip_id}/bumpers", tags=["bumpers"], responses=ERROR_RESPONSES)

_KEY = re.compile(r"[0-9a-f]{16}")
_BINARY = {"schema": {"type": "string", "format": "binary"}}
_JPEG = "image/jpeg"
_JPEG_RESPONSE = {200: {"content": {_JPEG: _BINARY}}}
# The address stays the same when the clip changes, so the browser has to ask again.
_ALWAYS_ASK = {"Cache-Control": "no-cache"}


@router.post("/{position}/suggest", response_model=CardBumper, summary="Kartu intro atau outro yang siap dipakai")
def suggest(
    clip_id: str,
    position: Position,
    body: BumperSuggestIn,
    engine: Engine = Depends(get_engine_dep),
    settings: Settings = Depends(get_settings_dep),
):
    return bumper_suggest.suggest_card(
        engine, settings, clip_id, position, body.preset, body.current, in_clip_only=body.in_clip_only
    )


@router.post(
    "/{position}/preview", response_model=BumperPreviewOut, summary="Pratinjau intro atau outro tanpa menyimpannya")
def make_preview(
    clip_id: str,
    position: Position,
    body: BumperSpec,
    engine: Engine = Depends(get_engine_dep),
    settings: Settings = Depends(get_settings_dep),
):
    made = bumper.preview_bumper(engine, settings, clip_id, position, body)
    return {
        "url": f"/api/clips/{clip_id}/bumpers/preview/{made.key}", "duration": made.frames / FRAME_RATE,
        "text_covers_face": made.covers_face, "pictures": [asdict(place) for place in made.pictures],
    }


@router.get(
    "/preview/{key}", response_class=FileResponse, responses={200: {"content": {"video/mp4": _BINARY}}},
    summary="Video pratinjau intro atau outro")
def preview_video(
    clip_id: str,
    key: str,
    engine: Engine = Depends(get_engine_dep),
    settings: Settings = Depends(get_settings_dep),
):
    if not _KEY.fullmatch(key):
        raise AppError("NOT_FOUND", "Pratinjau bumper tidak ditemukan.", status=404)
    folder = bumper_dir(clips.get_clip(engine, clip_id), settings)
    return file_or_404(folder / f"preview_{key}.mp4", "pratinjau bumper", media_type="video/mp4")


@router.get(
    "/samples/{preset}", response_class=FileResponse, responses=_JPEG_RESPONSE,
    summary="Contoh preset dengan gambar dari klip ini")
def preset_sample(
    clip_id: str,
    preset: str,
    engine: Engine = Depends(get_engine_dep),
    settings: Settings = Depends(get_settings_dep),
):
    path = bumper_suggest.preset_sample(engine, settings, clip_id, preset)
    return file_or_404(path, "contoh preset", media_type=_JPEG, headers=_ALWAYS_ASK)


@router.post(
    "/{position}/from-saved", response_model=CardBumper | VideoBumper,
    summary="Bumper dari koleksi, dengan gambar dan kata klip ini")
def use_saved(
    clip_id: str,
    position: Position,
    body: BumperFromSavedIn,
    engine: Engine = Depends(get_engine_dep),
    settings: Settings = Depends(get_settings_dep),
):
    return bumper_presets.use_saved(engine, settings, clip_id, position, body.preset_id)


@router.get(
    "/saved/{preset_id}/sample", response_class=FileResponse, responses=_JPEG_RESPONSE,
    summary="Contoh kartu koleksi dengan gambar dari klip ini")
def saved_sample(
    clip_id: str,
    preset_id: str,
    engine: Engine = Depends(get_engine_dep),
    settings: Settings = Depends(get_settings_dep),
):
    path = bumper_presets.saved_sample(engine, settings, clip_id, preset_id)
    return file_or_404(path, "contoh bumper", media_type=_JPEG, headers=_ALWAYS_ASK)


@router.post("/{position}/random", response_model=CardBumper, summary="Kartu dengan preset acak")
def random_card(
    clip_id: str,
    position: Position,
    body: BumperRandomIn,
    engine: Engine = Depends(get_engine_dep),
    settings: Settings = Depends(get_settings_dep),
):
    return bumper_random.random_card(
        engine, settings, clip_id, position, body.current, in_clip_only=body.in_clip_only
    )


def _prompts_out(engine: Engine, settings: Settings, jobs: CoverJobs, clip_id: str) -> dict:
    clip = clips.get_clip(engine, clip_id)

    def prompt(position: Position) -> dict:
        # The state is read before the text: "idle" ends the asking, so it must not come with what there was before.
        part = job_part(jobs, f"{position}_video_prompt", clip_id, bumper_prompts.prompt_path(clip, settings, position))
        return {**part, "text": bumper_prompts.stored_video_prompt(clip, settings, position)}

    return {"intro": prompt("intro"), "outro": prompt("outro")}


@router.get(
    "/video-prompts", response_model=BumperVideoPromptsOut, summary="Prompt video intro dan outro beserta keadaannya")
def get_video_prompts(
    clip_id: str,
    engine: Engine = Depends(get_engine_dep),
    settings: Settings = Depends(get_settings_dep),
    jobs: CoverJobs = Depends(get_cover_jobs_dep),
):
    return _prompts_out(engine, settings, jobs, clip_id)


@router.post(
    "/{position}/video-prompt", status_code=202, response_model=BumperVideoPromptsOut,
    summary="Buat prompt video untuk layanan luar")
def start_video_prompt(
    clip_id: str,
    position: Position,
    engine: Engine = Depends(get_engine_dep),
    settings: Settings = Depends(get_settings_dep),
    jobs: CoverJobs = Depends(get_cover_jobs_dep),
):
    cover_jobs.start_job(jobs, engine, settings, clip_id, f"{position}_video_prompt")
    return _prompts_out(engine, settings, jobs, clip_id)
