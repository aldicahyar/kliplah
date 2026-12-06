"""SQLite job queue shared by the API process (enqueue) and the single worker process.

Every function commits its own change before returning so another process sees it.
`resume_cursor` is a JSON column without mutation tracking: always assign a new dict.
"""
from datetime import datetime, timedelta, timezone

from sqlalchemy import case, update
from sqlmodel import Session, select

from app.core.errors import AppError
from app.db.tables import Job, Project
from app.services.steps import close_open

MAX_ATTEMPTS = 4  # 1 run + 3 retries (spec 8: delays 1, 2, 4 s)
ACTIVE_STATUSES = ("queued", "running")


def now() -> datetime:
    """Timezone-aware UTC clock; tests monkeypatch `app.worker.queue.now`."""
    return datetime.now(timezone.utc)


def _get(session: Session, job_id: str) -> Job:
    job = session.get(Job, job_id, populate_existing=True)
    if job is None:
        raise AppError("NOT_FOUND", f"Job {job_id} tidak ditemukan", status=404)
    return job


def enqueue(session: Session, type: str, project_id: str, clip_id: str | None = None) -> Job:
    """Add a job; an active (queued/running) job for the same (type, project_id, clip_id) is returned as-is."""
    clip_match = Job.clip_id.is_(None) if clip_id is None else Job.clip_id == clip_id
    existing = session.exec(
        select(Job)
        .where(Job.type == type, Job.project_id == project_id, clip_match, Job.status.in_(ACTIVE_STATUSES))
        .order_by(Job.created_at)
        .execution_options(populate_existing=True)
    ).first()
    if existing is not None:
        return existing
    job = Job(type=type, project_id=project_id, clip_id=clip_id, status="queued", created_at=now())
    session.add(job)
    session.commit()
    return job
    return job


def _is_due(job: Job, current: datetime) -> bool:
    """False while the job's retry backoff (`resume_cursor["not_before"]`) is still in the future."""
    raw = (job.resume_cursor or {}).get("not_before")
    return not raw or datetime.fromisoformat(raw) <= current


def claim_next(session: Session, project_id: str | None = None, *, allow_render: bool = True) -> Job | None:
    """Atomically claim the next runnable job: render first, then oldest created_at.

    `project_id` limits the claim to that project's jobs (the synchronous CLI), keeping the same order.
    When `allow_render` is False, queued render jobs are skipped while non-render jobs still run.
    """
    query = select(Job).where(Job.status == "queued")
    if project_id is not None:
        query = query.where(Job.project_id == project_id)
    if not allow_render:
        query = query.where(Job.type != "render")
    candidates = session.exec(
        query
        .order_by(case((Job.type == "render", 0), else_=1), Job.created_at)
        .execution_options(populate_existing=True)
    ).all()
    current = now()
    for cand in candidates:
        if not _is_due(cand, current):
            continue
        result = session.exec(
            update(Job)
            .where(Job.id == cand.id, Job.status == "queued")
            .values(
                status="running",
                started_at=current,
                stage_started_at=current,
                last_progress_at=current,
                attempts=Job.attempts + 1,
            )
            .execution_options(synchronize_session=False)
        )
        session.commit()
        if result.rowcount == 1:
            return _get(session, cand.id)
    return None


def has_queued_render(session: Session, *, allow_render: bool = True) -> bool:
    """True if a queued render job is claimable now (backed-off renders and paused queues are ignored)."""
    if not allow_render:
        return False
    renders = session.exec(
        select(Job).where(Job.status == "queued", Job.type == "render")
        .execution_options(populate_existing=True)
    ).all()
    current = now()
    return any(_is_due(job, current) for job in renders)


def recover_stale(session: Session) -> int:
    """Return `running` jobs left by a dead worker to `queued`, keeping stage and resume_cursor.

    Jobs that already had `cancel_requested_at` set are finalized as `cancelled` (along with their
    projects, except a `restore` job's project, which `restore.settle_stuck_restores` returns to
    `archived`) instead of being re-queued. A crash is not an error, so the attempt consumed by the
    interrupted claim for re-queued jobs is given back (floor 0).
    """
    current = now()
    running_rows = session.exec(
        select(Job.id, Job.project_id, Job.type, Job.cancel_requested_at).where(Job.status == "running")
    ).all()
    cancelled_job_ids = [jid for jid, _, _, cancel_at in running_rows if cancel_at is not None]
    cancelled_project_ids = [
        pid
        for _, pid, jtype, cancel_at in running_rows
        if cancel_at is not None and jtype != "restore" and pid is not None
    ]
    interrupted_job_ids = [jid for jid, _, _, cancel_at in running_rows if cancel_at is None]

    for jid in cancelled_job_ids:
        close_open(session, jid, "cancelled", finished_at=current, commit=False)
    for jid in interrupted_job_ids:
        close_open(session, jid, "interrupted", finished_at=current, commit=False)

    session.exec(
        update(Job)
        .where(Job.status == "running", Job.cancel_requested_at.is_not(None))
        .values(status="cancelled", finished_at=current, progress_detail=None)
        .execution_options(synchronize_session=False)
    )
    if cancelled_project_ids:
        session.exec(
            update(Project)
            .where(Project.id.in_(cancelled_project_ids))
            .values(status="cancelled")
            .execution_options(synchronize_session=False)
        )
    result = session.exec(
        update(Job).where(Job.status == "running")
        .values(status="queued", attempts=case((Job.attempts > 0, Job.attempts - 1), else_=0))
        .execution_options(synchronize_session=False)
    )
    session.commit()
    return result.rowcount


def requeue(session: Session, job_id: str) -> None:
    """Put a yielding `running` job back to `queued` without consuming an attempt."""
    session.exec(
        update(Job).where(Job.id == job_id, Job.status == "running")
        .values(status="queued", attempts=Job.attempts - 1)
        .execution_options(synchronize_session=False)
    )
    session.commit()


def set_progress(session: Session, job_id: str, stage: str, progress: float, cursor: dict | None = None) -> None:
    """Update stage/progress; `cursor=None` keeps the existing resume_cursor."""
    job = _get(session, job_id)
    job.stage = stage
    job.progress = progress
    job.last_progress_at = now()
    if cursor is not None:
        job.resume_cursor = dict(cursor)
    session.add(job)
    session.commit()


def start_stage(session: Session, job_id: str, stage: str) -> None:
    """Start a pipeline stage, resetting progress and progress_detail while refreshing stage timestamps."""
    job = _get(session, job_id)
    t = now()
    job.stage = stage
    job.progress = 0.0
    job.stage_started_at = t
    job.last_progress_at = t
    job.progress_detail = None
    session.add(job)
    session.commit()


def set_progress_detail(session: Session, job_id: str, detail: dict | None) -> None:
    """Update sub-stage progress detail metadata and bump `last_progress_at`."""
    job = _get(session, job_id)
    job.progress_detail = dict(detail) if detail is not None else None
    job.last_progress_at = now()
    session.add(job)
    session.commit()


def finish_job(session: Session, job_id: str) -> None:
    job = _get(session, job_id)
    job.status = "succeeded"
    job.progress = 1.0
    job.finished_at = now()
    session.add(job)
    session.commit()


def fail_job(session: Session, job_id: str, err: AppError) -> None:
    """Retryable errors are retried up to 3 times (1, 2, 4 s); the 4th failed attempt is `failed`."""
    job = _get(session, job_id)
    current = now()
    close_open(session, job_id, "failed", finished_at=current, commit=False)
    if err.retryable and job.attempts < MAX_ATTEMPTS:
        delay = 2 ** max(job.attempts - 1, 0)
        job.status = "queued"
        job.resume_cursor = {**(job.resume_cursor or {}),
                             "not_before": (current + timedelta(seconds=delay)).isoformat()}
    else:
        job.status = "failed"
        job.error_code = err.code
        job.error_message = err.message
        job.finished_at = current
    session.add(job)
    session.commit()


def request_cancel(session: Session, job_id: str) -> None:
    """Record cooperative cancellation timestamp once (idempotent)."""
    _get(session, job_id)
    session.exec(
        update(Job)
        .where(Job.id == job_id, Job.cancel_requested_at.is_(None))
        .values(cancel_requested_at=now())
        .execution_options(synchronize_session=False)
    )
    session.commit()


def is_cancel_requested(session: Session, job_id: str) -> bool:
    """Read `cancel_requested_at` directly from SQLite, bypassing the session's ORM identity cache."""
    val = session.exec(select(Job.cancel_requested_at).where(Job.id == job_id)).first()
    return val is not None


def mark_cancelled(session: Session, job_id: str) -> None:
    """Finalize a cancelled job, close open steps, and clear volatile progress detail."""
    job = _get(session, job_id)
    current = now()
    job.status = "cancelled"
    job.finished_at = current
    job.progress_detail = None
    close_open(session, job_id, "cancelled", finished_at=current, commit=False)
    session.add(job)
    session.commit()


def cancel_if_queued(session: Session, job_id: str) -> bool:
    """Atomically cancel a job only if it is still `queued`; returns True when cancelled."""
    res = session.exec(
        update(Job)
        .where(Job.id == job_id, Job.status == "queued")
        .values(status="cancelled", finished_at=now(), progress_detail=None)
        .execution_options(synchronize_session=False)
    )
    session.commit()
    return res.rowcount == 1
