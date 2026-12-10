"""Clip routes: get/patch (with `effective_style`), status actions, bulk, files and save-as-template."""
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel
from sqlalchemy import Engine

from app.api.deps import dump, file_or_404, get_engine_dep, get_settings_dep
from app.api.schemas import (
    ERROR_RESPONSES,
    BulkActionOut,
    BulkClipsIn,
    ClipCrossListOut,
    ClipOut,
    ClipWithStyleOut,
    PlatformUploadPatchIn,
    RejectBelowIn,
    RejectBelowOut,
    StyleTemplateOut,
)
from app.core.config import Settings
from app.db.engine import session_scope
from app.db.tables import Clip
from app.domain.style import effective_style
from app.services import clips, styles
from app.services._common import domain_errors

router = APIRouter(prefix="/clips", tags=["clips"], responses=ERROR_RESPONSES)


class TemplateName(BaseModel):
    name: str


def _with_style(engine: Engine, clip: Clip) -> dict:
    with session_scope(engine) as s:
        base = styles.clip_base_style(s, clip)
        active_job = clips.active_render_job_for(s, clip.id)
    with domain_errors("style"):
        eff = effective_style(base, clip.style_override)
    dumped = dump(clip)
    dumped["platform_uploads"] = clips.normalize_platform_uploads(dumped.get("platform_uploads"))
    return {**dumped, "effective_style": eff, "active_render_job": active_job}


def _dump_clip(clip: Clip) -> dict:
    dumped = dump(clip)
    dumped["platform_uploads"] = clips.normalize_platform_uploads(dumped.get("platform_uploads"))
    return dumped


@router.get("", response_model=ClipCrossListOut)
def list_clips(
    status: str | None = None,
    project_id: str | None = None,
    min_score: int | None = Query(default=None),
    platform: str | None = None,
    uploaded: bool | None = None,
    sort: str = "score_desc",
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=25, ge=1, le=100),
    engine: Engine = Depends(get_engine_dep),
) -> dict:
    return clips.list_clips_cross(
        engine,
        status=status,
        project_id=project_id,
        min_score=min_score,
        platform=platform,
        uploaded=uploaded,
        sort=sort,
        page=page,
        page_size=page_size,
    )


@router.post("/bulk", response_model=BulkActionOut)
def bulk(body: BulkClipsIn, engine: Engine = Depends(get_engine_dep)) -> dict:
    return clips.bulk(engine, body.ids, body.action)


@router.post("/reject-below", response_model=RejectBelowOut)
def reject_below(body: RejectBelowIn, engine: Engine = Depends(get_engine_dep)) -> dict:
    count = clips.reject_below(engine, body.min_score, project_id=body.project_id)
    return {"rejected_count": count}


@router.get("/{clip_id}", response_model=ClipWithStyleOut)
def get_clip(clip_id: str, engine: Engine = Depends(get_engine_dep)) -> dict:
    return _with_style(engine, clips.get_clip(engine, clip_id))


@router.patch("/{clip_id}", response_model=ClipWithStyleOut)
def patch_clip(clip_id: str, patch: dict[str, Any], engine: Engine = Depends(get_engine_dep),
               settings: Settings = Depends(get_settings_dep)) -> dict:
    return _with_style(engine, clips.patch_clip(engine, clip_id, patch, settings=settings))


@router.post("/{clip_id}/ready", response_model=ClipOut)
def ready(clip_id: str, engine: Engine = Depends(get_engine_dep)) -> dict:
    return _dump_clip(clips.ready(engine, clip_id))


@router.post("/{clip_id}/render", response_model=ClipOut)
def render(clip_id: str, engine: Engine = Depends(get_engine_dep)) -> dict:
    return _dump_clip(clips.render(engine, clip_id))


@router.post("/{clip_id}/approve", response_model=ClipOut)
def approve(clip_id: str, engine: Engine = Depends(get_engine_dep)) -> dict:
    return _dump_clip(clips.approve(engine, clip_id))


@router.post("/{clip_id}/reject", response_model=ClipOut)
def reject(clip_id: str, engine: Engine = Depends(get_engine_dep)) -> dict:
    return _dump_clip(clips.reject(engine, clip_id))


@router.post("/{clip_id}/restore", response_model=ClipOut)
def restore(clip_id: str, engine: Engine = Depends(get_engine_dep)) -> dict:
    return _dump_clip(clips.restore(engine, clip_id))


@router.patch("/{clip_id}/uploads", response_model=ClipOut)
def update_uploads(
    clip_id: str, body: PlatformUploadPatchIn, engine: Engine = Depends(get_engine_dep)
) -> dict:
    return _dump_clip(
        clips.update_platform_uploads(engine, clip_id, body.platform, body.uploaded, uploaded_at=body.uploaded_at)
    )


@router.post("/{clip_id}/save-as-template", status_code=201, response_model=StyleTemplateOut)
def save_as_template(clip_id: str, body: TemplateName, engine: Engine = Depends(get_engine_dep)) -> dict:
    return dump(styles.save_clip_as_template(engine, clip_id, body.name))


@router.post("/{clip_id}/materials", status_code=202, response_model=ClipWithStyleOut)
def regenerate_materials_route(
    clip_id: str,
    engine: Engine = Depends(get_engine_dep),
    settings: Settings = Depends(get_settings_dep),
) -> dict:
    from app.services.materials import start_materials

    return _with_style(engine, start_materials(engine, clip_id, settings=settings))


# ---------- files ----------

@router.get("/{clip_id}/thumbnail")
def thumbnail(clip_id: str, engine: Engine = Depends(get_engine_dep), settings: Settings = Depends(get_settings_dep)):
    clip = clips.get_clip(engine, clip_id)
    if clip.project_id is not None:
        path = Path(settings.data_dir) / "projects" / clip.project_id / "clips" / clip.id / "thumb.jpg"
    else:
        # compilation
        path = Path(settings.data_dir) / "compilations" / clip.id / "thumb.jpg"
    return file_or_404(path, "thumbnail", media_type="image/jpeg")


@router.get("/{clip_id}/download")
def download(clip_id: str, engine: Engine = Depends(get_engine_dep)):
    clip = clips.get_clip(engine, clip_id)
    path = Path(clip.output_path) if clip.output_path else None
    return file_or_404(path, "video klip", media_type="video/mp4", filename=f"{clip.rank}_{clip.id}.mp4")


@router.get("/{clip_id}/captions")
def captions(clip_id: str, engine: Engine = Depends(get_engine_dep)):
    clip = clips.get_clip(engine, clip_id)
    path = Path(clip.output_path).parent / "captions.txt" if clip.output_path else None
    return file_or_404(path, "caption", media_type="text/plain; charset=utf-8")
