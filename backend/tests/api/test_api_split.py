"""V25b: camera pictures and people of a clip over HTTP."""
from contextlib import contextmanager

import numpy as np
import pytest
from fastapi.testclient import TestClient
from sqlmodel import Session

from app.api.main import create_app
from app.core.config import Settings
from app.db.engine import get_engine
from app.db.tables import Clip
from app.domain.render_spec import cover_dir
from app.pipeline.camera_shots import Shot
from app.services import split_shots
from app.services.cover_jobs import CoverJobs
from tests.cover_world import add_cover_clip, change_row, probe, sample_face, write_picture

BASE = "/api/clips/c1/split"
KEY = "0123456789abcdef"


@pytest.fixture
def settings(tmp_path):
    return Settings(_env_file=None, data_dir=tmp_path)


@pytest.fixture
def waiting() -> list:
    """Background work that has not run yet."""
    return []


@pytest.fixture
def client(settings, monkeypatch, waiting):
    picture = np.zeros((360, 640, 3), np.uint8)
    picture[100:, 100:300] = 200
    monkeypatch.setattr(split_shots, "find_shots", lambda _video, start, end: [Shot(start, end)])
    monkeypatch.setattr(split_shots, "middle_frame", lambda *_args: picture)
    monkeypatch.setattr(split_shots, "_probe", probe)
    app = create_app(settings)
    app.state.cover_jobs = CoverJobs(runner=waiting.append)
    with TestClient(app) as c:
        add_cover_clip(get_engine(settings), settings)
        yield c


def test_nothing_was_searched_yet(client):
    assert client.get(f"{BASE}/shots").json() == {"state": "idle", "message": None, "shots": None}


def test_searching_for_camera_pictures(client, waiting):
    started = client.post(f"{BASE}/shots")
    assert started.status_code == 202
    assert started.json() == {"state": "running", "message": None, "shots": None}
    assert client.post(f"{BASE}/shots").json()["state"] == "running" and len(waiting) == 1
    waiting.pop()()
    found = client.get(f"{BASE}/shots").json()
    first, second = found["shots"]
    assert found["state"] == "idle"
    assert (first["id"], first["start"], first["end"], first["similar"]) == (0, 0.0, 10.0, [1])
    assert (second["id"], second["start"], second["end"], second["similar"]) == (1, 10.0, 15.0, [0])
    assert first["picture_url"].startswith(f"{BASE}/shots/0/picture?v=")
    picture = client.get(first["picture_url"])
    assert picture.status_code == 200 and picture.headers["content-type"] == "image/jpeg"
    assert client.get(f"{BASE}/shots/7/picture").status_code == 404


def test_a_second_search_does_not_start_while_the_result_is_valid(client, settings, waiting):
    client.post(f"{BASE}/shots")
    waiting.pop()()
    again = client.post(f"{BASE}/shots")
    assert again.status_code == 202 and len(again.json()["shots"]) == 2 and waiting == []
    change_row(get_engine(settings), pieces=[{"project_id": "p1", "start": 10.0, "end": 18.0}])
    assert client.get(f"{BASE}/shots").json()["shots"] is None
    assert client.post(f"{BASE}/shots").json()["state"] == "running" and len(waiting) == 1


def test_a_shot_without_picture_has_no_address(client, waiting, monkeypatch):
    monkeypatch.setattr(split_shots, "middle_frame", lambda *_args: None)
    client.post(f"{BASE}/shots")
    waiting.pop()()
    assert [shot["picture_url"] for shot in client.get(f"{BASE}/shots").json()["shots"]] == [None, None]


def test_failure_can_be_read_and_tried_again(client, waiting, monkeypatch):
    def broken(*_args):
        raise OSError("rincian teknis")

    monkeypatch.setattr(split_shots, "find_shots", broken)
    client.post(f"{BASE}/shots")
    waiting.pop()()
    assert client.get(f"{BASE}/shots").json() == {
        "state": "failed", "message": "Pergantian kamera gagal dicari. Coba lagi.", "shots": None}
    assert client.post(f"{BASE}/shots").json()["state"] == "running"


def test_search_is_refused_during_a_render(client, settings, waiting):
    change_row(get_engine(settings), status="rendering")
    assert client.post(f"{BASE}/shots").status_code == 409 and waiting == []


@pytest.fixture
def source(client, settings):
    """The big picture the picker shows."""
    with Session(get_engine(settings)) as s:
        folder = cover_dir(s.get(Clip, "c1"), settings)
    folder.mkdir(parents=True)
    write_picture(folder / f"base_{KEY}.png", (1280, 720))


@pytest.fixture
def finder(monkeypatch):
    @contextmanager
    def faces(_models_dir):
        yield lambda picture: (sample_face(0.3), sample_face(0.7)) if picture.shape[1] == 1280 else ()

    monkeypatch.setattr(split_shots, "face_finder", faces)


def test_people_on_the_big_picture(client, source, finder):
    found = client.post(f"{BASE}/people", json={"key": KEY})
    assert found.status_code == 200
    assert found.json() == {"faces": [
        {"x0": 0.25, "y0": 0.2, "x1": 0.35, "y1": 0.4}, {"x0": 0.65, "y0": 0.2, "x1": 0.75, "y1": 0.4}]}


def test_no_face_model_means_no_hints(client, source, monkeypatch):
    @contextmanager
    def nothing(_models_dir):
        yield lambda _picture: ()

    monkeypatch.setattr(split_shots, "face_finder", nothing)
    assert client.post(f"{BASE}/people", json={"key": KEY}).json() == {"faces": []}


@pytest.mark.parametrize("key", ["../../kliplah", "0" * 15, "f" * 16])
def test_unknown_picture(client, source, finder, key):
    assert client.post(f"{BASE}/people", json={"key": key}).status_code == 404


@pytest.mark.parametrize("method, path, body", [
    ("get", "shots", None), ("post", "shots", None), ("get", "shots/0/picture", None), ("post", "people", {"key": KEY})])
def test_unknown_clip(client, method, path, body):
    answer = client.request(method, f"/api/clips/tidakada/split/{path}", json=body)
    assert answer.status_code == 404
