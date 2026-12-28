from datetime import datetime, timedelta, timezone

import pytest
from sqlmodel import Session, select

from app.core.config import Settings
from app.core.errors import AppError
from app.core.steps import NULL_STEPS
from app.db.engine import get_engine, init_db
from app.db.tables import Clip, Job, JobStep, Project
from app.services.steps import (
    DbStepRecorder,
    close_open,
    current_step,
    current_steps_for_jobs,
    eta_sec,
    latest_steps_by_stage,
    mark_chosen,
    phase_steps,
)
from app.worker import queue


class FakeClock:
    def __init__(self, t: float = 0.0):
        self.t = t

    def __call__(self) -> float:
        return self.t

    def advance(self, delta: float) -> None:
        self.t += delta


class QueueClock:
    def __init__(self, t: datetime):
        self.t = t

    def __call__(self) -> datetime:
        return self.t

    def advance(self, seconds: float) -> None:
        self.t = self.t + timedelta(seconds=seconds)


@pytest.fixture
def engine(tmp_path):
    eng = get_engine(Settings(_env_file=None, data_dir=tmp_path))
    init_db(eng)
    return eng


@pytest.fixture
def session(engine):
    with Session(engine, expire_on_commit=False) as s:
        yield s


@pytest.fixture
def project_and_job(session):
    project = Project(status="processing")
    session.add(project)
    session.flush()
    old_ts = datetime(2026, 1, 1, 0, 0, 0, tzinfo=timezone.utc)
    job = Job(type="process", project_id=project.id, status="running", last_progress_at=old_ts)
    session.add(job)
    session.commit()
    return project, job


def _steps(engine, job_id: str) -> list[JobStep]:
    with Session(engine) as s:
        return list(s.exec(select(JobStep).where(JobStep.job_id == job_id).order_by(JobStep.seq)).all())


def _job(engine, job_id: str) -> Job:
    with Session(engine) as s:
        row = s.get(Job, job_id)
        assert row is not None
        return row


def test_null_steps_is_noop():
    handle = NULL_STEPS.begin("moments.window", "Bagian 1 dari 2", part=1, total_parts=2)
    handle.activity("reading")
    handle.update(tokens=5)
    handle.tokens(10)
    handle.end("done", candidates=[])


def test_begin_update_end_writes_rows_and_touches_job(engine, session, project_and_job):
    project, job = project_and_job
    old_ts = job.last_progress_at
    assert old_ts is not None

    rec = DbStepRecorder(session, job.id, project.id, "moments")
    handle = rec.begin("moments.window", "Bagian 1 dari 2", part=1, total_parts=2)

    rows = _steps(engine, job.id)
    assert len(rows) == 1
    row = rows[0]
    assert row.job_id == job.id
    assert row.project_id == project.id
    assert row.stage == "moments"
    assert row.seq == 1
    assert row.key == "moments.window"
    assert row.label == "Bagian 1 dari 2"
    assert row.part == 1
    assert row.total_parts == 2
    assert row.status == "running"
    assert row.started_at.utcoffset() is not None
    assert row.finished_at is None
    assert row.activity is None
    assert row.detail is None

    after_begin = _job(engine, job.id).last_progress_at
    assert after_begin is not None and after_begin > old_ts

    # Reset last_progress_at to verify end() independently touches it.
    with Session(engine) as s:
        j = s.get(Job, job.id)
        assert j is not None
        j.last_progress_at = old_ts
        s.add(j)
        s.commit()

    handle.end("done", candidates=[])
    rows = _steps(engine, job.id)
    assert len(rows) == 1
    done_row = rows[0]
    assert done_row.status == "done"
    assert done_row.finished_at is not None
    assert done_row.activity is None
    assert done_row.detail == {"candidates": []}

    after_end = _job(engine, job.id).last_progress_at
    assert after_end is not None and after_end > old_ts


def test_seq_continues_from_existing_max_seq(engine, session, project_and_job):
    project, job = project_and_job
    other_job = Job(type="process", project_id=project.id, status="running")
    session.add(other_job)
    session.commit()

    rec_ingest = DbStepRecorder(session, job.id, project.id, "ingest")
    rec_ingest.begin("ingest.info", "Mengambil info video").end("done")
    rec_ingest.begin("ingest.download", "Mengunduh").end("done")

    rec_moments = DbStepRecorder(session, job.id, project.id, "moments")
    rec_moments.begin("moments.window", "Bagian 1 dari 1", part=1, total_parts=1)

    rec_other = DbStepRecorder(session, other_job.id, project.id, "ingest")
    rec_other.begin("ingest.info", "Mengambil info video")

    assert [s.seq for s in _steps(engine, job.id)] == [1, 2, 3]
    assert [s.seq for s in _steps(engine, other_job.id)] == [1]


def test_update_is_throttled_but_activity_and_end_always_write(engine, session, project_and_job):
    project, job = project_and_job
    clock = FakeClock(0.0)
    rec = DbStepRecorder(session, job.id, project.id, "moments", clock=clock, min_interval=1.0)

    handle = rec.begin("moments.window", "Bagian 1 dari 2", part=1, total_parts=2)
    handle.update(tokens=1)
    assert _steps(engine, job.id)[0].detail == {"tokens": 1}

    clock.advance(0.2)
    handle.update(tokens=2)
    assert _steps(engine, job.id)[0].detail == {"tokens": 1}

    clock.advance(0.1)
    handle.activity("checking")
    assert _steps(engine, job.id)[0].activity == "checking"

    handle.end("done")
    row = _steps(engine, job.id)[0]
    assert row.status == "done"
    assert row.activity is None
    assert row.finished_at is not None
    assert row.detail == {"tokens": 2}

    # Verify update flushes again once min_interval has elapsed.
    handle2 = rec.begin("moments.select", "Menyeleksi dan menggabungkan kandidat")
    handle2.update(count=1)
    assert _steps(engine, job.id)[1].detail == {"count": 1}
    clock.advance(1.0)
    handle2.update(count=2)
    assert _steps(engine, job.id)[1].detail == {"count": 2}


def test_tokens_switches_to_writing_and_computes_rate(engine, session, project_and_job):
    project, job = project_and_job
    clock = FakeClock(0.0)
    rec = DbStepRecorder(session, job.id, project.id, "moments", clock=clock, min_interval=1.0)

    handle = rec.begin("moments.window", "Bagian 1 dari 2", part=1, total_parts=2)
    handle.activity("reading")
    assert _steps(engine, job.id)[0].activity == "reading"

    handle.tokens(10)
    row = _steps(engine, job.id)[0]
    assert row.activity == "writing"
    assert row.detail == {"tokens": 10}

    clock.advance(0.2)
    handle.tokens(15)
    assert _steps(engine, job.id)[0].detail == {"tokens": 10}

    clock.advance(9.8)  # t = 10.0
    handle.tokens(30)
    row = _steps(engine, job.id)[0]
    assert row.activity == "writing"
    assert row.detail == {"tokens": 30, "tok_per_sec": 2.0}


def test_close_open_marks_running_steps(engine, session, project_and_job):
    project, job = project_and_job
    other_job = Job(type="process", project_id=project.id, status="running")
    session.add(other_job)
    session.commit()

    rec = DbStepRecorder(session, job.id, project.id, "moments")
    h1 = rec.begin("moments.window", "Bagian 1 dari 3", part=1, total_parts=3)
    h1.activity("reading")
    h2 = rec.begin("moments.window", "Bagian 2 dari 3", part=2, total_parts=3)
    h2.activity("writing")
    h3 = rec.begin("moments.window", "Bagian 3 dari 3", part=3, total_parts=3)
    h3.end("done")

    other_rec = DbStepRecorder(session, other_job.id, project.id, "ingest")
    other_rec.begin("ingest.info", "Mengambil info video")

    assert close_open(session, job.id, "interrupted") == 2
    assert close_open(session, job.id, "interrupted") == 0

    rows = _steps(engine, job.id)
    assert [r.status for r in rows] == ["interrupted", "interrupted", "done"]
    assert rows[0].activity is None and rows[0].finished_at is not None
    assert rows[1].activity is None and rows[1].finished_at is not None
    assert _steps(engine, other_job.id)[0].status == "running"


def test_recover_stale_interrupts_open_steps(engine, session, monkeypatch):
    qclock = QueueClock(datetime(2026, 12, 6, 10, 0, 0, tzinfo=timezone.utc))
    monkeypatch.setattr(queue, "now", qclock)

    p1 = Project(status="processing")
    p2 = Project(status="processing")
    session.add_all([p1, p2])
    session.commit()

    j_normal = queue.enqueue(session, "process", p1.id)
    j_cancel = queue.enqueue(session, "process", p2.id)
    queue.claim_next(session)
    queue.claim_next(session)
    queue.request_cancel(session, j_cancel.id)

    rec1 = DbStepRecorder(session, j_normal.id, p1.id, "moments")
    rec1.begin("moments.window", "Bagian 1 dari 2", part=1, total_parts=2).end("done")
    open1 = rec1.begin("moments.window", "Bagian 2 dari 2", part=2, total_parts=2)
    open1.activity("writing")

    rec2 = DbStepRecorder(session, j_cancel.id, p2.id, "moments")
    open2 = rec2.begin("moments.window", "Bagian 1 dari 1", part=1, total_parts=1)
    open2.activity("reading")

    qclock.advance(5)
    requeued = queue.recover_stale(session)
    assert requeued == 1

    assert _job(engine, j_normal.id).status == "queued"
    normal_steps = _steps(engine, j_normal.id)
    assert [s.status for s in normal_steps] == ["done", "interrupted"]
    assert normal_steps[1].activity is None
    assert normal_steps[1].finished_at == qclock()

    assert _job(engine, j_cancel.id).status == "cancelled"
    cancel_steps = _steps(engine, j_cancel.id)
    assert [s.status for s in cancel_steps] == ["cancelled"]
    assert cancel_steps[0].activity is None
    assert cancel_steps[0].finished_at == qclock()


def test_fail_job_and_cancel_close_steps(engine, session, monkeypatch):
    qclock = QueueClock(datetime(2026, 12, 6, 10, 0, 0, tzinfo=timezone.utc))
    monkeypatch.setattr(queue, "now", qclock)

    p1 = Project(status="processing")
    p2 = Project(status="processing")
    p3 = Project(status="processing")
    session.add_all([p1, p2, p3])
    session.commit()

    j_retry = queue.enqueue(session, "process", p1.id)
    j_fatal = queue.enqueue(session, "process", p2.id)
    j_cancel = queue.enqueue(session, "process", p3.id)
    queue.claim_next(session)
    queue.claim_next(session)
    queue.claim_next(session)

    h_retry = DbStepRecorder(session, j_retry.id, p1.id, "moments").begin("moments.window", "Bagian 1")
    h_retry.activity("reading")
    h_fatal = DbStepRecorder(session, j_fatal.id, p2.id, "moments").begin("moments.window", "Bagian 1")
    h_fatal.activity("writing")
    h_cancel = DbStepRecorder(session, j_cancel.id, p3.id, "moments").begin("moments.window", "Bagian 1")
    h_cancel.activity("checking")

    qclock.advance(10)
    queue.fail_job(session, j_retry.id, AppError("OLLAMA_UNAVAILABLE", "Ollama mati", retryable=True))
    assert _job(engine, j_retry.id).status == "queued"
    retry_step = _steps(engine, j_retry.id)[0]
    assert retry_step.status == "failed"
    assert retry_step.activity is None
    assert retry_step.finished_at == qclock()

    queue.fail_job(session, j_fatal.id, AppError("VIDEO_UNAVAILABLE", "Tidak tersedia", retryable=False))
    assert _job(engine, j_fatal.id).status == "failed"
    fatal_step = _steps(engine, j_fatal.id)[0]
    assert fatal_step.status == "failed"
    assert fatal_step.activity is None
    assert fatal_step.finished_at == qclock()

    queue.mark_cancelled(session, j_cancel.id)
    assert _job(engine, j_cancel.id).status == "cancelled"
    cancel_step = _steps(engine, j_cancel.id)[0]
    assert cancel_step.status == "cancelled"
    assert cancel_step.activity is None
    assert cancel_step.finished_at == qclock()


def test_latest_steps_by_stage_after_reanalyze(session):
    t0 = datetime(2026, 12, 6, 8, 0, 0, tzinfo=timezone.utc)
    project = Project(status="processing")
    session.add(project)
    session.flush()

    job_a = Job(type="process", project_id=project.id, status="succeeded", created_at=t0)
    job_b = Job(type="process", project_id=project.id, status="running", created_at=t0 + timedelta(minutes=5))
    # Same created_at as job_b, inserted later -> deterministic tie-break must pick job_b2 for translate if both had it;
    # also add a render job whose rows must never appear.
    job_render = Job(type="render", project_id=project.id, status="succeeded", created_at=t0 + timedelta(minutes=10))
    session.add_all([job_a, job_b, job_render])
    session.flush()

    session.add_all([
        JobStep(
            job_id=job_a.id, project_id=project.id, stage="ingest", seq=1,
            key="ingest.info", label="Mengambil info video", status="done", started_at=t0, finished_at=t0,
        ),
        JobStep(
            job_id=job_a.id, project_id=project.id, stage="ingest", seq=2,
            key="ingest.download", label="Mengunduh", status="done", started_at=t0, finished_at=t0,
        ),
        JobStep(
            job_id=job_a.id, project_id=project.id, stage="moments", seq=3,
            key="moments.window", label="Bagian 1 lama", part=1, total_parts=1,
            status="done", started_at=t0, finished_at=t0,
        ),
        JobStep(
            job_id=job_b.id, project_id=project.id, stage="moments", seq=1,
            key="moments.window", label="Bagian 1 baru", part=1, total_parts=2,
            status="done", started_at=t0 + timedelta(minutes=5), finished_at=t0 + timedelta(minutes=6),
        ),
        JobStep(
            job_id=job_b.id, project_id=project.id, stage="moments", seq=2,
            key="moments.window", label="Bagian 2 baru", part=2, total_parts=2,
            status="running", started_at=t0 + timedelta(minutes=6),
        ),
        JobStep(
            job_id=job_render.id, project_id=project.id, stage="prepare", seq=1,
            key="prepare.clip", label="Render bukan process", status="done", started_at=t0, finished_at=t0,
        ),
    ])
    session.commit()

    by_stage = latest_steps_by_stage(session, project.id)
    assert set(by_stage.keys()) == {"ingest", "moments"}
    assert [s.job_id for s in by_stage["ingest"]] == [job_a.id, job_a.id]
    assert [s.seq for s in by_stage["ingest"]] == [1, 2]
    assert [s.job_id for s in by_stage["moments"]] == [job_b.id, job_b.id]
    assert [s.seq for s in by_stage["moments"]] == [1, 2]

    only_ingest = latest_steps_by_stage(session, project.id, stage="ingest")
    assert list(only_ingest.keys()) == ["ingest"]
    assert [s.key for s in only_ingest["ingest"]] == ["ingest.info", "ingest.download"]
    assert latest_steps_by_stage(session, project.id, stage="prepare") == {}

    # Deterministic tie-break when two process jobs share identical created_at.
    job_tie_1 = Job(type="process", project_id=project.id, status="succeeded", created_at=t0 + timedelta(minutes=20))
    job_tie_2 = Job(type="process", project_id=project.id, status="succeeded", created_at=t0 + timedelta(minutes=20))
    session.add_all([job_tie_1, job_tie_2])
    session.flush()
    session.add_all([
        JobStep(
            job_id=job_tie_1.id, project_id=project.id, stage="audio", seq=1,
            key="audio.extract", label="Audio lama", status="done", started_at=t0, finished_at=t0,
        ),
        JobStep(
            job_id=job_tie_2.id, project_id=project.id, stage="audio", seq=1,
            key="audio.extract", label="Audio baru", status="done", started_at=t0, finished_at=t0,
        ),
    ])
    session.commit()
    audio_rows = latest_steps_by_stage(session, project.id, stage="audio")["audio"]
    assert [r.job_id for r in audio_rows] == [job_tie_2.id]


def test_mark_chosen_overlap_rule():
    t0 = datetime(2026, 12, 6, 8, 0, 0, tzinfo=timezone.utc)
    orig_detail = {
        "candidates": [
            {"start": 10.0, "end": 40.0, "hook": "Kandidat A", "score": 85},
            {"start": 100.0, "end": 120.0, "hook": "Gabung 1", "score": 80},
            {"start": 150.0, "end": 170.0, "hook": "Gabung 2", "score": 78},
            {"start": 200.0, "end": 240.0, "hook": "Terbesar menang", "score": 90},
            {"start": 300.0, "end": 330.0, "hook": "Ditolak/manual", "score": 70},
        ]
    }
    step = JobStep(
        id="step-1",
        job_id="job-1",
        project_id="proj-1",
        stage="moments",
        seq=1,
        key="moments.window",
        label="Bagian 1 dari 1",
        part=1,
        total_parts=1,
        status="done",
        started_at=t0,
        finished_at=t0 + timedelta(seconds=30),
        detail=orig_detail,
    )
    select_step = JobStep(
        id="step-2",
        job_id="job-1",
        project_id="proj-1",
        stage="moments",
        seq=2,
        key="moments.select",
        label="Menyeleksi",
        status="done",
        started_at=t0,
        finished_at=t0,
        detail={"chosen": 2},
    )

    clip_match = Clip(
        id="clip-match",
        project_id="proj-1",
        origin="ai",
        rank=1,
        score=85,
        status="proposed",
        pieces=[{"start": 20.0, "end": 40.0}],  # 20/20 = 1.0 >= 0.5
    )
    clip_low_overlap = Clip(
        id="clip-low",
        project_id="proj-1",
        origin="ai",
        rank=2,
        score=80,
        status="ready",
        pieces=[{"start": 35.0, "end": 70.0}],  # 5/30 = 0.167 < 0.5
    )
    clip_rejected = Clip(
        id="clip-rejected",
        project_id="proj-1",
        origin="ai",
        rank=3,
        score=95,
        status="rejected",
        pieces=[{"start": 10.0, "end": 40.0}, {"start": 300.0, "end": 330.0}],
    )
    clip_manual = Clip(
        id="clip-manual",
        project_id="proj-1",
        origin="manual",
        rank=4,
        score=0,
        status="approved",
        pieces=[{"start": 300.0, "end": 330.0}],
    )
    clip_merged = Clip(
        id="clip-merged",
        project_id="proj-1",
        origin="ai",
        rank=5,
        score=88,
        status="approved",
        pieces=[{"start": 100.0, "end": 120.0}, {"start": 150.0, "end": 170.0}],
    )
    clip_smaller_win = Clip(
        id="clip-small-win",
        project_id="proj-1",
        origin="ai",
        rank=6,
        score=70,
        status="proposed",
        pieces=[{"start": 200.0, "end": 225.0}],  # inter=25
    )
    clip_bigger_win = Clip(
        id="clip-big-win",
        project_id="proj-1",
        origin="ai",
        rank=7,
        score=75,
        status="proposed",
        pieces=[{"start": 205.0, "end": 240.0}],  # inter=35
    )

    out = mark_chosen(
        [step, select_step],
        [clip_low_overlap, clip_match, clip_rejected, clip_manual, clip_merged, clip_smaller_win, clip_bigger_win],
    )
    assert len(out) == 2
    # Non-mutating check on original ORM rows
    assert "chosen" not in step.detail["candidates"][0]
    assert "clip_id" not in step.detail["candidates"][0]

    cands = out[0]["detail"]["candidates"]
    assert cands[0]["chosen"] is True and cands[0]["clip_id"] == "clip-match"
    assert cands[1]["chosen"] is True and cands[1]["clip_id"] == "clip-merged"
    assert cands[2]["chosen"] is True and cands[2]["clip_id"] == "clip-merged"
    assert cands[3]["chosen"] is True and cands[3]["clip_id"] == "clip-big-win"
    assert cands[4]["chosen"] is False and cands[4]["clip_id"] is None
    assert out[1]["detail"] == {"chosen": 2}

    # Boundary case: 10-40 vs 35-70 alone must NOT match
    only_low = mark_chosen([step], [clip_low_overlap])
    assert only_low[0]["detail"]["candidates"][0]["chosen"] is False
    assert only_low[0]["detail"]["candidates"][0]["clip_id"] is None


def test_eta_uses_done_parts_across_jobs_and_ignores_cached(session):
    now = datetime(2026, 12, 6, 12, 0, 0, tzinfo=timezone.utc)
    project = Project(status="processing", max_clips=4)
    other_project = Project(status="processing", max_clips=4)
    session.add_all([project, other_project])
    session.flush()

    old_job = Job(type="process", project_id=project.id, status="failed", created_at=now - timedelta(hours=3))
    cur_job = Job(
        type="process", project_id=project.id, status="running", stage="moments",
        created_at=now - timedelta(minutes=30), started_at=now - timedelta(minutes=25),
        stage_started_at=now - timedelta(minutes=20), last_progress_at=now - timedelta(seconds=5),
    )
    other_job = Job(type="process", project_id=other_project.id, status="succeeded", created_at=now - timedelta(hours=1))
    session.add_all([old_job, cur_job, other_job])
    session.flush()

    session.add_all([
        # Two done steps of 600s from old_job within 24h
        JobStep(
            job_id=old_job.id, project_id=project.id, stage="moments", seq=1,
            key="moments.window", label="Bagian 1", part=1, total_parts=5, status="done",
            started_at=now - timedelta(hours=2, seconds=600), finished_at=now - timedelta(hours=2),
        ),
        JobStep(
            job_id=old_job.id, project_id=project.id, stage="moments", seq=2,
            key="moments.window", label="Bagian 2", part=2, total_parts=5, status="done",
            started_at=now - timedelta(hours=1, seconds=600), finished_at=now - timedelta(hours=1),
        ),
        # Cached 1s step (must be ignored!)
        JobStep(
            job_id=cur_job.id, project_id=project.id, stage="moments", seq=1,
            key="moments.window", label="Bagian 1 cache", part=1, total_parts=5, status="cached",
            started_at=now - timedelta(minutes=10, seconds=1), finished_at=now - timedelta(minutes=10),
        ),
        # Retried / failed / >24h / other-project done steps (must all be ignored!)
        JobStep(
            job_id=cur_job.id, project_id=project.id, stage="moments", seq=2,
            key="moments.window", label="Bagian 2 ulang", part=2, total_parts=5, status="retried",
            started_at=now - timedelta(minutes=8, seconds=10), finished_at=now - timedelta(minutes=8),
        ),
        JobStep(
            job_id=old_job.id, project_id=project.id, stage="moments", seq=3,
            key="moments.window", label="Terlalu lama", part=3, total_parts=5, status="done",
            started_at=now - timedelta(hours=25, seconds=30), finished_at=now - timedelta(hours=25),
        ),
        JobStep(
            job_id=other_job.id, project_id=other_project.id, stage="moments", seq=1,
            key="moments.window", label="Project lain", part=1, total_parts=5, status="done",
            started_at=now - timedelta(minutes=30, seconds=10), finished_at=now - timedelta(minutes=30),
        ),
        # Active step: part 3 of 5, running for 100s
        JobStep(
            job_id=cur_job.id, project_id=project.id, stage="moments", seq=3,
            key="moments.window", label="Bagian 3 dari 5", part=3, total_parts=5, status="running",
            started_at=now - timedelta(seconds=100), activity="writing", detail={"tokens": 200, "tok_per_sec": 2.0},
        ),
    ])
    session.commit()

    # Remaining = (5 - 3) * 600 + (600 - 100) = 1700
    assert eta_sec(session, project.id, cur_job, now) == 2 * 600 + 500

    # Adding 24h done moments.materials (20s avg) adds max_clips * 20 = 4 * 20 = 80s during moments.window
    mat_done = JobStep(
        job_id=old_job.id, project_id=project.id, stage="moments", seq=4,
        key="moments.materials", label="Bahan klip 1 dari 4", part=1, total_parts=4, status="done",
        started_at=now - timedelta(hours=1, seconds=20), finished_at=now - timedelta(hours=1),
    )
    session.add(mat_done)
    session.commit()
    assert eta_sec(session, project.id, cur_job, now) == 1700 + 4 * 20

    # When moments.materials itself is running (part 2 of 4, elapsed 5s), do NOT double-add max_clips * avg
    for s in session.exec(select(JobStep).where(JobStep.job_id == cur_job.id, JobStep.status == "running")).all():
        s.status = "done"
        s.finished_at = now - timedelta(seconds=10)
        session.add(s)
    session.add(
        JobStep(
            job_id=cur_job.id, project_id=project.id, stage="moments", seq=4,
            key="moments.materials", label="Bahan klip 2 dari 4", part=2, total_parts=4, status="running",
            started_at=now - timedelta(seconds=5),
        )
    )
    session.commit()
    assert eta_sec(session, project.id, cur_job, now) == (4 - 2) * 20 + (20 - 5)


def test_eta_none_without_data(session):
    now = datetime(2026, 12, 6, 12, 0, 0, tzinfo=timezone.utc)
    project = Project(status="processing")
    session.add(project)
    session.flush()

    job = Job(
        type="process", project_id=project.id, status="running", stage="moments", progress=0.2,
        started_at=now - timedelta(seconds=120), stage_started_at=now - timedelta(seconds=120),
    )
    session.add(job)
    session.flush()

    # Part-based step with only a cached step (no done rows) must return None, never progress-based guess
    session.add_all([
        JobStep(
            job_id=job.id, project_id=project.id, stage="moments", seq=1,
            key="moments.window", label="Bagian 1 cache", part=1, total_parts=5, status="cached",
            started_at=now - timedelta(seconds=5), finished_at=now - timedelta(seconds=4),
        ),
        JobStep(
            job_id=job.id, project_id=project.id, stage="moments", seq=2,
            key="moments.window", label="Bagian 2 dari 5", part=2, total_parts=5, status="running",
            started_at=now - timedelta(seconds=60),
        ),
    ])
    session.commit()
    assert eta_sec(session, project.id, job, now) is None

    # Non-part stage with < 15s elapsed or progress == 0 returns None
    job_non_part = Job(
        type="process", project_id=project.id, status="running", stage="transcribe", progress=0.25,
        started_at=now - timedelta(seconds=10), stage_started_at=now - timedelta(seconds=10),
    )
    session.add(job_non_part)
    session.commit()
    assert eta_sec(session, project.id, job_non_part, now) is None

    job_non_part.stage_started_at = now - timedelta(seconds=30)
    session.add(job_non_part)
    session.commit()
    assert eta_sec(session, project.id, job_non_part, now) == 90.0

    job_non_part.progress = 0.0
    assert eta_sec(session, project.id, job_non_part, now) is None

    job_non_part.status = "queued"
    job_non_part.progress = 0.5
    assert eta_sec(session, project.id, job_non_part, now) is None


def test_current_step_and_recover_stale_interrupted(session, monkeypatch):
    t0 = datetime(2026, 12, 6, 10, 0, 0, tzinfo=timezone.utc)
    qclock = QueueClock(t0)
    monkeypatch.setattr(queue, "now", qclock)

    project = Project(status="processing", max_clips=2)
    session.add(project)
    session.flush()
    job = queue.enqueue(session, "process", project.id)
    job = queue.claim_next(session)
    assert job is not None
    queue.start_stage(session, job.id, "moments")

    clock = FakeClock(0.0)
    rec = DbStepRecorder(session, job.id, project.id, "moments", clock=clock, min_interval=1.0)
    h = rec.begin("moments.window", "Bagian 1 dari 3", part=1, total_parts=3)
    h.activity("writing")
    clock.advance(1.0)
    h.update(tokens=312, tok_per_sec=2.1)

    now = datetime.now(timezone.utc) + timedelta(seconds=10)
    session.refresh(job)
    cur = current_step(session, job, now)
    assert cur is not None
    assert cur["stage"] == "moments"
    assert cur["label"] == "Bagian 1 dari 3"
    assert cur["activity"] == "writing"
    assert cur["part"] == 1
    assert cur["total_parts"] == 3
    assert cur["eta_sec"] is None
    assert cur["last_update_at"] is not None
    assert cur["tokens"] == 312
    assert cur["tok_per_sec"] == 2.1

    # Also verify non-part stage + queued + running-without-step in batch helper
    p_non_part = Project(status="processing")
    p_no_step = Project(status="processing")
    p_queued = Project(status="queued")
    session.add_all([p_non_part, p_no_step, p_queued])
    session.flush()
    j_non_part = Job(
        type="process", project_id=p_non_part.id, status="running", stage="transcribe", progress=0.25,
        started_at=now - timedelta(seconds=30), stage_started_at=now - timedelta(seconds=30),
        last_progress_at=now - timedelta(seconds=2),
    )
    j_no_step = Job(type="process", project_id=p_no_step.id, status="running", stage="audio")
    j_queued = Job(type="process", project_id=p_queued.id, status="queued")
    session.add_all([j_non_part, j_no_step, j_queued])
    session.flush()
    session.add(
        JobStep(
            job_id=j_non_part.id, project_id=p_non_part.id, stage="transcribe", seq=1,
            key="transcribe.whisper", label="Mentranskrip · menit 1 dari 4", status="running",
            started_at=now - timedelta(seconds=30),
        )
    )
    session.commit()

    batch = current_steps_for_jobs(
        session,
        {project.id: job, p_non_part.id: j_non_part, p_no_step.id: j_no_step, p_queued.id: j_queued},
        now,
        max_clips_by_project={project.id: project.max_clips},
    )
    assert set(batch.keys()) == {project.id, p_non_part.id}
    assert batch[project.id] == cur
    assert batch[p_non_part.id]["eta_sec"] == 90.0
    assert batch[p_non_part.id]["tokens"] is None
    assert current_step(session, j_no_step, now) is None
    assert current_step(session, j_queued, now) is None

    # Crash simulation: recover_stale interrupts open steps and sets running jobs back to queued -> current_step is None
    assert queue.recover_stale(session) == 3
    session.refresh(job)
    assert job.status == "queued"
    assert current_step(session, job, now) is None
    assert current_steps_for_jobs(session, {project.id: job}, now, max_clips_by_project={project.id: 2}) == {}


def test_phase_steps_opens_new_step_per_phase_and_part(engine, session, project_and_job):
    project, job = project_and_job
    clock = FakeClock(0.0)
    rec = DbStepRecorder(session, job.id, project.id, "ingest", clock=clock, min_interval=1.0)
    info_handle = rec.begin("ingest.info", "Mengambil info video")

    labels = {
        "downloading": "Mengunduh",
        "range": "Rentang {part} dari {total}",
        "merging": "Menggabungkan",
    }
    cb = phase_steps(rec, labels, key_prefix="ingest", initial_handle=info_handle)

    # Empty / phase-less details leave initial ingest.info handle untouched
    cb(0.0, None)
    cb(0.0, {"downloaded_bytes": 1})
    assert [s.status for s in _steps(engine, job.id)] == ["running"]

    # First phase event closes initial ingest.info ("done") before opening new step
    cb(0.1, {"phase": "downloading", "downloaded_bytes": 100, "total_bytes": 1000, "speed_bps": 500.0})
    rows = _steps(engine, job.id)
    assert [(r.key, r.status) for r in rows] == [("ingest.info", "done"), ("ingest.downloading", "running")]
    assert rows[1].label == "Mengunduh"
    assert rows[1].part is None and rows[1].total_parts is None
    assert rows[1].detail == {"downloaded_bytes": 100, "total_bytes": 1000, "speed_bps": 500.0}

    # Same (phase, part) updates detail without opening a new step
    clock.advance(1.5)
    cb(0.5, {"phase": "downloading", "downloaded_bytes": 500, "total_bytes": 1000, "speed_bps": 600.0})
    rows = _steps(engine, job.id)
    assert len(rows) == 2
    assert rows[1].status == "running"
    assert rows[1].detail == {"downloaded_bytes": 500, "total_bytes": 1000, "speed_bps": 600.0}

    # Range part 1 -> part 2 -> merging
    cb(0.0, {"phase": "range", "part": 1, "total_parts": 2, "downloaded_bytes": 10})
    rows = _steps(engine, job.id)
    assert [(r.key, r.label, r.part, r.total_parts, r.status) for r in rows] == [
        ("ingest.info", "Mengambil info video", None, None, "done"),
        ("ingest.downloading", "Mengunduh", None, None, "done"),
        ("ingest.range", "Rentang 1 dari 2", 1, 2, "running"),
    ]
    assert rows[2].detail == {"downloaded_bytes": 10}

    cb(0.5, {"phase": "range", "part": 2, "total_parts": 2, "downloaded_bytes": 20})
    rows = _steps(engine, job.id)
    assert rows[2].status == "done"
    assert (rows[3].key, rows[3].label, rows[3].part, rows[3].total_parts, rows[3].status) == (
        "ingest.range", "Rentang 2 dari 2", 2, 2, "running"
    )

    cb(0.95, {"phase": "merging"})
    rows = _steps(engine, job.id)
    assert rows[3].status == "done"
    assert (rows[4].key, rows[4].label, rows[4].status, rows[4].detail) == (
        "ingest.merging", "Menggabungkan", "running", None
    )

    # Final close ends the last open handle and is idempotent
    cb.close()
    cb.close()
    rows = _steps(engine, job.id)
    assert all(r.status == "done" for r in rows)
    assert [r.seq for r in rows] == [1, 2, 3, 4, 5]

    # Also verify {total_parts} placeholder alias
    cb2 = phase_steps(rec, {"range": "Bagian {part}/{total_parts}"}, key_prefix="alt")
    cb2(0.0, {"phase": "range", "part": 1, "total_parts": 3})
    cb2.close()
    last = _steps(engine, job.id)[-1]
    assert last.key == "alt.range" and last.label == "Bagian 1/3" and last.status == "done"


def test_update_label_is_throttled_and_persists_on_flush_and_end(engine, session, project_and_job):
    project, job = project_and_job
    clock = FakeClock(0.0)
    rec = DbStepRecorder(session, job.id, project.id, "transcribe", clock=clock, min_interval=1.0)

    handle = rec.begin("transcribe.whisper", "Mentranskrip · menit 00:00 dari 02:00")
    handle.update(label="Mentranskrip · menit 00:30 dari 02:00", progress=0.25)
    row = _steps(engine, job.id)[0]
    assert row.label == "Mentranskrip · menit 00:30 dari 02:00"
    assert row.detail == {"progress": 0.25}

    # Inside min_interval: DB keeps old label/detail until next flush or end()
    clock.advance(0.4)
    handle.update(label="Mentranskrip · menit 01:00 dari 02:00", progress=0.5)
    row = _steps(engine, job.id)[0]
    assert row.label == "Mentranskrip · menit 00:30 dari 02:00"
    assert row.detail == {"progress": 0.25}

    # Past min_interval: label-only update flushes without writing "label" into detail
    clock.advance(0.6)  # t = 1.0
    handle.update(label="Mentranskrip · menit 01:30 dari 02:00")
    row = _steps(engine, job.id)[0]
    assert row.label == "Mentranskrip · menit 01:30 dari 02:00"
    assert row.detail == {"progress": 0.5}

    # Final update inside min_interval still persists when end() runs
    clock.advance(0.2)
    handle.update(label="Mentranskrip · menit 02:00 dari 02:00", progress=1.0)
    assert _steps(engine, job.id)[0].label == "Mentranskrip · menit 01:30 dari 02:00"

    handle.end("done")
    row = _steps(engine, job.id)[0]
    assert row.status == "done"
    assert row.label == "Mentranskrip · menit 02:00 dari 02:00"
    assert row.detail == {"progress": 1.0}


def test_update_throttled_label_is_not_committed_early_by_set_progress(engine, session, project_and_job):
    project, job = project_and_job
    clock = FakeClock(0.0)
    rec = DbStepRecorder(session, job.id, project.id, "transcribe", clock=clock, min_interval=1.0)

    handle = rec.begin("transcribe.whisper", "Mentranskrip · menit 00:00 dari 02:00")
    handle.update(label="Mentranskrip · menit 00:30 dari 02:00", progress=0.25)
    assert _steps(engine, job.id)[0].label == "Mentranskrip · menit 00:30 dari 02:00"

    # Throttled updates inside min_interval followed by queue.set_progress / session.commit()
    # must NOT leak the throttled label or detail into SQLite early.
    clock.advance(0.2)
    handle.update(label="Mentranskrip · menit 00:45 dari 02:00", progress=0.375)
    queue.set_progress(session, job.id, "transcribe", 0.375)
    clock.advance(0.2)
    handle.update(label="Mentranskrip · menit 01:00 dari 02:00", progress=0.5)
    session.commit()
    row = _steps(engine, job.id)[0]
    assert row.label == "Mentranskrip · menit 00:30 dari 02:00"
    assert row.detail == {"progress": 0.25}

    # Advancing past min_interval flushes the latest label and detail.
    clock.advance(0.6)  # t = 1.0
    handle.update(label="Mentranskrip · menit 01:30 dari 02:00", progress=0.75)
    row = _steps(engine, job.id)[0]
    assert row.label == "Mentranskrip · menit 01:30 dari 02:00"
    assert row.detail == {"progress": 0.75}

    # Another throttled update + set_progress stays uncommitted until end() runs.
    clock.advance(0.2)
    handle.update(label="Mentranskrip · menit 02:00 dari 02:00", progress=1.0)
    queue.set_progress(session, job.id, "transcribe", 1.0)
    assert _steps(engine, job.id)[0].label == "Mentranskrip · menit 01:30 dari 02:00"

    handle.end("done")
    row = _steps(engine, job.id)[0]
    assert row.status == "done"
    assert row.label == "Mentranskrip · menit 02:00 dari 02:00"
    assert row.detail == {"progress": 1.0}




@pytest.mark.parametrize("copy_id", ["a-copy", "z-copy"])
def test_mark_chosen_prefers_the_original_over_its_copy(copy_id):
    """A copy in another aspect has the same time span; the link must not depend on the random clip id."""
    step = JobStep(id="s", job_id="j", project_id="p", stage="moments", seq=1, key="moments.window", label="Bagian",
                   status="done", started_at=datetime(2026, 12, 6, tzinfo=timezone.utc),
                   detail={"candidates": [{"start": 10.0, "end": 40.0}]})
    pieces = [{"project_id": "p", "start": 10.0, "end": 40.0}]
    original, copy_ = (Clip(id=clip_id, project_id="p", origin="ai", rank=rank, score=70, status="ready", pieces=pieces)
                       for clip_id, rank in (("m-original", 1), (copy_id, 5)))
    for clips in ([original, copy_], [copy_, original]):
        assert mark_chosen([step], clips)[0]["detail"]["candidates"][0]["clip_id"] == "m-original"
