"""V23b: the collection of intros and outros over HTTP."""
import pytest
from fastapi.testclient import TestClient

from app.api.main import create_app
from app.core.config import Settings
from app.db.engine import get_engine, session_scope
from app.db.tables import BumperPreset
from tests.bumper_world import CARD, PLAIN, TEASER, VIDEO, install

PATH = "/api/bumper-presets"


@pytest.fixture
def settings(tmp_path):
    return Settings(_env_file=None, data_dir=tmp_path)


@pytest.fixture
def client(settings, monkeypatch):
    with TestClient(create_app(settings)) as c:
        install(monkeypatch, get_engine(settings), settings)
        yield c


def create(client, bumper=PLAIN, name="Kartu biru", position="intro"):
    return client.post(PATH, json={"name": name, "position": position, "bumper": bumper})


def test_from_saving_to_deleting(client):
    assert client.get(PATH).json() == {"presets": []}
    made = create(client, CARD)
    assert made.status_code == 201
    saved = made.json()
    assert (saved["name"], saved["position"], saved["problem"]) == ("Kartu biru", "intro", None)
    assert saved["bumper"]["pictures"] == [None] and saved["bumper"]["text"] == ""
    address = f"{PATH}/{saved['id']}"
    renamed = client.patch(address, json={"name": "Merah"}).json()
    assert renamed["name"] == "Merah" and renamed["bumper"] == saved["bumper"]
    assert client.patch(address, json={"bumper": VIDEO}).json()["bumper"]["asset_id"] == "v1"
    assert [item["name"] for item in client.get(PATH).json()["presets"]] == ["Merah"]
    assert client.delete(address).status_code == 204
    assert client.get(PATH).json() == {"presets": []}


def test_unreadable_row_can_be_deleted(client, settings):
    saved = create(client).json()
    with session_scope(get_engine(settings)) as s:
        row = s.get(BumperPreset, saved["id"])
        row.spec = {"kind": "kartu", "preset": "sudah_dihapus"}
        s.add(row)
    listed = client.get(PATH)
    assert listed.status_code == 200 and listed.json()["presets"][0]["bumper"] is None
    assert listed.json()["presets"][0]["problem"]
    assert client.delete(f"{PATH}/{saved['id']}").status_code == 204


def test_wrong_bodies(client):
    address = f"{PATH}/{create(client).json()['id']}"
    for body in ({}, {"name": None}, {"bumper": None}, {"name": "A", "asing": 1}, {"bumper": TEASER}):
        assert client.patch(address, json=body).status_code == 422, body
    for body in ({}, {"name": "A", "position": "tengah", "bumper": PLAIN}, {"name": "A", "position": "intro"}):
        assert client.post(PATH, json=body).status_code == 422, body
    assert create(client, CARD, "A", "outro").status_code == 422
    assert create(client).status_code == 409


def test_unknown_id(client):
    assert client.patch(f"{PATH}/x", json={"name": "A"}).status_code == 404
    assert client.delete(f"{PATH}/x").status_code == 404


def test_documented(client):
    paths = client.get("/openapi.json").json()["paths"]
    operations = [paths[PATH]["get"], paths[PATH]["post"], *paths[f"{PATH}/{{preset_id}}"].values()]
    assert len(operations) == 4 and all(operation["summary"] for operation in operations)
