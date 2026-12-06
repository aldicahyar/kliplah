from datetime import datetime, timedelta, timezone
import warnings

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event
from sqlmodel import Session

from app.api.main import create_app
from app.core.config import Settings
from app.db.engine import get_engine
from app.db.tables import Clip, Job, Project
from app.domain.style import default_style
from app.services import projects
from tests.helpers import make_transcript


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


def test_openapi_schema_includes_w1_response_models(client):
    r = client.get("/openapi.json")
    assert r.status_code == 200
    spec = r.json()
    schemas = spec["components"]["schemas"]

    expected_models = {
        "JobOut",
        "ProjectErrorOut",
        "ClipCountsOut",
        "ProjectOut",
        "ProjectSummaryOut",
        "ProjectCreatedOut",
        "ProjectRangeOut",
        "ProjectDetailOut",
        "ProbeOut",
        "MomentsPartOut",
        "MomentsImportOut",
        "TranslationImportOut",
        "ClipOut",
        "ClipWithStyleOut",
        "BulkActionOut",
        "StyleTemplateOut",
        "HealthOut",
        "SettingsOut",
        "LanguageItemOut",
        "LanguagesOut",
        "ProfileItemOut",
        "StyleSchemaOut",
        "ErrorDetailOut",
        "ErrorEnvelopeOut",
        "FacecamDetectOut",
        "RerenderAllOut",
        "ClipBoundsPatchIn",
        "ReanalyzeMomentsOut",
        "ProjectCancelOut",
        "CurrentStepOut",
        "JobStepOut",
        "StageStepsOut",
        "ProjectStepsOut",
    }
    assert expected_models <= set(schemas)

    summary_props = schemas["ProjectSummaryOut"]["properties"]
    assert {
        "active_job",
        "last_error",
        "clip_counts",
        "current_step",
        "id",
        "status",
        "style",
        "ranges",
        "signals_available",
    } <= set(summary_props)
    assert set(schemas["ClipCountsOut"]["properties"]) == {
        "proposed",
        "ready",
        "approved",
        "rendering",
        "rendered",
        "render_failed",
        "rejected",
    }
    assert set(schemas["MomentsPartOut"]["properties"]) == {"part", "of", "filename", "text"}
    assert set(schemas["MomentsImportOut"]["properties"]) == {"imported", "missing"}
    assert set(schemas["StyleSchemaOut"]["properties"]) == {"schema", "default"}

    list_schema = spec["paths"]["/api/projects"]["get"]["responses"]["200"]["content"]["application/json"]["schema"]
    assert list_schema["items"]["$ref"] == "#/components/schemas/ProjectSummaryOut"

    assert "stage_timings" in schemas["ProjectOut"]["properties"]
    assert "stage_timings" in schemas["ProjectOut"]["required"]
    assert "cancel_requested_at" in schemas["JobOut"]["properties"]
    assert "/api/projects/{project_id}/cancel" in spec["paths"]
    assert {"stage_started_at", "last_progress_at", "progress_detail"} <= set(schemas["JobOut"]["properties"])
    assert {"stage_started_at", "last_progress_at", "progress_detail"} <= set(schemas["JobOut"]["required"])
    assert {"started_at", "last_progress_at"} <= set(schemas["ActiveRenderJobOut"]["properties"])
    assert {"title", "channel", "duration_sec"} <= set(schemas["ProjectCreate"]["properties"])


def test_create_app_openapi_emits_no_warnings(settings):
    app = create_app(settings)
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        spec = app.openapi()
    assert spec["paths"]
    pydantic_warnings = [w for w in caught if "shadows an attribute" in str(w.message)]
    assert pydantic_warnings == []


def test_list_projects_enriches_active_job_last_error_and_clip_counts(client, engine):
    assert client.get("/api/projects").json() == []

    t0 = datetime(2026, 11, 30, 1, 0, 0, tzinfo=timezone.utc)
    p_proc = _add(
        engine,
        Project(
            status="processing",
            title="Sedang diproses",
            style=default_style(),
            created_at=t0 + timedelta(minutes=3),
            updated_at=t0 + timedelta(minutes=3),
        ),
    )
    p_fail = _add(
        engine,
        Project(
            status="failed",
            title="Gagal",
            style=default_style(),
            created_at=t0 + timedelta(minutes=2),
            updated_at=t0 + timedelta(minutes=2),
        ),
    )
    p_fail_no_job = _add(
        engine,
        Project(
            status="failed",
            title="Gagal tanpa job",
            style=default_style(),
            created_at=t0 + timedelta(minutes=1),
            updated_at=t0 + timedelta(minutes=1),
        ),
    )
    p_ready = _add(
        engine,
        Project(
            status="ready",
            title="Siap",
            style=default_style(),
            created_at=t0,
            updated_at=t0,
        ),
    )

    # p_proc jobs: succeeded + queued + running (running must win)
    _add(engine, Job(type="process", project_id=p_proc.id, status="succeeded", created_at=t0))
    _add(engine, Job(type="render", project_id=p_proc.id, status="queued", created_at=t0 + timedelta(seconds=10)))
    running_job = _add(
        engine,
        Job(
            type="process",
            project_id=p_proc.id,
            status="running",
            stage="analyze",
            progress=0.5,
            created_at=t0 + timedelta(seconds=20),
            started_at=t0 + timedelta(seconds=25),
        ),
    )

    # p_fail jobs: older process failed, newer process failed, even newer render failed (ignore render for last_error)
    _add(
        engine,
        Job(
            type="process",
            project_id=p_fail.id,
            status="failed",
            error_code="OLD_ERR",
            error_message="lama",
            created_at=t0,
            finished_at=t0 + timedelta(seconds=10),
        ),
    )
    _add(
        engine,
        Job(
            type="process",
            project_id=p_fail.id,
            status="failed",
            error_code="OLLAMA_UNAVAILABLE",
            error_message="Ollama tidak aktif",
            created_at=t0 + timedelta(seconds=20),
            finished_at=t0 + timedelta(seconds=30),
        ),
    )
    _add(
        engine,
        Job(
            type="render",
            project_id=p_fail.id,
            status="failed",
            error_code="RENDER_ERR",
            error_message="render gagal",
            created_at=t0 + timedelta(seconds=40),
            finished_at=t0 + timedelta(seconds=50),
        ),
    )

    # p_ready has an old failed process job, but project.status == "ready" -> last_error must be None
    _add(
        engine,
        Job(
            type="process",
            project_id=p_ready.id,
            status="failed",
            error_code="TRANSIENT",
            error_message="sudah pulih",
            created_at=t0,
            finished_at=t0 + timedelta(seconds=5),
        ),
    )

    # Clips across statuses + compilation clip (project_id=None)
    _add(engine, Clip(project_id=p_proc.id, origin="ai", rank=1, score=90, status="proposed"))
    _add(engine, Clip(project_id=p_proc.id, origin="ai", rank=2, score=85, status="proposed"))
    _add(engine, Clip(project_id=p_proc.id, origin="ai", rank=3, score=80, status="ready"))
    _add(engine, Clip(project_id=p_proc.id, origin="ai", rank=4, score=75, status="rendered"))
    _add(engine, Clip(project_id=p_proc.id, origin="ai", rank=5, score=70, status="rejected"))
    _add(engine, Clip(project_id=p_fail.id, origin="ai", rank=1, score=60, status="render_failed"))
    _add(engine, Clip(project_id=None, kind="compilation", origin="manual", rank=1, score=0, status="approved"))

    r = client.get("/api/projects")
    assert r.status_code == 200, r.text
    items = r.json()
    assert [item["id"] for item in items] == [p_proc.id, p_fail.id, p_fail_no_job.id, p_ready.id]

    by_id = {item["id"]: item for item in items}

    proc_item = by_id[p_proc.id]
    assert proc_item["stage_timings"] is None
    assert proc_item["active_job"]["id"] == running_job.id
    assert proc_item["active_job"]["status"] == "running"
    assert proc_item["active_job"]["stage"] == "analyze"
    assert proc_item["active_job"]["progress"] == 0.5
    assert "stage_started_at" in proc_item["active_job"] and proc_item["active_job"]["stage_started_at"] is None
    assert "last_progress_at" in proc_item["active_job"] and proc_item["active_job"]["last_progress_at"] is None
    assert "progress_detail" in proc_item["active_job"] and proc_item["active_job"]["progress_detail"] is None
    assert proc_item["last_error"] is None
    assert proc_item["clip_counts"] == {
        "proposed": 2,
        "ready": 1,
        "approved": 0,
        "rendering": 0,
        "rendered": 1,
        "render_failed": 0,
        "rejected": 1,
    }

    fail_item = by_id[p_fail.id]
    assert fail_item["active_job"] is None
    assert fail_item["last_error"] == {"code": "OLLAMA_UNAVAILABLE", "message": "Ollama tidak aktif"}
    assert fail_item["clip_counts"]["render_failed"] == 1
    assert fail_item["clip_counts"]["proposed"] == 0

    assert by_id[p_fail_no_job.id]["last_error"] is None
    assert by_id[p_ready.id]["last_error"] is None
    assert by_id[p_ready.id]["active_job"] is None


def test_list_projects_failed_job_with_missing_error_fields_defaults_cleanly(client, engine):
    p = _add(engine, Project(status="failed", style=default_style()))
    _add(engine, Job(type="process", project_id=p.id, status="failed", error_code=None, error_message=None))

    items = client.get("/api/projects").json()
    assert len(items) == 1
    assert items[0]["last_error"] == {"code": "UNKNOWN", "message": ""}


def test_enrich_project_summaries_avoids_n_plus_1_queries(engine):
    assert projects.enrich_project_summaries(engine, []) == []

    for i in range(6):
        p = _add(
            engine,
            Project(status="failed" if i % 2 == 0 else "processing", style=default_style()),
        )
        _add(engine, Job(type="process", project_id=p.id, status="failed" if i % 2 == 0 else "running"))
        _add(engine, Clip(project_id=p.id, origin="ai", rank=1, score=80, status="proposed"))

    items = projects.list_projects(engine)
    queries: list[str] = []

    def count_queries(conn, cursor, statement, parameters, context, executemany):
        queries.append(statement)

    event.listen(engine, "before_cursor_execute", count_queries)
    try:
        enriched = projects.enrich_project_summaries(engine, items)
    finally:
        event.remove(engine, "before_cursor_execute", count_queries)

    assert len(enriched) == 6
    assert len(queries) <= 4


def test_cors_allows_127_0_0_1_vite_origin(client):
    origin = "http://127.0.0.1:5173"
    preflight = client.options(
        "/api/projects",
        headers={"Origin": origin, "Access-Control-Request-Method": "GET"},
    )
    assert preflight.headers.get("access-control-allow-origin") == origin

    res = client.get("/api/projects", headers={"Origin": origin})
    assert res.status_code == 200
    assert res.headers.get("access-control-allow-origin") == origin


def test_project_patch_retry_and_manual_clip_conform_to_response_models(client, engine, settings):
    p = _add(
        engine,
        Project(
            status="ready",
            last_completed_stage="prepare",
            whisper_model="small",
            duration_sec=120.0,
            style=default_style(),
        ),
    )
    t = make_transcript(10, each=10.0)
    tdir = settings.data_dir / "projects" / p.id / "transcripts" / "small"
    tdir.mkdir(parents=True)
    (tdir / "transcript.json").write_text(t.model_dump_json(), encoding="utf-8")

    patched = client.patch(f"/api/projects/{p.id}", json={"keep_source": True})
    assert patched.status_code == 200, patched.text
    assert patched.json()["keep_source"] is True

    manual = client.post(f"/api/projects/{p.id}/clips", json={"start": 0.0, "end": 30.0})
    assert manual.status_code == 201, manual.text
    assert manual.json()["origin"] == "manual"

    with Session(engine) as s:
        row = s.get(Project, p.id)
        row.status = "failed"
        s.add(row)
        s.commit()

    retried = client.post(f"/api/projects/{p.id}/retry")
    assert retried.status_code == 200, retried.text
    assert retried.json()["project"]["status"] == "queued"
    assert retried.json()["job"]["type"] == "process"
