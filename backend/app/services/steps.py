"""SQLite-backed job step recorder, stale/terminal cleanup, step queries, and ETA helpers."""
import copy
import time
from collections.abc import Callable
from datetime import datetime, timedelta, timezone
from typing import Any

from sqlalchemy import and_, func, or_, text, update
from sqlmodel import Session, col, select

from app.core.steps import STEP_STATUSES, StepHandle, StepRecorder
from app.db.tables import Clip, Job, JobStep, Project, utcnow

ETA_WINDOW_HOURS = 24
ETA_MIN_ELAPSED_SEC = 15.0


def _validate_closed_status(status: str) -> None:
    if status not in STEP_STATUSES or status == "running":
        raise ValueError(f"Status penutupan langkah tidak valid: {status!r}")


def _touch_job(session: Session, job_id: str, now_utc: datetime) -> None:
    session.exec(
        update(Job)
        .where(Job.id == job_id)
        .values(last_progress_at=now_utc)
        .execution_options(synchronize_session="evaluate")
    )


class _DbStepHandle:
    def __init__(
        self,
        session: Session,
        step: JobStep,
        clock: Callable[[], float],
        min_interval: float,
    ) -> None:
        self._session = session
        self._step = step
        self._clock = clock
        self._min_interval = min_interval
        self._label: str = step.label
        self._detail: dict[str, Any] = {}
        self._last_write: float | None = None
        self._first_token_at: float | None = None
        self._first_token_count: int = 0
        self._ended: bool = False

    def _should_flush(self, now: float) -> bool:
        return self._last_write is None or (now - self._last_write) >= self._min_interval

    def _flush(self, now: float) -> None:
        now_utc = utcnow()
        self._step.label = self._label
        self._step.detail = copy.deepcopy(self._detail) if self._detail else None
        self._session.add(self._step)
        _touch_job(self._session, self._step.job_id, now_utc)
        self._session.commit()
        self._last_write = now

    def activity(self, name: str) -> None:
        if self._ended:
            return
        self._step.activity = name
        self._flush(self._clock())

    def update(self, **detail: Any) -> None:
        if self._ended:
            return
        if isinstance(detail.get("label"), str):
            self._label = detail.pop("label")
        if detail:
            self._detail.update(copy.deepcopy(detail))
        now = self._clock()
        if self._should_flush(now):
            self._flush(now)

    def tokens(self, count: int) -> None:
        if self._ended:
            return
        now = self._clock()
        self._detail["tokens"] = count
        if self._first_token_at is None:
            self._first_token_at = now
            self._first_token_count = count
            self._step.activity = "writing"
            self._flush(now)
            return
        elapsed = now - self._first_token_at
        if elapsed > 0:
            self._detail["tok_per_sec"] = round((count - self._first_token_count) / elapsed, 1)
        if self._should_flush(now):
            self._flush(now)

    def end(self, status: str = "done", **detail: Any) -> None:
        if self._ended:
            return
        _validate_closed_status(status)
        if detail:
            self._detail.update(copy.deepcopy(detail))
        self._step.status = status
        self._step.finished_at = utcnow()
        self._step.activity = None
        self._flush(self._clock())
        self._ended = True


class DbStepRecorder:
    """Persist stage steps for a job into `job_step`, throttling repeated updates."""

    def __init__(
        self,
        session: Session,
        job_id: str,
        project_id: str,
        stage: str,
        *,
        clock: Callable[[], float] = time.monotonic,
        min_interval: float = 1.0,
    ) -> None:
        self._session = session
        self._job_id = job_id
        self._project_id = project_id
        self._stage = stage
        self._clock = clock
        self._min_interval = min_interval

    def begin(
        self,
        key: str,
        label: str,
        *,
        part: int | None = None,
        total_parts: int | None = None,
    ) -> StepHandle:
        max_seq = self._session.exec(
            select(func.coalesce(func.max(JobStep.seq), 0)).where(JobStep.job_id == self._job_id)
        ).one()
        now_utc = utcnow()
        step = JobStep(
            job_id=self._job_id,
            project_id=self._project_id,
            stage=self._stage,
            seq=int(max_seq) + 1,
            key=key,
            label=label,
            part=part,
            total_parts=total_parts,
            status="running",
            started_at=now_utc,
            finished_at=None,
            activity=None,
            detail=None,
        )
        self._session.add(step)
        _touch_job(self._session, self._job_id, now_utc)
        self._session.commit()
        return _DbStepHandle(self._session, step, self._clock, self._min_interval)


def close_open(
    session: Session,
    job_id: str,
    status: str,
    *,
    finished_at: datetime | None = None,
    commit: bool = True,
) -> int:
    """Close all `running` steps for `job_id` with `status` and return the number of rows updated."""
    _validate_closed_status(status)
    res = session.exec(
        update(JobStep)
        .where(JobStep.job_id == job_id, JobStep.status == "running")
        .values(
            status=status,
            finished_at=finished_at or utcnow(),
            activity=None,
        )
        .execution_options(synchronize_session="evaluate")
    )
    if commit:
        session.commit()
    return int(res.rowcount or 0)


def _utc(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def latest_steps_by_stage(
    session: Session,
    project_id: str,
    stage: str | None = None,
) -> dict[str, list[JobStep]]:
    """Per stage, return rows from the latest `process` job that has rows for that stage, ordered by `seq`."""
    stmt = (
        select(JobStep)
        .join(Job, JobStep.job_id == Job.id)
        .where(Job.type == "process", JobStep.project_id == project_id)
    )
    if stage is not None:
        stmt = stmt.where(JobStep.stage == stage)
    stmt = stmt.order_by(col(Job.created_at).desc(), text("job.rowid DESC"), col(JobStep.seq).asc())

    chosen_job: dict[str, str] = {}
    grouped: dict[str, list[JobStep]] = {}
    for step in session.exec(stmt).all():
        job_id = chosen_job.get(step.stage)
        if job_id is None:
            chosen_job[step.stage] = step.job_id
            grouped[step.stage] = [step]
        elif job_id == step.job_id:
            grouped[step.stage].append(step)
    return grouped


def _serialize_step(row: JobStep, detail: dict[str, Any] | None) -> dict[str, Any]:
    return {
        "id": row.id,
        "job_id": row.job_id,
        "project_id": row.project_id,
        "stage": row.stage,
        "seq": row.seq,
        "key": row.key,
        "label": row.label,
        "part": row.part,
        "total_parts": row.total_parts,
        "status": row.status,
        "started_at": row.started_at,
        "finished_at": row.finished_at,
        "activity": row.activity,
        "detail": detail,
    }


def serialize_steps(rows: list[JobStep]) -> list[dict[str, Any]]:
    """Serialize `JobStep` rows with deep-copied `detail`, without mutating ORM objects."""
    return [
        _serialize_step(row, copy.deepcopy(row.detail) if row.detail is not None else None)
        for row in rows
    ]


def _eligible_clip_spans(clips: list[Clip]) -> list[tuple[str, list[tuple[float, float]]]]:
    eligible: list[tuple[str, list[tuple[float, float]]]] = []
    for clip in sorted(clips, key=lambda c: (c.rank, c.id)):  # a copy ranks last, so a tie goes to its original
        if clip.origin != "ai" or clip.status == "rejected":
            continue
        spans: list[tuple[float, float]] = []
        for piece in clip.pieces or []:
            if isinstance(piece, dict):
                ps, pe = piece.get("start"), piece.get("end")
            else:
                ps, pe = getattr(piece, "start", None), getattr(piece, "end", None)
            if ps is None or pe is None:
                continue
            try:
                ps_f, pe_f = float(ps), float(pe)
            except (TypeError, ValueError):
                continue
            if pe_f > ps_f:
                spans.append((ps_f, pe_f))
        if spans:
            eligible.append((clip.id, spans))
    return eligible


def _match_candidate(
    cand: dict[str, Any],
    eligible: list[tuple[str, list[tuple[float, float]]]],
) -> str | None:
    cs, ce = cand.get("start"), cand.get("end")
    if cs is None or ce is None:
        return None
    try:
        cand_start, cand_end = float(cs), float(ce)
    except (TypeError, ValueError):
        return None
    if cand_end <= cand_start:
        return None

    best_clip_id: str | None = None
    best_rank: tuple[float, float] | None = None
    for clip_id, spans in eligible:
        for p_start, p_end in spans:
            inter = max(0.0, min(cand_end, p_end) - max(cand_start, p_start))
            shorter = min(cand_end - cand_start, p_end - p_start)
            if shorter > 0.0:
                ratio = inter / shorter
                if ratio >= 0.5:
                    rank = (-inter, -ratio)
                    if best_rank is None or rank < best_rank:
                        best_rank = rank
                        best_clip_id = clip_id
    return best_clip_id


def mark_chosen(rows: list[JobStep], clips: list[Clip]) -> list[dict[str, Any]]:
    """Serialize steps and annotate `detail.candidates` with `chosen` and `clip_id` at read time."""
    eligible = _eligible_clip_spans(clips)
    out: list[dict[str, Any]] = []
    for row in rows:
        detail = copy.deepcopy(row.detail) if row.detail is not None else None
        if isinstance(detail, dict) and isinstance(detail.get("candidates"), list):
            for cand in detail["candidates"]:
                if not isinstance(cand, dict):
                    continue
                clip_id = _match_candidate(cand, eligible)
                cand["chosen"] = clip_id is not None
                cand["clip_id"] = clip_id
        out.append(_serialize_step(row, detail))
    return out


def _compute_eta(
    job: Job,
    active_step: JobStep | None,
    done_durations_by_key: dict[str, list[float]],
    max_clips: int | None,
    now_utc: datetime,
) -> float | None:
    if job.status != "running" or not job.stage:
        return None

    if (
        active_step is not None
        and active_step.part is not None
        and active_step.total_parts is not None
        and active_step.total_parts > 0
    ):
        durations = done_durations_by_key.get(active_step.key)
        if not durations:
            return None
        avg = sum(durations) / len(durations)
        started = _utc(active_step.started_at)
        elapsed_active = max(0.0, (now_utc - started).total_seconds()) if started is not None else 0.0
        remaining_parts = max(0, active_step.total_parts - active_step.part)
        remaining = remaining_parts * avg + max(0.0, avg - elapsed_active)
        if job.stage == "moments" and active_step.key == "moments.window":
            mat_durations = done_durations_by_key.get("moments.materials")
            if mat_durations and max_clips:
                avg_mat = sum(mat_durations) / len(mat_durations)
                remaining += max(0, max_clips) * avg_mat
        return max(0.0, float(remaining))

    stage_start = _utc(job.stage_started_at or job.started_at)
    if stage_start is None:
        return None
    elapsed = max(0.0, (now_utc - stage_start).total_seconds())
    p = float(job.progress or 0.0)
    if elapsed >= ETA_MIN_ELAPSED_SEC and p > 0.0:
        return max(0.0, elapsed * (1.0 - p) / p)
    return None


def _build_current_step(job: Job, step: JobStep, eta_val: float | None) -> dict[str, Any]:
    detail = step.detail if isinstance(step.detail, dict) else {}
    return {
        "stage": step.stage,
        "label": step.label,
        "activity": step.activity,
        "part": step.part,
        "total_parts": step.total_parts,
        "eta_sec": eta_val,
        "last_update_at": _utc(job.last_progress_at or step.started_at),
        "tokens": detail.get("tokens"),
        "tok_per_sec": detail.get("tok_per_sec"),
    }


def eta_sec(session: Session, project_id: str, job: Job, now: datetime) -> float | None:
    """Estimate remaining seconds for the active stage of `job`, or `None` before reliable data exists."""
    now_utc = _utc(now)
    assert now_utc is not None
    if job.status != "running" or not job.stage:
        return None

    active_step = session.exec(
        select(JobStep)
        .where(
            JobStep.job_id == job.id,
            JobStep.stage == job.stage,
            JobStep.status == "running",
        )
        .order_by(col(JobStep.seq).desc())
    ).first()

    done_durations_by_key: dict[str, list[float]] = {}
    max_clips: int | None = None
    if (
        active_step is not None
        and active_step.part is not None
        and active_step.total_parts is not None
        and active_step.total_parts > 0
    ):
        cutoff = now_utc - timedelta(hours=ETA_WINDOW_HOURS)
        keys = [active_step.key]
        if job.stage == "moments" and active_step.key == "moments.window":
            keys.append("moments.materials")
        done_rows = session.exec(
            select(JobStep).where(
                JobStep.project_id == project_id,
                col(JobStep.key).in_(keys),
                JobStep.status == "done",
                col(JobStep.started_at).is_not(None),
                col(JobStep.finished_at).is_not(None),
                col(JobStep.finished_at) >= cutoff,
            )
        ).all()
        for row in done_rows:
            started = _utc(row.started_at)
            finished = _utc(row.finished_at)
            if started is None or finished is None or finished < cutoff:
                continue
            done_durations_by_key.setdefault(row.key, []).append(max(0.0, (finished - started).total_seconds()))

        if job.stage == "moments" and active_step.key == "moments.window" and done_durations_by_key.get("moments.materials"):
            proj = session.get(Project, project_id)
            max_clips = proj.max_clips if proj is not None else None

    return _compute_eta(job, active_step, done_durations_by_key, max_clips, now_utc)


def current_step(session: Session, job: Job, now: datetime) -> dict[str, Any] | None:
    """Return summary dict of `job`'s latest `running` step with `eta_sec`, or `None` if none is running."""
    if job.status != "running":
        return None
    step = session.exec(
        select(JobStep)
        .where(JobStep.job_id == job.id, JobStep.status == "running")
        .order_by(col(JobStep.seq).desc())
    ).first()
    if step is None:
        return None
    project_id = job.project_id or step.project_id
    return _build_current_step(job, step, eta_sec(session, project_id, job, now))


def current_steps_for_jobs(
    session: Session,
    active_jobs: dict[str, Job],
    now: datetime,
    *,
    max_clips_by_project: dict[str, int] | None = None,
) -> dict[str, dict[str, Any]]:
    """Batch-build `current_step` summaries for `active_jobs` using at most one SQL query on `job_step`."""
    running_jobs = {pid: job for pid, job in active_jobs.items() if job.status == "running"}
    if not running_jobs:
        return {}
    running_job_ids = [job.id for job in running_jobs.values()]
    running_project_ids = list({job.project_id or pid for pid, job in running_jobs.items()})
    now_utc = _utc(now)
    assert now_utc is not None
    cutoff = now_utc - timedelta(hours=ETA_WINDOW_HOURS)

    rows = session.exec(
        select(JobStep).where(
            col(JobStep.project_id).in_(running_project_ids),
            or_(
                and_(
                    col(JobStep.job_id).in_(running_job_ids),
                    JobStep.status == "running",
                ),
                and_(
                    JobStep.status == "done",
                    col(JobStep.started_at).is_not(None),
                    col(JobStep.finished_at).is_not(None),
                    col(JobStep.finished_at) >= cutoff,
                ),
            ),
        )
    ).all()

    running_by_job: dict[str, JobStep] = {}
    running_by_job_stage: dict[tuple[str, str], JobStep] = {}
    done_by_project: dict[str, dict[str, list[float]]] = {}
    for row in rows:
        if row.status == "running":
            prev = running_by_job.get(row.job_id)
            if prev is None or row.seq > prev.seq:
                running_by_job[row.job_id] = row
            prev_st = running_by_job_stage.get((row.job_id, row.stage))
            if prev_st is None or row.seq > prev_st.seq:
                running_by_job_stage[(row.job_id, row.stage)] = row
        elif row.status == "done":
            started = _utc(row.started_at)
            finished = _utc(row.finished_at)
            if started is None or finished is None or finished < cutoff:
                continue
            done_by_project.setdefault(row.project_id, {}).setdefault(row.key, []).append(
                max(0.0, (finished - started).total_seconds())
            )

    clips_map = max_clips_by_project or {}
    out: dict[str, dict[str, Any]] = {}
    for pid, job in running_jobs.items():
        step = running_by_job.get(job.id)
        if step is None:
            continue
        proj_id = job.project_id or pid
        eta_step = running_by_job_stage.get((job.id, job.stage)) if job.stage else None
        eta_val = _compute_eta(
            job,
            eta_step,
            done_by_project.get(proj_id, {}),
            clips_map.get(proj_id),
            now_utc,
        )
        out[pid] = _build_current_step(job, step, eta_val)
    return out


class _FormatFallbackDict(dict[str, Any]):
    def __missing__(self, key: str) -> str:
        return "{" + key + "}"


class PhaseStepCallback:
    """Progress callback adapter that opens/closes `StepHandle` rows per `(phase, part)`."""

    def __init__(
        self,
        recorder: StepRecorder,
        labels: dict[str, str],
        *,
        key_prefix: str,
        initial_handle: StepHandle | None = None,
        end_status: Callable[[str, int | None, dict[str, Any]], str] | None = None,
    ) -> None:
        self._recorder = recorder
        self._labels = dict(labels)
        self._key_prefix = key_prefix
        self._initial_handle = initial_handle
        self._end_status = end_status
        self._current_key: tuple[str, int | None] | None = None
        self._current_handle: StepHandle | None = None
        self._current_detail: dict[str, Any] = {}

    def _format_label(self, phase: str, part: int | None, total_parts: int | None, extra: dict[str, Any]) -> str:
        template = self._labels.get(phase, phase)
        ctx: dict[str, Any] = dict(extra)
        ctx["phase"] = phase
        if part is not None:
            ctx["part"] = part
        if total_parts is not None:
            ctx["total_parts"] = total_parts
            ctx["total"] = total_parts
        return template.format_map(_FormatFallbackDict(ctx))

    def _resolve_status(self, status: str) -> str:
        if status == "done" and self._end_status is not None and self._current_key is not None:
            phase, part = self._current_key
            return self._end_status(phase, part, dict(self._current_detail))
        return status

    def close_initial(self, status: str = "done") -> None:
        if self._initial_handle is not None:
            self._initial_handle.end(status)
            self._initial_handle = None

    def close(self, status: str = "done") -> None:
        self.close_initial(status)
        if self._current_handle is not None:
            self._current_handle.end(self._resolve_status(status))
            self._current_handle = None
            self._current_key = None
            self._current_detail = {}

    def __call__(self, frac: float, detail: dict[str, Any] | None = None) -> None:
        if not detail:
            return
        phase = detail.get("phase")
        if not isinstance(phase, str) or not phase:
            return

        raw_part = detail.get("part")
        part = int(raw_part) if raw_part is not None else None
        raw_total = detail.get("total_parts")
        total_parts = int(raw_total) if raw_total is not None else None
        extra = {k: v for k, v in detail.items() if k not in ("phase", "part", "total_parts")}

        step_key = (phase, part)
        if step_key != self._current_key:
            self.close("done")
            label = self._format_label(phase, part, total_parts, extra)
            self._current_key = step_key
            self._current_detail = {}
            self._current_handle = self._recorder.begin(
                f"{self._key_prefix}.{phase}",
                label,
                part=part,
                total_parts=total_parts,
            )

        if extra and self._current_handle is not None:
            self._current_detail.update(copy.deepcopy(extra))
            self._current_handle.update(**extra)


def phase_steps(
    recorder: StepRecorder,
    labels: dict[str, str],
    *,
    key_prefix: str,
    initial_handle: StepHandle | None = None,
    end_status: Callable[[str, int | None, dict[str, Any]], str] | None = None,
) -> PhaseStepCallback:
    """Wrap a `(frac, detail)` progress callback to record one `StepHandle` per `(phase, part)`."""
    return PhaseStepCallback(
        recorder,
        labels,
        key_prefix=key_prefix,
        initial_handle=initial_handle,
        end_status=end_status,
    )
