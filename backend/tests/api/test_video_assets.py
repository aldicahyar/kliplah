"""V23: upload, list and serve videos for an intro or outro."""
import os
import time

import pytest
from fastapi.testclient import TestClient
from sqlmodel import Session, select

from app.api.main import create_app
from app.core.config import Settings
from app.core.errors import AppError
from app.db.engine import get_engine
from app.db.tables import Asset
from app.pipeline.video_import import ImportedVideo
from app.services import video_assets

VIDEO = bytes(range(256)) * 4


@pytest.fixture
def settings(tmp_path):
    return Settings(_env_file=None, data_dir=tmp_path)


@pytest.fixture
def client(settings):
    with TestClient(create_app(settings)) as c:
        yield c


@pytest.fixture
def importer(monkeypatch):
    def install(run):
        monkeypatch.setattr(video_assets, "import_video", run)

    def works(_raw, out):
        out.write_bytes(VIDEO)
        return ImportedVideo(duration_s=6.5, width=1080, height=1920)

    install(works)
    return install


def upload(client, name="Pembuka Kanal.mov", data=b"isi"):
    return client.post("/api/assets", data={"type": "video"}, files={"file": (name, data, "video/quicktime")})


def assert_nothing_left(settings):
    with Session(get_engine(settings)) as s:
        assert s.exec(select(Asset)).all() == []
    assert list((settings.data_dir / "assets").glob("*")) == []


def test_upload_is_stored_and_listed(client, settings, importer):
    r = upload(client)
    assert r.status_code == 201, r.text
    body = r.json()
    assert (body["type"], body["name"], body["duration_sec"]) == ("video", "Pembuka Kanal", 6.5)
    assert (body["width"], body["height"], body["hidden"]) == (1080, 1920, False)
    assert [p.name for p in (settings.data_dir / "assets").iterdir()] == [f"{body['id']}.mp4"]
    assert [a["id"] for a in client.get("/api/assets?type=video").json()["assets"]] == [body["id"]]


def test_file_can_be_played_from_the_middle(client, importer):
    url = upload(client).json()["url"]
    part = client.get(url, headers={"Range": "bytes=100-199"})
    assert (part.status_code, part.headers["content-type"]) == (206, "video/mp4")
    assert part.content == VIDEO[100:200]
    assert client.get(url).content == VIDEO


def test_too_large_a_file_is_refused(settings, client, importer, monkeypatch):
    monkeypatch.setattr(video_assets, "MAX_UPLOAD_MB", 1)
    r = upload(client, data=b"0" * (1024 * 1024 + 1))
    assert (r.status_code, r.json()["error"]["message"]) == (422, "Ukuran berkas maksimal 1 MB.")
    assert_nothing_left(settings)


def test_the_limit_is_100_mb():
    assert video_assets.MAX_UPLOAD_MB == 100


@pytest.mark.parametrize("failure, status, message", [
    (AppError("VALIDATION", "Rusak.", status=422), 422, "Rusak."),
    (OSError("disk penuh"), 500, "Video tidak bisa disimpan. Periksa ruang disk lalu coba lagi."),
])
def test_failed_import_leaves_nothing(settings, client, importer, failure, status, message):
    def broken(_raw, out):
        out.write_bytes(b"setengah")
        raise failure

    importer(broken)
    r = upload(client)
    assert (r.status_code, r.json()["error"]["message"]) == (status, message)
    assert_nothing_left(settings)


def test_failed_row_leaves_no_file(settings, client, importer, monkeypatch):
    def refuse(_engine):
        raise RuntimeError("terkunci")

    monkeypatch.setattr(video_assets, "session_scope", refuse)
    assert upload(client).status_code == 500
    assert_nothing_left(settings)


def test_an_upload_clears_what_a_crash_left(settings, client, importer):
    assets = settings.data_dir / "assets"
    assets.mkdir(parents=True, exist_ok=True)
    two_hours_ago = time.time() - 7200
    for name in ("a.upload", "a.tmp.mp4", "a.tmp.picture.mp4", "a.mp4"):
        (assets / name).write_bytes(b"x")
        os.utime(assets / name, (two_hours_ago, two_hours_ago))
    (assets / "b.upload").write_bytes(b"x")
    body = upload(client).json()
    assert {path.name for path in assets.iterdir()} == {"a.mp4", "b.upload", f"{body['id']}.mp4"}
