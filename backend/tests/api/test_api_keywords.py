"""V25a: keyword suggestions over HTTP."""
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event
from sqlmodel import Session

from app.api.main import create_app
from app.core.config import Settings
from app.db.engine import get_engine
from app.db.tables import Clip
from app.services import keyword_jobs
from app.services.keyword_jobs import KeywordJobs
from app.services.keywords import word_counts
from tests.cover_world import FakeLLM

URL = "/api/clips/c1/keywords/suggest"
AI_URL = "/api/clips/c1/keywords/ai"
AI_IDLE = {"state": "idle", "checked": 0, "total": 0, "message": None, "result": None}


def _line(line_id: int, text: str, language: str | None = "id") -> dict:
    return {"id": line_id, "text": text, "language": language}


def _stored(text: str) -> dict:
    return {"id": 1, "start": 0.0, "end": 1.0, "text": text}


@pytest.fixture
def engine(tmp_path):
    return get_engine(Settings(_env_file=None, data_dir=tmp_path))


@pytest.fixture
def client(tmp_path, engine):
    with TestClient(create_app(Settings(_env_file=None, data_dir=tmp_path))) as c:
        with Session(engine) as s:
            for clip_id, texts in {"c1": ["gery gery"], "c2": ["Orang makan,", "orang tidur"], "c3": ["orang"],
                                   "c4": []}.items():
                s.add(Clip(id=clip_id, origin="ai", rank=1, score=50, hook_text="Judul",
                           subtitles=[_stored(text) for text in texts]))
            s.commit()
        yield c


def test_words_are_counted_once_per_other_clip_in_one_query(client, engine):
    statements: list[str] = []
    event.listen(engine, "before_cursor_execute", lambda *args: statements.append(args[2]))
    counts, clip_count = word_counts(engine, "c1")
    assert counts == {"orang": 2, "makan": 1, "tidur": 1}
    assert clip_count == 3
    selects = [sql for sql in statements if sql.lstrip().upper().startswith("SELECT")]
    assert len(selects) == 1
    assert "hook_text" not in selects[0]


def test_suggests_from_the_sent_texts_without_saving(client, engine):
    before = client.get("/api/clips/c1").json()
    body = {"lines": [_line(7, "orang gery"), _line(8, "yang itu")], "hook_text": "Orang tidur 2 jam"}
    response = client.post(URL, json=body)
    assert response.status_code == 200
    assert response.json() == {
        "lines": [{"id": 7, "text": "orang gery", "marks": [1]}, {"id": 8, "text": "yang itu", "marks": []}],
        "hook_marks": [2],
    }
    assert client.get("/api/clips/c1").json() == before


def test_the_title_has_the_language_of_the_first_line(client):
    japanese = client.post(URL, json={"lines": [_line(1, "100円", "ja")], "hook_text": "harga 100"}).json()
    assert japanese == {"lines": [{"id": 1, "text": "100円", "marks": []}], "hook_marks": []}
    assert client.post(URL, json={"lines": [], "hook_text": "harga 100"}).json() == {"lines": [], "hook_marks": [1]}


def test_an_unknown_clip_is_404(client):
    response = client.post("/api/clips/tidak-ada/keywords/suggest", json={"lines": [], "hook_text": ""})
    assert response.status_code == 404
    assert response.json()["error"]["code"] == "NOT_FOUND"


@pytest.mark.parametrize("body", [
    {"lines": [_line(n, "a") for n in range(2001)], "hook_text": ""},
    {"lines": [_line(1, "a" * 2001)], "hook_text": ""},
    {"lines": [], "hook_text": "a" * 2001},
    {"lines": [_line(1, "a", "x" * 36)], "hook_text": ""},
    {"lines": [{"id": 1, "text": "a"}], "hook_text": ""},
    {"lines": []},
])
def test_bad_requests_are_refused(client, body):
    response = client.post(URL, json=body)
    assert response.status_code == 422
    assert response.json()["error"]["message"].startswith("Data permintaan tidak valid")


def test_the_most_lines_allowed(client):
    body = {"lines": [_line(n, "kopi susu") for n in range(2000)], "hook_text": ""}
    assert client.post(URL, json=body).status_code == 200


def test_two_lines_with_one_id_are_refused_with_the_reason(client):
    response = client.post(URL, json={"lines": [_line(1, "a"), _line(1, "b")], "hook_text": ""})
    assert response.status_code == 422
    assert response.json()["error"] == {"code": "VALIDATION", "message": "Id baris tidak boleh sama."}


@pytest.fixture
def waiting(client):
    """Background work that waits until the test runs it."""
    work = []
    client.app.state.keyword_jobs = KeywordJobs(runner=work.append)
    return work


def test_ai_from_start_to_discard(client, waiting, monkeypatch):
    monkeypatch.setattr(keyword_jobs, "_client_for", lambda *_args: FakeLLM({"k": ["1|gery"], "title": "2 jam"}))
    before = client.get("/api/clips/c1").json()
    assert client.get(AI_URL).json() == AI_IDLE
    body = {"lines": [_line(7, "orang gery"), _line(8, "yang itu")], "hook_text": "Orang tidur 2 jam"}
    started = client.post(AI_URL, json=body)
    assert started.status_code == 202
    assert started.json() == {**AI_IDLE, "state": "running", "total": 2}
    waiting.pop()()
    expected = {**AI_IDLE, "result": {
        "lines": [{"id": 7, "text": "orang gery", "marks": [1]}, {"id": 8, "text": "yang itu", "marks": []}],
        "hook_text": "Orang tidur 2 jam", "hook_marks": [2, 3], "checked": 2, "total": 2,
    }}
    assert client.get(AI_URL).json() == expected
    assert client.get("/api/clips/c1").json() == before
    client.post(AI_URL, json=body)
    cancelled = client.delete(AI_URL)
    assert (cancelled.status_code, cancelled.json()) == (200, expected)
    assert client.delete(AI_URL).json() == AI_IDLE


def test_ai_without_words_is_refused(client, waiting):
    response = client.post(AI_URL, json={"lines": [], "hook_text": "Judul"})
    assert response.status_code == 409
    assert response.json()["error"]["message"] == "Klip ini belum punya teks untuk diolah AI."
    assert waiting == []


@pytest.mark.parametrize("method", ["get", "post", "delete"])
def test_ai_for_an_unknown_clip_is_404(client, method):
    body = {"json": {"lines": [_line(1, "kopi")], "hook_text": ""}} if method == "post" else {}
    response = client.request(method, "/api/clips/tidak-ada/keywords/ai", **body)
    assert response.status_code == 404
    assert response.json()["error"]["code"] == "NOT_FOUND"
