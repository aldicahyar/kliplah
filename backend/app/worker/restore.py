"""The `restore` job (P-21b): re-download an archived YouTube project's video, then audio and proxy only.

Transcripts, signals, picks, clips, scores and review decisions are never touched. The `meta.json` saved before the
archive is put back after the download, so every timestamp the analysis relied on stays the same. The new download
is accepted only when its video id matches and its duration is within `DURATION_TOLERANCE_SEC` of the stored one.

The old `meta.json` is also kept in `META_BACKUP` while a restore is unfinished, so a worker that dies mid-download
can still be rolled back: `settle_stuck_restores` returns every `restoring` project without an active restore job
to `archived` and removes its partial download (P-21c).
"""
import logging
import threading
import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal

import yt_dlp.utils
from sqlalchemy import Engine
from sqlmodel import Session, col, select

from app.core.config import Settings, get_settings
from app.core.errors import AppError
from app.core.fs import read_json
from app.core.models import VideoMeta
from app.db.tables import Job, Project, utcnow
from app.domain.ranges import SourceMap
from app.pipeline.audio import extract_audio
from app.services import storage
from app.worker import queue
from app.worker.cancel import JobCancelled
from app.worker.prepare import make_proxy
from app.worker.process import default_ingest, to_app_error

log = logging.getLogger(__name__)

DURATION_TOLERANCE_SEC = 2.0
CANCEL_POLL_SEC = 0.5
WATCH_POLL_SEC = 0.25  # how often the download watcher looks for a cancel request
META_BACKUP = "meta.restore-backup.json"
ACTIVE = ("queued", "running")
Outcome = Literal["done"]


@dataclass
class RestoreDeps:
    settings: Settings = field(default_factory=get_settings)
    ingest: Callable[..., tuple[Path, VideoMeta]] = default_ingest
    extract_audio: Callable[[Path, Path], None] = extract_audio
    make_proxy: Callable[[Path, Path], None] = make_proxy


class _Mismatch(AppError):
    def __init__(self, message: str):
        super().__init__("VALIDATION", message, status=422, retryable=False)


def _fmt(sec: float) -> str:
    return f"{sec:.1f}".replace(".", ",")


def _heavy_files(d: Path) -> list[Path]:
    return [p for p, parts, _, _ in storage._iter_files(d) if storage.classify(parts) in storage.HEAVY_KINDS]


def _validate(project: Project, old_duration: float | None, meta: VideoMeta) -> None:
    if project.video_id and meta.video_id and meta.video_id != project.video_id:
        raise _Mismatch(f"Video hasil unduhan berbeda dari aslinya (ID video {meta.video_id}, seharusnya "
                        f"{project.video_id}). Berkas unduhan dihapus; project tetap diarsipkan.")
    expected = project.duration_sec or old_duration
    if expected and abs(float(meta.duration) - float(expected)) > DURATION_TOLERANCE_SEC:
        raise _Mismatch(f"Video hasil unduhan berbeda dari aslinya (durasi {_fmt(meta.duration)} dtk, seharusnya "
                        f"{_fmt(expected)} dtk). Berkas unduhan dihapus; project tetap diarsipkan.")


@contextmanager
def _tracked_processes() -> Iterator[list]:
    """Record every process yt-dlp starts (ffmpeg downloads and post-processing) while the block runs."""
    procs: list = []
    cls = yt_dlp.utils.Popen
    original = cls.__init__

    def init(self, *args, **kwargs):
        original(self, *args, **kwargs)
        procs.append(self)
    cls.__init__ = init
    try:
        yield procs
    finally:
        cls.__init__ = original


class _CancelWatcher:
    """Polls the job for a cancel request in its own thread and kills yt-dlp's processes when one arrives.

    Range downloads run ffmpeg with almost no progress hooks, so the cooperative check alone may need a whole
    range before it notices a cancel.
    """

    def __init__(self, engine: Engine, job_id: str, procs: list):
        self.engine, self.job_id, self.procs = engine, job_id, procs
        self.cancelled = threading.Event()
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._run, name=f"restore-cancel-{job_id}", daemon=True)

    def _run(self) -> None:
        while not self._stop.wait(WATCH_POLL_SEC):
            try:
                with Session(self.engine) as s:
                    requested = queue.is_cancel_requested(s, self.job_id)
            except Exception:  # a locked database is retried on the next poll
                continue
            if requested:
                self.cancelled.set()
                for proc in list(self.procs):
                    try:
                        proc.kill()
                    except Exception:
                        pass
                return

    def __enter__(self) -> "_CancelWatcher":
        self._thread.start()
        return self

    def __exit__(self, *exc: object) -> None:
        self._stop.set()
        self._thread.join(timeout=2)


class _Restore:
    def __init__(self, session: Session, job_id: str, project: Project, deps: RestoreDeps):
        self.session, self.job_id, self.project, self.deps = session, job_id, project, deps
        self.dir = Path(deps.settings.data_dir) / "projects" / project.id
        self._last_check = 0.0

    def check_cancel(self, force: bool = False) -> None:
        now = time.monotonic()
        if not force and now - self._last_check < CANCEL_POLL_SEC:
            return
        self._last_check = now
        if queue.is_cancel_requested(self.session, self.job_id):
            raise JobCancelled("Dibatalkan pengguna")

    def progress(self, stage: str) -> Callable[[float, dict[str, Any] | None], None]:
        def report(frac: float, detail: dict[str, Any] | None = None) -> None:
            self.check_cancel()
            queue.set_progress(self.session, self.job_id, stage, min(1.0, max(0.0, float(frac))))
            if detail is not None:
                queue.set_progress_detail(self.session, self.job_id, detail)
        return report

    def stage(self, name: str) -> None:
        self.check_cancel(force=True)
        queue.start_stage(self.session, self.job_id, name)

    def run(self, old_meta_text: str | None) -> int:
        old = VideoMeta.model_validate_json(old_meta_text) if old_meta_text else None
        self.stage("ingest")
        engine = self.session.get_bind()
        with _tracked_processes() as procs, _CancelWatcher(engine, self.job_id, procs) as watcher:
            try:
                _, meta = self.deps.ingest(self.project, self.deps.settings, on_progress=self.progress("ingest"))
            except JobCancelled:
                raise
            except Exception:
                if watcher.cancelled.is_set():  # the killed ffmpeg surfaces as a download error
                    raise JobCancelled("Dibatalkan pengguna") from None
                raise
        if watcher.cancelled.is_set():
            raise JobCancelled("Dibatalkan pengguna")
        self.check_cancel(force=True)
        _validate(self.project, old.duration if old else None, meta)
        if old_meta_text is not None:  # keep the timestamps the analysis was built on
            (self.dir / "meta.json").write_text(old_meta_text, encoding="utf-8")
        smap = SourceMap.from_meta(old or meta, self.dir)
        downloaded = sum(smap.path(rf).stat().st_size for rf in smap.files if smap.path(rf).exists())
        ranged = bool((old or meta).ranges)
        self.stage("audio")
        for i, rf in enumerate(smap.files):
            self.check_cancel(force=True)
            wav = self.dir / (f"audio_r{rf.index}.wav" if ranged else "audio.wav")
            self.deps.extract_audio(smap.path(rf), wav)
            queue.set_progress(self.session, self.job_id, "audio", (i + 1) / len(smap.files))
        self.stage("proxy")
        for i, rf in enumerate(smap.files):
            self.check_cancel(force=True)
            out = self.dir / (f"proxy_r{rf.index}.mp4" if ranged else "proxy.mp4")
            self.deps.make_proxy(smap.path(rf), out)
            queue.set_progress(self.session, self.job_id, "proxy", (i + 1) / len(smap.files))
        return downloaded


def _rollback_files(d: Path, old_meta_text: str | None) -> None:
    for p in _heavy_files(d):
        p.unlink(missing_ok=True)
    if old_meta_text is not None:
        (d / "meta.json").write_text(old_meta_text, encoding="utf-8")


def _old_meta(d: Path) -> str | None:
    """The pre-restore `meta.json`: an earlier attempt's backup wins, else the current file (then backed up)."""
    backup = d / META_BACKUP
    if read_json(backup) is not None:
        return backup.read_text(encoding="utf-8")
    meta_path = d / "meta.json"
    if read_json(meta_path) is None:
        return None
    text = meta_path.read_text(encoding="utf-8")
    backup.write_text(text, encoding="utf-8")
    return text


def settle_stuck_restores(session: Session, data_dir: Path | str, project_id: str | None = None) -> int:
    """Return `restoring` projects that have no queued/running restore job to `archived`, removing partial files.

    Covers a restore job that ended before `run_restore_job` could clean up: an old worker, a crash, or a
    cancel finalized at start-up. Returns how many projects were settled.
    """
    stmt = select(Project).where(Project.status == "restoring")
    if project_id is not None:
        stmt = stmt.where(Project.id == project_id)
    settled = 0
    for project in session.exec(stmt).all():
        active = session.exec(select(Job.id).where(Job.project_id == project.id, Job.type == "restore",
                                                   col(Job.status).in_(ACTIVE))).first()
        if active is not None:
            continue
        d = Path(data_dir) / "projects" / project.id
        backup = d / META_BACKUP
        _rollback_files(d, backup.read_text(encoding="utf-8") if read_json(backup) is not None else None)
        backup.unlink(missing_ok=True)
        project.status = "archived"
        project.updated_at = utcnow()
        session.add(project)
        settled += 1
    session.commit()
    if settled:
        storage.invalidate_cache()
        log.info("%d project pemulihan tertahan dikembalikan ke arsip", settled)
    return settled


def _set_project_status(session: Session, project_id: str, status: str, **fields: Any) -> None:
    project = session.get(Project, project_id, populate_existing=True)
    if project is None:
        return
    project.status = status
    for k, v in fields.items():
        setattr(project, k, v)
    project.updated_at = utcnow()
    session.add(project)
    session.commit()


def run_restore_job(engine: Engine, job_id: str, deps: RestoreDeps) -> Outcome:
    """Run a claimed `restore` job; the job and project always end in a consistent state."""
    with Session(engine, expire_on_commit=False) as session:
        job = session.get(Job, job_id)
        if job is None or job.project_id is None:
            raise AppError("NOT_FOUND", f"Job {job_id} tidak ditemukan", status=404)
        project_id = job.project_id
        project = session.get(Project, project_id)
        if project is None:
            raise AppError("NOT_FOUND", f"Project {project_id} tidak ditemukan", status=404)
        d = Path(deps.settings.data_dir) / "projects" / project_id
        old_meta_text = _old_meta(d)
        try:
            downloaded = _Restore(session, job_id, project, deps).run(old_meta_text)
        except JobCancelled:
            log.info("restore job %s cancelled", job_id)
            session.rollback()
            _rollback_files(d, old_meta_text)
            (d / META_BACKUP).unlink(missing_ok=True)
            job = session.get(Job, job_id, populate_existing=True)
            job.status = "cancelled"
            job.finished_at = utcnow()
            job.progress_detail = None
            session.add(job)
            session.commit()
            _set_project_status(session, project_id, "archived")
            storage.invalidate_cache()
            return "done"
        except Exception as e:
            log.exception("restore job %s failed", job_id)
            session.rollback()
            _rollback_files(d, old_meta_text)
            queue.fail_job(session, job_id, to_app_error(e))
            if session.get(Job, job_id, populate_existing=True).status == "failed":
                (d / META_BACKUP).unlink(missing_ok=True)
                _set_project_status(session, project_id, "archived")
            storage.invalidate_cache()
            return "done"
        job = session.get(Job, job_id, populate_existing=True)
        job.resume_cursor = {**(job.resume_cursor or {}), "downloaded_bytes": downloaded}
        session.add(job)
        session.commit()
        (d / META_BACKUP).unlink(missing_ok=True)
        _set_project_status(session, project_id, "ready", archive_note=None, source_deleted_at=None)
        queue.finish_job(session, job_id)
        storage.invalidate_cache()
        log.info("restore job %s selesai: %d byte diunduh", job_id, downloaded)
        return "done"
