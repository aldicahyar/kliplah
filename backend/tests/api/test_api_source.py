"""V21: HTTP shape of the source name, the credit line, and the list of used names."""
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event
from sqlmodel import Session

from app.api.main import create_app
from app.core.config import Settings
from app.db.engine import get_engine
from app.db.tables import Clip, Project
from app.domain.style import default_style

CAPTIONS = {"tiktok": {"title": "T", "caption": "Isi", "hashtags": ["#a"]}}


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
def clip(engine, settings) -> Clip:
    out = settings.data_dir / "final.mp4"
    out.with_name("captions.txt").write_text("isi lama", encoding="utf-8")
    row = Clip(id="c1", project_id="p1", origin="ai", rank=1, score=70, status="rendered", captions=CAPTIONS,
               source_label_on=True, source_credit_on=True, output_path=str(out))
    with Session(engine, expire_on_commit=False) as s:
        s.add(Project(id="p1", channel="Budi", status="ready", style=default_style()))
        s.commit()
        s.add(row)
        s.commit()
    return row


def test_project_and_clips_carry_the_source(client, clip):
    expected = {"platform": "youtube", "name": "Budi", "origin": "youtube", "auto_platform": "youtube",
                "auto_name": "Budi", "suggestion": None, "overridden": False, "label_text": "YT: Budi",
                "credit_text": "Sumber: YouTube - Budi"}
    detail = client.get("/api/projects/p1").json()["project"]
    assert detail["source"] == expected
    assert not {"source_platform", "source_name", "file_source_platform", "file_source_name"} & set(detail)
    assert client.get("/api/projects").json()[0]["source"] == expected
    for body in (client.get("/api/clips/c1").json(), client.get("/api/clips").json()["items"][0]):
        assert body["source"] == expected
        assert (body["source_label_on"], body["source_credit_on"]) == (True, True)


def test_rename_over_http(client, clip):
    renamed = client.patch("/api/projects/p1", json={"source_name": "Ani", "source_platform": "tiktok"})
    assert renamed.status_code == 200
    source = renamed.json()["source"]
    assert (source["label_text"], source["origin"], source["overridden"]) == ("TikTok: Ani", "manual", True)
    refused = client.patch("/api/projects/p1", json={"source_name": "a" * 61})
    assert refused.status_code == 422
    assert refused.json()["error"]["message"] == "Nama sumber paling panjang 60 huruf."


def test_captions_are_made_when_asked(client, clip):
    client.patch("/api/projects/p1", json={"source_name": "Ani"})
    response = client.get("/api/clips/c1/captions")
    assert response.headers["content-type"] == "text/plain; charset=utf-8"
    assert response.text.startswith("=== TIKTOK ===\nJudul: T\nIsi\n\nSumber: YouTube - Ani\n#a\n")
    client.patch("/api/clips/c1", json={"source_credit_on": False})
    assert "Sumber" not in client.get("/api/clips/c1/captions").text


def test_source_names_is_not_read_as_a_project_id(client, clip):
    response = client.get("/api/projects/source-names")
    assert response.status_code == 200
    assert response.json() == {"names": [{"platform": "youtube", "name": "Budi", "label_text": "YT: Budi"}]}


def test_compilation_has_no_source(client, engine):
    with Session(engine) as s:
        s.add(Clip(id="k1", project_id=None, kind="compilation", origin="manual", rank=1, score=0,
                   style=default_style()))
        s.commit()
    assert client.get("/api/clips/k1").json()["source"] is None
    assert client.get("/api/clips").json()["items"][0]["source"] is None


def test_clip_list_does_not_query_per_clip(client, engine, clip):
    def count_queries() -> int:
        queries: list[str] = []

        def record(conn, cursor, statement, *rest):
            queries.append(statement)

        event.listen(engine, "before_cursor_execute", record)
        assert client.get("/api/clips").status_code == 200
        event.remove(engine, "before_cursor_execute", record)
        return len(queries)

    before = count_queries()
    with Session(engine) as s:
        for i in range(5):
            s.add(Project(id=f"q{i}", channel=f"K{i}", status="ready", style=default_style()))
            s.flush()
            s.add(Clip(project_id=f"q{i}", origin="ai", rank=1, score=70))
        s.commit()
    assert count_queries() == before
