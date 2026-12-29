"""Delete clip versions and cancel queued render jobs safely (V20d-1)."""
import logging
import shutil
from pathlib import Path

from sqlalchemy import Engine
from sqlmodel import Session, select

from app.core.config import Settings
from app.db.engine import begin_immediate, session_scope
from app.db.tables import Clip, Job
from app.domain.render_spec import clip_output_dir
from app.services import storage
from app.services._common import err, fetch
from app.worker import queue

log = logging.getLogger(__name__)

_RENDERING_MSG = "Versi ini sedang dirender. Tunggu sampai selesai, lalu hapus lagi."


def _ensure_not_rendering(session: Session, clip: Clip) -> None:
    running_job = session.exec(
        select(Job.id).where(Job.clip_id == clip.id, Job.type == "render", Job.status == "running")
    ).first()
    if clip.status == "rendering" or running_job is not None:
        raise err("INVALID_STATE", _RENDERING_MSG)


def cancel_queued_renders(session: Session, clip_id: str) -> int:
    """Cancel every queued render job for ``clip_id`` (including retry backoffs) inside the caller's transaction."""
    jobs = session.exec(
        select(Job).where(Job.clip_id == clip_id, Job.type == "render", Job.status == "queued")
    ).all()
    now = queue.now()
    for job in jobs:
        job.status = "cancelled"
        job.finished_at = now
        session.add(job)
    return len(jobs)


def cancel_render(engine: Engine, clip_id: str) -> bool:
    """Cancel queued renders for ``clip_id`` without changing clip status; refuse if rendering."""
    with session_scope(engine) as s:
        begin_immediate(s)
        clip = fetch(s, Clip, clip_id, "Klip")
        _ensure_not_rendering(s, clip)
        return cancel_queued_renders(s, clip.id) > 0


def _remove_clip_folder(clip_id: str, folder: Path, data_dir: Path) -> None:
    resolved_dir = folder.resolve()
    if not resolved_dir.is_relative_to(data_dir.resolve()):
        log.warning("Lewati hapus folder di luar DATA_DIR untuk versi %s: %s", clip_id, folder)
        return
    if not folder.exists():
        return

    def _on_error(_func, path: str, exc: BaseException) -> None:
        if isinstance(exc, FileNotFoundError):
            return
        log.warning("Gagal menghapus berkas versi %s (%s): %s", clip_id, path, exc)

    shutil.rmtree(folder, onexc=_on_error)


def delete_version(engine: Engine, clip_id: str, *, settings: Settings) -> None:
    """Delete a version clip row (keeping detached job history), then remove its output folder after commit."""
    with session_scope(engine) as s:
        begin_immediate(s)
        clip = fetch(s, Clip, clip_id, "Klip")
        if clip.version_of is None:
            raise err("INVALID_STATE", "Klip utama tidak bisa dihapus. Pakai Tolak.")
        _ensure_not_rendering(s, clip)
        cancel_queued_renders(s, clip.id)
        for job in s.exec(select(Job).where(Job.clip_id == clip.id)).all():
            job.clip_id = None
            s.add(job)
        s.flush()
        folder = clip_output_dir(clip, settings)
        s.delete(clip)

    _remove_clip_folder(clip_id, folder, Path(settings.data_dir))
    storage.invalidate_cache()
