from __future__ import annotations

import json
from dataclasses import dataclass, field

from app.api.main import create_app
from app.core.config import Settings
from app.core.errors import AppError
from app.services import projects

import pytest
from fastapi.testclient import TestClient

URL = "/api/projects/suggest-focus"
VIDEO = "https://www.youtube.com/watch?v=dQw4w9WgXcQ"


@pytest.fixture
def settings(tmp_path):
    return Settings(_env_file=None, data_dir=tmp_path)


@pytest.fixture
def client(settings):
    with TestClient(create_app(settings)) as c:
        yield c

ID_TRACK = [
    (10, "minyak tanah"),
    (20, "minyak tanah"),
    (30, "minyak tanah"),
    (400, "bumi datar"),
    (410, "bumi datar"),
    (420, "bumi datar"),
    (700, "yang"),
]

KO_TRACK = [
    (1, "김치 찌개"),
    (5, "김치 찌개"),
    (9, "김치 찌개"),
    (100, "yang"),
]


@dataclass
class _FakeSubsState:
    calls: list[tuple[str, str]] = field(default_factory=list)
    info_calls: int = 0
    info_error: Exception | None = None
    tracks: dict[tuple[str, str], list[tuple[float, str]] | Exception] = field(default_factory=dict)


@pytest.fixture
def fake_subs(monkeypatch):
    state = _FakeSubsState()

    class _NoOllama:
        def __init__(self, *a, **kw):
            raise AssertionError("suggest_focus must not instantiate OllamaClient")

    def _load_info(vid, settings, cookies_browser=""):
        state.info_calls += 1
        if state.info_error is not None:
            raise state.info_error
        return {"subtitles": {}, "automatic_captions": {}}

    def _fetch_json3(info, lang, kind, settings, cookies_browser="", *, timeout=10.0):
        state.calls.append((lang, kind))
        payload = state.tracks.get((lang, kind))
        if isinstance(payload, Exception):
            raise payload
        if payload is None:
            raise AppError("INVALID_STATE", f"missing track {(lang, kind)}")
        events = [
            {
                "tStartMs": int(sec * 1000),
                "dDurationMs": 1000,
                "segs": [{"utf8": text}],
            }
            for sec, text in payload
        ]
        return {"events": events}

    monkeypatch.setattr(projects, "OllamaClient", _NoOllama)
    monkeypatch.setattr(projects, "load_caption_info", _load_info)
    monkeypatch.setattr(projects, "fetch_json3", _fetch_json3)
    return state


def test_auto_transcript_used_without_ai(client, fake_subs):
    fake_subs.tracks[("id", "auto")] = ID_TRACK
    r = client.post(
        URL,
        json={"url": VIDEO, "title": "Judul", "subtitles": {"manual": [], "auto": ["id"]}, "language": "id"},
    )
    assert r.status_code == 200, r.text
    assert r.json() == {
        "suggestions": ["Minyak tanah", "Bumi datar"],
        "source": "transkrip_otomatis",
        "needs_translation": False,
        "language": "id",
    }
    assert fake_subs.calls == [("id", "auto")]


def test_manual_preferred_over_auto(client, fake_subs):
    fake_subs.tracks[("id", "manual")] = ID_TRACK
    fake_subs.tracks[("id", "auto")] = ID_TRACK
    r = client.post(
        URL,
        json={"url": VIDEO, "title": "Judul", "subtitles": {"manual": ["id"], "auto": ["id"]}, "language": "id"},
    )
    assert r.status_code == 200, r.text
    assert r.json()["source"] == "transkrip_manual"
    assert fake_subs.calls == [("id", "manual")]


def test_language_hint_picks_matching_track(client, fake_subs):
    fake_subs.tracks[("id", "auto")] = ID_TRACK
    r = client.post(
        URL,
        json={"url": VIDEO, "title": "Judul", "subtitles": {"manual": ["en"], "auto": ["id"]}, "language": "id"},
    )
    assert r.status_code == 200, r.text
    assert r.json()["source"] == "transkrip_otomatis"
    assert fake_subs.calls == [("id", "auto")]


def test_no_hint_uses_first_auto(client, fake_subs):
    fake_subs.tracks[("id", "auto")] = ID_TRACK
    r = client.post(
        URL,
        json={"url": VIDEO, "title": "Judul", "subtitles": {"manual": [], "auto": ["id"]}},
    )
    assert r.status_code == 200, r.text
    assert r.json() == {
        "suggestions": ["Minyak tanah", "Bumi datar"],
        "source": "transkrip_otomatis",
        "needs_translation": False,
        "language": "id",
    }


def test_download_error_falls_back_to_chapters(client, fake_subs):
    fake_subs.tracks[("id", "auto")] = AppError("DOWNLOAD", "x")
    chapters = [
        {"start": 0, "end": 60, "title": "Risiko Modal Awal"},
        {"start": 60, "end": 120, "title": "Strategi Harga"},
        {"start": 120, "end": 180, "title": "Kesalahan Rekrutmen"},
    ]
    r = client.post(
        URL,
        json={
            "url": VIDEO,
            "title": "Judul",
            "chapters": chapters,
            "subtitles": {"manual": [], "auto": ["id"]},
            "language": "id",
        },
    )
    assert r.status_code == 200, r.text
    assert r.json() == {
        "suggestions": ["Risiko Modal Awal", "Strategi Harga", "Kesalahan Rekrutmen"],
        "source": "bab",
        "needs_translation": False,
        "language": "id",
    }


def test_fallback_description_then_title(client, fake_subs):
    r_desc = client.post(
        URL,
        json={
            "title": "Judul Video",
            "description": "Cara memulai bisnis kopi\nKesalahan umum pemula",
        },
    )
    assert r_desc.status_code == 200, r_desc.text
    assert r_desc.json() == {
        "suggestions": ["Cara memulai bisnis kopi", "Kesalahan umum pemula"],
        "source": "deskripsi",
        "needs_translation": False,
        "language": None,
    }

    r_title = client.post(URL, json={"title": "Judul Video Saja"})
    assert r_title.status_code == 200, r_title.text
    assert r_title.json() == {
        "suggestions": ["Judul Video Saja"],
        "source": "judul",
        "needs_translation": False,
        "language": None,
    }


def test_nothing_gives_kosong(client, fake_subs):
    r = client.post(URL, json={"title": ""})
    assert r.status_code == 200, r.text
    assert r.json() == {
        "suggestions": [],
        "source": "kosong",
        "needs_translation": False,
        "language": None,
    }


def test_english_video_never_tries_translation_track(client, fake_subs):
    en_track = [
        (10, "coffee beans"),
        (20, "coffee beans"),
        (30, "coffee beans"),
        (100, "the"),
    ]
    fake_subs.tracks[("en", "auto")] = en_track
    r = client.post(
        URL,
        json={"url": VIDEO, "title": "English Video", "subtitles": {"manual": [], "auto": ["en"]}, "language": "en"},
    )
    assert r.status_code == 200, r.text
    assert r.json() == {
        "suggestions": ["Coffee beans"],
        "source": "transkrip_otomatis",
        "needs_translation": False,
        "language": "en",
    }
    assert fake_subs.calls == [("en", "auto")]


def test_foreign_uses_youtube_indonesian_track(client, fake_subs):
    fake_subs.tracks[("id", "auto")] = ID_TRACK
    r = client.post(
        URL,
        json={"url": VIDEO, "title": "Korean Video", "subtitles": {"manual": [], "auto": ["ko"]}, "language": "ko"},
    )
    assert r.status_code == 200, r.text
    assert r.json() == {
        "suggestions": ["Minyak tanah", "Bumi datar"],
        "source": "transkrip_terjemahan_youtube",
        "needs_translation": False,
        "language": "ko",
    }
    assert fake_subs.calls == [("id", "auto")]


def test_foreign_never_uses_original_transcript_and_falls_back(client, fake_subs):
    fake_subs.tracks[("id", "auto")] = AppError("INVALID_STATE", "HTTP 429")
    fake_subs.tracks[("ko", "auto")] = KO_TRACK
    chapters = [{"start": 0, "end": 60, "title": "김치 만들기"}]
    r = client.post(
        URL,
        json={
            "url": VIDEO,
            "title": "Korean Video",
            "chapters": chapters,
            "subtitles": {"manual": [], "auto": ["ko"]},
            "language": "ko",
        },
    )
    assert r.status_code == 200, r.text
    assert r.json() == {
        "suggestions": ["김치 만들기"],
        "source": "bab",
        "needs_translation": True,
        "language": "ko",
    }
    assert fake_subs.calls == [("id", "auto")]
    assert fake_subs.info_calls == 1


def test_foreign_manual_id_fails_falls_back_to_auto_id_once(client, fake_subs):
    fake_subs.tracks[("id", "manual")] = AppError("INVALID_STATE", "failed")
    fake_subs.tracks[("id", "auto")] = ID_TRACK
    r = client.post(
        URL,
        json={
            "url": VIDEO,
            "title": "Korean Video",
            "subtitles": {"manual": ["id", "ko"], "auto": ["ko"]},
            "language": "ko",
        },
    )
    assert r.status_code == 200, r.text
    assert r.json() == {
        "suggestions": ["Minyak tanah", "Bumi datar"],
        "source": "transkrip_terjemahan_youtube",
        "needs_translation": False,
        "language": "ko",
    }
    assert fake_subs.calls == [("id", "manual"), ("id", "auto")]
    assert fake_subs.info_calls == 1


def test_foreign_manual_indonesian_used_directly(client, fake_subs):
    fake_subs.tracks[("id", "manual")] = ID_TRACK
    r = client.post(
        URL,
        json={
            "url": VIDEO,
            "title": "Korean Video",
            "subtitles": {"manual": ["id", "ko"], "auto": ["ko"]},
            "language": "ko",
        },
    )
    assert r.status_code == 200, r.text
    assert r.json() == {
        "suggestions": ["Minyak tanah", "Bumi datar"],
        "source": "transkrip_manual",
        "needs_translation": False,
        "language": "ko",
    }
    assert fake_subs.calls == [("id", "manual")]
    assert fake_subs.info_calls == 1


def test_japanese_follows_same_foreign_path(client, fake_subs):
    fake_subs.tracks[("id", "auto")] = AppError("INVALID_STATE", "HTTP 429")
    chapters = [{"start": 0, "end": 60, "title": "Opening"}]
    r = client.post(
        URL,
        json={
            "url": VIDEO,
            "title": "Japanese Video",
            "chapters": chapters,
            "subtitles": {"manual": [], "auto": ["ja"]},
            "language": "ja",
        },
    )
    assert r.status_code == 200, r.text
    assert r.json() == {
        "suggestions": ["Opening"],
        "source": "bab",
        "needs_translation": True,
        "language": "ja",
    }
    assert fake_subs.calls == [("id", "auto")]
    assert fake_subs.info_calls == 1


def test_english_with_only_foreign_track_skips_fetch_and_info(client, fake_subs):
    fake_subs.tracks[("ko", "auto")] = KO_TRACK
    chapters = [{"start": 0, "end": 60, "title": "Intro Topic"}]
    r = client.post(
        URL,
        json={
            "url": VIDEO,
            "title": "English Video",
            "chapters": chapters,
            "subtitles": {"manual": [], "auto": ["ko"]},
            "language": "en",
        },
    )
    assert r.status_code == 200, r.text
    assert r.json() == {
        "suggestions": ["Intro Topic"],
        "source": "bab",
        "needs_translation": False,
        "language": "en",
    }
    assert fake_subs.calls == []
    assert fake_subs.info_calls == 0


def test_empty_subtitles_skips_load_caption_info(client, fake_subs):
    r = client.post(
        URL,
        json={
            "url": VIDEO,
            "title": "Judul Video",
            "subtitles": {"manual": [], "auto": []},
            "language": "id",
        },
    )
    assert r.status_code == 200, r.text
    assert r.json()["source"] == "judul"
    assert fake_subs.info_calls == 0
    assert fake_subs.calls == []


def test_load_caption_info_error_falls_back_with_200(client, fake_subs):
    fake_subs.info_error = AppError("NETWORK", "yt-dlp failed")
    chapters = [{"start": 0, "end": 60, "title": "Bab Satu"}]
    r = client.post(
        URL,
        json={
            "url": VIDEO,
            "title": "Judul Video",
            "chapters": chapters,
            "subtitles": {"manual": [], "auto": ["id"]},
            "language": "id",
        },
    )
    assert r.status_code == 200, r.text
    assert r.json() == {
        "suggestions": ["Bab Satu"],
        "source": "bab",
        "needs_translation": False,
        "language": "id",
    }
    assert fake_subs.info_calls == 1
    assert fake_subs.calls == []


def _real_ollama_with(monkeypatch, handler):
    import httpx
    from app.providers import llm

    real = llm.OllamaClient
    monkeypatch.setattr(
        projects,
        "OllamaClient",
        lambda *a, **kw: real(*a, transport=httpx.MockTransport(handler), **kw),
    )


def test_translate_ok(client, monkeypatch):
    class FakeOllama:
        def __init__(self, *a, **kw):
            pass

        def complete_json(self, prompt, schema, **kw):
            return json.dumps({"translations": ["Sup kimchi"]})

    monkeypatch.setattr(projects, "OllamaClient", FakeOllama)
    r = client.post(URL + "/translate", json={"suggestions": ["김치 찌개"], "language": "ko"})
    assert r.status_code == 200, r.text
    assert r.json() == {"suggestions": ["Sup kimchi"], "translated": True}


def test_translate_failure_returns_original(client, monkeypatch):
    class BrokenOllama:
        def __init__(self, *a, **kw):
            pass

        def complete_json(self, prompt, schema, **kw):
            raise RuntimeError("Ollama down")

    monkeypatch.setattr(projects, "OllamaClient", BrokenOllama)
    r = client.post(URL + "/translate", json={"suggestions": ["김치 찌개"], "language": "ko"})
    assert r.status_code == 200, r.text
    assert r.json() == {"suggestions": ["김치 찌개"], "translated": False}


def test_translate_count_mismatch_returns_original(client, monkeypatch):
    class MismatchOllama:
        def __init__(self, *a, **kw):
            pass

        def complete_json(self, prompt, schema, **kw):
            return json.dumps({"translations": ["Satu", "Dua"]})

    monkeypatch.setattr(projects, "OllamaClient", MismatchOllama)
    r = client.post(URL + "/translate", json={"suggestions": ["김치 찌개"], "language": "ko"})
    assert r.status_code == 200, r.text
    assert r.json() == {"suggestions": ["김치 찌개"], "translated": False}


def test_translate_invalid_json_returns_original(client, monkeypatch):
    class BadJsonOllama:
        def __init__(self, *a, **kw):
            pass

        def complete_json(self, prompt, schema, **kw):
            return "bukan json"

    monkeypatch.setattr(projects, "OllamaClient", BadJsonOllama)
    r = client.post(URL + "/translate", json={"suggestions": ["김치 찌개"], "language": "ko"})
    assert r.status_code == 200, r.text
    assert r.json() == {"suggestions": ["김치 찌개"], "translated": False}


def test_translate_oom_fails_fast(client, monkeypatch):
    import time as _time
    import httpx

    calls = []

    def oom(req):
        calls.append(1)
        return httpx.Response(500, text='{"error":"model requires more system memory than is available"}')

    _real_ollama_with(monkeypatch, oom)
    t0 = _time.monotonic()
    r = client.post(URL + "/translate", json={"suggestions": ["김치 찌개"], "language": "ko"})
    assert r.status_code == 200, r.text
    assert r.json() == {"suggestions": ["김치 찌개"], "translated": False}
    assert len(calls) == 2
    assert _time.monotonic() - t0 < 5


def test_translate_rejects_empty_or_too_many(client):
    r_empty = client.post(URL + "/translate", json={"suggestions": [], "language": "ko"})
    assert r_empty.status_code == 422

    r_many = client.post(URL + "/translate", json={"suggestions": [f"topik {i}" for i in range(7)], "language": "ko"})
    assert r_many.status_code == 422


def test_translate_timeout_is_sixty_seconds():
    assert projects.SUGGEST_FOCUS_TIMEOUT_SEC == 60.0


def test_translate_uses_indonesian_language_name_and_default_num_ctx(client, monkeypatch):
    from app.providers.llm import DEFAULT_NUM_CTX

    seen: dict = {}

    class InspectOllama:
        def __init__(self, *a, **kw):
            self.num_ctx = DEFAULT_NUM_CTX

        def complete_json(self, prompt, schema, **kw):
            seen["prompt"] = prompt
            seen["num_ctx"] = self.num_ctx
            return json.dumps({"translations": ["Sup kimchi"]})

    monkeypatch.setattr(projects, "OllamaClient", InspectOllama)
    r = client.post(URL + "/translate", json={"suggestions": ["김치 찌개"], "language": "ko"})
    assert r.status_code == 200, r.text
    assert r.json() == {"suggestions": ["Sup kimchi"], "translated": True}
    assert "bahasa Korea" in seen["prompt"]
    assert seen["num_ctx"] == DEFAULT_NUM_CTX
