"""TDD tests for Task C3: /api/system/ai-providers, /api/system/platform-limits, moment_source='api', and generated_by_model."""
from fastapi.testclient import TestClient
import pytest
from sqlmodel import Session

from app.api.main import create_app
from app.core.config import Settings
from app.core.models import VideoMeta
from app.db.engine import get_engine
from app.db.tables import Clip, Project
from app.domain.style import default_style
from app.services import settings_store


@pytest.fixture
def settings(tmp_path):
    return Settings(
        _env_file=None,
        data_dir=tmp_path,
        gemini_api_key="DUMMY_GEMINI_SECRET_KEY_123",
        groq_api_key="DUMMY_GROQ_SECRET_KEY_456",
        openrouter_api_key="DUMMY_OPENROUTER_SECRET_KEY_789",
        paid_ai_base_url="https://paid.example.com/v1",
        paid_ai_api_key="DUMMY_PAID_SECRET_KEY_999",
        paid_ai_model="gpt-4o-mini",
    )


@pytest.fixture
def client(settings):
    with TestClient(create_app(settings)) as c:
        yield c


@pytest.fixture
def engine(client, settings):
    return get_engine(settings)


def test_ai_providers_get_never_leaks_api_keys(client):
    resp = client.get("/api/system/ai-providers")
    assert resp.status_code == 200, resp.text

    raw_text = resp.text
    for secret in (
        "DUMMY_GEMINI_SECRET_KEY_123",
        "DUMMY_GROQ_SECRET_KEY_456",
        "DUMMY_OPENROUTER_SECRET_KEY_789",
        "DUMMY_PAID_SECRET_KEY_999",
    ):
        assert secret not in raw_text
    assert "api_key" not in raw_text.lower()

    data = resp.json()
    providers_by_id = {p["id"]: p for p in data["providers"]}
    assert set(providers_by_id) == {"gemini", "groq", "openrouter", "paid", "ollama"}
    for pid in ("gemini", "groq", "openrouter", "paid", "ollama"):
        assert providers_by_id[pid]["configured"] is True

    assert data["routing"] == {
        "moments": ["gemini", "ollama"],
        "materials": ["groq", "gemini", "ollama"],
        "translate": ["groq", "gemini", "ollama"],
    }
    assert data["paid_provider_enabled"] is False


def test_ai_providers_put_validates_and_persists(client):
    # Groq in moments must be rejected with 422
    bad_groq = client.put(
        "/api/system/ai-providers",
        json={"moments": ["groq", "ollama"]},
    )
    assert bad_groq.status_code == 422

    # Missing ollama at end must be rejected with 422
    bad_tail = client.put(
        "/api/system/ai-providers",
        json={"materials": ["groq", "gemini"]},
    )
    assert bad_tail.status_code == 422

    # Valid update persists across subsequent GET
    ok = client.put(
        "/api/system/ai-providers",
        json={
            "moments": ["openrouter", "gemini", "ollama"],
            "materials": ["groq", "openrouter", "ollama"],
            "translate": ["gemini", "ollama"],
            "paid_provider_enabled": True,
        },
    )
    assert ok.status_code == 200, ok.text
    body = ok.json()
    assert body["routing"] == {
        "moments": ["openrouter", "gemini", "ollama"],
        "materials": ["groq", "openrouter", "ollama"],
        "translate": ["gemini", "ollama"],
    }
    assert body["paid_provider_enabled"] is True

    refetched = client.get("/api/system/ai-providers")
    assert refetched.status_code == 200
    assert refetched.json()["routing"] == body["routing"]
    assert refetched.json()["paid_provider_enabled"] is True

    # Duplicate and unknown provider IDs must be rejected with 422
    dup = client.put(
        "/api/system/ai-providers",
        json={"materials": ["gemini", "gemini", "ollama"]},
    )
    assert dup.status_code == 422

    unk = client.put(
        "/api/system/ai-providers",
        json={"translate": ["bogus_provider", "ollama"]},
    )
    assert unk.status_code == 422


def test_ai_providers_get_with_default_unconfigured_settings(tmp_path):
    unconfigured_settings = Settings(_env_file=None, data_dir=tmp_path)
    assert unconfigured_settings.paid_ai_model is None
    with TestClient(create_app(unconfigured_settings)) as c:
        resp = c.get("/api/system/ai-providers")
        assert resp.status_code == 200, resp.text
        by_id = {p["id"]: p for p in resp.json()["providers"]}
        assert by_id["paid"]["configured"] is False
        assert by_id["paid"]["model"] == ""
        assert by_id["ollama"]["configured"] is True


def test_platform_limits_defaults_and_put_persistence(client, engine):
    r = client.get("/api/system/platform-limits")
    assert r.status_code == 200, r.text
    assert r.json() == {
        "tiktok": {"max_sec": 60, "estimated": True, "note": "perkiraan, cek ulang"},
        "reels": {"max_sec": 90, "estimated": True, "note": "perkiraan, cek ulang"},
        "shorts": {"max_sec": 60, "estimated": True, "note": "perkiraan, cek ulang"},
    }

    # Invalid max_sec < 1 or boolean returns 422
    bad = client.put(
        "/api/system/platform-limits",
        json={"tiktok": {"max_sec": 0, "estimated": False, "note": ""}},
    )
    assert bad.status_code == 422

    bad_bool = client.put(
        "/api/system/platform-limits",
        json={"tiktok": {"max_sec": True, "estimated": False, "note": ""}},
    )
    assert bad_bool.status_code == 422

    # Valid update persists
    upd = client.put(
        "/api/system/platform-limits",
        json={
            "tiktok": {"max_sec": 180, "estimated": False, "note": "verified"},
            "reels": {"max_sec": 90},
            "shorts": {"max_sec": 120, "estimated": False, "note": "youtube update"},
        },
    )
    assert upd.status_code == 200, upd.text
    expected = {
        "tiktok": {"max_sec": 180, "estimated": False, "note": "verified"},
        "reels": {"max_sec": 90, "estimated": False, "note": ""},
        "shorts": {"max_sec": 120, "estimated": False, "note": "youtube update"},
    }
    assert upd.json() == expected

    r2 = client.get("/api/system/platform-limits")
    assert r2.status_code == 200
    assert r2.json() == expected

    with Session(engine) as s:
        assert len(settings_store.get_app_settings(s)) == 10


def test_projects_and_probe_accept_moment_source_api(client, monkeypatch):
    # Mock projects.probe_youtube so no network call happens while exercising real validation
    monkeypatch.setattr(
        "app.services.projects.probe_youtube",
        lambda url, settings, cookies_browser="": VideoMeta(
            source_type="youtube",
            project_id="dQw4w9WgXcQ",
            title="Test Video",
            channel="Test Channel",
            duration=120.0,
            video_id="dQw4w9WgXcQ",
        ),
    )

    probe_resp = client.post(
        "/api/projects/probe",
        json={"url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ", "moment_source": "api"},
    )
    assert probe_resp.status_code == 200, probe_resp.text

    create_resp = client.post(
        "/api/projects",
        json={"url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ", "moment_source": "api"},
    )
    assert create_resp.status_code == 201, create_resp.text
    assert create_resp.json()["project"]["moment_source"] == "api"


def test_clip_schemas_expose_generated_by_model(client, engine):
    with Session(engine) as s:
        s.add(
            Project(
                id="p_model",
                source_type="youtube",
                youtube_url="https://youtube.com/watch?v=p_model",
                title="Model Test",
                content_type="podcast",
                style=default_style(),
                status="ready",
            )
        )
        s.commit()
        s.add(
            Clip(
                id="c_model",
                project_id="p_model",
                origin="ai",
                rank=1,
                score=90,
                pieces=[{"project_id": "p_model", "start": 0.0, "end": 30.0}],
                status="proposed",
                generated_by_model="gemini:gemini-2.5-flash",
            )
        )
        s.commit()

    single = client.get("/api/clips/c_model")
    assert single.status_code == 200, single.text
    assert single.json()["generated_by_model"] == "gemini:gemini-2.5-flash"

    cross = client.get("/api/clips")
    assert cross.status_code == 200, cross.text
    assert cross.json()["items"][0]["generated_by_model"] == "gemini:gemini-2.5-flash"


def test_s1_s4_invariants_health_8_keys_and_settings_6_keys(client):
    health = client.get("/api/system/health")
    assert health.status_code == 200
    assert len(health.json()) == 12

    settings_resp = client.get("/api/system/settings")
    assert settings_resp.status_code == 200
    assert len(settings_resp.json()) == 10
