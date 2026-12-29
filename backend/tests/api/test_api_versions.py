"""HTTP tests for clip version deletion, cancel-render, and grouped listing (V20d-1)."""
from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event
from sqlmodel import Session

from app.api.main import create_app
from app.core.config import Settings
from app.db.engine import get_engine
from app.db.tables import Clip, Job, Project
from app.domain.style import default_style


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


@pytest.fixture
def project_and_version(engine) -> tuple[Project, Clip, Clip]:
    project = _add(engine, Project(id="p1", status="ready", style=default_style()))
    primary = _add(engine, Clip(id="prim", project_id=project.id, origin="ai", rank=1, score=80, status="ready"))
    version = _add(engine, Clip(
        id="ver1", project_id=project.id, origin="ai", rank=2, score=80,
        aspect="16:9", version_of=primary.id, status="ready",
    ))
    return project, primary, version


def test_delete_version_http_204_and_errors(client, engine, project_and_version):
    _, primary, version = project_and_version

    refused = client.delete(f"/api/clips/{primary.id}")
    assert refused.status_code == 409
    assert refused.json()["error"]["message"] == "Klip utama tidak bisa dihapus. Pakai Tolak."

    deleted = client.delete(f"/api/clips/{version.id}")
    assert deleted.status_code == 204
    assert deleted.content == b""

    missing = client.delete(f"/api/clips/{version.id}")
    assert missing.status_code == 404


def test_cancel_render_http(client, engine, project_and_version):
    project, _, version = project_and_version
    _add(engine, Job(id="j_q", type="render", project_id=project.id, clip_id=version.id, status="queued"))

    res = client.post(f"/api/clips/{version.id}/cancel-render")
    assert res.status_code == 200
    assert res.json() == {"cancelled": True}

    again = client.post(f"/api/clips/{version.id}/cancel-render")
    assert again.status_code == 200
    assert again.json() == {"cancelled": False}


def _seed_clip(engine, cid: str, pid: str, *, score: int = 80, status: str = "ready",
               aspect: str = "9:16", version_of: str | None = None, minute: int = 0, rank: int = 1) -> Clip:
    t = datetime(2026, 12, 28, 10, minute, 0, tzinfo=timezone.utc)
    return _add(engine, Clip(
        id=cid, project_id=pid, origin="ai", rank=rank, score=score, status=status,
        aspect=aspect, version_of=version_of, created_at=t, updated_at=t,
        pieces=[{"project_id": pid, "start": 0.0, "end": 10.0}],
    ))


def test_group_is_never_split_between_pages(client, engine):
    _add(engine, Project(id="p1", status="ready", style=default_style()))
    _seed_clip(engine, "a", "p1", score=90, minute=1)
    _seed_clip(engine, "p", "p1", score=80, minute=2)
    _seed_clip(engine, "v1", "p1", score=80, aspect="16:9", version_of="p", minute=3)
    _seed_clip(engine, "v2", "p1", score=80, aspect="1:1", version_of="p", minute=4)
    _seed_clip(engine, "v3", "p1", score=80, aspect="4:5", version_of="p", minute=5)
    _seed_clip(engine, "b", "p1", score=70, minute=6)

    page1 = client.get("/api/clips?status=ready&grouped=true&page=1&page_size=2").json()
    page2 = client.get("/api/clips?status=ready&grouped=true&page=2&page_size=2").json()
    assert [c["id"] for c in page1["items"]] == ["a", "p", "v1", "v2", "v3"]
    assert (page1["total"], page1["total_pages"]) == (6, 2)
    assert [c["id"] for c in page2["items"]] == ["b"]
    assert (page2["total"], page2["total_pages"]) == (6, 2)


def test_ungrouped_list_keeps_old_order_and_computes_total_pages(client, engine):
    empty = client.get("/api/clips?status=ready").json()
    assert (empty["total"], empty["total_pages"]) == (0, 0)

    _add(engine, Project(id="p1", status="ready", style=default_style()))
    _seed_clip(engine, "a", "p1", score=90, minute=1)
    _seed_clip(engine, "p", "p1", score=80, minute=2)
    _seed_clip(engine, "v1", "p1", score=75, aspect="16:9", version_of="p", minute=3)
    _seed_clip(engine, "b", "p1", score=78, minute=4)

    res = client.get("/api/clips?status=ready&page=1&page_size=2").json()
    assert [c["id"] for c in res["items"]] == ["a", "p"]
    assert (res["total"], res["total_pages"]) == (4, 2)


def test_version_in_other_status_keeps_full_group_summary(client, engine):
    _add(engine, Project(id="p1", status="ready", style=default_style()))
    _seed_clip(engine, "p", "p1", score=80, status="ready", aspect="9:16", minute=1)
    _seed_clip(engine, "v", "p1", score=80, status="rendered", aspect="16:9", version_of="p", minute=2)

    rendered = client.get("/api/clips?status=rendered&grouped=true").json()["items"]
    ready = client.get("/api/clips?status=ready&grouped=true").json()["items"]
    expected = {
        "primary_id": "p",
        "members": [
            {"id": "p", "aspect": "9:16", "status": "ready"},
            {"id": "v", "aspect": "16:9", "status": "rendered"},
        ],
    }
    assert [c["id"] for c in rendered] == ["v"]
    assert rendered[0]["group"] == expected
    assert ready[0]["group"] == expected


def test_newest_first_grouped_puts_old_primary_with_new_version_first(client, engine):
    _add(engine, Project(id="p1", status="ready", style=default_style()))
    _seed_clip(engine, "old_p", "p1", score=70, minute=1)
    _seed_clip(engine, "mid", "p1", score=80, minute=2)
    _seed_clip(engine, "new_v", "p1", score=70, aspect="16:9", version_of="old_p", minute=3)

    items = client.get("/api/clips?status=ready&sort=created_desc&grouped=true").json()["items"]
    assert [c["id"] for c in items] == ["old_p", "new_v", "mid"]


def test_min_score_filter_stays_per_clip_while_group_keeps_all_members(client, engine):
    _add(engine, Project(id="p1", status="ready", style=default_style()))
    _seed_clip(engine, "p", "p1", score=85, minute=1)
    _seed_clip(engine, "v", "p1", score=40, aspect="16:9", version_of="p", minute=2)

    items = client.get("/api/clips?status=ready&min_score=70&grouped=true").json()["items"]
    assert [c["id"] for c in items] == ["p"]
    assert [m["id"] for m in items[0]["group"]["members"]] == ["p", "v"]


def test_every_clip_endpoint_returns_group(client, engine, monkeypatch):
    from app.services import materials as materials_svc

    p = _add(engine, Project(id="p1", status="ready", duration_sec=60.0, style=default_style()))
    _seed_clip(engine, "c1", p.id, status="proposed", aspect="9:16", minute=1)
    monkeypatch.setattr(materials_svc, "start_materials", lambda eng, cid, settings=None: Session(eng).get(Clip, cid))

    def assert_group(resp, clip_id: str, expected_ids: set[str] | None = None) -> dict:
        assert resp.status_code in (200, 201, 202), f"{resp.request.method} {resp.request.url}: {resp.text}"
        body = resp.json()
        assert "group" in body
        assert body["group"]["primary_id"] == body["group"]["members"][0]["id"]
        if expected_ids is not None:
            assert {m["id"] for m in body["group"]["members"]} == expected_ids
        else:
            assert clip_id in {m["id"] for m in body["group"]["members"]}
        return body

    assert_group(client.get("/api/clips/c1"), "c1", {"c1"})
    assert_group(client.patch("/api/clips/c1", json={"hook_text": "baru"}), "c1", {"c1"})
    assert_group(client.post("/api/clips/c1/ready"), "c1", {"c1"})
    assert_group(client.post("/api/clips/c1/render"), "c1", {"c1"})
    assert_group(client.post("/api/clips/c1/restore"), "c1", {"c1"})
    assert_group(client.post("/api/clips/c1/approve"), "c1", {"c1"})
    dup = assert_group(client.post("/api/clips/c1/duplicate", json={"aspect": "16:9"}), "c1")
    assert {m["id"] for m in dup["group"]["members"]} == {"c1", dup["id"]}
    assert_group(client.patch("/api/clips/c1/uploads", json={"platform": "tiktok", "uploaded": True}), "c1")
    assert_group(client.post("/api/clips/c1/materials"), "c1")

    client.delete(f"/api/clips/{dup['id']}")
    assert_group(client.post("/api/clips/c1/reject"), "c1", {"c1"})

    proj_list = client.get(f"/api/projects/{p.id}/clips").json()
    assert all("group" in item for item in proj_list)
    assert client.get("/api/clips").json()["items"][0]["group"]["primary_id"] == "c1"


def test_create_manual_clip_returns_group(client, engine, settings):
    from tests.helpers import make_transcript

    p = _add(engine, Project(id="p1", status="ready", whisper_model="small", duration_sec=60.0, style=default_style()))
    tdir = settings.data_dir / "projects" / p.id / "transcripts" / "small"
    tdir.mkdir(parents=True)
    (tdir / "transcript.json").write_text(make_transcript(10, each=6.0).model_dump_json(), encoding="utf-8")

    r = client.post(f"/api/projects/{p.id}/clips", json={"start": 0.0, "end": 12.0})
    assert r.status_code == 201, r.text
    body = r.json()
    assert body["group"] == {
        "primary_id": body["id"],
        "members": [{"id": body["id"], "aspect": "9:16", "status": "proposed"}],
    }


def test_list_clips_select_count_constant_for_2_and_12(client, engine):
    _add(engine, Project(id="p1", status="ready", style=default_style()))
    _seed_clip(engine, "c1", "p1", minute=1)
    _seed_clip(engine, "c2", "p1", minute=2)

    def count_selects() -> int:
        count = 0

        def on_exec(_conn, _cursor, statement, _params, _ctx, _many) -> None:
            nonlocal count
            if statement.lstrip().upper().startswith("SELECT"):
                count += 1

        event.listen(engine, "before_cursor_execute", on_exec)
        try:
            r = client.get("/api/clips?grouped=true")
            assert r.status_code == 200
        finally:
            event.remove(engine, "before_cursor_execute", on_exec)
        return count

    two_count = count_selects()
    for i in range(3, 13):
        _seed_clip(engine, f"c{i}", "p1", minute=i)
    twelve_count = count_selects()
    assert twelve_count == two_count
