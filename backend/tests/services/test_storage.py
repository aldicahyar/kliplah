"""P-21: storage usage, orphan folders, archive, limits and warnings."""
import os
import time
from collections import namedtuple
from datetime import timedelta
from pathlib import Path

import pytest
from sqlmodel import Session

from app.core.config import Settings
from app.core.errors import AppError
from app.db.engine import get_engine, init_db
from app.db.tables import Clip, Job, Project, utcnow
from app.services import storage
from app.services.settings_store import get_storage_limits, set_storage_limits

DiskUsage = namedtuple("DiskUsage", "total used free")
GB = 1024**3


@pytest.fixture(autouse=True)
def _fresh_cache():
    storage.invalidate_cache()
    yield
    storage.invalidate_cache()


def _write(path: Path, size: int) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b"x" * size)
    return path


def _age(path: Path, seconds: float) -> None:
    """Set mtime of `path` and everything under it to `seconds` ago."""
    ts = time.time() - seconds
    for root, dirs, files in os.walk(path):
        for name in files + dirs:
            os.utime(Path(root) / name, (ts, ts))
    os.utime(path, (ts, ts))


def _add(engine, *rows):
    with Session(engine, expire_on_commit=False) as s:
        for row in rows:
            s.add(row)
        s.commit()
    return rows[0] if len(rows) == 1 else rows


def _project_files(root: Path, pid: str) -> Path:
    d = root / "projects" / pid
    _write(d / "source.mp4", 10)
    _write(d / "source_r1.mp4", 6)
    _write(d / "source.f616.mp4.part", 5)
    _write(d / "proxy.mp4", 3)
    _write(d / "audio_r0.wav", 2)
    _write(d / "clips" / "c1" / "final.mp4", 4)
    _write(d / "transcripts" / "small" / "transcript.json", 7)
    _write(d / "meta.json", 1)
    _write(d / "picks.json", 1)
    return d


# ---------- Task 1: measure, orphans, cleanup ----------

def test_project_usage_classifies_files(tmp_path):
    d = tmp_path / "p"
    _write(d / "source.mp4", 10)
    _write(d / "source.f616.mp4.part", 5)
    _write(d / "proxy.mp4", 3)
    _write(d / "audio.wav", 2)
    _write(d / "clips" / "x" / "out.mp4", 4)
    _write(d / "meta.json", 1)
    assert storage.project_usage(d) == {"source": 15, "proxy": 3, "audio": 2, "clips": 4, "other": 1, "total": 25}


def test_project_usage_missing_dir_is_zero(tmp_path):
    usage = storage.project_usage(tmp_path / "nope")
    assert usage["total"] == 0 and set(usage) == {*storage.FILE_KINDS, "total"}


def test_orphans_exclude_db_projects_active_jobs_and_recent(engine, settings):
    root = Path(settings.data_dir)
    known = _add(engine, Project(status="ready"))
    _write(root / "projects" / known.id / "source.mp4", 5)
    _age(root / "projects" / known.id, 3600)
    _write(root / "projects" / "old_orphan" / "source.f1.mp4.part", 7)
    _age(root / "projects" / "old_orphan", 3600)
    _write(root / "projects" / "fresh" / "source.f1.mp4.part", 7)
    _age(root / "projects" / "fresh", 300)
    _write(root / "uploads" / "old_upload" / "video.mp4", 9)
    _age(root / "uploads" / "old_upload", 3600)
    _write(root / "uploads" / "_incoming" / "abc" / "video.mp4", 9)
    _age(root / "uploads" / "_incoming", 3600)

    orphans = storage.find_orphans(engine, settings)
    by_name = {o["path_name"]: o for o in orphans}
    assert set(by_name) == {"projects/old_orphan", "uploads/old_upload"}
    assert by_name["projects/old_orphan"]["kind"] == "projects" and by_name["projects/old_orphan"]["bytes"] == 7
    assert by_name["uploads/old_upload"]["kind"] == "uploads" and by_name["uploads/old_upload"]["bytes"] == 9


def test_orphans_never_include_folder_with_active_job(engine, settings):
    """A folder whose name has an active job is never an orphan, even if the project row looks absent."""
    root = Path(settings.data_dir)
    p = _add(engine, Project(status="processing"))
    _add(engine, Job(type="process", project_id=p.id, status="running"))
    _write(root / "projects" / p.id / "source.f1.mp4.part", 7)
    _age(root / "projects" / p.id, 3600)
    assert storage.find_orphans(engine, settings) == []


def test_cleanup_orphans_ignores_unknown_names_and_reports_failures(engine, settings, monkeypatch):
    root = Path(settings.data_dir)
    known = _add(engine, Project(status="ready"))
    _write(root / "projects" / known.id / "source.mp4", 5)
    _age(root / "projects" / known.id, 3600)
    orphan = root / "projects" / "orphan"
    _write(orphan / "a.part", 4)
    locked = _write(orphan / "locked.mp4", 6)
    _age(orphan, 3600)

    real_unlink = Path.unlink

    def fake_unlink(self, *a, **kw):
        if self.name == "locked.mp4":
            raise PermissionError("in use")
        return real_unlink(self, *a, **kw)

    monkeypatch.setattr(Path, "unlink", fake_unlink)
    out = storage.cleanup_orphans(engine, settings, ["projects/orphan", f"projects/{known.id}", "../etc"])
    assert out["freed_bytes"] == 4
    assert out["removed"] == []
    assert [f["name"] for f in out["failed"]] == ["projects/orphan"]
    assert "locked.mp4" in out["failed"][0]["reason"]
    assert locked.exists() and not (orphan / "a.part").exists()
    assert (root / "projects" / known.id / "source.mp4").exists()

    monkeypatch.setattr(Path, "unlink", real_unlink)
    out = storage.cleanup_orphans(engine, settings, ["projects/orphan"])
    assert out == {"removed": ["projects/orphan"], "failed": [], "freed_bytes": 6}
    assert not orphan.exists()


def test_storage_report_handles_missing_data_dir(tmp_path):
    settings = Settings(_env_file=None, data_dir=tmp_path / "data")
    engine = get_engine(settings)
    init_db(engine)
    import shutil
    shutil.rmtree(tmp_path / "data" / "projects", ignore_errors=True)
    rep = storage.storage_report(engine, settings)
    assert rep["projects"] == [] and rep["orphans"] == []
    assert rep["data_total_bytes"] >= 0
    assert set(rep["models"]) == {"ollama", "whisper", "face"}


def test_storage_report_projects_sorted_and_cached(engine, settings):
    root = Path(settings.data_dir)
    small = _add(engine, Project(status="ready", title="Kecil"))
    big = _add(engine, Project(status="ready", title="Besar"))
    _write(root / "projects" / small.id / "source.mp4", 10)
    _write(root / "projects" / big.id / "source.mp4", 100)
    _write(root / "uploads" / big.id / "video asli.mp4", 50)
    rep = storage.storage_report(engine, settings)
    assert [p["title"] for p in rep["projects"]] == ["Besar", "Kecil"]
    assert rep["projects"][0]["usage"]["source"] == 150
    assert rep["projects"][0]["usage"]["total"] == 150
    _write(root / "projects" / small.id / "proxy.mp4", 1000)
    assert storage.storage_report(engine, settings)["projects"][0]["title"] == "Besar"  # cached
    storage.invalidate_cache()
    assert storage.storage_report(engine, settings)["projects"][0]["title"] == "Kecil"


# ---------- Task 2: archive ----------

def test_archive_ready_project_removes_only_heavy_files(engine, settings):
    root = Path(settings.data_dir)
    p = _add(engine, Project(status="ready", source_type="upload", original_filename="v.mp4"))
    d = _project_files(root, p.id)
    _write(root / "uploads" / p.id / "v.mp4", 20)
    out = storage.archive_project(engine, settings, p.id)
    assert out["freed_bytes"] == 10 + 6 + 5 + 3 + 2 + 20
    assert out["failed"] == []
    assert out["project"].status == "archived"
    assert sorted(f.name for f in d.iterdir()) == ["clips", "meta.json", "picks.json", "transcripts"]
    assert (d / "clips" / "c1" / "final.mp4").exists()
    assert not (root / "uploads" / p.id / "v.mp4").exists()
    with Session(engine) as s:
        assert s.get(Project, p.id).status == "archived"


@pytest.mark.parametrize("status", ["processing", "queued", "awaiting_moments", "failed", "archived"])
def test_archive_rejects_wrong_status(engine, settings, status):
    p = _add(engine, Project(status=status))
    with pytest.raises(AppError) as e:
        storage.archive_project(engine, settings, p.id)
    assert e.value.code == "INVALID_STATE" and e.value.status == 409


def test_archive_rejects_active_job_or_rendering_clip(engine, settings):
    root = Path(settings.data_dir)
    p = _add(engine, Project(status="ready"))
    _project_files(root, p.id)
    clip = _add(engine, Clip(project_id=p.id, origin="ai", rank=1, score=70, status="rendering"))
    with pytest.raises(AppError) as e:
        storage.archive_project(engine, settings, p.id)
    assert e.value.code == "INVALID_STATE" and "dirender" in e.value.message
    with Session(engine) as s:
        c = s.get(Clip, clip.id)
        c.status = "approved"
        s.add(c)
        s.add(Job(type="render", project_id=p.id, clip_id=clip.id, status="queued"))
        s.commit()
    with pytest.raises(AppError) as e:
        storage.archive_project(engine, settings, p.id)
    assert e.value.code == "INVALID_STATE"
    assert (root / "projects" / p.id / "source.mp4").exists()


def test_archive_cancelled_project_allowed(engine, settings):
    p = _add(engine, Project(status="cancelled"))
    _write(Path(settings.data_dir) / "projects" / p.id / "source.f1.mp4.part", 8)
    out = storage.archive_project(engine, settings, p.id)
    assert out["project"].status == "archived" and out["freed_bytes"] == 8


def test_ensure_source_available():
    storage.ensure_source_available(Project(status="ready"))
    with pytest.raises(AppError) as e:
        storage.ensure_source_available(Project(status="archived"))
    assert e.value.status == 409 and e.value.message == "Video sumber sudah dihapus untuk menghemat ruang."


# ---------- Task 3: limits, warnings, suggestions ----------

def test_storage_limits_defaults_and_validation(engine):
    with Session(engine) as s:
        assert get_storage_limits(s) == {"data_max_gb": 20, "disk_min_free_gb": 20, "archive_after_days": 14}
        for bad in ({"data_max_gb": 0}, {"data_max_gb": "x"}, {"disk_min_free_gb": 10001},
                    {"archive_after_days": True}, {"unknown": 1}, {"data_max_gb": 2.5}):
            with pytest.raises(AppError) as e:
                set_storage_limits(s, bad)
            assert e.value.code == "VALIDATION"
        assert set_storage_limits(s, {"data_max_gb": 1}) == {"data_max_gb": 1, "disk_min_free_gb": 20,
                                                             "archive_after_days": 14}
        assert get_storage_limits(s)["data_max_gb"] == 1


def test_report_warns_when_over_data_limit(engine, settings, monkeypatch):
    monkeypatch.setattr(storage.shutil, "disk_usage", lambda p: DiskUsage(500 * GB, 100 * GB, 400 * GB))
    monkeypatch.setattr(storage, "_dir_size", lambda p: int(25.5 * GB) if Path(p) == Path(settings.data_dir) else 0)
    rep = storage.storage_report(engine, settings)
    assert rep["warnings"] == ["Data Kliplah sudah 25,5 GB, melewati batas 20 GB."]


def test_report_warns_when_disk_low(engine, settings, monkeypatch):
    monkeypatch.setattr(storage.shutil, "disk_usage", lambda p: DiskUsage(500 * GB, 488 * GB, 12 * GB))
    rep = storage.storage_report(engine, settings)
    assert rep["disk_free_bytes"] == 12 * GB and rep["disk_total_bytes"] == 500 * GB
    assert rep["warnings"] == ["Sisa disk tinggal 12,0 GB, di bawah batas 20 GB."]
    summary = storage.storage_summary(engine, settings)
    assert summary == {"data_total_bytes": rep["data_total_bytes"], "disk_free_bytes": 12 * GB,
                       "warnings": rep["warnings"]}


def test_archive_suggestions_after_14_days(engine, settings):
    old = _add(engine, Project(status="ready", updated_at=utcnow() - timedelta(days=15)))
    _add(engine, Project(status="ready", updated_at=utcnow() - timedelta(days=3)))
    _add(engine, Project(status="archived", updated_at=utcnow() - timedelta(days=30)))
    assert storage.storage_report(engine, settings)["archive_suggestions"] == [old.id]


def test_disk_space_warning(engine, settings, monkeypatch):
    monkeypatch.setattr(storage.shutil, "disk_usage", lambda p: DiskUsage(500 * GB, 475 * GB, 25 * GB))
    assert storage.disk_space_warning(engine, settings, None) is None
    assert storage.disk_space_warning(engine, settings, 1 * GB) is None
    assert storage.disk_space_warning(engine, settings, 6 * GB) == (
        "Unduhan ini (sekitar 6144 MB) akan membuat sisa disk di bawah batas 20 GB.")


def test_probe_warns_when_download_would_cross_disk_limit(engine, settings, monkeypatch):
    from app.core.models import VideoMeta
    from app.services import projects

    meta = VideoMeta(source_type="youtube", project_id="v", title="T", channel="C", duration=600.0, video_id="v",
                     subtitles={"manual": ["id"], "auto": []}, has_live_chat=False, estimated_bytes=6 * GB)
    monkeypatch.setattr(projects, "probe_youtube", lambda url, s, cookies_browser="": meta)
    monkeypatch.setattr(storage.shutil, "disk_usage", lambda p: DiskUsage(500 * GB, 475 * GB, 25 * GB))
    out = projects.probe(engine, "https://www.youtube.com/watch?v=dQw4w9WgXcQ", settings=settings)
    assert "Unduhan ini (sekitar 6144 MB) akan membuat sisa disk di bawah batas 20 GB." in out["warnings"]
    monkeypatch.setattr(storage.shutil, "disk_usage", lambda p: DiskUsage(500 * GB, 100 * GB, 400 * GB))
    out = projects.probe(engine, "https://www.youtube.com/watch?v=dQw4w9WgXcQ", settings=settings)
    assert not any(w.startswith("Unduhan ini") for w in out["warnings"])


def test_reanalyze_rejected_for_archived_project(engine, settings):
    from app.services import projects

    p = _add(engine, Project(status="archived", last_completed_stage="prepare"))
    with pytest.raises(AppError) as e:
        projects.reanalyze_moments(engine, p.id, settings=settings)
    assert e.value.status == 409 and e.value.message == "Video sumber sudah dihapus untuk menghemat ruang."
    assert not (Path(settings.data_dir) / "projects" / p.id).exists()  # no folder recreated


# ---------- P-21b: archive note, report details, restore requests ----------

def test_archive_saves_note_with_bytes_per_kind(engine, settings):
    root = Path(settings.data_dir)
    p = _add(engine, Project(status="ready", source_type="upload", original_filename="v.mp4"))
    _project_files(root, p.id)
    _write(root / "uploads" / p.id / "v.mp4", 20)
    _add(engine, Clip(project_id=p.id, origin="ai", rank=1, score=81, status="proposed"))
    _add(engine, Clip(project_id=p.id, origin="ai", rank=2, score=60, status="rendered"))
    storage.archive_project(engine, settings, p.id)
    with Session(engine) as s:
        row = s.get(Project, p.id)
        note = row.archive_note
        assert row.source_deleted_at is not None
    assert note["deleted"] == {"source": 21, "proxy": 3, "audio": 2, "upload": 20}
    assert note["freed_bytes"] == 46
    assert note["clip_counts"] == {"proposed": 1, "rendered": 1}
    assert note["failed"] == [] and note["archived_at"]


def test_report_includes_clip_details_and_note(engine, settings):
    p = _add(engine, Project(status="ready", youtube_url="https://youtu.be/abc", source_type="youtube"))
    _add(engine, Clip(project_id=p.id, origin="ai", rank=1, score=81, status="proposed"))
    _add(engine, Clip(project_id=p.id, origin="ai", rank=2, score=70, status="approved"))
    _add(engine, Clip(project_id=p.id, origin="ai", rank=3, score=50, status="rejected"))
    row = storage.storage_report(engine, settings)["projects"][0]
    assert row["clip_counts"] == {"proposed": 1, "approved": 1, "rejected": 1}
    assert row["unrendered_count"] == 2
    assert sorted((c["status"], c["score"]) for c in row["clip_scores"]) == [
        ("approved", 70), ("proposed", 81), ("rejected", 50)]  # every clip, so the dialog can count per status
    assert row["youtube_url"] == "https://youtu.be/abc" and row["source_type"] == "youtube"
    assert row["archive_note"] is None


def test_ensure_source_available_blocks_restoring():
    with pytest.raises(AppError):
        storage.ensure_source_available(Project(status="restoring"))


def test_request_restore_rules(engine, settings):
    upload = _add(engine, Project(status="archived", source_type="upload", original_filename="v.mp4"))
    ready = _add(engine, Project(status="ready", youtube_url="https://youtu.be/dQw4w9WgXcQ"))
    busy = _add(engine, Project(status="archived", youtube_url="https://youtu.be/dQw4w9WgXcQ"))
    _add(engine, Job(type="render", project_id=busy.id, status="queued"))
    for pid in (upload.id, ready.id, busy.id):
        with pytest.raises(AppError) as e:
            storage.request_restore(engine, pid)
        assert e.value.status == 409
    ok = _add(engine, Project(status="archived", youtube_url="https://youtu.be/dQw4w9WgXcQ",
                              archive_note={"freed_bytes": 1}))
    out = storage.request_restore(engine, ok.id)
    assert out["project"].status == "restoring"
    assert out["job"].type == "restore" and out["job"].status == "queued"


def test_cancel_restore_queued_returns_to_archived(engine, settings):
    p = _add(engine, Project(status="archived", youtube_url="https://youtu.be/dQw4w9WgXcQ"))
    job = storage.request_restore(engine, p.id)["job"]
    project, state = storage.cancel_restore(engine, p.id)
    assert state == "cancelled" and project.status == "archived"
    with Session(engine) as s:
        assert s.get(Job, job.id).status == "cancelled"
    with pytest.raises(AppError):
        storage.cancel_restore(engine, p.id)


def test_cancel_restore_running_requests_cancel(engine, settings):
    p = _add(engine, Project(status="archived", youtube_url="https://youtu.be/dQw4w9WgXcQ"))
    job = storage.request_restore(engine, p.id)["job"]
    with Session(engine) as s:
        j = s.get(Job, job.id)
        j.status = "running"
        s.add(j)
        s.commit()
    project, state = storage.cancel_restore(engine, p.id)
    assert state == "cancelling" and project.status == "restoring"
    with Session(engine) as s:
        assert s.get(Job, job.id).cancel_requested_at is not None


def test_restore_estimate(engine, settings, monkeypatch):
    from app.core.models import VideoMeta
    from app.worker import process

    p = _add(engine, Project(status="archived", youtube_url="https://youtu.be/dQw4w9WgXcQ", duration_sec=600.0,
                             ranges=[[0.0, 300.0]]))
    meta = VideoMeta(source_type="youtube", project_id="v", title="T", channel="C", duration=600.0, video_id="v",
                     estimated_bytes=6 * GB)
    monkeypatch.setattr(process, "default_probe", lambda project, s: meta)
    monkeypatch.setattr(storage.shutil, "disk_usage", lambda p: DiskUsage(500 * GB, 475 * GB, 25 * GB))
    out = storage.restore_estimate(engine, settings, p.id)
    assert out["estimated_download_bytes"] == 3 * GB
    assert out["disk_warning"] is None
    monkeypatch.setattr(storage.shutil, "disk_usage", lambda p: DiskUsage(500 * GB, 478 * GB, 22 * GB))
    assert storage.restore_estimate(engine, settings, p.id)["disk_warning"].startswith("Unduhan ini")


def test_restore_estimate_uses_project_height(engine, settings, monkeypatch):
    from app.core.models import VideoMeta
    from app.worker import process

    p_1440 = _add(
        engine,
        Project(
            status="archived",
            youtube_url="https://youtu.be/dQw4w9WgXcQ",
            duration_sec=600.0,
            ranges=[[0.0, 300.0]],
            download_max_height=1440,
        ),
    )
    p_null = _add(
        engine,
        Project(
            status="archived",
            youtube_url="https://youtu.be/dQw4w9WgXcQ",
            duration_sec=600.0,
            ranges=[[0.0, 300.0]],
            download_max_height=None,
        ),
    )
    meta = VideoMeta(
        source_type="youtube",
        project_id="v",
        title="T",
        channel="C",
        duration=600.0,
        video_id="v",
        estimated_bytes=4 * GB,
        resolution_options=[
            {"height": 1080, "label": "1080p", "estimated_bytes": 4 * GB},
            {"height": 1440, "label": "1440p", "estimated_bytes": 8 * GB},
        ],
    )
    monkeypatch.setattr(process, "default_probe", lambda project, s: meta)
    monkeypatch.setattr(storage.shutil, "disk_usage", lambda p: DiskUsage(500 * GB, 100 * GB, 400 * GB))

    out_1440 = storage.restore_estimate(engine, settings, p_1440.id)
    assert out_1440["estimated_download_bytes"] == 4 * GB

    out_null = storage.restore_estimate(engine, settings, p_null.id)
    assert out_null["estimated_download_bytes"] == 2 * GB
