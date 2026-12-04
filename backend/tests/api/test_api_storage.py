"""P-21 storage endpoints: report, summary, orphan cleanup, limits, archive and archived-project guards."""
import os
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlmodel import Session

from app.api.main import create_app
from app.core.config import Settings
from app.db.engine import get_engine
from app.db.tables import Clip, Job, Project
from app.domain.style import default_style
from app.services import storage

SOURCE_GONE = "Video sumber sudah dihapus untuk menghemat ruang."


@pytest.fixture
def settings(tmp_path):
    return Settings(_env_file=None, data_dir=tmp_path)


@pytest.fixture
def client(settings):
    storage.invalidate_cache()
    with TestClient(create_app(settings)) as c:
        yield c
    storage.invalidate_cache()


@pytest.fixture
def engine(client, settings):
    return get_engine(settings)


def _add(engine, row):
    with Session(engine, expire_on_commit=False) as s:
        s.add(row)
        s.commit()
    return row


def _write(path: Path, size: int) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b"x" * size)


def _old(path: Path) -> None:
    ts = time.time() - 3600
    for root, dirs, files in os.walk(path):
        for n in files + dirs:
            os.utime(Path(root) / n, (ts, ts))
    os.utime(path, (ts, ts))


@pytest.fixture
def archived_project(client, engine, settings):
    p = _add(engine, Project(status="ready", style=default_style(), last_completed_stage="prepare"))
    d = Path(settings.data_dir) / "projects" / p.id
    _write(d / "source.mp4", 100)
    _write(d / "proxy.mp4", 30)
    _write(d / "clips" / "c" / "final.mp4", 10)
    clip = _add(engine, Clip(project_id=p.id, origin="ai", rank=1, score=70, status="rendered",
                             pieces=[{"project_id": p.id, "start": 1.0, "end": 20.0}]))
    r = client.post(f"/api/projects/{p.id}/archive")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["freed_bytes"] == 130 and body["failed"] == []
    assert body["project"]["status"] == "archived"
    return p, clip


def test_storage_endpoint_returns_report(client, engine, settings):
    p = _add(engine, Project(status="ready", title="Satu"))
    _write(Path(settings.data_dir) / "projects" / p.id / "source.mp4", 50)
    _write(Path(settings.data_dir) / "projects" / "sisa" / "x.part", 5)
    _old(Path(settings.data_dir) / "projects" / "sisa")
    r = client.get("/api/system/storage")
    assert r.status_code == 200
    body = r.json()
    for key in ("data_total_bytes", "models", "disk_free_bytes", "disk_total_bytes", "projects", "orphans",
                "limits", "warnings", "archive_suggestions"):
        assert key in body
    assert body["projects"][0]["usage"]["source"] == 50
    assert [o["path_name"] for o in body["orphans"]] == ["projects/sisa"]
    assert body["limits"] == {"data_max_gb": 20, "disk_min_free_gb": 20, "archive_after_days": 14}
    summary = client.get("/api/system/storage/summary").json()
    assert set(summary) == {"data_total_bytes", "disk_free_bytes", "warnings"}


def test_cleanup_orphans_endpoint(client, settings):
    _write(Path(settings.data_dir) / "projects" / "sisa" / "x.part", 5)
    _old(Path(settings.data_dir) / "projects" / "sisa")
    r = client.post("/api/system/storage/cleanup-orphans", json={"names": ["projects/sisa", "projects/lain"]})
    assert r.status_code == 200
    assert r.json() == {"removed": ["projects/sisa"], "failed": [], "freed_bytes": 5}
    assert not (Path(settings.data_dir) / "projects" / "sisa").exists()


def test_storage_limits_endpoint(client):
    r = client.put("/api/system/storage/limits", json={"data_max_gb": 1})
    assert r.status_code == 200 and r.json()["data_max_gb"] == 1
    assert client.get("/api/system/storage").json()["limits"]["data_max_gb"] == 1
    assert client.put("/api/system/storage/limits", json={"data_max_gb": 0}).status_code == 422
    assert client.put("/api/system/storage/limits", json={"archive_after_days": "x"}).status_code == 422


def test_archive_rejects_processing(client, engine):
    p = _add(engine, Project(status="processing"))
    _add(engine, Job(type="process", project_id=p.id, status="running"))
    r = client.post(f"/api/projects/{p.id}/archive")
    assert r.status_code == 409
    assert r.json()["error"]["message"].startswith("Project ini tidak bisa diarsipkan sekarang")


def test_actions_needing_source_rejected_after_archive(client, engine, archived_project):
    p, clip = archived_project
    checks = [
        client.post(f"/api/projects/{p.id}/reanalyze-moments"),
        client.post(f"/api/clips/{clip.id}/render"),
        client.patch(f"/api/projects/{p.id}/clip-bounds", json={"min_clip_sec": 20, "max_clip_sec": 60}),
        client.get(f"/api/projects/{p.id}/proxy"),
        client.post(f"/api/projects/{p.id}/facecam/detect"),
    ]
    for r in checks:
        assert r.status_code == 409, r.text
        assert r.json()["error"]["message"] == SOURCE_GONE
    with Session(engine) as s:
        c = s.get(Clip, clip.id)
        c.status = "proposed"
        s.add(c)
        s.commit()
    r = client.post(f"/api/clips/{clip.id}/approve")
    assert r.status_code == 409 and r.json()["error"]["message"] == SOURCE_GONE
    with Session(engine) as s:
        assert s.get(Clip, clip.id).status == "proposed"


def test_rendered_clip_file_still_served_after_archive(client, engine, settings, archived_project):
    p, _ = archived_project
    assert (Path(settings.data_dir) / "projects" / p.id / "clips" / "c" / "final.mp4").exists()


def test_delete_archived_project_allowed(client, archived_project, settings):
    p, _ = archived_project
    assert client.delete(f"/api/projects/{p.id}").status_code == 204
    assert not (Path(settings.data_dir) / "projects" / p.id).exists()


# ---------- P-21b ----------

def test_storage_report_project_details(client, engine):
    p = _add(engine, Project(status="ready", youtube_url="https://youtu.be/abc", title="X"))
    _add(engine, Clip(project_id=p.id, origin="ai", rank=1, score=81, status="proposed"))
    row = client.get("/api/system/storage").json()["projects"][0]
    assert row["clip_counts"] == {"proposed": 1} and row["unrendered_count"] == 1
    assert row["clip_scores"] == [{"status": "proposed", "score": 81}]
    assert row["youtube_url"] == "https://youtu.be/abc" and row["archive_note"] is None


def test_archive_note_exposed_on_project(client, archived_project):
    p, _ = archived_project
    body = client.get(f"/api/projects/{p.id}").json()["project"]
    assert body["archive_note"]["deleted"]["source"] == 100
    assert body["archive_note"]["deleted"]["proxy"] == 30
    assert body["archive_note"]["freed_bytes"] == 130


def test_restore_endpoints(client, engine, archived_project):
    p, clip = archived_project
    with Session(engine) as s:
        row = s.get(Project, p.id)
        row.youtube_url = "https://youtu.be/dQw4w9WgXcQ"
        s.add(row)
        s.commit()
    r = client.post(f"/api/projects/{p.id}/restore")
    assert r.status_code == 202
    assert r.json()["project"]["status"] == "restoring" and r.json()["job"]["type"] == "restore"
    assert client.post(f"/api/projects/{p.id}/restore").status_code == 409
    assert client.post(f"/api/clips/{clip.id}/render").json()["error"]["message"].startswith("Video sumber sedang")
    r = client.post(f"/api/projects/{p.id}/restore/cancel")
    assert r.status_code == 200 and r.json()["state"] == "cancelled"
    assert r.json()["project"]["status"] == "archived"


def test_restore_rejected_for_upload_and_ready(client, engine):
    up = _add(engine, Project(status="archived", source_type="upload", original_filename="a.mp4"))
    rd = _add(engine, Project(status="ready", youtube_url="https://youtu.be/dQw4w9WgXcQ"))
    for pid in (up.id, rd.id):
        assert client.post(f"/api/projects/{pid}/restore").status_code == 409
    assert client.get(f"/api/projects/{up.id}/restore-estimate").status_code == 409
