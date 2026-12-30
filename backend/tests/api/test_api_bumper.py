"""V23: cards, previews and samples of a clip's intro and outro over HTTP."""
import threading
from concurrent.futures import ThreadPoolExecutor

import pytest
from fastapi.testclient import TestClient

from app.api.main import create_app
from app.core.config import Settings
from app.db.engine import get_engine
from app.pipeline.person_cutout import NoPersonFound
from app.providers.llm import LLMUnavailable
from app.services import bumper as bumper_svc
from app.services import bumper_suggest
from app.services.bumper_refs import NOT_FOR_COMPILATIONS
from app.services.cover_jobs import CoverJobs
from tests.bumper_world import CARD, PLAIN, TEASER, VIDEO, install, install_moments, read_clip
from tests.cover_world import FakeLLM, add_words, change_row

BASE = "/api/clips/c1/bumpers"


@pytest.fixture
def settings(tmp_path):
    return Settings(_env_file=None, data_dir=tmp_path)


@pytest.fixture
def client(settings, monkeypatch):
    with TestClient(create_app(settings)) as c:
        c.tools = install(monkeypatch, get_engine(settings), settings)
        install_moments(monkeypatch)
        yield c


def message(response) -> str:
    return response.json()["error"]["message"]


def test_a_suggested_card_can_be_saved_as_it_is(client, settings):
    card = client.post(f"{BASE}/intro/suggest", json={"preset": "belah_dua"}).json()
    assert card["preset"] == "belah_dua" and len(card["pictures"]) == 2
    assert read_clip(get_engine(settings)).bumpers is None
    saved = client.patch("/api/clips/c1", json={"bumpers": {"intro": card, "outro": None}})
    assert saved.status_code == 200 and saved.json()["bumpers"]["intro"] == card


def test_a_preview_is_a_video_that_can_be_read_in_parts(client, settings):
    made = client.post(f"{BASE}/intro/preview", json=CARD).json()
    assert made["duration"] == 2.0 and set(made["pictures"][0]) == {"x", "focus_y", "can_move_x", "can_move_y"}
    video = client.get(made["url"], headers={"Range": "bytes=0-3"})
    assert (video.status_code, video.headers["content-type"], len(video.content)) == (206, "video/mp4", 4)
    assert read_clip(get_engine(settings)).bumpers is None


def test_an_imported_video_can_be_previewed(client):
    assert client.post(f"{BASE}/outro/preview", json=VIDEO).json()["duration"] == 2.0


def test_the_clip_has_to_exist(client):
    for answer in (client.post("/api/clips/x/bumpers/intro/suggest", json={"preset": "belah_dua"}),
                   client.post("/api/clips/x/bumpers/intro/preview", json=PLAIN),
                   client.get("/api/clips/x/bumpers/samples/belah_dua"),
                   client.get("/api/clips/x/bumpers/preview/0123456789abcdef")):
        assert answer.status_code == 404


@pytest.mark.parametrize("key", ["0123456789abcdef", "0123456789ABCDEF", "abc", "..%2F..%2Fkliplah", "0123456789abcdef.."])
def test_unknown_preview(client, key):
    assert client.get(f"{BASE}/preview/{key}").status_code == 404


def test_wrong_values(client):
    for position, action, body in [
        ("tengah", "suggest", {"preset": "belah_dua"}), ("intro", "suggest", {"preset": "tidak_ada"}),
        ("intro", "suggest", {"preset": "part_dua"}), ("tengah", "preview", PLAIN),
        ("intro", "preview", {**PLAIN, "duration": 99}), ("intro", "suggest", {"preset": "belah_dua", "x": 1}),
    ]:
        assert client.post(f"{BASE}/{position}/{action}", json=body).status_code == 422, (position, action, body)
    assert client.get(f"{BASE}/samples/tidak_ada").status_code == 422


def test_a_teaser_needs_no_preview(client):
    answer = client.post(f"{BASE}/intro/preview", json=TEASER)
    assert (answer.status_code, message(answer)) == (422, "Cuplikan diputar langsung dari klip.")


def test_compilations_have_no_bumpers(client, settings):
    change_row(get_engine(settings), project_id=None)
    for answer in (client.post(f"{BASE}/intro/suggest", json={"preset": "belah_dua"}),
                   client.post(f"{BASE}/intro/preview", json=PLAIN), client.get(f"{BASE}/samples/belah_dua")):
        assert (answer.status_code, message(answer)) == (422, NOT_FOR_COMPILATIONS)


def test_at_most_two_samples_at_once(client, monkeypatch):
    running, most, lock = [], [], threading.Lock()
    in_pairs = threading.Barrier(2, timeout=30)
    make = bumper_suggest.make_sample

    def counted(inputs, name):
        with lock:
            running.append(1)
            most.append(len(running))
        try:
            in_pairs.wait()
            return make(inputs, name)
        finally:
            with lock:
                running.pop()

    monkeypatch.setattr(bumper_suggest, "make_sample", counted)
    presets = ["belah_dua", "tiga_momen", "foto_penuh", "majalah"]
    with ThreadPoolExecutor(len(presets)) as pool:
        answers = list(pool.map(lambda preset: client.get(f"{BASE}/samples/{preset}"), presets))
    assert [answer.status_code for answer in answers] == [200] * len(presets) and max(most) <= 2
    assert answers[0].headers["content-type"] == "image/jpeg"


def test_a_sample_without_a_person_still_shows(client, monkeypatch):
    def nobody(*_args):
        raise NoPersonFound

    monkeypatch.setattr(bumper_svc, "person_alpha", nobody)
    assert client.get(f"{BASE}/samples/stiker_orang").status_code == 200
    answer = client.post(f"{BASE}/intro/suggest", json={"preset": "stiker_orang"})
    assert "Tidak ada orang yang terlihat" in message(answer)


def save(client, bumper=CARD, position="intro") -> str:
    body = {"name": "Koleksi", "position": position, "bumper": bumper}
    return client.post("/api/bumper-presets", json=body).json()["id"]


def test_a_saved_card_can_be_used_and_seen(client, settings):
    preset_id = save(client, {**CARD, "text": "Rahasia", "pictures": [{**CARD["pictures"][0], "project_id": "p_asal"}]})
    used = client.post(f"{BASE}/intro/from-saved", json={"preset_id": preset_id})
    assert used.status_code == 200 and used.json()["pictures"][0]["project_id"] == "p1"
    assert "Rahasia" not in used.text and read_clip(get_engine(settings)).bumpers is None
    picture = client.get(f"{BASE}/saved/{preset_id}/sample")
    assert (picture.status_code, picture.headers["content-type"], picture.headers["cache-control"]) == (
        200, "image/jpeg", "no-cache")
    saved = client.patch("/api/clips/c1", json={"bumpers": {"intro": used.json(), "outro": None}})
    assert saved.json()["bumpers"]["intro"] == used.json()


def test_a_saved_video(client):
    preset_id = save(client, VIDEO, "outro")
    assert client.post(f"{BASE}/outro/from-saved", json={"preset_id": preset_id}).json()["volume"] == 100
    assert client.get(f"{BASE}/saved/{preset_id}/sample").status_code == 404
    assert client.post(f"{BASE}/intro/from-saved", json={"preset_id": preset_id}).status_code == 422


def test_saved_bumpers_that_are_not_there(client):
    preset_id = save(client)
    assert client.post(f"{BASE}/intro/from-saved", json={"preset_id": "x"}).status_code == 404
    assert client.get(f"{BASE}/saved/x/sample").status_code == 404
    assert client.get(f"/api/clips/x/bumpers/saved/{preset_id}/sample").status_code == 404


def test_a_random_card(client, settings):
    current = client.post(f"{BASE}/outro/suggest", json={"preset": "tonton_lengkap"}).json()
    made = client.post(f"{BASE}/outro/random", json={"current": current})
    assert made.status_code == 200 and made.json()["preset"] != "tonton_lengkap"
    assert client.post(f"{BASE}/intro/random", json={"current": None}).json()["kind"] == "kartu"
    assert read_clip(get_engine(settings)).bumpers is None
    assert client.post(f"{BASE}/intro/random", json={"current": {**PLAIN, "duration": 5.0}}).status_code == 422
    assert client.post(f"{BASE}/tengah/random", json={"current": None}).status_code == 422


NO_PROMPT = {"state": "idle", "message": None, "updated_at": None, "text": None}


@pytest.fixture
def waiting(client) -> list:
    """Background work that has not run yet."""
    works = []
    client.app.state.cover_jobs = CoverJobs(runner=works.append)
    return works


def test_prompts_for_a_video(client, settings, waiting, monkeypatch):
    add_words(get_engine(settings))
    monkeypatch.setattr("app.services.cover_texts._client_for", lambda *_args: FakeLLM({"scene": "Rice pours"}))
    assert client.get(f"{BASE}/video-prompts").json() == {"intro": NO_PROMPT, "outro": NO_PROMPT}
    started = client.post(f"{BASE}/outro/video-prompt")
    assert started.status_code == 202
    assert started.json() == {"intro": NO_PROMPT, "outro": {**NO_PROMPT, "state": "running"}}
    waiting.pop()()
    prompts = client.get(f"{BASE}/video-prompts").json()
    assert prompts["intro"] == NO_PROMPT and prompts["outro"]["updated_at"] is not None
    assert (prompts["outro"]["state"], prompts["outro"]["text"][:12]) == ("idle", "Rice pours. ")


@pytest.mark.parametrize("words, message", [
    (True, "Prompt video gagal dibuat. Coba lagi."), (False, "Klip ini belum punya teks untuk diolah AI.")])
def test_prompts_that_fail(client, settings, waiting, monkeypatch, words, message):
    if words:
        add_words(get_engine(settings))
    monkeypatch.setattr("app.services.cover_texts._client_for", lambda *_args: FakeLLM(LLMUnavailable("mati")))
    client.post(f"{BASE}/intro/video-prompt")
    waiting.pop()()
    assert client.get(f"{BASE}/video-prompts").json()["intro"] == {**NO_PROMPT, "state": "failed", "message": message}


def test_prompts_of_an_unknown_clip(client):
    assert client.get("/api/clips/x/bumpers/video-prompts").status_code == 404
    assert client.post("/api/clips/x/bumpers/intro/video-prompt").status_code == 404
    assert client.post(f"{BASE}/tengah/video-prompt").status_code == 422
