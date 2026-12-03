"""Render queue inspection and ETA statistics."""
from datetime import datetime, timezone

from sqlalchemy import Engine, func
from sqlmodel import select

from app.db.engine import session_scope
from app.db.tables import Clip, Job
from app.services.settings_store import is_render_paused

FALLBACK_MIN_SEC = 14
FALLBACK_MAX_SEC = 70
MIN_VALID_RENDER_SEC = 1.0
MAX_VALID_RENDER_SEC = 600.0
SAMPLE_WINDOW = 30


def _to_utc(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def render_queue_status(engine: Engine) -> dict:
    """Return current render queue pause state, counts, and historical render duration average."""
    with session_scope(engine) as s:
        paused = is_render_paused(s)
        queued_count = int(
            s.exec(select(func.count()).select_from(Job).where(Job.type == "render", Job.status == "queued")).one()
        )
        running_job = s.exec(
            select(Job).where(Job.type == "render", Job.status == "running").order_by(Job.started_at.desc())
        ).first()
        running_count = int(
            s.exec(select(func.count()).select_from(Job).where(Job.type == "render", Job.status == "running")).one()
        )
        ready_count = int(
            s.exec(select(func.count()).select_from(Clip).where(Clip.status.in_(("ready", "approved")))).one()
        )

        recent_jobs = s.exec(
            select(Job)
            .where(
                Job.type == "render",
                Job.status == "succeeded",
                Job.started_at.is_not(None),
                Job.finished_at.is_not(None),
            )
            .order_by(Job.finished_at.desc(), Job.created_at.desc())
            .limit(SAMPLE_WINDOW)
        ).all()

        durations: list[float] = []
        for job in recent_jobs:
            if job.started_at is None or job.finished_at is None:
                continue
            dur = (_to_utc(job.finished_at) - _to_utc(job.started_at)).total_seconds()
            if MIN_VALID_RENDER_SEC <= dur <= MAX_VALID_RENDER_SEC:
                durations.append(dur)

        sample_count = len(durations)
        avg_render_sec = round(sum(durations) / sample_count, 1) if sample_count > 0 else None

        return {
            "paused": paused,
            "queued_count": queued_count,
            "running_count": running_count,
            "ready_count": ready_count,
            "running_clip_id": running_job.clip_id if running_job else None,
            "avg_render_sec": avg_render_sec,
            "sample_count": sample_count,
            "fallback_min_sec": FALLBACK_MIN_SEC,
            "fallback_max_sec": FALLBACK_MAX_SEC,
        }
