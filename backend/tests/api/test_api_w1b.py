"""TDD tests for Task B2: cross-project /api/clips, W1b clip actions, upload markers, and render queue pause."""
from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient
from sqlmodel import Session, select

from app.api.main import create_app
from app.core.config import Settings
from app.db.engine import get_engine
from app.db.tables import Clip, Job, Project
from app.domain.style import default_style
from app.services import settings_store
from app.worker import queue


@pytest.fixture
def settings(tmp_path):
    return Settings(_env_file=None, data_dir=tmp_path)


@pytest.fixture
def client(settings):
    with TestClient(create_app(settings)) as c:
        yield c


@pytest.fixture
def engine(client, settings):
    return get_engine(settings)


def _add(engine, row):
    with Session(engine, expire_on_commit=False) as s:
        s.add(row)
        s.commit()
    return row


def _make_project(engine, pid: str, title: str = "Proj", content_type: str = "podcast") -> Project:
    return _add(
        engine,
        Project(
            id=pid,
            source_type="youtube",
            youtube_url=f"https://youtube.com/watch?v={pid}",
            title=title,
            content_type=content_type,
            style=default_style(),
            status="ready",
        ),
    )


def _make_clip(
    engine,
    cid: str,
    pid: str,
    *,
    rank: int = 1,
    score: int = 80,
    status: str = "proposed",
    pieces: list[dict] | None = None,
    platform_uploads: dict | None = None,
    created_at: datetime | None = None,
) -> Clip:
    return _add(
        engine,
        Clip(
            id=cid,
            project_id=pid,
            origin="ai",
            rank=rank,
            score=score,
            pieces=pieces if pieces is not None else [{"project_id": pid, "start": 10.0, "end": 42.5}],
            status=status,
            platform_uploads=platform_uploads if platform_uploads is not None else {},
            created_at=created_at or datetime.now(timezone.utc),
        ),
    )


# ---------- Cross-project GET /api/clips ----------


def test_cross_clips_filters_sorting_pagination_and_enrichment(client, engine):
    _make_project(engine, "p1", title="Podcast Satu", content_type="podcast")
    _make_project(engine, "p2", title="Gaming Dua", content_type="gaming")

    t0 = datetime(2026, 1, 1, 12, 0, tzinfo=timezone.utc)
    _make_clip(engine, "c1", "p1", rank=2, score=90, status="proposed", created_at=t0)
    _make_clip(
        engine,
        "c2",
        "p1",
        rank=1,
        score=75,
        status="ready",
        pieces=[{"project_id": "p1", "start": 0.0, "end": 12.345}],
        created_at=t0 + timedelta(minutes=1),
    )
    _make_clip(
        engine,
        "c3",
        "p2",
        rank=1,
        score=85,
        status="rendered",
        platform_uploads={"tiktok": {"uploaded": True, "uploaded_at": "2026-01-02"}},
        created_at=t0 + timedelta(minutes=2),
    )
    _make_clip(
        engine,
        "c4",
        "p2",
        rank=3,
        score=95,
        status="rendered",
        platform_uploads={
            "tiktok": {"uploaded": True, "uploaded_at": "2026-01-02"},
            "reels": {"uploaded": True, "uploaded_at": "2026-01-02"},
            "shorts": {"uploaded": True, "uploaded_at": "2026-01-02"},
        },
        created_at=t0 + timedelta(minutes=3),
    )
    _make_clip(engine, "c5", "p2", rank=4, score=40, status="rejected", created_at=t0 + timedelta(minutes=4))

    # Active render job for c2
    _add(engine, Job(id="j_render_c2", type="render", project_id="p1", clip_id="c2", status="running", progress=0.45))

    # Default sort (score_desc)
    r = client.get("/api/clips")
    assert r.status_code == 200, r.text
    body = r.json()
    assert [it["id"] for it in body["items"]] == ["c4", "c1", "c3", "c2", "c5"]
    assert body["total"] == 5
    assert body["status_counts"] == {
        "proposed": 1,
        "ready": 1,
        "approved": 0,
        "rendering": 0,
        "rendered": 2,
        "render_failed": 0,
        "rejected": 1,
    }

    # Enrichment check on c2
    c2_item = next(it for it in body["items"] if it["id"] == "c2")
    assert c2_item["duration_sec"] == 12.35
    assert c2_item["project_title"] == "Podcast Satu"
    assert c2_item["project_content_type"] == "podcast"
    assert c2_item["platform_uploads"] == {
        "tiktok": {"uploaded": False, "uploaded_at": None},
        "reels": {"uploaded": False, "uploaded_at": None},
        "shorts": {"uploaded": False, "uploaded_at": None},
    }
    assert c2_item["active_render_job"] == {
        "id": "j_render_c2",
        "status": "running",
        "progress": 0.45,
        "error_code": None,
        "error_message": None,
        "started_at": None,
        "last_progress_at": None,
    }

    # Comma-separated status + project_id + min_score
    r = client.get("/api/clips", params={"status": "proposed,ready", "project_id": "p1", "min_score": 80})
    assert r.status_code == 200
    assert [it["id"] for it in r.json()["items"]] == ["c1"]
    assert r.json()["status_counts"]["proposed"] == 1
    assert r.json()["status_counts"]["rendered"] == 0

    # Platform + uploaded filters
    r = client.get("/api/clips", params={"status": "rendered", "platform": "tiktok", "uploaded": "true"})
    assert [it["id"] for it in r.json()["items"]] == ["c4", "c3"]

    r = client.get("/api/clips", params={"status": "rendered", "platform": "reels", "uploaded": "false"})
    assert [it["id"] for it in r.json()["items"]] == ["c3"]

    # Platform=None & uploaded=True -> all 3 uploaded
    r = client.get("/api/clips", params={"status": "rendered", "uploaded": "true"})
    assert [it["id"] for it in r.json()["items"]] == ["c4"]

    # Platform=None & uploaded=False -> at least 1 not uploaded
    r = client.get("/api/clips", params={"status": "rendered", "uploaded": "false"})
    assert [it["id"] for it in r.json()["items"]] == ["c3"]

    # Sort variants & pagination
    r = client.get("/api/clips", params={"sort": "created_desc", "page": 2, "page_size": 2})
    assert r.status_code == 200
    assert [it["id"] for it in r.json()["items"]] == ["c3", "c2"]
    assert r.json()["total"] == 5

    r = client.get("/api/clips", params={"sort": "rank_asc"})
    assert r.status_code == 200
    assert [it["id"] for it in r.json()["items"]][:2] == ["c3", "c2"]


def test_cross_clips_active_render_job_exposes_timestamps(client, engine):
    _make_project(engine, "p1", title="Proj", content_type="podcast")
    _make_clip(engine, "c1", "p1", status="rendering")
    t_start = datetime(2026, 12, 3, 10, 0, 0, tzinfo=timezone.utc)
    t_prog = datetime(2026, 12, 3, 10, 0, 15, tzinfo=timezone.utc)
    _add(
        engine,
        Job(
            id="j_render_ts",
            type="render",
            project_id="p1",
            clip_id="c1",
            status="running",
            progress=0.5,
            started_at=t_start,
            last_progress_at=t_prog,
        ),
    )

    r = client.get("/api/clips")
    assert r.status_code == 200, r.text
    item = r.json()["items"][0]
    assert item["active_render_job"] == {
        "id": "j_render_ts",
        "status": "running",
        "progress": 0.5,
        "error_code": None,
        "error_message": None,
        "started_at": "2026-12-03T10:00:00Z",
        "last_progress_at": "2026-12-03T10:00:15Z",
    }


def test_cross_clips_validation_errors(client):
    assert client.get("/api/clips", params={"status": "proposed,bogus"}).status_code == 422
    assert client.get("/api/clips", params={"platform": "vimeo"}).status_code == 422
    assert client.get("/api/clips", params={"sort": "random"}).status_code == 422
    assert client.get("/api/clips", params={"min_score": 101}).status_code == 422


# ---------- W1b clip routes ----------


def test_ready_render_reject_below_and_uploads_routes(client, engine):
    _make_project(engine, "p1")
    _make_clip(engine, "c_hi", "p1", score=88, status="proposed")
    _make_clip(engine, "c_lo1", "p1", score=40, status="proposed")
    _make_clip(engine, "c_lo2", "p1", score=55, status="proposed")

    # POST /ready (idempotent)
    r = client.post("/api/clips/c_hi/ready")
    assert r.status_code == 200
    assert r.json()["status"] == "ready"
    assert client.post("/api/clips/c_hi/ready").status_code == 200

    # POST /render queues render job without changing status prematurely
    r = client.post("/api/clips/c_hi/render")
    assert r.status_code == 200
    assert r.json()["status"] == "ready"
    with Session(engine) as s:
        jobs = s.exec(select(Job).where(Job.clip_id == "c_hi", Job.type == "render")).all()
        assert len(jobs) == 1 and jobs[0].status == "queued"

    # POST /reject-below (registered before /{clip_id})
    r = client.post("/api/clips/reject-below", json={"min_score": 60, "project_id": "p1"})
    assert r.status_code == 200, r.text
    assert r.json() == {"rejected_count": 2, "skipped_count": 0}

    # PATCH /uploads (does not set needs_rerender)
    _make_clip(engine, "c_done", "p1", status="rendered")
    r = client.patch("/api/clips/c_done/uploads", json={"platform": "tiktok", "uploaded": True})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["needs_rerender"] is False
    assert body["platform_uploads"]["tiktok"]["uploaded"] is True
    assert body["platform_uploads"]["tiktok"]["uploaded_at"] is not None

    r = client.patch("/api/clips/c_done/uploads", json={"platform": "tiktok", "uploaded": False})
    assert r.status_code == 200
    assert r.json()["platform_uploads"]["tiktok"]["uploaded"] is False
    assert r.json()["platform_uploads"]["tiktok"]["uploaded_at"] is None


# ---------- Render queue status, pause/resume, outlier exclusion, and worker compliance ----------


def test_render_queue_status_outliers_and_pause_resume(client, engine):
    _make_project(engine, "p1")
    _make_clip(engine, "c1", "p1", status="ready")
    _make_clip(engine, "c2", "p1", status="approved")
    _make_clip(engine, "c3", "p1", status="proposed")

    now_ts = datetime.now(timezone.utc)
    # Valid render jobs (20s and 40s -> avg 30.0s)
    _add(
        engine,
        Job(
            id="j_ok1",
            type="render",
            project_id="p1",
            status="succeeded",
            started_at=now_ts - timedelta(seconds=20),
            finished_at=now_ts,
        ),
    )
    _add(
        engine,
        Job(
            id="j_ok2",
            type="render",
            project_id="p1",
            status="succeeded",
            started_at=now_ts - timedelta(seconds=40),
            finished_at=now_ts,
        ),
    )
    # Outliers: < 1.0s and > 600.0s
    _add(
        engine,
        Job(
            id="j_fast",
            type="render",
            project_id="p1",
            status="succeeded",
            started_at=now_ts - timedelta(milliseconds=500),
            finished_at=now_ts,
        ),
    )
    _add(
        engine,
        Job(
            id="j_sleep",
            type="render",
            project_id="p1",
            status="succeeded",
            started_at=now_ts - timedelta(seconds=900),
            finished_at=now_ts,
        ),
    )
    # Active jobs
    _add(engine, Job(id="j_q", type="render", project_id="p1", clip_id="c1", status="queued"))
    _add(engine, Job(id="j_r", type="render", project_id="p1", clip_id="c2", status="running"))

    r = client.get("/api/system/render-queue")
    assert r.status_code == 200, r.text
    q = r.json()
    assert q["paused"] is False
    assert q["queued_count"] == 1
    assert q["running_count"] == 1
    assert q["ready_count"] == 2
    assert q["sample_count"] == 2
    assert q["avg_render_sec"] == 30.0
    assert q["fallback_min_sec"] == 14
    assert q["fallback_max_sec"] == 70

    # Pause & resume
    r = client.post("/api/system/render-queue/pause")
    assert r.status_code == 200 and r.json()["paused"] is True
    r = client.post("/api/system/render-queue/resume")
    assert r.status_code == 200 and r.json()["paused"] is False


def test_worker_allow_render_false_skips_render_but_claims_process(engine):
    with Session(engine) as s:
        p = Project(id="p_w", source_type="youtube", style=default_style(), status="queued")
        s.add(p)
        s.commit()
        c = Clip(id="c_w", project_id="p_w", origin="ai", rank=1, score=80, status="ready")
        s.add(c)
        s.commit()
        j_proc = queue.enqueue(s, "process", "p_w")
        j_rend = queue.enqueue(s, "render", "p_w", "c_w")

        assert queue.has_queued_render(s, allow_render=False) is False
        assert queue.has_queued_render(s, allow_render=True) is True

        claimed = queue.claim_next(s, allow_render=False)
        assert claimed is not None
        assert claimed.id == j_proc.id
        assert claimed.type == "process"

        # Render job stays queued
        assert s.get(Job, j_rend.id).status == "queued"

        # Settings store helper keeps get_app_settings at 9 keys
        assert settings_store.is_render_paused(s) is False
        assert settings_store.set_render_paused(s, True) is True
        assert settings_store.is_render_paused(s) is True
        assert len(settings_store.get_app_settings(s)) == 10


def test_s1_s4_invariants_health_and_settings_keys(client):
    health = client.get("/api/system/health")
    assert health.status_code == 200
    assert len(health.json()) == 12

    settings_resp = client.get("/api/system/settings")
    assert settings_resp.status_code == 200
    assert len(settings_resp.json()) == 10


def test_patch_clip_hook_text_persists_across_cross_list_fetch(client, engine):
    _make_project(engine, "p_hook", title="Project Hook")
    _add(
        engine,
        Clip(
            id="c_hook",
            project_id="p_hook",
            origin="ai",
            rank=1,
            score=85,
            status="proposed",
            pieces=[{"project_id": "p_hook", "start": 10.0, "end": 42.5}],
            hook_text="Hook ketiga awal",
            hook_options=["Hook pertama", "Hook kedua pilihan", "Hook ketiga awal"],
        ),
    )

    patch_resp = client.patch("/api/clips/c_hook", json={"hook_text": "Hook kedua pilihan"})
    assert patch_resp.status_code == 200, patch_resp.text
    assert patch_resp.json()["hook_text"] == "Hook kedua pilihan"

    list_resp = client.get("/api/clips", params={"status": "proposed", "project_id": "p_hook"})
    assert list_resp.status_code == 200, list_resp.text
    assert list_resp.json()["items"][0]["hook_text"] == "Hook kedua pilihan"

