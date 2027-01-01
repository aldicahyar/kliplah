"""Split screen picker: camera pictures of a clip, and the people on one source picture. Nothing here changes a clip."""
from fastapi import APIRouter, Depends
from fastapi.responses import FileResponse
from sqlalchemy import Engine

from app.api.deps import file_or_404, get_cover_jobs_dep, get_engine_dep, get_settings_dep
from app.api.routes_cover import JPEG, JPEG_RESPONSE, check_picture_name
from app.api.schemas import ERROR_RESPONSES
from app.api.schemas_split import SplitPeopleIn, SplitPeopleOut, SplitShotsOut
from app.core.config import Settings
from app.db.tables import Clip
from app.services import clips, cover_jobs, split_shots
from app.services.cover_jobs import CoverJobs

router = APIRouter(prefix="/clips/{clip_id}/split", tags=["split"], responses=ERROR_RESPONSES)


def _shot_out(clip: Clip, settings: Settings, shot: split_shots.ClipShot) -> dict:
    has_picture = split_shots.shot_picture(clip, settings, shot.id) is not None
    url = f"/api/clips/{clip.id}/split/shots/{shot.id}/picture?v={split_shots.shots_key(clip)}"
    return {
        "id": shot.id, "start": shot.start, "end": shot.end, "similar": list(shot.similar),
        "picture_url": url if has_picture else None,
    }


def _shots_out(engine: Engine, settings: Settings, jobs: CoverJobs, clip_id: str) -> dict:
    clip = clips.get_clip(engine, clip_id)
    # The state is read before the file: "idle" ends the asking, so it must not come with what there was before.
    status = jobs.status("camera_shots", clip_id)
    shots = split_shots.stored_shots(clip, settings)
    return {
        "state": status.state, "message": status.message,
        "shots": None if shots is None else [_shot_out(clip, settings, shot) for shot in shots],
    }


@router.get("/shots", response_model=SplitShotsOut, summary="Gambar kamera klip dan keadaan pencariannya")
def get_shots(
    clip_id: str,
    engine: Engine = Depends(get_engine_dep),
    settings: Settings = Depends(get_settings_dep),
    jobs: CoverJobs = Depends(get_cover_jobs_dep),
):
    return _shots_out(engine, settings, jobs, clip_id)


@router.post("/shots", status_code=202, response_model=SplitShotsOut, summary="Cari pergantian kamera di klip")
def start_shots(
    clip_id: str,
    engine: Engine = Depends(get_engine_dep),
    settings: Settings = Depends(get_settings_dep),
    jobs: CoverJobs = Depends(get_cover_jobs_dep),
):
    if split_shots.stored_shots(clips.get_clip(engine, clip_id), settings) is None:
        cover_jobs.start_job(jobs, engine, settings, clip_id, "camera_shots")
    return _shots_out(engine, settings, jobs, clip_id)


@router.get(
    "/shots/{shot_id}/picture", response_class=FileResponse, responses=JPEG_RESPONSE, summary="Gambar kecil satu kamera")
def shot_picture(
    clip_id: str,
    shot_id: int,
    engine: Engine = Depends(get_engine_dep),
    settings: Settings = Depends(get_settings_dep),
):
    path = split_shots.shot_picture(clips.get_clip(engine, clip_id), settings, shot_id)
    return file_or_404(path, "gambar kamera", media_type=JPEG)


@router.post("/people", response_model=SplitPeopleOut, summary="Saran letak orang di satu gambar sumber")
def find_people(
    clip_id: str,
    body: SplitPeopleIn,
    engine: Engine = Depends(get_engine_dep),
    settings: Settings = Depends(get_settings_dep),
):
    check_picture_name(body.key)
    return {"faces": split_shots.people_on(clips.get_clip(engine, clip_id), settings, body.key)}
