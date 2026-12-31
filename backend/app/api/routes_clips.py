"""Clip routes: get/patch (with `effective_style`), status actions, bulk, files and save-as-template."""
import math
import re
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Depends, Query, Response
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import Engine

from app.api.deps import dump, file_or_404, get_engine_dep, get_settings_dep
from app.api.schemas import (
    ERROR_RESPONSES,
    BulkActionOut,
    BulkClipsIn,
    CancelRenderOut,
    ClipCrossListOut,
    ClipOut,
    ClipPreviewOut,
    ClipPreviewStatusOut,
    ClipWithStyleOut,
    DuplicateClipIn,
    PlatformUploadPatchIn,
    QuietPartOut,
    RejectBelowIn,
    RejectBelowOut,
    StyleTemplateOut,
    VoiceLoudnessOut,
)
from app.core.config import Settings
from app.core.errors import AppError
from app.db.engine import session_scope
from app.db.tables import Clip, Project
from app.domain.render_spec import clip_thumbnail_path
from app.domain.source_label import source_info
from app.domain.style import effective_style
from app.services import clip_delete, clip_duplicate, clip_sound, clip_versions, clips, preview, styles
from app.services._common import domain_errors
from app.services.clip_captions import clip_captions_text

router = APIRouter(prefix="/clips", tags=["clips"], responses=ERROR_RESPONSES)

_PREVIEW_KEY_RE = re.compile(r"^[0-9a-f]{16}$")


class TemplateName(BaseModel):
    name: str


class PreviewIn(BaseModel):
    at: float = Field(ge=0.0)

    @field_validator("at", mode="before")
    @classmethod
    def _reject_bool_at(cls, value: Any) -> Any:
        if isinstance(value, bool):
            raise ValueError("at must not be boolean")
        return value

    @field_validator("at")
    @classmethod
    def _require_finite_at(cls, value: float) -> float:
        if not math.isfinite(value):
            raise ValueError("at must be finite")
        return value


def _with_style(engine: Engine, clip: Clip) -> dict:
    with session_scope(engine) as s:
        base = styles.clip_base_style(s, clip)
        active_job = clips.active_render_job_for(s, clip.id)
        group = clip_versions.groups_for(s, [clip])[clip.id]
        project = s.get(Project, clip.project_id) if clip.project_id else None
        source = source_info(project) if project else None
    with domain_errors("style"):
        eff = effective_style(base, clip.style_override)
    dumped = dump(clip)
    dumped["platform_uploads"] = clips.normalize_platform_uploads(dumped.get("platform_uploads"))
    return {**dumped, "effective_style": eff, "active_render_job": active_job, "group": group,
            "source": source}


def _dump_clip(engine: Engine, clip: Clip) -> dict:
    dumped = dump(clip)
    dumped["platform_uploads"] = clips.normalize_platform_uploads(dumped.get("platform_uploads"))
    dumped["group"] = clip_versions.read_groups(engine, [clip])[clip.id]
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
    grouped: bool = False,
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
        grouped=grouped,
    )


@router.post("/bulk", response_model=BulkActionOut)
def bulk(body: BulkClipsIn, engine: Engine = Depends(get_engine_dep)) -> dict:
    return clips.bulk(engine, body.ids, body.action)


@router.post("/reject-below", response_model=RejectBelowOut)
def reject_below(body: RejectBelowIn, engine: Engine = Depends(get_engine_dep)) -> dict:
    result = clips.reject_below(engine, body.min_score, project_id=body.project_id)
    return {"rejected_count": result.rejected, "skipped_count": result.skipped}


@router.get("/{clip_id}", response_model=ClipWithStyleOut)
def get_clip(clip_id: str, engine: Engine = Depends(get_engine_dep)) -> dict:
    return _with_style(engine, clips.get_clip(engine, clip_id))


@router.patch("/{clip_id}", response_model=ClipWithStyleOut)
def patch_clip(clip_id: str, patch: dict[str, Any], engine: Engine = Depends(get_engine_dep),
               settings: Settings = Depends(get_settings_dep)) -> dict:
    return _with_style(engine, clips.patch_clip(engine, clip_id, patch, settings=settings))


@router.get("/{clip_id}/voice-loudness", response_model=VoiceLoudnessOut,
            summary="Keras suara asli klip dan penguatannya di editor")
def voice_loudness(clip_id: str, engine: Engine = Depends(get_engine_dep),
                   settings: Settings = Depends(get_settings_dep)) -> VoiceLoudnessOut:
    result = clip_sound.voice_loudness(engine, settings, clip_id)
    return VoiceLoudnessOut(lufs=result.lufs, gain_db=result.gain_db,
                            quiet=[QuietPartOut(start=start, end=end) for start, end in result.quiet])


@router.post("/{clip_id}/ready", response_model=ClipOut)
def ready(clip_id: str, engine: Engine = Depends(get_engine_dep)) -> dict:
    return _dump_clip(engine, clips.ready(engine, clip_id))


@router.post("/{clip_id}/render", response_model=ClipOut)
def render(clip_id: str, engine: Engine = Depends(get_engine_dep)) -> dict:
    return _dump_clip(engine, clips.render(engine, clip_id))


@router.post("/{clip_id}/approve", response_model=ClipOut)
def approve(clip_id: str, engine: Engine = Depends(get_engine_dep)) -> dict:
    return _dump_clip(engine, clips.approve(engine, clip_id))


@router.post("/{clip_id}/reject", response_model=ClipOut)
def reject(clip_id: str, engine: Engine = Depends(get_engine_dep)) -> dict:
    return _dump_clip(engine, clips.reject(engine, clip_id))


@router.delete("/{clip_id}", status_code=204, summary="Hapus versi klip")
def delete_version(
    clip_id: str,
    engine: Engine = Depends(get_engine_dep),
    settings: Settings = Depends(get_settings_dep),
) -> Response:
    clip_delete.delete_version(engine, clip_id, settings=settings)
    return Response(status_code=204)


@router.post("/{clip_id}/cancel-render", response_model=CancelRenderOut, summary="Batalkan antrean render klip")
def cancel_render(clip_id: str, engine: Engine = Depends(get_engine_dep)) -> dict:
    return {"cancelled": clip_delete.cancel_render(engine, clip_id)}


@router.post("/{clip_id}/restore", response_model=ClipOut)
def restore(clip_id: str, engine: Engine = Depends(get_engine_dep)) -> dict:
    return _dump_clip(engine, clips.restore(engine, clip_id))


@router.post("/{clip_id}/duplicate", status_code=201, response_model=ClipWithStyleOut,
             summary="Gandakan klip ke rasio lain")
def duplicate(clip_id: str, body: DuplicateClipIn, engine: Engine = Depends(get_engine_dep),
              settings: Settings = Depends(get_settings_dep)) -> dict:
    return _with_style(engine, clip_duplicate.duplicate_clip(engine, clip_id, body.aspect, settings=settings))


@router.patch("/{clip_id}/uploads", response_model=ClipOut)
def update_uploads(
    clip_id: str, body: PlatformUploadPatchIn, engine: Engine = Depends(get_engine_dep)
) -> dict:
    return _dump_clip(
        engine,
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
    return file_or_404(clip_thumbnail_path(clip, settings), "thumbnail", media_type="image/jpeg")


@router.get("/{clip_id}/download")
def download(clip_id: str, engine: Engine = Depends(get_engine_dep)):
    clip = clips.get_clip(engine, clip_id)
    path = Path(clip.output_path) if clip.output_path else None
    return file_or_404(path, "video klip", media_type="video/mp4", filename=f"{clip.rank}_{clip.id}.mp4")


@router.get("/{clip_id}/captions", response_class=PlainTextResponse,
            summary="Caption semua platform dengan baris kredit sumber")
def captions(clip_id: str, engine: Engine = Depends(get_engine_dep)) -> str:
    clip = clips.get_clip(engine, clip_id)
    if not clip.output_path:
        raise AppError("NOT_FOUND", "File caption tidak ditemukan.", status=404)
    return clip_captions_text(engine, clip)


# ---------- render preview (V14) ----------

def _validate_preview_key(key: str) -> str:
    if not _PREVIEW_KEY_RE.fullmatch(key):
        raise AppError("NOT_FOUND", "Pratinjau tidak ditemukan.", status=404)
    return key


@router.post("/{clip_id}/preview", response_model=ClipPreviewOut, response_model_exclude_none=True)
def request_preview(
    clip_id: str,
    body: PreviewIn,
    response: Response,
    engine: Engine = Depends(get_engine_dep),
    settings: Settings = Depends(get_settings_dep),
) -> dict:
    st = preview.RUNNER.request(engine, settings, clip_id, body.at)
    if st.state == "ready":
        response.status_code = 200
        return {
            "state": "ready",
            "key": st.key,
            "window_start": st.window.start,
            "window_end": st.window.end,
            "url": f"/api/clips/{clip_id}/preview/{st.key}/video",
        }
    response.status_code = 202
    return {
        "state": "running",
        "key": st.key,
        "window_start": st.window.start,
        "window_end": st.window.end,
        "progress": st.progress,
    }


@router.get("/{clip_id}/preview/{key}", response_model=ClipPreviewStatusOut)
def preview_status(
    clip_id: str,
    key: str,
    engine: Engine = Depends(get_engine_dep),
    settings: Settings = Depends(get_settings_dep),
) -> dict:
    _validate_preview_key(key)
    clip = clips.get_clip(engine, clip_id)
    st = preview.RUNNER.status(clip_id, key)
    if st is not None:
        return {"state": st.state, "progress": st.progress, "message": st.message}
    if (preview.preview_dir(clip, settings) / f"{key}.mp4").is_file():
        return {"state": "ready", "progress": 1.0, "message": None}
    raise AppError("NOT_FOUND", "Pratinjau tidak ditemukan.", status=404)


@router.get("/{clip_id}/preview/{key}/video")
def preview_video(
    clip_id: str,
    key: str,
    engine: Engine = Depends(get_engine_dep),
    settings: Settings = Depends(get_settings_dep),
):
    _validate_preview_key(key)
    clip = clips.get_clip(engine, clip_id)
    path = preview.preview_dir(clip, settings) / f"{key}.mp4"
    return file_or_404(path, "video pratinjau", media_type="video/mp4")
