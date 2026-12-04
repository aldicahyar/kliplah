"""P-21b: the `restore` job re-downloads an archived project's video, then audio + proxy only."""
import json
from pathlib import Path

import pytest
from sqlmodel import Session, select

from app.core.config import Settings
from app.core.models import VideoMeta
from app.db.engine import get_engine, init_db
from app.db.tables import Clip, Job, Project
from app.pipeline.ingest import IngestError
from app.services import storage
from app.worker import main as worker_main
from app.worker.cancel import JobCancelled
from app.worker.restore import RestoreDeps, run_restore_job

VID = "dQw4w9WgXcQ"


@pytest.fixture
def settings(tmp_path):
    return Settings(_env_file=None, data_dir=tmp_path)


@pytest.fixture
def engine(settings):
    eng = get_engine(settings)
    init_db(eng)
    return eng


OLD_META = {"source_type": "youtube", "project_id": "x", "title": "Judul lama", "channel": "C", "duration": 120.0,
            "video_id": VID, "ranges": []}


def _archived(engine, settings, *, ranges=None) -> tuple[str, str]:
    with Session(engine, expire_on_commit=False) as s:
        p = Project(status="archived", youtube_url=f"https://youtu.be/{VID}", video_id=VID, duration_sec=120.0,
                    ranges=ranges, archive_note={"freed_bytes": 10}, last_completed_stage="prepare")
        s.add(p)
        s.commit()
        s.add(Clip(project_id=p.id, origin="ai", rank=1, score=81, status="proposed",
                   pieces=[{"project_id": p.id, "start": 1.0, "end": 30.0}]))
        s.add(Clip(project_id=p.id, origin="ai", rank=2, score=55, status="rejected"))
        s.commit()
        pid = p.id
    d = Path(settings.data_dir) / "projects" / pid
    meta = dict(OLD_META, project_id=pid)
    if ranges:
        meta["ranges"] = [{"index": i, "start": a, "end": b, "file": f"source_r{i}.mp4"}
                          for i, (a, b) in enumerate(ranges)]
    (d / "transcripts" / "small").mkdir(parents=True)
    (d / "transcripts" / "small" / "transcript.json").write_text('{"t": 1}', encoding="utf-8")
    (d / "meta.json").write_text(json.dumps(meta), encoding="utf-8")
    (d / "picks.json").write_text("[1]", encoding="utf-8")
    out = storage.request_restore(engine, pid)
    with Session(engine) as s:  # the worker claims the job
        job = s.get(Job, out["job"].id)
        job.status = "running"
        s.add(job)
        s.commit()
    return pid, out["job"].id


class Fake:
    def __init__(self, settings, *, duration=120.0, video_id=VID, fail=None):
        self.settings, self.duration, self.video_id, self.fail = settings, duration, video_id, fail
        self.calls: list[str] = []

    def ingest(self, project, settings, on_progress=None, on_meta=None):
        self.calls.append("ingest")
        d = Path(settings.data_dir) / "projects" / project.id
        if on_progress:
            on_progress(0.5, None)
        if self.fail:
            (d / "source.f1.mp4.part").write_bytes(b"x" * 5)
            raise self.fail
        ranges = []
        if project.ranges:
            for i, (a, b) in enumerate(project.ranges):
                (d / f"source_r{i}.mp4").write_bytes(b"v" * 100)
                ranges.append({"index": i, "start": a, "end": b, "file": f"source_r{i}.mp4"})
        else:
            (d / "source.mp4").write_bytes(b"v" * 100)
        meta = VideoMeta(source_type="youtube", project_id=project.id, title="Judul baru", channel="C",
                         duration=self.duration, video_id=self.video_id, ranges=ranges)
        (d / "meta.json").write_text(meta.model_dump_json(), encoding="utf-8")  # ingest overwrites meta.json
        return d / "source.mp4", meta

    def extract_audio(self, src, wav):
        self.calls.append(f"audio:{wav.name}")
        wav.write_bytes(b"a" * 10)

    def make_proxy(self, src, out):
        self.calls.append(f"proxy:{out.name}")
        out.write_bytes(b"p" * 20)

    def deps(self):
        return RestoreDeps(settings=self.settings, ingest=self.ingest, extract_audio=self.extract_audio,
                           make_proxy=self.make_proxy)


def _snapshot(engine, pid):
    with Session(engine) as s:
        return sorted((c.id, c.status, c.score, json.dumps(c.pieces)) for c in
                      s.exec(select(Clip).where(Clip.project_id == pid)).all())


def test_restore_runs_only_download_audio_proxy_and_keeps_clips(engine, settings):
    pid, jid = _archived(engine, settings)
    d = Path(settings.data_dir) / "projects" / pid
    before = _snapshot(engine, pid)
    meta_before = (d / "meta.json").read_text(encoding="utf-8")
    fake = Fake(settings)
    assert run_restore_job(engine, jid, fake.deps()) == "done"
    assert fake.calls == ["ingest", "audio:audio.wav", "proxy:proxy.mp4"]
    assert _snapshot(engine, pid) == before
    assert (d / "meta.json").read_text(encoding="utf-8") == meta_before  # analysis timestamps untouched
    assert (d / "transcripts" / "small" / "transcript.json").read_text(encoding="utf-8") == '{"t": 1}'
    assert (d / "picks.json").read_text(encoding="utf-8") == "[1]"
    with Session(engine) as s:
        p = s.get(Project, pid)
        assert p.status == "ready" and p.archive_note is None and p.source_deleted_at is None
        assert p.last_completed_stage == "prepare" and p.title is None
        job = s.get(Job, jid)
        assert job.status == "succeeded"
        assert job.resume_cursor["downloaded_bytes"] == 100


def test_restore_ranged_project_makes_per_range_audio_and_proxy(engine, settings):
    pid, jid = _archived(engine, settings, ranges=[[10.0, 40.0], [60.0, 90.0]])
    fake = Fake(settings)
    assert run_restore_job(engine, jid, fake.deps()) == "done"
    assert fake.calls == ["ingest", "audio:audio_r0.wav", "audio:audio_r1.wav",
                          "proxy:proxy_r0.mp4", "proxy:proxy_r1.mp4"]


@pytest.mark.parametrize("kw,needle", [({"duration": 125.0}, "durasi"), ({"video_id": "otherVideo1"}, "ID video")])
def test_restore_rejects_different_video_and_deletes_download(engine, settings, kw, needle):
    pid, jid = _archived(engine, settings)
    d = Path(settings.data_dir) / "projects" / pid
    meta_before = (d / "meta.json").read_text(encoding="utf-8")
    fake = Fake(settings, **kw)
    assert run_restore_job(engine, jid, fake.deps()) == "done"
    assert fake.calls == ["ingest"]
    assert not (d / "source.mp4").exists()
    assert (d / "meta.json").read_text(encoding="utf-8") == meta_before
    with Session(engine) as s:
        assert s.get(Project, pid).status == "archived"
        job = s.get(Job, jid)
        assert job.status == "failed" and needle in job.error_message


def test_restore_accepts_duration_within_two_seconds(engine, settings):
    pid, jid = _archived(engine, settings)
    assert run_restore_job(engine, jid, Fake(settings, duration=121.5).deps()) == "done"
    with Session(engine) as s:
        assert s.get(Project, pid).status == "ready"


def test_restore_cancel_returns_to_archived_and_removes_partial(engine, settings):
    pid, jid = _archived(engine, settings)
    d = Path(settings.data_dir) / "projects" / pid
    assert run_restore_job(engine, jid, Fake(settings, fail=JobCancelled("Dibatalkan pengguna")).deps()) == "done"
    assert not (d / "source.f1.mp4.part").exists()
    with Session(engine) as s:
        assert s.get(Project, pid).status == "archived"
        assert s.get(Job, jid).status == "cancelled"


def test_restore_cancel_requested_during_download_stops(engine, settings):
    pid, jid = _archived(engine, settings)
    storage.cancel_restore(engine, pid)  # running -> cancel requested
    assert run_restore_job(engine, jid, Fake(settings).deps()) == "done"
    with Session(engine) as s:
        assert s.get(Project, pid).status == "archived"
        assert s.get(Job, jid).status == "cancelled"


def test_restore_retryable_error_keeps_restoring_and_requeues(engine, settings):
    pid, jid = _archived(engine, settings)
    err = IngestError("NETWORK", "Jaringan putus", retryable=True)
    assert run_restore_job(engine, jid, Fake(settings, fail=err).deps()) == "done"
    with Session(engine) as s:
        assert s.get(Job, jid).status == "queued"
        assert s.get(Project, pid).status == "restoring"


def test_restore_final_error_returns_to_archived(engine, settings):
    pid, jid = _archived(engine, settings)
    err = IngestError("VIDEO_UNAVAILABLE", "Video sudah dihapus dari YouTube")
    assert run_restore_job(engine, jid, Fake(settings, fail=err).deps()) == "done"
    with Session(engine) as s:
        assert s.get(Job, jid).status == "failed"
        assert s.get(Project, pid).status == "archived"


def test_worker_dispatches_restore_jobs(engine, settings, monkeypatch):
    seen = {}
    monkeypatch.setattr(worker_main, "run_restore_job",
                        lambda eng, job_id, deps: seen.update(job=job_id, deps=deps) or "done")
    worker_main._dispatch(engine, settings, "j1", "restore")
    assert seen["job"] == "j1" and seen["deps"].settings is settings


# ---------- P-21c: a project never stays stuck in `restoring` ----------

BACKUP = "meta.restore-backup.json"


def _requeue(engine, jid):
    with Session(engine) as s:
        job = s.get(Job, jid)
        job.status = "queued"
        s.add(job)
        s.commit()


def _half_downloaded(settings, pid) -> tuple[Path, str]:
    """A dead restore left a partial download and an overwritten meta.json; the backup has the old one."""
    d = Path(settings.data_dir) / "projects" / pid
    old = (d / "meta.json").read_text(encoding="utf-8")
    (d / BACKUP).write_text(old, encoding="utf-8")
    (d / "meta.json").write_text('{"title": "baru"}', encoding="utf-8")
    (d / "source.mp4").write_bytes(b"v" * 50)
    (d / "source.f1.mp4.part").write_bytes(b"x" * 5)
    return d, old


def _assert_rolled_back(d: Path, old_meta: str):
    assert not (d / "source.mp4").exists() and not (d / "source.f1.mp4.part").exists()
    assert (d / "meta.json").read_text(encoding="utf-8") == old_meta
    assert not (d / BACKUP).exists()
    assert (d / "picks.json").exists() and (d / "transcripts" / "small" / "transcript.json").exists()


def test_restore_failing_outside_run_restore_job_returns_project_to_archived(engine, settings, monkeypatch):
    """An old worker answers 'Jenis job tidak dikenal'; run_next fails the job and the project goes back."""
    pid, jid = _archived(engine, settings)
    _requeue(engine, jid)
    d, old = _half_downloaded(settings, pid)

    def old_worker(*a, **k):
        raise worker_main.AppError("UNKNOWN", "Jenis job 'restore' tidak dikenal.")
    monkeypatch.setattr(worker_main, "_dispatch", old_worker)
    assert worker_main.run_next(engine, settings) is True
    with Session(engine) as s:
        assert s.get(Job, jid).status == "failed"
        assert s.get(Project, pid).status == "archived"
    _assert_rolled_back(d, old)


def test_restore_retryable_failure_in_dispatch_keeps_restoring(engine, settings, monkeypatch):
    pid, jid = _archived(engine, settings)
    _requeue(engine, jid)

    def flaky(*a, **k):
        raise IngestError("NETWORK", "Jaringan putus", retryable=True)
    monkeypatch.setattr(worker_main, "_dispatch", flaky)
    worker_main.run_next(engine, settings)
    with Session(engine) as s:
        assert s.get(Job, jid).status == "queued"
        assert s.get(Project, pid).status == "restoring"


def test_recover_startup_archives_restoring_project_without_active_job(engine, settings):
    pid, jid = _archived(engine, settings)
    d, old = _half_downloaded(settings, pid)
    with Session(engine) as s:
        job = s.get(Job, jid)
        job.status = "failed"
        s.add(job)
        s.commit()
        worker_main.recover_startup(s, data_dir=settings.data_dir)
    with Session(engine) as s:
        assert s.get(Project, pid).status == "archived"
    _assert_rolled_back(d, old)


def test_recover_startup_cancelled_restore_job_archives_project_not_cancelled(engine, settings):
    pid, jid = _archived(engine, settings)
    d, old = _half_downloaded(settings, pid)
    storage.cancel_restore(engine, pid, settings=settings)  # running -> cancel requested, then the worker dies
    with Session(engine) as s:
        worker_main.recover_startup(s, data_dir=settings.data_dir)
    with Session(engine) as s:
        assert s.get(Job, jid).status == "cancelled"
        assert s.get(Project, pid).status == "archived"
    _assert_rolled_back(d, old)


def test_recover_startup_requeues_running_restore_and_keeps_its_files(engine, settings):
    pid, jid = _archived(engine, settings)
    d, _ = _half_downloaded(settings, pid)
    with Session(engine) as s:
        worker_main.recover_startup(s, data_dir=settings.data_dir)
    with Session(engine) as s:
        assert s.get(Job, jid).status == "queued"
        assert s.get(Project, pid).status == "restoring"
    assert (d / BACKUP).exists() and (d / "source.f1.mp4.part").exists()


def test_restore_after_crash_puts_back_the_meta_from_backup(engine, settings):
    pid, jid = _archived(engine, settings)
    d, old = _half_downloaded(settings, pid)  # the previous attempt already overwrote meta.json
    assert run_restore_job(engine, jid, Fake(settings).deps()) == "done"
    assert (d / "meta.json").read_text(encoding="utf-8") == old
    assert not (d / BACKUP).exists()
    with Session(engine) as s:
        assert s.get(Project, pid).status == "ready"


def test_restore_retryable_error_keeps_meta_backup(engine, settings):
    pid, jid = _archived(engine, settings)
    d = Path(settings.data_dir) / "projects" / pid
    err = IngestError("NETWORK", "Jaringan putus", retryable=True)
    run_restore_job(engine, jid, Fake(settings, fail=err).deps())
    assert (d / BACKUP).exists()


def test_cancel_restore_without_active_job_returns_to_archived(engine, settings):
    pid, jid = _archived(engine, settings)
    d, old = _half_downloaded(settings, pid)
    with Session(engine) as s:
        job = s.get(Job, jid)
        job.status = "failed"
        s.add(job)
        s.commit()
    project, state = storage.cancel_restore(engine, pid, settings=settings)
    assert state == "cancelled" and project.status == "archived"
    _assert_rolled_back(d, old)


def test_cancel_restore_queued_falls_back_to_request_cancel_when_claimed(engine, settings, monkeypatch):
    from app.worker import queue
    pid, jid = _archived(engine, settings)
    _requeue(engine, jid)
    monkeypatch.setattr(queue, "cancel_if_queued", lambda s, job_id: False)  # the worker claimed it first
    project, state = storage.cancel_restore(engine, pid, settings=settings)
    assert state == "cancelling" and project.status == "restoring"
    with Session(engine) as s:
        assert s.get(Job, jid).cancel_requested_at is not None


def test_restore_cancel_stops_a_silent_download_within_three_seconds(engine, settings):
    """Range downloads report almost no progress; cancel must still stop the running ffmpeg quickly."""
    import subprocess
    import sys
    import threading
    import time as _time

    from yt_dlp.utils import Popen

    pid, jid = _archived(engine, settings)
    d = Path(settings.data_dir) / "projects" / pid
    started = threading.Event()

    def silent_ingest(project, settings, on_progress=None, on_meta=None):
        (d / "source_r0.mp4.part").write_bytes(b"x" * 5)
        proc = Popen([sys.executable, "-c", "import time; time.sleep(30)"], stdout=subprocess.DEVNULL)
        started.set()
        proc.wait()  # no progress hooks while ffmpeg runs
        raise IngestError("DOWNLOAD", "ffmpeg berhenti")

    def cancel_soon():
        started.wait(10)
        _time.sleep(0.3)
        storage.cancel_restore(engine, pid, settings=settings)

    t = threading.Thread(target=cancel_soon)
    t.start()
    t0 = _time.monotonic()
    deps = Fake(settings).deps()
    deps.ingest = silent_ingest
    run_restore_job(engine, jid, deps)
    elapsed = _time.monotonic() - t0
    t.join()
    assert elapsed < 3.0
    with Session(engine) as s:
        assert s.get(Job, jid).status == "cancelled"
        assert s.get(Project, pid).status == "archived"
    assert not (d / "source_r0.mp4.part").exists()
