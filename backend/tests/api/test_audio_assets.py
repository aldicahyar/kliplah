"""Upload, list and serve music and sound effects (V17a Task 3)."""
import io
import subprocess

import pytest
from fastapi.testclient import TestClient
from sqlmodel import Session, select

from app.core.config import Settings
from app.core.errors import AppError
from app.db.engine import get_engine
from app.db.tables import Asset
from app.api.main import create_app
from app.pipeline import audio_import
from app.services import audio_assets, clip_sound

MIB = 1024 * 1024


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


@pytest.fixture
def fake_import(monkeypatch):
    def fake(raw, out_flac, kind):
        out_flac.write_bytes(b"fLaC")
        return 4.25
    monkeypatch.setattr(audio_assets, "import_audio", fake)


def upload(client, name="Lagu Santai.mp3", kind="music", data=b"isi"):
    return client.post("/api/assets", data={"type": kind}, files={"file": (name, data, "audio/mpeg")})


def assert_nothing_left(engine, settings):
    with Session(engine) as s:
        assert s.exec(select(Asset)).all() == []
    assert list((settings.data_dir / "assets").glob("*")) == []


def test_upload_returns_the_asset(client, settings, fake_import):
    r = upload(client)
    assert r.status_code == 201, r.text
    body = r.json()
    assert (body["type"], body["name"], body["duration_sec"], body["hidden"]) == ("music", "Lagu Santai", 4.25, False)
    assert [p.name for p in (settings.data_dir / "assets").iterdir()] == [f"{body['id']}.flac"]


def test_file_media_type(client, fake_import):
    got = client.get(upload(client).json()["url"])
    assert got.status_code == 200 and got.headers["content-type"] == "audio/flac"


def test_list_by_type_and_hide(client, fake_import):
    song, sound = upload(client).json(), upload(client, "klik.wav", "sfx").json()
    assert [a["id"] for a in client.get("/api/assets?type=music").json()["assets"]] == [song["id"]]
    assert [a["id"] for a in client.get("/api/assets?type=sfx").json()["assets"]] == [sound["id"]]
    assert client.delete(f"/api/assets/{song['id']}").status_code == 204
    assert client.get("/api/assets?type=music").json()["assets"] == []
    hidden = client.get("/api/assets?type=music&include_hidden=true").json()["assets"]
    assert [(a["id"], a["hidden"]) for a in hidden] == [(song["id"], True)]


@pytest.mark.parametrize("name", ["a.txt", "a.mp4", "a", "a.mp3.exe"])
def test_extension_is_checked_first(client, engine, settings, name):
    r = upload(client, name)
    assert r.status_code == 422
    assert r.json()["error"]["message"] == "Format audio tidak didukung. Pakai MP3, WAV, M4A, OGG, atau FLAC."
    assert_nothing_left(engine, settings)


@pytest.mark.parametrize("failure", [AppError("VALIDATION", "Rusak.", status=422), OSError("disk")])
def test_failed_upload_leaves_nothing(client, engine, settings, monkeypatch, failure):
    def broken(raw, out_flac, kind):
        out_flac.write_bytes(b"setengah")
        raise failure
    monkeypatch.setattr(audio_assets, "import_audio", broken)
    with pytest.raises(AppError):  # also for OSError: the user gets a message, not a crash
        audio_assets.save_audio_upload(engine, settings, io.BytesIO(b"isi"), "a.mp3", "sfx")
    assert_nothing_left(engine, settings)


def test_failed_database_write_removes_the_file(client, engine, settings, monkeypatch, fake_import):
    def broken_scope(_engine):
        raise RuntimeError("db terkunci")
    monkeypatch.setattr(audio_assets, "session_scope", broken_scope)
    with pytest.raises(RuntimeError):
        audio_assets.save_audio_upload(engine, settings, io.BytesIO(b"isi"), "a.mp3", "sfx")
    assert_nothing_left(engine, settings)


@pytest.mark.slow
@pytest.mark.parametrize("text", ["#EXTM3U\nfile:///C:/Windows/win.ini\n", "ffconcat version 1.0\nfile 'a.wav'\n"])
def test_disguised_upload_is_rejected(client, engine, settings, text):
    r = upload(client, "a.mp3", data=text.encode())
    assert r.status_code == 422 and r.json()["error"]["message"].startswith("Format audio tidak didukung.")
    assert_nothing_left(engine, settings)


class CountingReader(io.RawIOBase):
    """Endless source that counts how much was taken from it."""

    def __init__(self) -> None:
        self.taken = 0

    def read(self, size: int = -1) -> bytes:
        assert size > 0, "unggahan tidak boleh dibaca sekaligus"
        self.taken += size
        return b"x" * size


def test_size_limit_stops_early(client, engine, settings, fake_import):
    source = CountingReader()
    with pytest.raises(AppError, match="Ukuran berkas maksimal 3 MB."):
        audio_assets.save_audio_upload(engine, settings, source, "a.mp3", "music", max_mb=3)
    assert source.taken <= 4 * MIB
    assert_nothing_left(engine, settings)


def test_name_is_only_a_label(client, settings, fake_import):
    body = upload(client, "..\\..\\" + "n" * 200 + ".MP3").json()
    assert body["name"] == "n" * 120
    assert [p.name for p in (settings.data_dir / "assets").iterdir()] == [f"{body['id']}.flac"]


def test_builtin_sfx_catalogue(client):
    items = client.get("/api/system/sfx").json()["sfx"]
    whoosh = next(i for i in items if i["id"] == "whoosh")
    assert set(whoosh) == {"id", "label", "duration_sec", "file_url", "author", "license"}
    got = client.get(whoosh["file_url"])
    assert got.status_code == 200 and got.headers["content-type"] == "audio/flac"
    assert client.get("/api/system/sfx/LICENSES.txt").status_code == 404


def test_voice_loudness_route(client, monkeypatch):
    monkeypatch.setattr(clip_sound, "voice_loudness",
                        lambda engine, settings, clip_id: clip_sound.VoiceLoudness(None, 0.0, [(2.0, 5.0)]))
    assert client.get("/api/clips/c1/voice-loudness").json() == {
        "lufs": None, "gain_db": 0.0, "quiet": [{"start": 2.0, "end": 5.0}]}


def test_voice_loudness_route_unknown_clip(client):
    assert client.get("/api/clips/tidak-ada/voice-loudness").status_code == 404


def test_timeout_is_not_blamed_on_the_format(tmp_path, monkeypatch):
    def slow(cmd, **kwargs):
        raise subprocess.TimeoutExpired(cmd, 120)
    monkeypatch.setattr(audio_import.subprocess, "run", slow)
    with pytest.raises(AppError, match="Memproses audio terlalu lama. Coba lagi."):
        audio_import.import_audio(tmp_path / "a.mp3", tmp_path / "a.flac", "music")


def test_full_disk_while_copying_has_a_clear_message(engine, settings, monkeypatch):
    def full(*args):
        raise OSError(28, "No space left on device")
    monkeypatch.setattr(audio_assets, "copy_limited", full)
    with pytest.raises(AppError, match="Audio tidak bisa disimpan. Periksa ruang disk lalu coba lagi."):
        audio_assets.save_audio_upload(engine, settings, io.BytesIO(b"x"), "a.mp3", "music")
    assert list((settings.data_dir / "assets").iterdir()) == []
