"""The `render` job: one approved v2 clip -> ``final.mp4`` + ``captions.txt`` via the v2 renderer."""
import logging
from collections.abc import Callable
from dataclasses import replace
from pathlib import Path

from sqlalchemy import Engine
from sqlmodel import Session

from app.core.config import Settings, get_settings
from app.core.errors import AppError
from app.core.fs import atomic_write_text
from app.db.tables import Clip, Job, Project, utcnow
from app.domain.bumper import opens_with_cover
from app.domain.cover import cover_in_video, video_label_text
from app.domain.fonts import FONTS_DIR
from app.domain.render_spec import DiskSourceResolver, clip_output_dir, compose_render_spec
from app.domain.style import deep_merge, default_style
from app.pipeline.render import _probe
from app.pipeline.render_v2 import render_clip_v2
from app.services.bumper_render import check_bumpers, render_bumpers, render_with_bumpers
from app.services.clip_captions import clip_captions_text
from app.services.clip_sound import resolve_audio_mix
from app.services.cover import cover_for_render, publish_cover
from app.services.styles import clip_base_style
from app.worker import queue
from app.worker.process import to_app_error

log = logging.getLogger("kliplah.render")

RENDERABLE = ("ready", "approved", "rendered", "render_failed")  # rendered = re-render, render_failed = manual retry
PROGRESS_STEP = 0.01

Render = Callable[..., Path]


def _set_clip(session: Session, clip: Clip, **fields) -> None:
    for k, v in fields.items():
        setattr(clip, k, v)
    clip.updated_at = utcnow()
    session.add(clip)
    session.commit()


def _stored_now(engine: Engine, clip: Clip) -> tuple[str, dict | None]:
    """Label text and bumpers as they are in the database now, whatever the render session has cached."""
    with Session(engine) as s:
        stored = s.get(Clip, clip.id)
        label = video_label_text(clip, s.get(Project, clip.project_id) if clip.project_id else None)
        return label, stored.bumpers if stored is not None else None


def _progress_writer(engine: Engine, job_id: str, duration: float) -> Callable[[float], None]:
    """ffmpeg reports output seconds from a reader thread: write the fraction with its own session, throttled."""
    last = {"value": -1.0}

    def on_progress(seconds: float) -> None:
        frac = min(max(seconds / duration, 0.0), 1.0) if duration > 0 else 0.0
        if frac - last["value"] < PROGRESS_STEP:
            return
        last["value"] = frac
        try:  # best-effort: raising here would kill ffmpeg's reader thread and look like a stall
            with Session(engine) as s:
                queue.set_progress(s, job_id, "render", round(frac, 3))
        except Exception as e:
            log.warning("progress render job %s tidak tersimpan: %s", job_id, e)

    return on_progress


def run_render_job(
    engine: Engine,
    job_id: str,
    render: Render = render_clip_v2,
    *,
    settings: Settings | None = None,
    probe: Callable[[Path], dict] | None = None,
) -> None:
    """Render the claimed job's clip via v2. Ends succeeded, failed, or queued again for a retry."""
    settings = settings or get_settings()
    with Session(engine, expire_on_commit=False) as session:
        job = session.get(Job, job_id)
        if job is None or job.clip_id is None:
            raise AppError("NOT_FOUND", f"Job {job_id} tidak ditemukan", status=404)
        clip = session.get(Clip, job.clip_id)
        if clip is None:
            queue.fail_job(session, job_id, AppError("NOT_FOUND", f"Klip {job.clip_id} tidak ditemukan", status=404))
            return
        if clip.status not in RENDERABLE:
            queue.fail_job(
                session,
                job_id,
                AppError(
                    "INVALID_STATE",
                    f"Klip berstatus '{clip.status}' tidak bisa dirender; setujui klip dulu.",
                    status=409,
                ),
            )
            return

        try:
            if clip.status != "rendering":
                job.resume_cursor = {**(job.resume_cursor or {}), "prev_clip_status": clip.status}
                session.add(job)
            started_with = _stored_now(engine, clip)
            _set_clip(session, clip, status="rendering")
            queue.set_progress(session, job_id, "render", 0.0)
            style_base = deep_merge(default_style(), clip_base_style(session, clip) or {})
            effective_probe = probe or _probe

            resolver = DiskSourceResolver(session, settings, probe=effective_probe)
            out_dir = clip_output_dir(clip, settings)
            spec = compose_render_spec(
                clip,
                style_base,
                resolver,
                settings,
                session=session,
                ass_path=out_dir / "subs.ass",
            )
            spec = replace(spec, audio_mix=resolve_audio_mix(clip, spec, session, settings))
            bumpers = check_bumpers(clip)
            cover = cover_for_render(session, settings, clip)
            if cover is not None and opens_with_cover(clip):
                spec = replace(spec, cover_path=cover.path)
            on_progress = _progress_writer(engine, job_id, spec.duration)
            if clip.bumpers is None:
                out = render(spec, out_dir, on_progress=on_progress)
            else:
                flash = cover.path if cover is not None and cover_in_video(clip.cover) else None
                parts = render_bumpers(session, settings, clip, bumpers, flash)
                out = render_with_bumpers(render, spec, out_dir, parts, on_progress=on_progress)
            publish_cover(cover, out_dir)
            atomic_write_text(out_dir / "captions.txt", clip_captions_text(engine, clip))
            _set_clip(session, clip, status="rendered", output_path=str(out), needs_rerender=False)
            if _stored_now(engine, clip) != started_with:  # changed while rendering: the video has the old name
                _set_clip(session, clip, needs_rerender=True)
            queue.finish_job(session, job_id)
        except Exception as e:
            log.exception("render job %s failed", job_id)
            session.rollback()
            queue.fail_job(session, job_id, to_app_error(e))
            refreshed_job = session.get(Job, job_id, populate_existing=True)
            retrying = refreshed_job.status == "queued"
            clip = session.get(Clip, clip.id, populate_existing=True)
            if retrying:
                prev = (refreshed_job.resume_cursor or {}).get("prev_clip_status")
                target_status = prev if prev in RENDERABLE else "approved"
            else:
                target_status = "render_failed"
            # output_path is kept: a failed re-render leaves the previous final.mp4 valid in place
            _set_clip(session, clip, status=target_status)
