"""Storage management (P-21): measure the data folder, find orphan folders, archive projects, remind about limits.

Nothing here deletes on its own: `cleanup_orphans` and `archive_project` are only called from a confirmed UI action.
"""
import os
import shutil
import threading
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from sqlalchemy import Engine
from sqlmodel import col, select

from app.core.config import Settings
from app.db.engine import session_scope
from app.db.tables import Clip, Job, Project, utcnow
from app.services._common import err, fetch
from app.services.settings_store import get_storage_limits

FILE_KINDS = ("source", "proxy", "audio", "clips", "other")
HEAVY_KINDS = ("source", "proxy", "audio")  # what archiving removes
ORPHAN_MIN_AGE = timedelta(minutes=10)
ORPHAN_ROOTS = ("projects", "uploads")
INCOMING = "_incoming"  # uploads/_incoming holds uploads in flight; never an orphan
ACTIVE_JOB_STATUSES = ("queued", "running")
ARCHIVABLE = ("ready", "cancelled")
CACHE_TTL_SEC = 60.0
GB = 1024**3
MB = 1024**2
SOURCE_GONE = "Video sumber sudah dihapus untuk menghemat ruang."

_cache: dict[str, tuple[float, dict[str, Any]]] = {}
_cache_lock = threading.Lock()


def invalidate_cache() -> None:
    with _cache_lock:
        _cache.clear()


def remove_project_folders(settings: Settings, project_id: str) -> None:
    """Remove everything a deleted project had on disk; files that are in use stay."""
    for root in ORPHAN_ROOTS:
        shutil.rmtree(Path(settings.data_dir) / root / project_id, ignore_errors=True)


# ---------- measuring ----------

def _iter_files(root: Path, rel: tuple[str, ...] = ()):
    """Yield `(path, relative parts, size, mtime)` for every regular file under `root` (no symlinks followed)."""
    try:
        entries = list(os.scandir(root))
    except OSError:
        return
    for e in entries:
        try:
            if e.is_dir(follow_symlinks=False):
                yield from _iter_files(Path(e.path), (*rel, e.name))
            elif e.is_file(follow_symlinks=False):
                st = e.stat(follow_symlinks=False)
                yield Path(e.path), (*rel, e.name), st.st_size, st.st_mtime
        except OSError:
            continue


def _dir_size(path: Path) -> int:
    return sum(size for _, _, size, _ in _iter_files(Path(path)))


def classify(parts: tuple[str, ...]) -> str:
    """File kind from its path relative to the project folder."""
    if "clips" in parts[:-1]:
        return "clips"
    name = parts[-1].lower()
    if name.endswith(".part") or (name.startswith("source") and name.endswith(".mp4")):
        return "source"
    if name.startswith("proxy") and name.endswith(".mp4"):
        return "proxy"
    if name.startswith("audio") and name.endswith(".wav"):
        return "audio"
    return "other"


def _empty_usage() -> dict[str, int]:
    return {**{k: 0 for k in FILE_KINDS}, "total": 0}


def project_usage(project_dir: Path) -> dict[str, int]:
    """Bytes per file kind (`FILE_KINDS`) plus `total` for one `projects/<id>` folder; zeros when it is missing."""
    usage = _empty_usage()
    for _, parts, size, _ in _iter_files(Path(project_dir)):
        usage[classify(parts)] += size
        usage["total"] += size
    return usage


def _full_usage(settings: Settings, project_id: str) -> dict[str, int]:
    """`projects/<id>` usage plus the original upload in `uploads/<id>` (counted as source)."""
    root = Path(settings.data_dir)
    usage = project_usage(root / "projects" / project_id)
    upload = _dir_size(root / "uploads" / project_id)
    usage["source"] += upload
    usage["total"] += upload
    return usage


def _size_or_none(path: Path | None) -> int | None:
    if path is None or not path.is_dir():
        return None
    return _dir_size(path)


def _hf_hub_cache() -> Path:
    if os.environ.get("HF_HUB_CACHE"):
        return Path(os.environ["HF_HUB_CACHE"])
    if os.environ.get("HF_HOME"):
        return Path(os.environ["HF_HOME"]) / "hub"
    return Path.home() / ".cache" / "huggingface" / "hub"


def models_usage(settings: Settings) -> dict[str, int | None]:
    """AI model sizes outside the project folders; `None` when the folder is not found."""
    ollama_dir = Path(os.environ["OLLAMA_MODELS"]) if os.environ.get("OLLAMA_MODELS") else (
        Path.home() / ".ollama" / "models")
    hub = _hf_hub_cache()
    whisper: int | None = None
    if hub.is_dir():
        dirs = [d for d in hub.iterdir() if d.is_dir() and "whisper" in d.name.lower()]
        if dirs:
            whisper = sum(_dir_size(d) for d in dirs)
    return {
        "ollama": _size_or_none(ollama_dir),
        "whisper": whisper,
        "face": _size_or_none(Path(settings.data_dir) / "models"),
    }


def _disk_usage(data_dir: Path) -> tuple[int, int]:
    """`(free, total)` bytes of the drive holding `data_dir` (nearest existing parent)."""
    p = Path(data_dir).resolve()
    while not p.exists() and p.parent != p:
        p = p.parent
    du = shutil.disk_usage(p)
    return int(du.free), int(du.total)


# ---------- orphans ----------

def _known_ids(engine: Engine) -> tuple[set[str], set[str]]:
    with session_scope(engine) as s:
        project_ids = set(s.exec(select(Project.id)).all())
        active = {pid for pid in s.exec(select(Job.project_id).where(
            col(Job.status).in_(ACTIVE_JOB_STATUSES))).all() if pid}
    return project_ids, active


def find_orphans(engine: Engine, settings: Settings, *, now: datetime | None = None) -> list[dict[str, Any]]:
    """Folders in `projects/` and `uploads/` with no project row, no active job and nothing changed for 10 minutes."""
    now = now or datetime.now(timezone.utc)
    project_ids, active = _known_ids(engine)
    root = Path(settings.data_dir)
    out: list[dict[str, Any]] = []
    for kind in ORPHAN_ROOTS:
        base = root / kind
        if not base.is_dir():
            continue
        for d in sorted(base.iterdir()):
            if not d.is_dir() or d.name in project_ids or d.name in active or d.name == INCOMING:
                continue
            size, newest = 0, None
            for _, _, fsize, mtime in _iter_files(d):
                size += fsize
                newest = mtime if newest is None else max(newest, mtime)
            if newest is None:  # empty folder: its own age decides
                newest = d.stat().st_mtime
            modified = datetime.fromtimestamp(newest, timezone.utc)
            if now - modified < ORPHAN_MIN_AGE:
                continue
            out.append({"path_name": f"{kind}/{d.name}", "kind": kind, "bytes": size, "modified_at": modified})
    return out


def _remove_files(paths: list[tuple[Path, int]]) -> tuple[int, list[str]]:
    """Unlink each file; keep going past locked files. Returns `(freed bytes, failed file names)`."""
    freed, failed = 0, []
    for path, size in paths:
        try:
            path.unlink()
            freed += size
        except FileNotFoundError:
            continue
        except OSError:
            failed.append(path.name)
    return freed, failed


def _remove_tree(root: Path) -> tuple[int, list[str]]:
    files = [(p, size) for p, _, size, _ in _iter_files(root)]
    freed, failed = _remove_files(files)
    for dirpath, _, _ in sorted(os.walk(root), key=lambda t: -len(t[0])):
        try:
            os.rmdir(dirpath)
        except OSError:
            pass
    return freed, failed


def cleanup_orphans(engine: Engine, settings: Settings, names: list[str]) -> dict[str, Any]:
    """Delete only the requested folders that are orphans right now; other names are ignored."""
    current = {o["path_name"] for o in find_orphans(engine, settings)}
    root = Path(settings.data_dir)
    removed: list[str] = []
    failed: list[dict[str, str]] = []
    freed = 0
    for name in dict.fromkeys(names):
        if name not in current:
            continue
        got, bad = _remove_tree(root / name)
        freed += got
        if bad:
            failed.append({"name": name, "reason": "Berkas sedang dipakai: " + ", ".join(bad[:5])})
        else:
            removed.append(name)
    invalidate_cache()
    return {"removed": removed, "failed": failed, "freed_bytes": freed}


# ---------- archive ----------

def ensure_source_available(project: Project) -> None:
    """Refuse actions that need the source video while the project is archived (or its video is being restored)."""
    if project.status == "archived":
        raise err("INVALID_STATE", SOURCE_GONE)
    if project.status == "restoring":
        raise err("INVALID_STATE", "Video sumber sedang dipulihkan; tunggu sampai selesai.")


def _archive_block_reason(s, project: Project) -> str | None:
    if project.status not in ARCHIVABLE:
        return f"status project '{project.status}' (hanya yang siap atau dibatalkan)"
    clips = s.exec(select(Clip).where(Clip.project_id == project.id)).all()
    if any(c.status == "rendering" for c in clips):
        return "ada klip yang sedang dirender"
    clip_ids = [c.id for c in clips]
    cond = Job.project_id == project.id
    if clip_ids:
        cond = cond | col(Job.clip_id).in_(clip_ids)
    if s.exec(select(Job).where(cond, col(Job.status).in_(ACTIVE_JOB_STATUSES))).first() is not None:
        return "masih ada job yang antre atau berjalan"
    return None


def _clip_counts(s, project_id: str) -> dict[str, int]:
    counts: dict[str, int] = {}
    for status in s.exec(select(Clip.status).where(Clip.project_id == project_id)).all():
        counts[status] = counts.get(status, 0) + 1
    return counts


def archive_project(engine: Engine, settings: Settings, project_id: str) -> dict[str, Any]:
    """Mark the project `archived`, then delete its source/proxy/audio files (and the original upload).

    Rendered clips, transcripts, JSON files and database rows stay. `archive_note` records what was removed
    (bytes per kind, clip counts at that moment), because file sizes cannot be measured after deletion.
    """
    with session_scope(engine) as s:
        project = fetch(s, Project, project_id, "Project")
        reason = _archive_block_reason(s, project)
        if reason:
            raise err("INVALID_STATE", f"Project ini tidak bisa diarsipkan sekarang: {reason}.")
        project.status = "archived"
        project.source_deleted_at = utcnow()
        project.updated_at = utcnow()
        clip_counts = _clip_counts(s, project_id)
        s.add(project)
    root = Path(settings.data_dir)
    groups: dict[str, list[tuple[Path, int]]] = {"source": [], "proxy": [], "audio": [], "upload": []}
    for p, parts, size, _ in _iter_files(root / "projects" / project_id):
        kind = classify(parts)
        if kind in HEAVY_KINDS:
            groups[kind].append((p, size))
    groups["upload"] = [(p, size) for p, _, size, _ in _iter_files(root / "uploads" / project_id)]
    deleted: dict[str, int] = {}
    failed: list[str] = []
    for kind, files in groups.items():
        got, bad = _remove_files(files)
        deleted[kind] = got
        failed += bad
    upload_dir = root / "uploads" / project_id
    if upload_dir.is_dir():
        _remove_tree(upload_dir)
    freed = sum(deleted.values())
    note = {"archived_at": utcnow().isoformat(), "deleted": deleted, "freed_bytes": freed,
            "clip_counts": clip_counts, "failed": failed}
    with session_scope(engine) as s:
        project = fetch(s, Project, project_id, "Project")
        project.archive_note = note
        s.add(project)
    invalidate_cache()
    return {"project": project, "freed_bytes": freed, "failed": failed}


# ---------- restore (P-21b) ----------

UNRENDERED = ("proposed", "ready", "approved", "render_failed")


def _restore_block(s, project: Project) -> None:
    if project.status != "archived":
        raise err("INVALID_STATE", f"Hanya project yang diarsipkan yang bisa dipulihkan (status: '{project.status}').")
    if project.source_type != "youtube" or not project.youtube_url:
        raise err("INVALID_STATE", "Project dari file unggahan tidak bisa dipulihkan; unggah ulang lewat project baru.")
    clip_ids = list(s.exec(select(Clip.id).where(Clip.project_id == project.id)).all())
    cond = Job.project_id == project.id
    if clip_ids:
        cond = cond | col(Job.clip_id).in_(clip_ids)
    if s.exec(select(Job).where(cond, col(Job.status).in_(ACTIVE_JOB_STATUSES))).first() is not None:
        raise err("INVALID_STATE", "Masih ada job yang antre atau berjalan untuk project ini.")


def restore_estimate(engine: Engine, settings: Settings, project_id: str) -> dict[str, Any]:
    """Probe YouTube again for the download size of the (ranged) source; warn when free disk would drop too low."""
    from app.worker import process

    with session_scope(engine) as s:
        project = fetch(s, Project, project_id, "Project")
        _restore_block(s, project)
    meta = process.default_probe(project, settings)
    est = meta.estimated_bytes if meta is not None else None
    if project.download_max_height is not None and meta is not None and meta.resolution_options:
        opts = meta.resolution_options
        chosen = next((o for o in opts if o.get("height") == project.download_max_height), None)
        if chosen is None:
            lower = [o for o in opts if (o.get("height") or 0) <= project.download_max_height]
            chosen = lower[-1] if lower else opts[0]
        est = chosen.get("estimated_bytes")
    if est is not None and project.ranges and meta.duration > 0:
        covered = sum(float(b) - float(a) for a, b in project.ranges)
        est = int(round(est * covered / meta.duration))
    return {"estimated_download_bytes": est, "disk_warning": disk_space_warning(engine, settings, est)}


def request_restore(engine: Engine, project_id: str) -> dict[str, Any]:
    """Queue a `restore` job (download + audio + proxy only) for an archived YouTube project."""
    from app.worker import queue

    with session_scope(engine) as s:
        project = fetch(s, Project, project_id, "Project")
        _restore_block(s, project)
        project.status = "restoring"
        project.updated_at = utcnow()
        s.add(project)
        job = queue.enqueue(s, "restore", project_id)
    invalidate_cache()
    return {"project": project, "job": job}


def cancel_restore(engine: Engine, project_id: str, settings: Settings | None = None) -> tuple[Project, str]:
    """A queued restore is cancelled at once (project back to `archived`); a running one is asked to stop.

    A `restoring` project whose restore job already ended (an old worker failed it, a crash) is put back to
    `archived` here too, with its partial download removed, so the user always has a way out.
    """
    from app.core.config import get_settings
    from app.worker import queue
    from app.worker.restore import settle_stuck_restores

    data_dir = (settings or get_settings()).data_dir
    with session_scope(engine) as s:
        project = fetch(s, Project, project_id, "Project")
        if project.status != "restoring":
            raise err("INVALID_STATE", "Tidak ada pemulihan video yang sedang berjalan untuk project ini.")
        job = s.exec(select(Job).where(Job.project_id == project_id, Job.type == "restore",
                                       col(Job.status).in_(ACTIVE_JOB_STATUSES))).first()
        if job is not None and job.status == "queued" and queue.cancel_if_queued(s, job.id):
            job = None
        elif job is not None:  # running, or claimed by the worker just now
            queue.request_cancel(s, job.id)
            return project, "cancelling"
        settle_stuck_restores(s, data_dir, project_id)
        s.refresh(project)
        return project, "cancelled"


# ---------- report, limits, warnings ----------

def _gb(n: int) -> str:
    return f"{n / GB:.1f}".replace(".", ",")


def _warnings(data_total: int, disk_free: int, limits: dict[str, int]) -> list[str]:
    out = []
    if data_total > limits["data_max_gb"] * GB:
        out.append(f"Data Kliplah sudah {_gb(data_total)} GB, melewati batas {limits['data_max_gb']} GB.")
    if disk_free < limits["disk_min_free_gb"] * GB:
        out.append(f"Sisa disk tinggal {_gb(disk_free)} GB, di bawah batas {limits['disk_min_free_gb']} GB.")
    return out


def _build_report(engine: Engine, settings: Settings) -> dict[str, Any]:
    data_dir = Path(settings.data_dir)
    with session_scope(engine) as s:
        limits = get_storage_limits(s)
        rows = s.exec(select(Project)).all()
    cutoff = utcnow() - timedelta(days=limits["archive_after_days"])
    with session_scope(engine) as s:
        clip_rows = s.exec(select(Clip.project_id, Clip.status, Clip.score).where(
            col(Clip.project_id).is_not(None))).all()
    counts: dict[str, dict[str, int]] = {}
    scores: dict[str, list[dict[str, Any]]] = {}
    unrendered: dict[str, int] = {}
    for pid, status, score in clip_rows:
        per = counts.setdefault(pid, {})
        per[status] = per.get(status, 0) + 1
        scores.setdefault(pid, []).append({"status": status, "score": score})
        if status in UNRENDERED:
            unrendered[pid] = unrendered.get(pid, 0) + 1
    projects = [{
        "id": p.id,
        "title": p.title or p.original_filename or p.video_id or p.id,
        "status": p.status,
        "source_type": p.source_type,
        "youtube_url": p.youtube_url,
        "original_filename": p.original_filename,
        "usage": _full_usage(settings, p.id),
        "last_used_at": p.last_activity_at,
        "clip_counts": counts.get(p.id, {}),
        "clip_scores": sorted(scores.get(p.id, []), key=lambda c: -c["score"]),
        "unrendered_count": unrendered.get(p.id, 0),
        "archive_note": p.archive_note,
    } for p in rows]
    projects.sort(key=lambda p: p["usage"]["total"], reverse=True)
    suggestions = [p.id for p in sorted(rows, key=lambda r: r.updated_at)
                   if p.status == "ready" and p.updated_at < cutoff]
    data_total = _dir_size(data_dir)
    disk_free, disk_total = _disk_usage(data_dir)
    return {
        "data_total_bytes": data_total,
        "models": models_usage(settings),
        "disk_free_bytes": disk_free,
        "disk_total_bytes": disk_total,
        "projects": projects,
        "orphans": find_orphans(engine, settings),
        "limits": limits,
        "warnings": _warnings(data_total, disk_free, limits),
        "archive_suggestions": suggestions,
    }


def storage_report(engine: Engine, settings: Settings) -> dict[str, Any]:
    """Full storage report, cached for 60 s (cleanup and archive clear the cache)."""
    key = str(Path(settings.data_dir).resolve())
    with _cache_lock:
        hit = _cache.get(key)
        if hit is not None and time.monotonic() - hit[0] < CACHE_TTL_SEC:
            return hit[1]
    report = _build_report(engine, settings)
    with _cache_lock:
        _cache[key] = (time.monotonic(), report)
    return report


def storage_summary(engine: Engine, settings: Settings) -> dict[str, Any]:
    rep = storage_report(engine, settings)
    return {"data_total_bytes": rep["data_total_bytes"], "disk_free_bytes": rep["disk_free_bytes"],
            "warnings": rep["warnings"]}


def disk_space_warning(engine: Engine, settings: Settings, estimated_download_bytes: int | None) -> str | None:
    """Warning for the video check when the download would push free disk space below the limit."""
    if estimated_download_bytes is None:
        return None
    with session_scope(engine) as s:
        limit = get_storage_limits(s)["disk_min_free_gb"]
    free, _ = _disk_usage(Path(settings.data_dir))
    if free - estimated_download_bytes >= limit * GB:
        return None
    return (f"Unduhan ini (sekitar {round(estimated_download_bytes / MB)} MB) akan membuat sisa disk "
            f"di bawah batas {limit} GB.")
