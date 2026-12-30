"""Intro and outro of a clip: complete cards per preset, and previews of unsaved choices."""
import re
from dataclasses import asdict

from fastapi import APIRouter, Depends
from fastapi.responses import FileResponse
from sqlalchemy import Engine

from app.api.deps import file_or_404, get_engine_dep, get_settings_dep
from app.api.schemas import ERROR_RESPONSES
from app.api.schemas_bumper import BumperPreviewOut, BumperSuggestIn
from app.core.config import Settings
from app.core.errors import AppError
from app.domain.bumper import FRAME_RATE, BumperSpec, CardBumper, Position
from app.domain.render_spec import bumper_dir
from app.services import bumper, bumper_suggest, clips

router = APIRouter(prefix="/clips/{clip_id}/bumpers", tags=["bumpers"], responses=ERROR_RESPONSES)

_KEY = re.compile(r"[0-9a-f]{16}")
_BINARY = {"schema": {"type": "string", "format": "binary"}}


@router.post("/{position}/suggest", response_model=CardBumper, summary="Kartu intro atau outro yang siap dipakai")
def suggest(
    clip_id: str,
    position: Position,
    body: BumperSuggestIn,
    engine: Engine = Depends(get_engine_dep),
    settings: Settings = Depends(get_settings_dep),
):
    return bumper_suggest.suggest_card(engine, settings, clip_id, position, body.preset, body.current)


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
    "/samples/{preset}", response_class=FileResponse, responses={200: {"content": {"image/jpeg": _BINARY}}},
    summary="Contoh preset dengan gambar dari klip ini")
def preset_sample(
    clip_id: str,
    preset: str,
    engine: Engine = Depends(get_engine_dep),
    settings: Settings = Depends(get_settings_dep),
):
    path = bumper_suggest.preset_sample(engine, settings, clip_id, preset)
    # The address stays the same when the clip changes, so the browser has to ask again.
    return file_or_404(path, "contoh preset", media_type="image/jpeg", headers={"Cache-Control": "no-cache"})
