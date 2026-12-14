import pytest
from fastapi.testclient import TestClient
from sqlmodel import Session

from app.api.main import create_app
from app.core.config import Settings
from app.core.errors import AppError
from app.db.engine import get_engine
from app.db.tables import Clip, Project
from app.domain.style import default_style
from app.pipeline.render_v2 import PreviewWindow
from app.services import preview as preview_svc
from app.services.preview import PreviewStatus, preview_dir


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


def _add_clip(engine, *, status: str = "proposed") -> Clip:
    with Session(engine, expire_on_commit=False) as s:
        proj = Project(status="ready", style=default_style())
        s.add(proj)
        s.commit()
        clip = Clip(
            project_id=proj.id,
            origin="ai",
            rank=1,
            score=80,
            status=status,
            pieces=[{"project_id": proj.id, "start": 0.0, "end": 20.0}],
            layout_segments=[{"start": 0.0, "end": 20.0, "layout": "fit_blur", "piece_index": 0}],
        )
        s.add(clip)
        s.commit()
        return clip


def test_post_preview_returns_200_ready_with_url(client, engine, monkeypatch):
    clip = _add_clip(engine)
    key = "0123456789abcdef"
    monkeypatch.setattr(
        preview_svc.RUNNER,
        "request",
        lambda _e, _s, _cid, _at: PreviewStatus(
            key=key,
            state="ready",
            progress=1.0,
            window=PreviewWindow(3.0, 11.0),
        ),
    )
    r = client.post(f"/api/clips/{clip.id}/preview", json={"at": 3.0})
    assert r.status_code == 200
    assert r.json() == {
        "state": "ready",
        "key": key,
        "window_start": 3.0,
        "window_end": 11.0,
        "url": f"/api/clips/{clip.id}/preview/{key}/video",
    }


def test_post_preview_returns_202_running_with_progress(client, engine, monkeypatch):
    clip = _add_clip(engine)
    key = "abcdef0123456789"
    monkeypatch.setattr(
        preview_svc.RUNNER,
        "request",
        lambda _e, _s, _cid, _at: PreviewStatus(
            key=key,
            state="running",
            progress=0.25,
            window=PreviewWindow(0.0, 8.0),
        ),
    )
    r = client.post(f"/api/clips/{clip.id}/preview", json={"at": 0.0})
    assert r.status_code == 202
    assert r.json() == {
        "state": "running",
        "key": key,
        "window_start": 0.0,
        "window_end": 8.0,
        "progress": 0.25,
    }


def test_post_preview_returns_409_unavailable_404_missing_and_422_bad_at(client, engine, monkeypatch):
    clip = _add_clip(engine)

    # 422 for non-number, boolean, negative, non-finite
    for bad_body in ({"at": "dua"}, {"at": -1.0}, {"at": True}, {}):
        r = client.post(f"/api/clips/{clip.id}/preview", json=bad_body)
        assert r.status_code == 422, bad_body

    # 404 when clip does not exist (using real runner or stub)
    r_missing = client.post("/api/clips/tidak-ada/preview", json={"at": 0.0})
    assert r_missing.status_code == 404
    assert r_missing.json()["error"]["code"] == "NOT_FOUND"

    # 409 when runner raises PREVIEW_UNAVAILABLE
    def fail_unavailable(*_a, **_kw):
        raise AppError("PREVIEW_UNAVAILABLE", "Video sumber belum tersedia.", status=409)

    monkeypatch.setattr(preview_svc.RUNNER, "request", fail_unavailable)
    r_409 = client.post(f"/api/clips/{clip.id}/preview", json={"at": 0.0})
    assert r_409.status_code == 409
    assert r_409.json() == {
        "error": {"code": "PREVIEW_UNAVAILABLE", "message": "Video sumber belum tersedia."}
    }


def test_get_preview_status_returns_state_progress_message_or_404(client, engine, settings, monkeypatch):
    clip = _add_clip(engine)
    key = "1122334455667788"

    monkeypatch.setattr(preview_svc.RUNNER, "status", lambda _cid, _k: None)
    r_unknown = client.get(f"/api/clips/{clip.id}/preview/{key}")
    assert r_unknown.status_code == 404

    # Disk fallback when server restarted after preview finished
    pdir = preview_dir(clip, settings)
    pdir.mkdir(parents=True, exist_ok=True)
    (pdir / f"{key}.mp4").write_bytes(b"mp4")
    r_disk = client.get(f"/api/clips/{clip.id}/preview/{key}")
    assert r_disk.status_code == 200
    assert r_disk.json() == {"state": "ready", "progress": 1.0, "message": None}

    # In-memory failed status
    monkeypatch.setattr(
        preview_svc.RUNNER,
        "status",
        lambda _cid, _k: PreviewStatus(
            key=key,
            state="failed",
            progress=0.4,
            window=PreviewWindow(0.0, 8.0),
            message="Pratinjau gagal.",
        ),
    )
    r_mem = client.get(f"/api/clips/{clip.id}/preview/{key}")
    assert r_mem.status_code == 200
    assert r_mem.json() == {"state": "failed", "progress": 0.4, "message": "Pratinjau gagal."}


def test_get_preview_video_serves_mp4_with_range_and_rejects_bad_keys_with_404(client, engine, settings):
    clip = _add_clip(engine)
    key = "aabbccddeeff0011"
    pdir = preview_dir(clip, settings)
    pdir.mkdir(parents=True, exist_ok=True)
    (pdir / f"{key}.mp4").write_bytes(b"0123456789ABCDEF")

    r_full = client.get(f"/api/clips/{clip.id}/preview/{key}/video")
    assert r_full.status_code == 200
    assert r_full.headers["content-type"].startswith("video/mp4")
    assert r_full.content == b"0123456789ABCDEF"

    r_range = client.get(f"/api/clips/{clip.id}/preview/{key}/video", headers={"Range": "bytes=4-7"})
    assert r_range.status_code == 206
    assert r_range.content == b"4567"

    # Rejects path traversal / non-hex keys with 404
    for bad_key in ("..%2F..%2Fetc", "nothexkey1234567", "0123456789abcdef/extra", "%2e%2e", "..0123456789abcd"):
        assert client.get(f"/api/clips/{clip.id}/preview/{bad_key}").status_code == 404
        assert client.get(f"/api/clips/{clip.id}/preview/{bad_key}/video").status_code == 404
