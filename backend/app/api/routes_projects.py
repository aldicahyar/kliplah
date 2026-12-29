"""Project routes: create (link or upload), list/get/update/delete/retry, Claude-manual moments, files, clips."""
import json
import re
import shutil
import time
import uuid
from pathlib import Path
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Body, Depends, File, Form, Query, Request, Response, UploadFile
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import Engine
from sqlmodel import select

from app.api.deps import dump, file_or_404, get_engine_dep, get_settings_dep
from app.api.schemas import (
    ActivityOut,
    BurnedSubtitlesOut,
    ERROR_RESPONSES,
    ArchiveOut,
    RestoreCancelOut,
    RestoreEstimateOut,
    RestoreOut,
    ClipBoundsPatchIn,
    ClipOut,
    FacecamDetectOut,
    JobOut,
    LocalProbeOut,
    MomentsImportOut,
    MomentsPartOut,
    ProbeOut,
    ProjectCancelOut,
    ProjectCreatedOut,
    ProjectDetailOut,
    ProjectOut,
    ProjectStepsOut,
    ProjectSummaryOut,
    ReanalyzeMomentsOut,
    ApplyFrameModeOut,
    RerenderAllOut,
    SuggestFocusOut,
    SuggestFocusTranslateOut,
    TranslationImportOut,
)
from app.api.schemas_source import SourceNamesOut
from app.core.config import Settings
from app.core.errors import AppError
from app.core.fs import read_json
from app.db.engine import session_scope
from app.db.tables import Clip, Job, Project, utcnow
from app.services import clip_versions, clips, memory, moments, projects, steps, storage, translation
from app.services._common import fetch
from app.services.project_source import list_source_names
from app.services.settings_store import get_app_settings
from app.worker.process import transcript_dir

router = APIRouter(prefix="/projects", tags=["projects"], responses=ERROR_RESPONSES)


class ProjectOptions(BaseModel):
    content_type: str | None = None
    ranges: list | None = None
    focus_prompt: str | None = None
    source_language: str | None = None
    target_language: str = "id"
    transcript_source: str = "auto"
    moment_source: str | None = None
    max_clips: int | None = None
    min_clip_sec: int | None = None
    max_clip_sec: int | None = None
    style_template_id: str | None = None
    frame_mode: str | None = None
    clip_aspect: str | None = None
    download_max_height: int | None = None


class ProjectCreate(ProjectOptions):
    url: str
    title: str | None = None
    channel: str | None = None
    duration_sec: float | None = None

    @field_validator("duration_sec", mode="before")
    @classmethod
    def _reject_bool_duration(cls, value: Any) -> Any:
        if isinstance(value, bool):
            raise ValueError("duration_sec must not be a boolean")
        return value


class ProbeRequest(BaseModel):
    url: str
    ranges: list | None = None
    source_language: str | None = None
    target_language: str = "id"
    content_type: str | None = None
    moment_source: str | None = None
    max_clips: int | None = None


class ManualClip(BaseModel):
    start: float
    end: float


def _created(engine: Engine, project) -> dict:
    _, job = projects.get_project(engine, project.id)
    return {"project": dump(project), "job": dump(job)}


class SuggestFocusIn(BaseModel):
    url: str | None = None
    title: str
    description: str | None = None
    chapters: list[dict[str, Any]] = []
    subtitles: dict[str, list[str]] | None = None
    content_type: str = "general"
    language: str | None = None


@router.post("/suggest-focus", response_model=SuggestFocusOut)
def suggest_focus_project(body: SuggestFocusIn, engine: Engine = Depends(get_engine_dep),
                          settings: Settings = Depends(get_settings_dep)) -> dict:
    return projects.suggest_focus(
        engine,
        url=body.url,
        title=body.title,
        description=body.description,
        chapters=body.chapters,
        subtitles=body.subtitles,
        content_type=body.content_type,
        language=body.language,
        settings=settings,
    )


class SuggestFocusTranslateIn(BaseModel):
    suggestions: list[str] = Field(min_length=1, max_length=6)
    language: str


@router.post("/suggest-focus/translate", response_model=SuggestFocusTranslateOut)
def translate_focus_project(
    body: SuggestFocusTranslateIn,
    settings: Settings = Depends(get_settings_dep),
) -> dict:
    return projects.translate_focus_suggestions(
        body.suggestions,
        body.language,
        settings=settings,
    )


@router.post("/probe", response_model=ProbeOut)
def probe_project(body: ProbeRequest, engine: Engine = Depends(get_engine_dep),
                  settings: Settings = Depends(get_settings_dep)) -> dict:
    return projects.probe(
        engine,
        body.url,
        ranges=body.ranges,
        source_language=body.source_language,
        target_language=body.target_language,
        content_type=body.content_type,
        moment_source=body.moment_source,
        max_clips=body.max_clips,
        settings=settings,
    )


@router.post("", status_code=201, response_model=ProjectCreatedOut)
def create_project(body: ProjectCreate, engine: Engine = Depends(get_engine_dep),
                   settings: Settings = Depends(get_settings_dep)) -> dict:
    project = projects.create_project(engine, **body.model_dump(), settings=settings)
    return _created(engine, project)


def _parse_ranges(raw: str | None) -> list | None:
    if raw is None or not raw.strip():
        return None
    try:
        value = json.loads(raw)
    except json.JSONDecodeError:
        value = None
    if not isinstance(value, list):
        raise AppError("VALIDATION", "'ranges' harus berupa daftar JSON.", status=422)
    return value


_SAFE_SUFFIX_RE = re.compile(r"^\.[A-Za-z0-9]{1,8}$")
_TOKEN_RE = re.compile(r"^[0-9a-f]{32}$")
_TOKEN_TTL_SEC = 3600.0
_MAX_UPLOAD_BYTES_PER_GB = 1024 ** 3


def _safe_upload_suffix(filename: str | None) -> str:
    suffix = Path(filename or "").suffix
    return suffix if _SAFE_SUFFIX_RE.fullmatch(suffix) else ""


def _max_upload_gb(engine: Engine, settings: Settings) -> int:
    with session_scope(engine) as s:
        return int(get_app_settings(s, settings=settings).get("max_upload_gb", 8))


def _cleanup_expired_json_meta(incoming: Path, item: Path, now: float) -> bool:
    meta = read_json(item) or {}
    created_at = meta.get("created_at")
    if not isinstance(created_at, (int, float)) or now - float(created_at) <= _TOKEN_TTL_SEC:
        return False
    target_name = meta.get("path")
    if isinstance(target_name, str) and target_name:
        (incoming / Path(target_name).name).unlink(missing_ok=True)
    item.unlink(missing_ok=True)
    return True


def _unlink_if_stale(item: Path, now: float) -> None:
    try:
        if now - item.stat().st_mtime > _TOKEN_TTL_SEC:
            item.unlink(missing_ok=True)
    except OSError:
        # File may already have been removed concurrently by another upload.
        return


def _cleanup_expired_incoming(incoming: Path, now: float) -> None:
    for item in incoming.iterdir():
        if not item.is_file():
            continue
        if item.suffix == ".json" and _cleanup_expired_json_meta(incoming, item, now):
            continue
        _unlink_if_stale(item, now)


def _stream_upload_with_limit(src, dst: Path, max_gb: int) -> None:
    limit = max_gb * _MAX_UPLOAD_BYTES_PER_GB
    written = 0
    with open(dst, "wb") as out:
        while True:
            chunk = src.read(1024 * 1024)
            if not chunk:
                break
            written += len(chunk)
            if written > limit:
                out.close()
                dst.unlink(missing_ok=True)
                raise AppError("VALIDATION", f"Ukuran file melebihi batas unggahan {max_gb} GB.", status=413)
            out.write(chunk)


@router.post("/probe-file", response_model=LocalProbeOut)
def probe_file_project(
    file: UploadFile = File(...),
    engine: Engine = Depends(get_engine_dep),
    settings: Settings = Depends(get_settings_dep),
) -> dict:
    """Inspect a selected local video file using ffprobe and stage it with an upload token."""
    incoming = Path(settings.data_dir) / "uploads" / "_incoming"
    incoming.mkdir(parents=True, exist_ok=True)
    _cleanup_expired_incoming(incoming, time.time())
    token = uuid.uuid4().hex
    suffix = _safe_upload_suffix(file.filename)
    staged = incoming / f"{token}{suffix}"
    meta_path = incoming / f"{token}.json"
    try:
        _stream_upload_with_limit(file.file, staged, _max_upload_gb(engine, settings))
        result = projects.probe_local_file(staged, original_filename=file.filename)
        meta_path.write_text(
            json.dumps({"path": staged.name, "filename": file.filename, "created_at": time.time()}),
            encoding="utf-8",
        )
        # The form shows this only when the project's moments will run on Ollama.
        return {**result, "upload_token": token, "ram_warning": memory.ram_warning(settings)}
    except Exception:
        staged.unlink(missing_ok=True)
        meta_path.unlink(missing_ok=True)
        raise


class UploadProjectForm(BaseModel):
    upload_token: str | None = None
    content_type: str | None = None
    ranges: str | None = None
    focus_prompt: str | None = None
    source_language: str | None = None
    target_language: str = "id"
    transcript_source: str = "auto"
    moment_source: str | None = None
    max_clips: int | None = None
    min_clip_sec: int | None = None
    max_clip_sec: int | None = None
    style_template_id: str | None = None
    frame_mode: str | None = None
    clip_aspect: str | None = None
    title: str | None = None
    duration_sec: float | None = None


@router.post("/upload", status_code=201, response_model=ProjectCreatedOut)
def upload_project(
    form: Annotated[UploadProjectForm, Form()],
    file: UploadFile | None = File(None),
    engine: Engine = Depends(get_engine_dep),
    settings: Settings = Depends(get_settings_dep),
) -> dict:
    """Stream the file (or consume a staged `upload_token`) to `uploads/_incoming/`; `create_project` moves it."""
    options = ProjectOptions(
        content_type=form.content_type,
        ranges=_parse_ranges(form.ranges),
        focus_prompt=form.focus_prompt,
        source_language=form.source_language,
        target_language=form.target_language,
        transcript_source=form.transcript_source,
        moment_source=form.moment_source,
        max_clips=form.max_clips,
        min_clip_sec=form.min_clip_sec,
        max_clip_sec=form.max_clip_sec,
        style_template_id=form.style_template_id,
        frame_mode=form.frame_mode,
        clip_aspect=form.clip_aspect,
    )
    upload_token = form.upload_token
    title = form.title
    duration_sec = form.duration_sec
    incoming = Path(settings.data_dir) / "uploads" / "_incoming"
    incoming.mkdir(parents=True, exist_ok=True)
    _cleanup_expired_incoming(incoming, time.time())

    if file is not None:
        tmp = incoming / uuid.uuid4().hex
        try:
            _stream_upload_with_limit(file.file, tmp, _max_upload_gb(engine, settings))
            project = projects.create_project(engine, upload_path=tmp, original_filename=file.filename,
                                              title=title, duration_sec=duration_sec,
                                              **options.model_dump(), settings=settings)
        finally:
            tmp.unlink(missing_ok=True)  # already moved on success
        return _created(engine, project)

    if upload_token:
        # UPLOAD_TOKEN_INVALID lets the form fall back to sending the file itself.
        if not _TOKEN_RE.fullmatch(upload_token):
            raise AppError("UPLOAD_TOKEN_INVALID", "Token unggahan tidak valid. Pilih ulang file video.", status=422)
        meta_path = incoming / f"{upload_token}.json"
        meta = read_json(meta_path)
        if not isinstance(meta, dict):
            raise AppError("UPLOAD_TOKEN_INVALID",
                           "Token unggahan sudah kedaluwarsa atau tidak ditemukan. Pilih ulang file video.", status=422)
        created_at = meta.get("created_at")
        staged_name = meta.get("path")
        staged = (incoming / Path(staged_name).name) if isinstance(staged_name, str) and staged_name else None
        if (
            not isinstance(created_at, (int, float))
            or time.time() - float(created_at) > _TOKEN_TTL_SEC
            or staged is None
            or not staged.is_file()
        ):
            meta_path.unlink(missing_ok=True)
            if staged is not None:
                staged.unlink(missing_ok=True)
            raise AppError("UPLOAD_TOKEN_INVALID", "Token unggahan sudah kedaluwarsa. Pilih ulang file video.",
                           status=422)
        # A failed create (e.g. a validation error in the form) keeps the staged file and token, so the user can
        # fix the form and submit again without re-uploading; expiry cleanup still removes it after an hour.
        project = projects.create_project(
            engine, upload_path=staged, original_filename=meta.get("filename"),
            title=title, duration_sec=duration_sec, **options.model_dump(), settings=settings,
        )
        meta_path.unlink(missing_ok=True)
        staged.unlink(missing_ok=True)  # already moved into uploads/<id>/
        return _created(engine, project)

    raise AppError("VALIDATION", "File video atau token unggahan wajib diisi.", status=422)


@router.get("", response_model=list[ProjectSummaryOut])
def list_projects(engine: Engine = Depends(get_engine_dep)) -> list[dict]:
    items = projects.list_projects(engine)
    return projects.enrich_project_summaries(engine, items)


@router.get("/activity", response_model=ActivityOut)
def get_activity(engine: Engine = Depends(get_engine_dep)) -> dict:
    return projects.activity(engine)


@router.get("/source-names", response_model=SourceNamesOut, summary="Nama sumber yang pernah dipakai")
def get_source_names(engine: Engine = Depends(get_engine_dep)) -> dict:
    return {"names": list_source_names(engine)}


@router.get("/{project_id}", response_model=ProjectDetailOut)
def get_project(project_id: str, engine: Engine = Depends(get_engine_dep),
                settings: Settings = Depends(get_settings_dep)) -> dict:
    project, job = projects.get_project(engine, project_id)
    meta_raw = read_json(Path(settings.data_dir) / "projects" / project_id / "meta.json")
    ranges = [
        {"index": r["index"], "start": r["start"], "end": r["end"]}
        for r in (meta_raw or {}).get("ranges", [])
    ]
    return {"project": dump(project), "active_job": dump(job), "ranges": ranges}


@router.get("/{project_id}/steps", response_model=ProjectStepsOut)
def project_steps(
    project_id: str,
    stage: str | None = Query(None),
    engine: Engine = Depends(get_engine_dep),
) -> dict:
    now = utcnow()
    with session_scope(engine) as s:
        fetch(s, Project, project_id, "Project")
        by_stage = steps.latest_steps_by_stage(s, project_id, stage=stage)
        project_clips = (
            list(s.exec(select(Clip).where(Clip.project_id == project_id)).all())
            if "moments" in by_stage
            else []
        )
        running_job = s.exec(
            select(Job).where(
                Job.project_id == project_id,
                Job.type == "process",
                Job.status == "running",
            )
        ).first()
        stages_out: dict[str, dict[str, Any]] = {}
        for st, rows in by_stage.items():
            job_id = rows[0].job_id
            serialized = (
                steps.mark_chosen(rows, project_clips)
                if st == "moments"
                else steps.serialize_steps(rows)
            )
            stage_eta = (
                steps.eta_sec(s, project_id, running_job, now)
                if running_job is not None and running_job.id == job_id and running_job.stage == st
                else None
            )
            stages_out[st] = {
                "job_id": job_id,
                "steps": serialized,
                "eta_sec": stage_eta,
            }
        return {"stages": stages_out}


@router.patch("/{project_id}", response_model=ProjectOut)
def update_project(project_id: str, patch: dict[str, Any], engine: Engine = Depends(get_engine_dep)) -> dict:
    return dump(projects.update_project(engine, project_id, patch))


@router.patch("/{project_id}/clip-bounds", response_model=ProjectOut)
def update_clip_bounds(
    project_id: str,
    body: ClipBoundsPatchIn,
    engine: Engine = Depends(get_engine_dep),
) -> dict:
    project, _ = projects.get_project(engine, project_id)
    storage.ensure_source_available(project)
    return dump(projects.update_clip_bounds(engine, project_id, body.min_clip_sec, body.max_clip_sec))


class ApplyFrameModeIn(BaseModel):
    frame_mode: str


@router.post("/{project_id}/apply-frame-mode", response_model=ApplyFrameModeOut)
def apply_frame_mode(project_id: str, body: ApplyFrameModeIn, engine: Engine = Depends(get_engine_dep),
                     settings: Settings = Depends(get_settings_dep)) -> dict:
    """Re-lay every unrendered clip with this frame mode now, without a new AI analysis."""
    result = clips.apply_frame_mode(engine, project_id, body.frame_mode, settings=settings)
    return {"project": dump(result["project"]), "updated": result["updated"], "skipped": result["skipped"]}


class ReanalyzeMomentsIn(BaseModel):
    frame_mode: str | None = None


@router.post("/{project_id}/reanalyze-moments", response_model=ReanalyzeMomentsOut)
def reanalyze_moments(
    project_id: str,
    body: ReanalyzeMomentsIn | None = Body(None),
    engine: Engine = Depends(get_engine_dep),
    settings: Settings = Depends(get_settings_dep),
) -> dict:
    result = projects.reanalyze_moments(
        engine, project_id, frame_mode=body.frame_mode if body is not None else None, settings=settings,
    )
    return {
        "project": dump(result["project"]),
        "job": dump(result["job"]),
        "replaceable_clip_count": result["replaceable_clip_count"],
    }


@router.get("/{project_id}/burned-subtitles", response_model=BurnedSubtitlesOut)
def burned_subtitles(
    project_id: str,
    engine: Engine = Depends(get_engine_dep),
    settings: Settings = Depends(get_settings_dep),
) -> dict:
    """V2 P-17: does the source already show subtitles in its lower part (cheap frame check, cached)?"""
    return projects.burned_subtitles(engine, project_id, settings=settings)


@router.post("/{project_id}/archive", response_model=ArchiveOut)
def archive_project(project_id: str, engine: Engine = Depends(get_engine_dep),
                    settings: Settings = Depends(get_settings_dep)) -> dict:
    """Free space: delete the source, proxy and audio files; rendered clips and transcripts stay."""
    result = storage.archive_project(engine, settings, project_id)
    return {"project": dump(result["project"]), "freed_bytes": result["freed_bytes"], "failed": result["failed"]}


@router.get("/{project_id}/restore-estimate", response_model=RestoreEstimateOut)
def restore_estimate(project_id: str, engine: Engine = Depends(get_engine_dep),
                     settings: Settings = Depends(get_settings_dep)) -> dict:
    """Probe YouTube again: download size of the video to restore, plus a low-disk warning."""
    return storage.restore_estimate(engine, settings, project_id)


@router.post("/{project_id}/restore", status_code=202, response_model=RestoreOut)
def restore_project(project_id: str, engine: Engine = Depends(get_engine_dep)) -> dict:
    """Queue a re-download of an archived YouTube video (download, audio, proxy only)."""
    result = storage.request_restore(engine, project_id)
    return {"project": dump(result["project"]), "job": dump(result["job"])}


@router.post("/{project_id}/restore/cancel", response_model=RestoreCancelOut)
def cancel_restore(project_id: str, engine: Engine = Depends(get_engine_dep),
                   settings: Settings = Depends(get_settings_dep)) -> dict:
    project, state = storage.cancel_restore(engine, project_id, settings)
    return {"project": dump(project), "state": state}


@router.post("/{project_id}/retry", response_model=ProjectCreatedOut)
def retry_project(project_id: str, engine: Engine = Depends(get_engine_dep)) -> dict:
    return _created(engine, projects.retry_project(engine, project_id))


@router.post("/{project_id}/cancel", response_model=ProjectCancelOut)
def cancel_project(project_id: str, engine: Engine = Depends(get_engine_dep)) -> dict:
    project, state = projects.cancel_project(engine, project_id)
    return {"project": dump(project), "state": state}


@router.delete("/{project_id}", status_code=204)
def delete_project(project_id: str, engine: Engine = Depends(get_engine_dep),
                   settings: Settings = Depends(get_settings_dep)) -> Response:
    projects.delete_project(engine, project_id, settings=settings)
    return Response(status_code=204)


async def _read_utf8_body(request: Request) -> str:
    try:
        return (await request.body()).decode("utf-8")
    except UnicodeDecodeError:
        raise AppError("VALIDATION", "Balasan harus berupa teks UTF-8.", status=422) from None


# ---------- Claude-manual moments ----------

@router.get("/{project_id}/moments-export", response_model=list[MomentsPartOut])
def moments_export(project_id: str, engine: Engine = Depends(get_engine_dep),
                   settings: Settings = Depends(get_settings_dep)) -> list[dict]:
    return moments.export_parts(engine, project_id, settings=settings)


@router.post("/{project_id}/moments-import", response_model=MomentsImportOut)
async def moments_import(project_id: str, request: Request, part: int = Query(1),
                         engine: Engine = Depends(get_engine_dep),
                         settings: Settings = Depends(get_settings_dep)) -> dict:
    """The body is Claude's reply as-is (plain text or JSON), decoded as UTF-8."""
    return moments.import_part(engine, project_id, part, await _read_utf8_body(request), settings=settings)


@router.post("/{project_id}/moments-finish", response_model=JobOut)
def moments_finish(project_id: str, allow_missing: bool = Query(False), engine: Engine = Depends(get_engine_dep),
                   settings: Settings = Depends(get_settings_dep)) -> dict:
    return dump(moments.finish_moments(engine, project_id, allow_missing=allow_missing, settings=settings))


# ---------- Claude-manual translation ----------

@router.get("/{project_id}/translation-export", response_model=list[MomentsPartOut])
def translation_export(project_id: str, scope: Literal["clips", "all"] = Query("clips"),
                       engine: Engine = Depends(get_engine_dep),
                       settings: Settings = Depends(get_settings_dep)) -> list[dict]:
    return translation.export_translation(engine, project_id, scope=scope, settings=settings)


@router.post("/{project_id}/translation-import", response_model=TranslationImportOut)
async def translation_import(project_id: str, request: Request, part: int = Query(1),
                             engine: Engine = Depends(get_engine_dep),
                             settings: Settings = Depends(get_settings_dep)) -> dict:
    """The body is Claude's reply as-is (plain text or JSON), decoded as UTF-8."""
    return translation.import_translation(engine, project_id, part, await _read_utf8_body(request), settings=settings)


# ---------- files ----------

@router.get("/{project_id}/proxy")
def proxy(project_id: str, range_idx: int = Query(0, alias="range", ge=0),
          engine: Engine = Depends(get_engine_dep), settings: Settings = Depends(get_settings_dep)):
    project, _ = projects.get_project(engine, project_id)  # NOT_FOUND for an unknown project
    storage.ensure_source_available(project)
    d = Path(settings.data_dir) / "projects" / project_id
    meta_raw = read_json(d / "meta.json")
    if meta_raw and meta_raw.get("ranges"):
        path = d / f"proxy_r{range_idx}.mp4"
    else:
        path = d / "proxy.mp4" if range_idx == 0 else d / f"proxy_r{range_idx}.mp4"
    return file_or_404(path, "proxy video", media_type="video/mp4")


@router.get("/{project_id}/transcript")
def transcript(project_id: str, engine: Engine = Depends(get_engine_dep),
               settings: Settings = Depends(get_settings_dep)):
    project, _ = projects.get_project(engine, project_id)
    return file_or_404(transcript_dir(settings, project) / "transcript.json", "transkrip", media_type="application/json")


# ---------- clips of a project ----------

@router.get("/{project_id}/clips", response_model=list[ClipOut])
def list_clips(project_id: str, include_rejected: bool = Query(False),
               engine: Engine = Depends(get_engine_dep)) -> list[dict]:
    rows = clips.list_clips(engine, project_id, include_rejected=include_rejected)
    groups = clip_versions.read_groups(engine, rows)
    return [{**dump(c), "group": groups[c.id]} for c in rows]


@router.post("/{project_id}/clips", status_code=201, response_model=ClipOut)
def create_manual_clip(project_id: str, body: ManualClip, engine: Engine = Depends(get_engine_dep),
                       settings: Settings = Depends(get_settings_dep)) -> dict:
    clip = clips.create_manual(engine, project_id, body.start, body.end, settings=settings)
    return {**dump(clip), "group": clip_versions.read_groups(engine, [clip])[clip.id]}


@router.post("/{project_id}/facecam/detect", response_model=FacecamDetectOut)
def detect_facecam_route(
    project_id: str,
    engine: Engine = Depends(get_engine_dep),
    settings: Settings = Depends(get_settings_dep),
) -> dict:
    from app.pipeline import facecam as fc_pipeline

    project, _ = projects.get_project(engine, project_id)
    storage.ensure_source_available(project)
    pdir = Path(settings.data_dir) / "projects" / project_id
    video = pdir / "source.mp4"
    start, end = 0.0, min(30.0, project.duration_sec or 30.0)
    if not video.is_file():
        r0 = pdir / "source_r0.mp4"
        if r0.is_file():
            video = r0
            if project.ranges:
                r_start, r_end = float(project.ranges[0][0]), float(project.ranges[0][1])
                start, end = 0.0, min(30.0, max(1.0, r_end - r_start))
        else:
            raise AppError("NOT_FOUND", "Video sumber project tidak ditemukan.", status=404)

    box = fc_pipeline.detect_facecam_box(video, start, end)
    if box is not None:
        projects.update_project(engine, project_id, {"facecam_box": box})
    return {"facecam_box": box}


@router.post("/{project_id}/rerender-all", response_model=RerenderAllOut)
def rerender_all_route(project_id: str, engine: Engine = Depends(get_engine_dep)) -> dict:
    from sqlmodel import select
    from app.db.engine import session_scope
    from app.db.tables import Clip
    from app.worker import queue

    project, _ = projects.get_project(engine, project_id)
    storage.ensure_source_available(project)
    queued: list[str] = []
    with session_scope(engine) as s:
        rows = list(
            s.exec(
                select(Clip).where(
                    Clip.project_id == project_id,
                    Clip.status == "rendered",
                    Clip.needs_rerender == True,  # noqa: E712
                )
            ).all()
        )
        for clip in rows:
            queue.enqueue(s, "render", clip.project_id, clip.id)
            queued.append(clip.id)
    return {"queued": queued}
