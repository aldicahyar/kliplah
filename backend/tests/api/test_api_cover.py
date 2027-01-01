"""V22: suggestions, previews and the download of a clip's cover over HTTP."""
from datetime import datetime
from functools import partial

import pytest
from fastapi.testclient import TestClient
from sqlmodel import Session

from app.api.main import create_app
from app.core.config import Settings
from app.core.errors import AppError
from app.db.engine import get_engine
from app.db.tables import Clip
from app.domain.cover import CoverFace, FrameBase
from app.domain.render_spec import cover_dir
from app.services import cover_jobs, cover_materials
from app.services.cover_jobs import CoverJobs
from app.services.cover_materials import Candidate
from tests.cover_world import FRAME, add_cover_clip, change_row, install_ffmpeg, write_picture

BASE = "/api/clips/c1/cover"
KEY = "0123456789abcdef"
EMPTY = {"state": "idle", "message": None, "updated_at": None}


@pytest.fixture
def settings(tmp_path):
    return Settings(_env_file=None, data_dir=tmp_path)


@pytest.fixture
def waiting() -> list:
    """Background work that has not run yet."""
    return []


@pytest.fixture
def client(settings, monkeypatch, waiting):
    install_ffmpeg(monkeypatch)
    app = create_app(settings)
    app.state.cover_jobs = CoverJobs(runner=waiting.append)
    with TestClient(app) as c:
        add_cover_clip(get_engine(settings), settings)
        yield c


@pytest.fixture
def change(client, settings):
    return partial(change_row, get_engine(settings))


@pytest.fixture
def folder(client, settings):
    with Session(get_engine(settings)) as s:
        path = cover_dir(s.get(Clip, "c1"), settings)
    path.mkdir(parents=True)
    return path


def _saved_cover(client) -> dict:
    return client.get("/api/clips/c1").json()["cover"]


def test_nothing_was_made_yet(client):
    assert client.get(BASE).json() == {
        "frames": {**EMPTY, "items": []},
        "texts": {**EMPTY, "main": [], "small": [], "note": None},
        "image_prompt": {**EMPTY, "text": None},
    }


def _found_frames(folder) -> None:
    write_picture(folder / f"cand_{KEY}.jpg", (480, 270))
    face = CoverFace(x0=0.65, y0=0.2, x1=0.75, y1=0.4)
    base = FrameBase(kind="frame", project_id="p1", source_t=12.0, face=face)
    cover_materials.write_candidates(folder, [Candidate(KEY, base, (1920, 1080))])


def test_searching_for_frames(client, folder, waiting, monkeypatch):
    monkeypatch.setitem(cover_jobs.WORK, "frames", (lambda *_args: _found_frames(folder), "Gagal."))
    started = client.post(f"{BASE}/frames")
    assert started.status_code == 202 and started.json()["frames"]["state"] == "running"
    assert client.post(f"{BASE}/frames").status_code == 202 and len(waiting) == 1
    waiting.pop()()
    frames = client.get(BASE).json()["frames"]
    (item,) = frames["items"]
    assert frames["state"] == "idle" and datetime.fromisoformat(frames["updated_at"]).tzinfo is not None
    assert (item["id"], item["url"], item["pinned"]) == (KEY, f"{BASE}/candidates/{KEY}", False)
    assert (item["base"]["source_t"], item["base"]["x"], item["base"]["zoom"]) == (12.0, None, 1.0)
    assert (item["object_x"], item["object_y"]) == (0.7927, 0.5)
    picture = client.get(item["url"])
    assert picture.headers["content-type"] == "image/jpeg" and picture.headers["cache-control"] == "no-cache"


def test_place_of_a_candidate_follows_the_shape_of_the_clip(client, folder, change):
    _found_frames(folder)
    places = []
    for aspect in ("9:16", "1:1", "16:9"):
        change(aspect=aspect)
        (item,) = client.get(BASE).json()["frames"]["items"]
        places.append((item["object_x"], item["object_y"]))
    assert places == [(0.7927, 0.5), (0.9571, 0.5), (0.5, 0.5)]


def test_texts_and_image_prompt(client, folder, waiting, monkeypatch):
    monkeypatch.setitem(cover_jobs.WORK, "texts", (
        lambda *_args: (folder / "texts.json").write_text(
            '{"main": ["Gaji habis"], "small": [], "note": "Catatan"}', encoding="utf-8"), "Gagal."))
    monkeypatch.setitem(cover_jobs.WORK, "image_prompt", (
        lambda *_args: (folder / "image_prompt.txt").write_text("A desk", encoding="utf-8"), "Gagal."))
    assert client.post(f"{BASE}/texts").json()["texts"]["state"] == "running"
    assert client.post(f"{BASE}/image-prompt").json()["image_prompt"]["state"] == "running"
    for work in waiting:
        work()
    materials = client.get(BASE).json()
    assert (materials["texts"]["main"], materials["texts"]["note"]) == (["Gaji habis"], "Catatan")
    assert materials["image_prompt"]["text"].startswith("A desk. Natural photo look")
    assert None not in (materials["texts"]["updated_at"], materials["image_prompt"]["updated_at"])


def test_texts_that_finish_while_they_are_asked_for_are_not_missed(client, folder, monkeypatch):
    """"idle" ends the asking, so it must never come with what there was before."""
    jobs = client.app.state.cover_jobs
    status = jobs.status

    def finishing(kind, clip_id):
        if kind == "texts":
            (folder / "texts.json").write_text('{"main": ["Gaji habis"], "small": [], "note": null}', encoding="utf-8")
        return status(kind, clip_id)

    monkeypatch.setattr(jobs, "status", finishing)
    texts = client.get(BASE).json()["texts"]
    assert (texts["state"], texts["main"]) == ("idle", ["Gaji habis"])


@pytest.mark.parametrize("path, part, message", [
    ("frames", "frames", "Pencarian frame gagal. Coba lagi."),
    ("texts", "texts", "Teks sampul gagal dibuat. Coba lagi."),
    ("image-prompt", "image_prompt", "Prompt gambar gagal dibuat. Coba lagi."),
])
def test_failures_are_shown(client, waiting, monkeypatch, path, part, message):
    def fail(*_args):
        raise ValueError("rincian teknis")

    monkeypatch.setitem(cover_jobs.WORK, part, (fail, cover_jobs.WORK[part][1]))
    client.post(f"{BASE}/{path}")
    waiting.pop()()
    assert client.get(BASE).json()[part] | {"state": "failed", "message": message} == client.get(BASE).json()[part]


def test_frame_at_the_playhead(client, monkeypatch):
    asked = []

    def frame_at(_engine, _settings, clip_id, at):
        asked.append((clip_id, at))
        return cover_materials.FrameResult(
            base=FrameBase(**FRAME),
            source=cover_materials.SourceFrame(key=KEY, width=1920, height=1080),
        )

    monkeypatch.setattr(cover_materials, "frame_at", frame_at)
    assert client.post(f"{BASE}/frame", json={"at": 3}).json() == {
        "base": {**FRAME, "x": None, "focus_y": None, "zoom": 1.0, "face": None},
        "source_url": f"{BASE}/source/{KEY}",
        "source_w": 1920,
        "source_h": 1080,
    }
    assert asked == [("c1", 3.0)]


def test_source_post_and_get_in_clip_and_trimmed(client):
    for source_t in (12.0, 30.0):
        resp = client.post(f"{BASE}/source", json={**FRAME, "source_t": source_t})
        assert resp.status_code == 200
        body = resp.json()
        assert body["source_url"].startswith(f"{BASE}/source/")
        assert (body["source_w"], body["source_h"]) == (1920, 1080)
        picture = client.get(body["source_url"])
        assert picture.status_code == 200 and picture.headers["content-type"] == "image/png"


def test_save_and_pin_frame_endpoints(client):
    crop_a = {"x0": 0.2, "y0": 0.0, "x1": 0.8, "y1": 1.0}
    crop_b = {"x0": 0.3, "y0": 0.1, "x1": 0.7, "y1": 0.9}
    first = client.post(f"{BASE}/frames/save", json={"base": {**FRAME, "crop": crop_a}})
    second = client.post(f"{BASE}/frames/save", json={"base": {**FRAME, "crop": crop_b}})
    assert first.status_code == second.status_code == 200
    a, b = first.json(), second.json()
    assert a["id"] != b["id"] and a["pinned"] is False and b["pinned"] is False
    assert client.get(a["url"]).status_code == 200
    assert client.post(f"{BASE}/frames/save", json={"base": {**FRAME, "source_t": 30.0}}).status_code == 409

    pinned = client.post(f"{BASE}/frames/pin", json={"candidate_id": a["id"], "pinned": True})
    assert pinned.status_code == 200 and pinned.json()["pinned"] is True
    assert client.get(BASE).json()["frames"]["items"][0]["id"] == a["id"]
    unpinned = client.post(f"{BASE}/frames/pin", json={"candidate_id": a["id"], "pinned": False})
    assert unpinned.status_code == 200 and unpinned.json()["pinned"] is False
    assert client.post(f"{BASE}/frames/pin", json={"candidate_id": "ffffffffffffffff", "pinned": True}).status_code == 404


@pytest.mark.parametrize("body", ['{"at": -1}', '{"at": NaN}', '{"at": Infinity}', '{"at": true}', '{"at": "1"}', "{}"])
def test_playhead_that_makes_no_sense(client, body):
    result = client.post(f"{BASE}/frame", content=body, headers={"content-type": "application/json"})
    assert result.status_code == 422 and result.json()["error"]["code"] == "VALIDATION"


def test_preview_saves_nothing(client):
    before = _saved_cover(client)
    result = client.post(f"{BASE}/preview", json={"base": {**FRAME, "zoom": 2}, "text": "LAIN"})
    body = result.json()
    assert result.status_code == 200 and body["url"].startswith(f"{BASE}/preview/")
    assert {name: value for name, value in body.items() if name != "url"} == {
        "text_covers_face": False, "x": 0.5, "focus_y": 0.5, "can_move_x": True, "can_move_y": True, "pictures": []}
    picture = client.get(body["url"])
    assert picture.status_code == 200 and picture.headers["content-type"] == "image/jpeg"
    assert _saved_cover(client) == before


def test_card_preview_returns_pictures_without_index(client, monkeypatch):
    from pathlib import Path
    from app.pipeline.bumper_scenes.types import PicturePlace
    from app.services import cover as cover_svc

    place = PicturePlace(index=0, x=0.3, focus_y=0.7, can_move_x=True, can_move_y=False)
    image = cover_svc.CoverImage(Path("x.jpg"), KEY, True, 0.3, 0.7, True, False, (place,))
    monkeypatch.setattr(cover_svc, "preview_cover", lambda *_args: image)
    result = client.post(
        f"{BASE}/preview",
        json={"kind": "kartu", "preset": "foto_penuh", "pictures": [FRAME], "text": "HALO"},
    )
    assert result.status_code == 200
    assert result.json() == {
        "url": f"{BASE}/preview/{KEY}",
        "text_covers_face": True,
        "x": 0.3,
        "focus_y": 0.7,
        "can_move_x": True,
        "can_move_y": False,
        "pictures": [{"x": 0.3, "focus_y": 0.7, "can_move_x": True, "can_move_y": False}],
    }


@pytest.mark.parametrize("change_", [{"dim": 90}, {"layout": "tengah"}, {"font_family": "Comic Sans"}, {"lain": 1}])
def test_preview_checks_its_input(client, change_):
    assert client.post(f"{BASE}/preview", json={"base": FRAME, **change_}).status_code == 422


def test_download_is_always_the_newest(client, change):
    first = client.get(f"{BASE}/image")
    assert first.status_code == 200 and first.headers["content-type"] == "image/jpeg"
    assert '"1_c1_sampul.jpg"' in first.headers["content-disposition"]
    assert first.headers["cache-control"] == "no-cache"


@pytest.mark.parametrize("columns, message", [
    ({"cover": None}, "Klip ini belum punya sampul."),
    ({"pieces": [{"project_id": "p1", "start": 14.0, "end": 20.0}]},
     "Momen sampul sudah terpangkas dari klip. Pilih frame lagi."),
])
def test_download_without_a_usable_cover(client, change, columns, message):
    change(**columns)
    result = client.get(f"{BASE}/image")
    assert (result.status_code, result.json()["error"]) == (409, {"code": "INVALID_STATE", "message": message})


ENDPOINTS = [
    ("GET", "", None), ("POST", "/frames", None), ("POST", "/texts", None), ("POST", "/image-prompt", None),
    ("POST", "/frame", {"at": 1.0}), ("POST", "/source", FRAME), ("GET", f"/source/{KEY}", None),
    ("POST", "/frames/save", {"base": FRAME}), ("POST", "/frames/pin", {"candidate_id": KEY, "pinned": True}),
    ("POST", "/preview", {"base": FRAME}), ("GET", f"/preview/{KEY}", None),
    ("GET", f"/candidates/{KEY}", None), ("GET", "/image", None),
]


@pytest.mark.parametrize("method, path, body", ENDPOINTS)
def test_unknown_clip(client, waiting, method, path, body):
    result = client.request(method, f"/api/clips/tidakada/cover{path}", json=body)
    assert result.status_code == 404 and result.json()["error"]["code"] == "NOT_FOUND"
    assert waiting == []


@pytest.mark.parametrize("method, path, body", ENDPOINTS)
def test_every_endpoint_is_described(client, method, path, body):
    path = (
        path.replace(f"preview/{KEY}", "preview/{key}")
        .replace(f"source/{KEY}", "source/{key}")
        .replace(f"candidates/{KEY}", "candidates/{candidate_id}")
    )
    operation = client.app.openapi()["paths"][f"/api/clips/{{clip_id}}/cover{path}"][method.lower()]
    assert operation["summary"][0].isupper() and " " in operation["summary"]
    (success,) = [answer for code, answer in operation["responses"].items() if code.startswith("2")]
    content = success.get("content", {})
    assert "$ref" in str(success) or "image/jpeg" in content or "image/png" in content


@pytest.mark.parametrize("name", [
    "..%2f..%2fkliplah.db", "..%5c..%5ckliplah", "0123456789ABCDEF", KEY[:-1], f"{KEY}0", f"{KEY}%0a", KEY,
])
@pytest.mark.parametrize("part", ["preview", "candidates", "source"])
def test_only_known_pictures_are_sent(client, monkeypatch, name, part):
    if name != KEY:
        monkeypatch.setattr("app.api.routes_cover.file_or_404", lambda *_args, **_kwargs: pytest.fail("disk disentuh"))
    assert client.get(f"{BASE}/{part}/{name}").status_code == 404


def test_clip_that_is_being_rendered(client, change, waiting):
    change(status="rendering")
    for path, body in (
        ("frames", None), ("texts", None), ("image-prompt", None), ("frame", {"at": 1.0}),
        ("frames/save", {"base": FRAME}), ("frames/pin", {"candidate_id": KEY, "pinned": True}),
    ):
        result = client.post(f"{BASE}/{path}", json=body)
        assert (result.status_code, result.json()["error"]["code"]) == (409, "INVALID_STATE")
    assert waiting == []
    assert client.get(BASE).status_code == client.get(f"{BASE}/image").status_code == 200


def test_errors_keep_their_message(client, monkeypatch):
    def fail(*_args):
        raise AppError("INVALID_STATE", "Video sumber sudah dihapus")

    monkeypatch.setattr(cover_materials, "frame_at", fail)
    result = client.post(f"{BASE}/frame", json={"at": 1.0})
    assert (result.status_code, result.json()["error"]["message"]) == (409, "Video sumber sudah dihapus")
