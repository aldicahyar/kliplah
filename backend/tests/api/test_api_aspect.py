"""Output aspect over HTTP: project creation, clip reads and clip patches (V20a)."""
import pytest
from fastapi.testclient import TestClient
from sqlmodel import Session

from app.api.main import create_app
from app.core.config import Settings
from app.db.engine import get_engine
from app.db.tables import Clip, Project
from app.domain.style import default_style
from app.services import projects

VIDEO_URL = "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
UNKNOWN_ASPECT_MESSAGE = "Rasio harus salah satu dari: 9:16, 3:4, 4:5, 1:1, 4:3, 16:9, 21:9, 2.39:1."


@pytest.fixture
def settings(tmp_path):
    return Settings(_env_file=None, data_dir=tmp_path)


@pytest.fixture
def client(settings):
    with TestClient(create_app(settings)) as c:  # `with` runs startup (init_db + default template)
        yield c


@pytest.fixture
def engine(client, settings):
    return get_engine(settings)


@pytest.fixture
def fake_probe(monkeypatch):
    """Uploads are not real videos here; records which files were probed."""
    probed = []

    def probe(path, fallback_title=None):
        probed.append(path)
        return {"title": "v", "duration": 60.0, "width": 1280, "height": 720, "has_audio": True, "chapters": []}

    monkeypatch.setattr(projects, "probe_media_file", probe)
    return probed


@pytest.fixture
def clip(engine) -> Clip:
    """A 16:9 clip in a 16:9 project."""
    with Session(engine, expire_on_commit=False) as s:
        project = Project(status="ready", style=default_style(), clip_aspect="16:9")
        s.add(project)
        s.commit()
        row = Clip(project_id=project.id, origin="ai", rank=1, score=70, aspect="16:9",
                   pieces=[{"project_id": project.id, "start": 0.0, "end": 10.0}])
        s.add(row)
        s.commit()
    return row


def _create(client, source: str, **fields):
    if source == "link":
        return client.post("/api/projects", json={"url": VIDEO_URL, **fields})
    return client.post("/api/projects/upload", data=fields,
                       files={"file": ("v.mp4", b"\x00" * 16, "video/mp4")})


@pytest.mark.parametrize("source", ["link", "upload"])
@pytest.mark.parametrize("fields, expected", [({"clip_aspect": "16:9"}, "16:9"), ({}, "9:16")])
def test_create_project_with_aspect(client, fake_probe, source, fields, expected):
    r = _create(client, source, **fields)
    assert r.status_code == 201, r.text
    assert r.json()["project"]["clip_aspect"] == expected
    assert [p["clip_aspect"] for p in client.get("/api/projects").json()] == [expected]


@pytest.mark.parametrize("source", ["link", "upload"])
def test_create_project_with_unknown_aspect_is_refused(client, settings, fake_probe, source):
    r = _create(client, source, clip_aspect="2:1")
    assert r.status_code == 422
    assert r.json() == {"error": {"code": "VALIDATION", "message": UNKNOWN_ASPECT_MESSAGE}}
    assert client.get("/api/projects").json() == []
    assert fake_probe == []  # refused before the expensive probe
    assert [p for p in (settings.data_dir / "uploads").rglob("*") if p.is_file()] == []


def test_clip_reads_include_aspect(client, clip):
    assert client.get(f"/api/clips/{clip.id}").json()["aspect"] == "16:9"
    assert [c["aspect"] for c in client.get("/api/clips").json()["items"]] == ["16:9"]
    assert [c["aspect"] for c in client.get(f"/api/projects/{clip.project_id}/clips").json()] == ["16:9"]


def test_patch_clip_aspect(client, clip):
    r = client.patch(f"/api/clips/{clip.id}", json={"aspect": "1:1"})
    assert (r.status_code, r.json()["aspect"]) == (200, "1:1")
    refused = client.patch(f"/api/clips/{clip.id}", json={"aspect": "2:1"})
    assert refused.status_code == 422
    assert refused.json()["error"]["message"] == UNKNOWN_ASPECT_MESSAGE


def test_duplicate_clip_returns_the_new_clip(client, clip):
    r = client.post(f"/api/clips/{clip.id}/duplicate", json={"aspect": "9:16"})
    assert r.status_code == 201, r.text
    body = r.json()
    assert (body["aspect"], body["rank"], body["status"]) == ("9:16", 2, "proposed")
    assert body["id"] != clip.id
    assert body["effective_style"]["subtitle"]["enabled"] is True
    assert client.get(f"/api/clips/{body['id']}").json() == body


@pytest.mark.parametrize("body", [{"aspect": "2:1"}, {}, {"aspect": 9}])
def test_duplicate_clip_with_bad_aspect(client, clip, body):
    assert client.post(f"/api/clips/{clip.id}/duplicate", json=body).status_code == 422
    assert client.get("/api/clips").json()["total"] == 1


def test_duplicate_unknown_or_rejected_clip(client, clip):
    assert client.post("/api/clips/tidak-ada/duplicate", json={"aspect": "1:1"}).status_code == 404
    client.post(f"/api/clips/{clip.id}/reject")
    r = client.post(f"/api/clips/{clip.id}/duplicate", json={"aspect": "1:1"})
    assert (r.status_code, r.json()["error"]["code"]) == (409, "INVALID_STATE")


def test_thumbnail_route_reads_the_clip_folder(client, clip, settings):
    folder = settings.data_dir / "projects" / clip.project_id / "clips" / clip.id
    folder.mkdir(parents=True)
    (folder / "thumb.jpg").write_bytes(b"gambar")
    copy_id = client.post(f"/api/clips/{clip.id}/duplicate", json={"aspect": "1:1"}).json()["id"]
    assert client.get(f"/api/clips/{copy_id}/thumbnail").content == b"gambar"
