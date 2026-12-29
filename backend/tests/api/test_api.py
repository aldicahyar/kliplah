import json

import pytest
from fastapi.testclient import TestClient
from sqlmodel import Session

from app.api.main import create_app
from app.core.config import REPO_DIR, Settings
from app.core.models import VideoMeta
from app.db.engine import get_engine
from app.db.tables import Clip, Project
from app.domain.style import default_style
from tests.helpers import make_transcript

VIDEO_URL = "https://www.youtube.com/watch?v=dQw4w9WgXcQ"


@pytest.fixture
def settings(tmp_path):
    return Settings(_env_file=None, data_dir=tmp_path)


@pytest.fixture
def client(settings):
    with TestClient(create_app(settings)) as c:  # `with` runs startup (init_db + default template)
        yield c


@pytest.fixture
def engine(client, settings):
    return get_engine(settings)


def _add(engine, row):
    with Session(engine, expire_on_commit=False) as s:
        s.add(row)
        s.commit()
    return row


def _clip_body(s: int, e: int) -> dict:
    return {"start_sentence": s, "end_sentence": e, "score": 80, "category": "hot_take", "reason": "r",
            "hook": "hook", **{p: {"title": "Judul", "caption": "c", "hashtags": ["#a"]}
                               for p in ("tiktok", "reels", "shorts")}}


def test_create_project_returns_201_and_queued_job(client):
    r = client.post("/api/projects", json={"url": VIDEO_URL, "content_type": "podcast"})
    assert r.status_code == 201
    body = r.json()
    assert body["project"]["status"] == "queued"
    assert body["project"]["video_id"] == "dQw4w9WgXcQ"
    assert body["job"]["type"] == "process" and body["job"]["status"] == "queued"
    assert body["job"]["project_id"] == body["project"]["id"]
    got = client.get(f"/api/projects/{body['project']['id']}").json()
    assert got["project"]["id"] == body["project"]["id"] and got["active_job"]["id"] == body["job"]["id"]
    assert [p["id"] for p in client.get("/api/projects").json()] == [body["project"]["id"]]


def test_upload_project_moves_file_into_uploads(client, settings):
    r = client.post("/api/projects/upload", files={"file": ("rekaman.mp4", b"\x00" * 1000, "video/mp4")},
                    data={"content_type": "general", "max_clips": "3"})
    assert r.status_code == 201, r.text
    p = r.json()["project"]
    assert p["source_type"] == "upload" and p["original_filename"] == "rekaman.mp4" and p["max_clips"] == 3
    assert (settings.data_dir / "uploads" / p["id"] / "rekaman.mp4").stat().st_size == 1000
    assert list((settings.data_dir / "uploads" / "_incoming").iterdir()) == []


def test_error_format_for_invalid_url(client):
    r = client.post("/api/projects", json={"url": "https://example.com/video"})
    assert r.status_code == 400
    err = r.json()["error"]
    assert err["code"] == "INVALID_URL" and err["message"]


@pytest.mark.parametrize("method, url, kwargs, expected", [
    ("post", "/api/projects/x/clips", {"json": {"start": "awal", "end": 5}},
     "Data permintaan tidak valid pada 'start': harus berupa angka."),
    ("post", "/api/projects", {"json": {}}, "Data permintaan tidak valid pada 'url': wajib diisi."),
    ("post", "/api/projects/x/moments-import?part=satu", {"content": "x"},
     "Data permintaan tidak valid pada 'part': harus bilangan bulat."),
    ("post", "/api/clips/bulk", {"json": {"ids": "a", "action": "approve"}},
     "Data permintaan tidak valid pada 'ids': harus berupa daftar."),
    ("post", "/api/projects", {"content": "{rusak", "headers": {"Content-Type": "application/json"}},
     "Data permintaan tidak valid pada 'permintaan': JSON tidak valid."),
])
def test_request_validation_error_is_indonesian_envelope(client, method, url, kwargs, expected):
    r = getattr(client, method)(url, **kwargs)
    assert r.status_code == 422
    assert r.json() == {"error": {"code": "VALIDATION", "message": expected}}


def test_validation_phrases_cover_bounds_literal_extra_and_fallback():
    from app.api.main import _phrase

    assert _phrase({"type": "greater_than", "ctx": {"gt": 0}}) == "harus lebih besar dari 0"
    assert _phrase({"type": "less_than_equal", "ctx": {"le": 5}}) == "maksimal 5"
    assert _phrase({"type": "string_too_short"}) == "terlalu pendek"
    assert _phrase({"type": "literal_error", "msg": "Input should be 'a'"}) == "bukan salah satu pilihan yang diizinkan"
    assert _phrase({"type": "extra_forbidden"}) == "field tidak dikenal"
    assert _phrase({"type": "uuid_parsing"}) == "tipe datanya tidak sesuai"
    assert _phrase({"type": "something_new", "msg": "English text"}) == "nilai tidak valid"


def test_unknown_clip_returns_404_not_found_code(client):
    r = client.get("/api/clips/tidak-ada")
    assert r.status_code == 404
    assert r.json()["error"]["code"] == "NOT_FOUND"


def test_moments_flow_export_import_finish(client, engine, settings):
    p = _add(engine, Project(status="awaiting_moments", last_completed_stage="transcribe", whisper_model="small",
                             max_clips=8, min_clip_sec=30, max_clip_sec=90))
    t = make_transcript(20, each=10.0)
    d = settings.data_dir / "projects" / p.id
    (d / "transcripts" / "small").mkdir(parents=True)
    (d / "transcripts" / "small" / "transcript.json").write_text(t.model_dump_json(), encoding="utf-8")
    (d / "meta.json").write_text(VideoMeta(source_type="youtube", project_id=p.id, title="Judul",
                                           duration=t.duration).model_dump_json(), encoding="utf-8")

    parts = client.get(f"/api/projects/{p.id}/moments-export").json()
    assert len(parts) == 1 and parts[0]["part"] == 1 and parts[0]["text"]

    bad = client.post(f"/api/projects/{p.id}/moments-import?part=1", content="maaf, saya tidak bisa",
                      headers={"Content-Type": "text/plain"})
    assert bad.status_code == 400 and bad.json()["error"]["code"] == "INVALID_IMPORT"

    reply = "Berikut:\n```json\n" + json.dumps({"clips": [_clip_body(0, 4)]}) + "\n```"
    r = client.post(f"/api/projects/{p.id}/moments-import", content=reply.encode("utf-8"),
                    headers={"Content-Type": "text/plain; charset=utf-8"})
    assert r.status_code == 200 and r.json() == {"imported": [1], "missing": []}

    job = client.post(f"/api/projects/{p.id}/moments-finish").json()
    assert job["type"] == "process" and job["status"] == "queued"
    assert client.get(f"/api/projects/{p.id}").json()["project"]["status"] == "processing"
    assert client.get(f"/api/projects/{p.id}/transcript").json()["duration"] == t.duration


def test_patch_clip_style_override_and_get_effective(client, engine):
    p = _add(engine, Project(status="ready", style=default_style()))
    c = _add(engine, Clip(project_id=p.id, origin="ai", rank=1, score=70))
    r = client.patch(f"/api/clips/{c.id}", json={"style_override": {"subtitle": {"size": 80}}})
    assert r.status_code == 200, r.text
    assert r.json()["effective_style"]["subtitle"]["size"] == 80
    got = client.get(f"/api/clips/{c.id}").json()
    assert got["style_override"] == {"subtitle": {"size": 80}}
    assert got["effective_style"]["subtitle"]["size"] == 80
    assert got["effective_style"]["hook"]["size"] == default_style()["hook"]["size"]


def test_clip_actions_bulk_and_list(client, engine):
    p = _add(engine, Project(status="ready", style=default_style()))
    a = _add(engine, Clip(project_id=p.id, origin="ai", rank=1, score=70))
    b = _add(engine, Clip(project_id=p.id, origin="ai", rank=2, score=60))
    assert client.post(f"/api/clips/{a.id}/reject").json()["status"] == "rejected"
    assert [c["id"] for c in client.get(f"/api/projects/{p.id}/clips").json()] == [b.id]
    assert len(client.get(f"/api/projects/{p.id}/clips?include_rejected=true").json()) == 2
    assert client.post(f"/api/clips/{a.id}/restore").json()["status"] == "proposed"
    r = client.post("/api/clips/bulk", json={"ids": [a.id, "hilang"], "action": "approve"}).json()
    assert r == {"ok": [a.id], "errors": {"hilang": "NOT_FOUND"}}


def test_proxy_supports_range_requests(client, engine, settings):
    p = _add(engine, Project(status="ready"))
    d = settings.data_dir / "projects" / p.id
    d.mkdir(parents=True)
    (d / "proxy.mp4").write_bytes(bytes(range(256)) * 4)
    r = client.get(f"/api/projects/{p.id}/proxy", headers={"Range": "bytes=0-99"})
    assert r.status_code == 206
    assert len(r.content) == 100 and r.content == bytes(range(100))
    assert r.headers["content-range"] == "bytes 0-99/1024"
    assert client.get(f"/api/projects/{p.id}/proxy").status_code == 200


def test_missing_files_return_404_not_found(client, engine):
    p = _add(engine, Project(status="ready"))
    c = _add(engine, Clip(project_id=p.id, origin="ai", rank=1, score=70))
    for url in (f"/api/projects/{p.id}/proxy", f"/api/projects/{p.id}/transcript", f"/api/clips/{c.id}/thumbnail",
                f"/api/clips/{c.id}/download", f"/api/clips/{c.id}/captions"):
        r = client.get(url)
        assert r.status_code == 404, url
        assert r.json()["error"]["code"] == "NOT_FOUND"


def test_download_and_captions_of_rendered_clip(client, engine, settings):
    p = _add(engine, Project(status="ready"))
    out = settings.data_dir / "projects" / p.id / "clips" / "c1"
    out.mkdir(parents=True)
    (out / "final.mp4").write_bytes(b"mp4")
    c = _add(engine, Clip(project_id=p.id, origin="ai", rank=3, score=70, status="rendered",
                          output_path=str(out / "final.mp4"),
                          captions={"tiktok": {"title": "", "caption": "halo", "hashtags": []}}))
    r = client.get(f"/api/clips/{c.id}/download")
    assert r.status_code == 200 and r.content == b"mp4"
    assert r.headers["content-disposition"].startswith("attachment;")
    assert f"3_{c.id}.mp4" in r.headers["content-disposition"]
    assert client.get(f"/api/clips/{c.id}/captions").text.startswith("=== TIKTOK ===\nJudul: \nhalo\n")


def test_style_templates_crud_and_save_clip_as_template(client, engine):
    templates = client.get("/api/style-templates").json()
    assert [t["name"] for t in templates] == ["Default"] and templates[0]["is_default"]
    r = client.post("/api/style-templates", json={"name": "Tebal", "style": default_style()})
    assert r.status_code == 201
    tid = r.json()["id"]
    assert client.patch(f"/api/style-templates/{tid}", json={"name": "Tebal 2"}).json()["name"] == "Tebal 2"
    assert client.post(f"/api/style-templates/{tid}/default").json()["is_default"] is True
    assert client.delete(f"/api/style-templates/{tid}").json()["error"]["code"] == "INVALID_STATE"
    p = _add(engine, Project(status="ready", style=default_style()))
    c = _add(engine, Clip(project_id=p.id, origin="ai", rank=1, score=70))
    r = client.post(f"/api/clips/{c.id}/save-as-template", json={"name": "Dari klip"})
    assert r.status_code == 201 and r.json()["name"] == "Dari klip"
    default_id = templates[0]["id"]
    assert client.delete(f"/api/style-templates/{default_id}").status_code == 204


def test_style_schema_endpoint_matches_shared_files(client):
    body = client.get("/api/system/style-schema").json()
    shared = REPO_DIR / "shared"
    assert body["schema"] == json.loads((shared / "style_schema.json").read_text(encoding="utf-8"))
    assert body["default"] == json.loads((shared / "style_default.json").read_text(encoding="utf-8"))


def test_system_profiles_settings_and_health(client, monkeypatch):
    from app.api import routes_system

    assert "general" in client.get("/api/system/profiles").json()
    assert client.put("/api/system/settings", json={"max_clips": 5}).json()["max_clips"] == 5
    assert client.get("/api/system/settings").json()["max_clips"] == 5
    bad = client.put("/api/system/settings", json={"max_clips": 0})
    assert bad.status_code == 422 and bad.json()["error"]["code"] == "VALIDATION"

    monkeypatch.setattr(routes_system.check_setup, "_ollama_tags", lambda url: None)
    h = client.get("/api/system/health").json()
    assert set(h) == {"ffmpeg", "ffmpeg_has_libass", "ollama", "ollama_model", "whisper_model", "whisper_model_cached",
                      "disk_free_gb", "ram_free_gb", "ram_required_gb", "ram_warning", "data_dir", "db"}
    assert h["db"] is True and h["ollama"] is False and h["ollama_model"] is False


def test_health_reports_cached_for_app_setting_model(client, monkeypatch):
    from app.api import routes_system

    seen = []
    monkeypatch.setattr(routes_system.check_setup, "_ollama_tags", lambda url: None)
    monkeypatch.setattr(routes_system, "_whisper_model_cached", lambda m: seen.append(m) or (m == "medium"))

    h1 = client.get("/api/system/health").json()
    assert h1["whisper_model"] == "large-v3-turbo"
    assert h1["whisper_model_cached"] is False

    r = client.put("/api/system/settings", json={"whisper_model": "medium"})
    assert r.status_code == 200
    h2 = client.get("/api/system/health").json()
    assert h2["whisper_model"] == "medium"
    assert h2["whisper_model_cached"] is True
    assert seen == ["large-v3-turbo", "medium"]


def test_app_settings_content_type_and_injected_default_apply_to_projects(tmp_path):
    custom = Settings(_env_file=None, data_dir=tmp_path, default_moment_source="ollama")
    with TestClient(create_app(custom)) as c:
        assert c.get("/api/system/settings").json()["moment_source"] == "ollama"
        assert c.put("/api/system/settings", json={"content_type": "podcast"}).json()["content_type"] == "podcast"
        created = c.post("/api/projects", json={"url": VIDEO_URL}).json()["project"]
        assert (created["content_type"], created["min_clip_sec"], created["max_clip_sec"]) == ("podcast", 30, 90)
        uploaded = c.post("/api/projects/upload",
                          files={"file": ("v.mp4", b"\x00" * 16, "video/mp4")}).json()["project"]
        assert (uploaded["content_type"], uploaded["min_clip_sec"], uploaded["max_clip_sec"]) == ("podcast", 30, 90)


def test_cors_allows_only_vite_origin(client):
    ok = client.options("/api/projects", headers={"Origin": "http://localhost:5173",
                                                   "Access-Control-Request-Method": "POST"})
    assert ok.headers.get("access-control-allow-origin") == "http://localhost:5173"
    bad = client.options("/api/projects", headers={"Origin": "http://evil.example",
                                                    "Access-Control-Request-Method": "POST"})
    assert "access-control-allow-origin" not in bad.headers
    plain = client.get("/api/projects", headers={"Origin": "http://evil.example"})
    assert "access-control-allow-origin" not in plain.headers


def test_unexpected_error_returns_500_unknown(settings, monkeypatch):
    from app.api import routes_projects

    def boom(engine):
        raise RuntimeError("rusak")

    monkeypatch.setattr(routes_projects.projects, "list_projects", boom)
    with TestClient(create_app(settings)) as c:  # handled inside the app: nothing reaches the server layer
        r = c.get("/api/projects", headers={"Origin": "http://localhost:5173"})
    assert r.status_code == 500
    assert r.json() == {"error": {"code": "UNKNOWN", "message": "Terjadi kesalahan tak terduga."}}
    assert r.headers.get("access-control-allow-origin") == "http://localhost:5173"


def test_error_envelopes_carry_cors_header(client):
    origin = {"Origin": "http://localhost:5173"}
    for r in (client.get("/api/clips/tidak-ada", headers=origin),
              client.post("/api/projects", json={}, headers=origin)):
        assert r.status_code in (404, 422)
        assert r.headers.get("access-control-allow-origin") == "http://localhost:5173"


def test_proxy_range_param_serves_range_file(client, engine, settings):
    p = _add(engine, Project(status="ready"))
    d = settings.data_dir / "projects" / p.id
    d.mkdir(parents=True)
    ranges_meta = [
        {"index": 0, "start": 0.0, "end": 60.0, "file": "source_r0.mp4"},
        {"index": 1, "start": 1800.0, "end": 1900.0, "file": "source_r1.mp4"},
    ]
    (d / "meta.json").write_text(
        VideoMeta(source_type="youtube", project_id=p.id, title="T", duration=3600.0,
                  ranges=ranges_meta).model_dump_json(),
        encoding="utf-8",
    )
    (d / "proxy_r0.mp4").write_bytes(b"proxy0")
    (d / "proxy_r1.mp4").write_bytes(b"proxy1")

    r0 = client.get(f"/api/projects/{p.id}/proxy")
    assert r0.status_code == 200 and r0.content == b"proxy0"
    r1 = client.get(f"/api/projects/{p.id}/proxy?range=1")
    assert r1.status_code == 200 and r1.content == b"proxy1"
    r_missing = client.get(f"/api/projects/{p.id}/proxy?range=2")
    assert r_missing.status_code == 404

    got = client.get(f"/api/projects/{p.id}").json()
    assert got["ranges"] == [
        {"index": 0, "start": 0.0, "end": 60.0},
        {"index": 1, "start": 1800.0, "end": 1900.0},
    ]


def test_api_probe_endpoint(client, monkeypatch):
    from app.services import projects

    seen = {}

    def fake_probe(url, s, cookies_browser=""):
        seen.update(url=url, cookies_browser=cookies_browser)
        return VideoMeta(
            source_type="youtube", project_id="dQw4w9WgXcQ", title="Video", channel="Ch",
            duration=3600.0, video_id="dQw4w9WgXcQ", subtitles={"manual": ["id"], "auto": []},
            has_live_chat=False,
        )

    monkeypatch.setattr(projects, "probe_youtube", fake_probe)
    assert client.put("/api/system/settings", json={"cookies_browser": "chrome"}).status_code == 200
    r = client.post("/api/projects/probe", json={"url": VIDEO_URL, "ranges": [[0, 1800]]})
    assert r.status_code == 200, r.text
    body = r.json()
    assert seen == {"url": VIDEO_URL, "cookies_browser": "chrome"}
    assert body["transcript_source_auto"] == "youtube_manual"
    assert body["estimate"]["process_minutes"] == 40
    assert body["estimate"]["process_minutes"] == sum(body["estimate"]["breakdown"].values())
    assert isinstance(body["estimate"]["basis"], list)


def test_api_probe_age_restricted_400(client, monkeypatch):
    from app.pipeline.ingest import IngestError
    from app.services import projects

    def boom(url, s, cookies_browser=""):
        raise IngestError("AGE_RESTRICTED", "Video ini dibatasi umur. Isi pengaturan cookies_browser.")

    monkeypatch.setattr(projects, "probe_youtube", boom)
    r = client.post("/api/projects/probe", json={"url": VIDEO_URL})
    assert r.status_code == 400
    assert r.json()["error"]["code"] == "AGE_RESTRICTED"


def test_api_upload_with_ranges_and_metadata_succeeds(client, monkeypatch):
    from app.services import projects

    monkeypatch.setattr(
        projects,
        "probe_media_file",
        lambda path, fallback_title=None: {
            "title": "v",
            "duration": 180.0,
            "width": 1280,
            "height": 720,
            "has_audio": True,
            "chapters": [],
        },
    )
    r = client.post(
        "/api/projects/upload",
        files={"file": ("v.mp4", b"\x00" * 16, "video/mp4")},
        data={"ranges": "[[0, 60]]", "title": "Judul Lokal", "duration_sec": "120"},
    )
    assert r.status_code == 201, r.text
    p = r.json()["project"]
    assert p["ranges"] == [[0.0, 60.0]]
    assert p["title"] == "Judul Lokal"
    assert p["duration_sec"] == 180.0  # Minor: ffprobe's duration wins over the client's number for uploads


def test_api_probe_file_returns_ffprobe_info_and_cleans_incoming(client, settings, monkeypatch):
    from app.services import projects

    monkeypatch.setattr(
        projects,
        "probe_media_file",
        lambda path, fallback_title=None: {
            "title": "Demo Lokal",
            "duration": 185.0,
            "width": 1920,
            "height": 1080,
            "has_audio": True,
            "chapters": [{"start": 0.0, "end": 60.0, "title": "Bagian 1"}],
        },
    )
    r = client.post(
        "/api/projects/probe-file",
        files={"file": ("demo-lokal.mp4", b"\x00" * 32, "video/mp4")},
    )
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["filename"] == "demo-lokal.mp4"
    assert body["title"] == "Demo Lokal"
    assert body["width"] == 1920 and body["height"] == 1080
    assert body["has_audio"] is True
    assert len(body["chapters"]) == 1
    assert body["upload_token"]
    staged_names = sorted(p.name for p in (settings.data_dir / "uploads" / "_incoming").iterdir())
    assert staged_names == [f"{body['upload_token']}.json", f"{body['upload_token']}.mp4"]


def test_create_project_api_accepts_source_language(client, monkeypatch):
    from app.services import projects

    r = client.post("/api/projects", json={"url": VIDEO_URL, "source_language": "KO", "target_language": "en-US"})
    assert r.status_code == 201, r.text
    p = r.json()["project"]
    assert p["source_language"] == "ko" and p["target_language"] == "en"

    auto_r = client.post("/api/projects", json={"url": VIDEO_URL, "source_language": "auto"})
    assert auto_r.status_code == 201
    assert auto_r.json()["project"]["source_language"] is None
    assert auto_r.json()["project"]["target_language"] == "id"

    bad_src = client.post("/api/projects", json={"url": VIDEO_URL, "source_language": "xx"})
    assert bad_src.status_code == 422 and bad_src.json()["error"]["code"] == "VALIDATION"

    bad_tgt = client.post("/api/projects", json={"url": VIDEO_URL, "target_language": "xx"})
    assert bad_tgt.status_code == 422 and bad_tgt.json()["error"]["code"] == "VALIDATION"

    up = client.post(
        "/api/projects/upload",
        files={"file": ("v.mp4", b"\x00" * 16, "video/mp4")},
        data={"source_language": "ja"},
    )
    assert up.status_code == 201, up.text
    assert up.json()["project"]["source_language"] == "ja"

    monkeypatch.setattr(
        projects,
        "probe_youtube",
        lambda url, s, cookies_browser="": VideoMeta(
            source_type="youtube",
            project_id="dQw4w9WgXcQ",
            title="Video",
            duration=1800.0,
            video_id="dQw4w9WgXcQ",
            subtitles={"manual": ["en"], "auto": []},
            language="ko",
        ),
    )
    pr = client.post("/api/projects/probe", json={"url": VIDEO_URL, "source_language": "en", "target_language": "id"})
    assert pr.status_code == 200, pr.text
    body = pr.json()
    assert body["source_language_hint"] == "ko"
    assert body["subtitle_plan"] == {"source": "youtube_manual", "language": "en", "needs_translation": True}


def test_api_languages_endpoint(client):
    r = client.get("/api/system/languages")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["low_confidence_prob"] == 0.6
    by_code = {item["code"]: item for item in body["languages"]}
    assert {"id", "ms", "en", "ko", "ja", "zh", "th"} <= set(by_code)
    assert by_code["ko"] == {"code": "ko", "name_id": "Korea", "name_en": "Korean", "whisper": True}
    for item in body["languages"]:
        assert set(item) == {"code", "name_id", "name_en", "whisper"}


def test_api_translation_export_and_import_flow(client, engine, settings):
    from app.pipeline.subtitle_lines import clip_subtitle_lines

    p = _add(
        engine,
        Project(
            status="ready",
            last_completed_stage="prepare",
            whisper_model="small",
            source_language="en",
            target_language="id",
            transcript_source="whisper",
            moment_source="claude_manual",
        ),
    )
    t = make_transcript(10, each=6.0).model_copy(update={"language": "en"})
    d = settings.data_dir / "projects" / p.id
    (d / "transcripts" / "small").mkdir(parents=True)
    (d / "transcripts" / "small" / "transcript.json").write_text(t.model_dump_json(), encoding="utf-8")
    (d / "meta.json").write_text(
        VideoMeta(source_type="youtube", project_id=p.id, title="Judul", duration=t.duration).model_dump_json(),
        encoding="utf-8",
    )
    orig_subs = clip_subtitle_lines(t, None, 0.0, 12.0, max_words=4, source="whisper")
    c = _add(
        engine,
        Clip(
            project_id=p.id,
            origin="manual",
            rank=1,
            score=80,
            pieces=[{"project_id": p.id, "start": 0.0, "end": 12.0}],
            subtitles=orig_subs,
            status="rendered",
        ),
    )

    bad_scope = client.get(f"/api/projects/{p.id}/translation-export?scope=invalid")
    assert bad_scope.status_code == 422 and bad_scope.json()["error"]["code"] == "VALIDATION"

    exp = client.get(f"/api/projects/{p.id}/translation-export?scope=clips")
    assert exp.status_code == 200, exp.text
    parts = exp.json()
    assert len(parts) == 1
    assert (parts[0]["part"], parts[0]["of"], parts[0]["filename"]) == (1, 1, "terjemahan_claude.md")
    assert "Inggris" in parts[0]["text"] and "[0]" in parts[0]["text"] and "[5]" not in parts[0]["text"]

    bad_imp = client.post(
        f"/api/projects/{p.id}/translation-import?part=1",
        content="maaf, saya tidak bisa",
        headers={"Content-Type": "text/plain"},
    )
    assert bad_imp.status_code == 400 and bad_imp.json()["error"]["code"] == "INVALID_IMPORT"

    reply = "Ini hasilnya:\n```json\n" + json.dumps(
        {
            "lines": [
                {"n": 0, "text": "kalimat nol pertama sekali"},
                {"n": 1, "text": "kalimat satu kedua sekali"},
            ]
        }
    ) + "\n```"
    imp = client.post(
        f"/api/projects/{p.id}/translation-import?part=1",
        content=reply.encode("utf-8"),
        headers={"Content-Type": "text/plain; charset=utf-8"},
    )
    assert imp.status_code == 200, imp.text
    assert imp.json() == {"merged": 2, "refreshed": [c.id], "skipped": []}

    got_clip = client.get(f"/api/clips/{c.id}").json()
    assert got_clip["needs_rerender"] is True
    assert [line["text"] for line in got_clip["subtitles"]] == [
        "kalimat nol pertama sekali",
        "kalimat satu kedua sekali",
    ]
    assert all(line["source"] == "translated" and line["text_original"] for line in got_clip["subtitles"])

    assert client.get("/api/projects/tidak-ada/translation-export").status_code == 404

    p_id = _add(
        engine,
        Project(
            status="ready",
            last_completed_stage="prepare",
            whisper_model="small",
            source_language="id",
            target_language="id",
            transcript_source="whisper",
        ),
    )
    d_id = settings.data_dir / "projects" / p_id.id
    (d_id / "transcripts" / "small").mkdir(parents=True)
    (d_id / "transcripts" / "small" / "transcript.json").write_text(
        make_transcript(4, each=6.0).model_dump_json(), encoding="utf-8"
    )
    same = client.get(f"/api/projects/{p_id.id}/translation-export")
    assert same.status_code == 409 and same.json()["error"]["code"] == "INVALID_STATE"


# ---------- S4 Task 13: assets, fonts, emoji, compilations, materials, facecam, rerender-all ----------

def test_upload_logo_asset_and_serve_file(client):
    png_data = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64
    r = client.post("/api/assets", files={"file": ("logo.png", png_data, "image/png")})
    assert r.status_code == 201, r.text
    body = r.json()
    assert body["id"] and body["type"] == "logo" and body["url"] == f"/api/assets/{body['id']}/file"

    got = client.get(body["url"])
    assert got.status_code == 200
    assert got.content == png_data
    assert got.headers["content-type"].startswith("image/png")


def test_upload_asset_rejects_wrong_type_and_oversize(client):
    bad_type = client.post("/api/assets", files={"file": ("notes.txt", b"hello", "text/plain")})
    assert bad_type.status_code == 422
    assert bad_type.json()["error"]["code"] == "VALIDATION"

    too_big = client.post(
        "/api/assets",
        files={"file": ("big.png", b"\x89PNG" + b"\x00" * (5 * 1024 * 1024 + 1), "image/png")},
    )
    assert too_big.status_code == 422
    assert too_big.json()["error"]["code"] == "VALIDATION"


def test_upload_image_normalizes_exif_and_animation(client, settings):
    import io
    from PIL import Image

    # 1. Portrait photo encoded as landscape 40x20 with EXIF orientation 6 -> 20x40 PNG
    # Left half red (255,0,0), right half blue (0,0,255) -> top red, bottom blue after 90 CW EXIF rotation
    buf_jpg = io.BytesIO()
    img = Image.new("RGB", (40, 20), (255, 0, 0))
    for x in range(20, 40):
        for y in range(20):
            img.putpixel((x, y), (0, 0, 255))
    exif = img.getexif()
    exif[274] = 6
    img.save(buf_jpg, format="JPEG", exif=exif, quality=95)
    r_jpg = client.post(
        "/api/assets",
        data={"type": "image"},
        files={"file": ("subdir/portrait.jpg", buf_jpg.getvalue(), "image/jpeg")},
    )
    assert r_jpg.status_code == 201, r_jpg.text
    b_jpg = r_jpg.json()
    assert b_jpg["type"] == "image"
    assert (b_jpg["width"], b_jpg["height"]) == (20, 40)
    assert b_jpg["name"] == "portrait.jpg"
    got_jpg = client.get(b_jpg["url"])
    assert got_jpg.status_code == 200
    assert got_jpg.headers["content-type"].startswith("image/png")
    with Image.open(io.BytesIO(got_jpg.content)) as out_im:
        assert out_im.size == (20, 40)
        rgba_rot = out_im.convert("RGBA")
        top_px = rgba_rot.getpixel((10, 5))
        bot_px = rgba_rot.getpixel((10, 35))
        assert top_px[0] > 200 and top_px[2] < 50
        assert bot_px[2] > 200 and bot_px[0] < 50

    # 2. Animated 2-frame WEBP -> single-frame PNG preserving first frame (green alpha 128, not blue)
    buf_webp = io.BytesIO()
    f1 = Image.new("RGBA", (30, 50), (0, 255, 0, 128))
    f2 = Image.new("RGBA", (30, 50), (0, 0, 255, 255))
    f1.save(buf_webp, format="WEBP", save_all=True, append_images=[f2], duration=100, loop=0)
    r_webp = client.post(
        "/api/assets",
        data={"type": "image"},
        files={"file": ("anim.webp", buf_webp.getvalue(), "image/webp")},
    )
    assert r_webp.status_code == 201, r_webp.text
    b_webp = r_webp.json()
    assert (b_webp["width"], b_webp["height"]) == (30, 50)
    with Image.open(io.BytesIO(client.get(b_webp["url"]).content)) as out_wp:
        assert getattr(out_wp, "n_frames", 1) == 1
        assert out_wp.size == (30, 50)
        wp_px = out_wp.convert("RGBA").getpixel((15, 25))
        assert wp_px[0] < 30 and wp_px[1] > 200 and wp_px[2] < 30 and abs(wp_px[3] - 128) <= 10

    # 3. Corrupted / fake .png rejected 422
    r_corrupt = client.post(
        "/api/assets",
        data={"type": "image"},
        files={"file": ("fake.png", b"not actually a png", "image/png")},
    )
    assert r_corrupt.status_code == 422
    assert r_corrupt.json()["error"]["code"] == "VALIDATION"

    # 4. Oversized dimension > 4096 px rejected 422
    buf_huge = io.BytesIO()
    Image.new("RGB", (5000, 10), (10, 20, 30)).save(buf_huge, format="PNG")
    r_huge = client.post(
        "/api/assets",
        data={"type": "image"},
        files={"file": ("huge.png", buf_huge.getvalue(), "image/png")},
    )
    assert r_huge.status_code == 422
    assert r_huge.json()["error"]["code"] == "VALIDATION"


def test_upload_image_ffmpeg_timeout_returns_422_without_leftovers(client, settings, monkeypatch):
    import io
    import subprocess
    from pathlib import Path
    from PIL import Image
    from app.api import routes_assets

    buf = io.BytesIO()
    Image.new("RGBA", (32, 32), (255, 0, 0, 255)).save(buf, format="PNG")

    def boom(*args, **kwargs):
        raise subprocess.TimeoutExpired(cmd="ffmpeg", timeout=30)

    monkeypatch.setattr(routes_assets.subprocess, "run", boom)
    res = client.post(
        "/api/assets",
        data={"type": "image"},
        files={"file": ("slow.png", buf.getvalue(), "image/png")},
    )
    assert res.status_code == 422
    assert res.json()["error"]["code"] == "VALIDATION"
    assert res.json()["error"]["message"] == "Berkas gambar tidak dapat dibaca atau rusak."
    assets_dir = Path(settings.data_dir) / "assets"
    assert not any(assets_dir.iterdir()) if assets_dir.exists() else True


def test_list_hides_hidden_assets_newest_first(client, engine):
    import io, time
    from PIL import Image
    from sqlmodel import Session
    from app.db.tables import Asset

    def make_png_bytes():
        b = io.BytesIO()
        Image.new("RGBA", (24, 24), (255, 0, 0, 255)).save(b, format="PNG")
        return b.getvalue()

    # Logo should not show up in type=image list
    client.post("/api/assets", files={"file": ("logo.png", b"\x89PNG\r\n\x1a\n" + b"\x00" * 32, "image/png")})
    r1 = client.post("/api/assets", data={"type": "image"}, files={"file": ("first.png", make_png_bytes(), "image/png")})
    time.sleep(0.02)
    r2 = client.post("/api/assets", data={"type": "image"}, files={"file": ("second.png", make_png_bytes(), "image/png")})
    time.sleep(0.02)
    r3 = client.post("/api/assets", data={"type": "image"}, files={"file": ("third.png", make_png_bytes(), "image/png")})
    assert r1.status_code == 201 and r2.status_code == 201 and r3.status_code == 201

    id1, id2, id3 = r1.json()["id"], r2.json()["id"], r3.json()["id"]
    del_res = client.delete(f"/api/assets/{id2}")
    assert del_res.status_code == 204

    listed = client.get("/api/assets?type=image")
    assert listed.status_code == 200
    assets = listed.json()["assets"]
    assert [a["id"] for a in assets] == [id3, id1]
    assert assets[0]["name"] == "third.png"
    with Session(engine) as s:
        assert s.get(Asset, id2).hidden_at is not None

    with_hidden = client.get("/api/assets?type=image&include_hidden=1")
    assert with_hidden.status_code == 200
    all_assets = with_hidden.json()["assets"]
    assert [a["id"] for a in all_assets] == [id3, id2, id1]
    assert all_assets[1]["name"] == "second.png"


def test_delete_hides_but_file_still_served(client):
    import io
    from PIL import Image

    buf = io.BytesIO()
    Image.new("RGBA", (32, 32), (10, 200, 30, 255)).save(buf, format="PNG")
    up = client.post("/api/assets", data={"type": "image"}, files={"file": ("keep.png", buf.getvalue(), "image/png")})
    assert up.status_code == 201
    aid = up.json()["id"]
    url = up.json()["url"]

    assert client.delete(f"/api/assets/{aid}").status_code == 204
    assert client.delete("/api/assets/nonexistent").status_code == 404
    listed = client.get("/api/assets?type=image").json()["assets"]
    assert all(a["id"] != aid for a in listed)
    got = client.get(url)
    assert got.status_code == 200
    assert got.content.startswith(b"\x89PNG")


def test_upload_logo_unchanged(client, settings):
    png_data = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64
    r = client.post("/api/assets", files={"file": ("brand.png", png_data, "image/png")})
    assert r.status_code == 201
    body = r.json()
    assert body["type"] == "logo"
    assert body["url"] == f"/api/assets/{body['id']}/file"
    assert (settings.data_dir / "assets" / f"{body['id']}.png").read_bytes() == png_data


def test_fonts_endpoint_lists_catalog_and_serves_only_catalog_files(client):
    r = client.get("/api/system/fonts")
    assert r.status_code == 200
    fonts = r.json()["fonts"]
    assert len(fonts) > 0
    first = fonts[0]
    assert first["file_url"] == f"/api/system/fonts/{first['file']}"

    ok = client.get(first["file_url"])
    assert ok.status_code == 200
    assert len(ok.content) > 0

    missing = client.get("/api/system/fonts/nonexistent_font_xyz.ttf")
    assert missing.status_code == 404


LEGACY_64_CODEPOINTS = {
    "1f602", "1f923", "1f62d", "1f631", "1f633", "1f92f", "1f480", "1f525",
    "1f440", "2764-fe0f", "1f44d", "1f44e", "1f44f", "1f64c", "1f64f", "1f4aa",
    "1f4af", "2728", "1f389", "1f973", "1f929", "1f60e", "1f914", "1f928",
    "1f644", "1f62c", "1f976", "1f975", "1f92c", "1f92e", "1f922", "1f648",
    "1f649", "1f64a", "1f608", "1f921", "1f47b", "1f4a9", "1f494", "26a1",
    "1f4a5", "1f4a3", "1f4a2", "1f4a4", "1f4ac", "1f4ad", "1f3b5", "1f3b6",
    "1f3c6", "1f947", "1f3af", "1f3ae", "1f3a7", "1f3a4", "1f3ac", "1f4f8",
    "1f4b0", "1f4b8", "1f6a8", "2753", "2757", "274c", "2705", "1f4a1",
}


def test_emoji_endpoint_lists_set_and_serves_only_catalog_files(client):
    r = client.get("/api/system/emoji")
    assert r.status_code == 200
    items = r.json()["emoji"]
    assert len(items) >= 190
    assert LEGACY_64_CODEPOINTS.issubset({item["codepoints"] for item in items})
    first = items[0]
    assert first["group"] in ("Reaksi", "Tangan", "Simbol", "Benda")
    assert first["file_url"] == f"/api/system/emoji/{first['file']}"

    ok = client.get(first["file_url"])
    assert ok.status_code == 200
    assert len(ok.content) > 0

    missing = client.get("/api/system/emoji/nonexistent_emoji.png")
    assert missing.status_code == 404


def test_api_create_and_list_compilations_and_thumbnail(client, engine, settings):
    p1 = _add(engine, Project(status="ready", last_completed_stage="prepare", duration_sec=30.0))
    p2 = _add(engine, Project(status="ready", last_completed_stage="prepare", duration_sec=30.0))
    for p in (p1, p2):
        d = settings.data_dir / "projects" / p.id
        d.mkdir(parents=True, exist_ok=True)
        (d / "source.mp4").write_bytes(b"v")

    r = client.post(
        "/api/compilations",
        json={
            "pieces": [
                {"project_id": p1.id, "start": 0.0, "end": 5.0},
                {"project_id": p2.id, "start": 2.0, "end": 7.0},
            ]
        },
    )
    assert r.status_code == 201, r.text
    comp = r.json()
    assert comp["kind"] == "compilation" and comp["project_id"] is None

    listed = client.get("/api/compilations")
    assert listed.status_code == 200
    assert any(item["id"] == comp["id"] for item in listed.json())

    thumb_path = settings.data_dir / "compilations" / comp["id"] / "thumb.jpg"
    thumb_path.parent.mkdir(parents=True, exist_ok=True)
    thumb_path.write_bytes(b"\xff\xd8\xff\xe0")
    thumb = client.get(f"/api/clips/{comp['id']}/thumbnail")
    assert thumb.status_code == 200


def test_api_clip_materials_regenerates_hooks(client, engine, monkeypatch):
    from app.core.models import Materials, PlatformCaption
    from app.services import materials as mat_svc

    p = _add(engine, Project(status="ready", style=default_style()))
    c = _add(
        engine,
        Clip(
            project_id=p.id,
            origin="ai",
            rank=1,
            score=80,
            pieces=[{"project_id": p.id, "start": 0.0, "end": 10.0}],
            subtitles=[{"id": 0, "start": 0.0, "end": 2.0, "text": "halo dunia", "words": []}],
            hook_text="Lama",
            hook_options=["Lama", "Dua", "Tiga"],
            status="proposed",
        ),
    )

    cap = PlatformCaption(title="Judul Baru", caption="Isi", hashtags=["#baru"])
    mats = Materials(
        hook="Hook Baru 1",
        hook_options=["Hook Baru 1", "Hook Baru 2", "Hook Baru 3"],
        tiktok=cap,
        reels=cap,
        shorts=cap,
    )
    monkeypatch.setattr(mat_svc, "generate_materials_from_text", lambda text, llm: mats)
    monkeypatch.setattr(mat_svc, "_spawn_thread", lambda job: job())

    r = client.post(f"/api/clips/{c.id}/materials")
    assert r.status_code == 202, r.text
    assert r.json()["materials_status"] == "running"
    got = client.get(f"/api/clips/{c.id}").json()
    assert got["hook_options"] == ["Hook Baru 1", "Hook Baru 2", "Hook Baru 3"]
    assert got["hook_text"] == "Hook Baru 1"
    assert got["materials_status"] == "idle"


def test_api_facecam_detect_saves_box(client, engine, settings, monkeypatch):
    from app.pipeline import facecam as fc_pipeline

    p = _add(engine, Project(status="ready", duration_sec=25.0))
    pdir = settings.data_dir / "projects" / p.id
    pdir.mkdir(parents=True, exist_ok=True)
    (pdir / "source.mp4").write_bytes(b"v")

    expected = {"x": 0.7, "y": 0.65, "w": 0.25, "h": 0.3}
    monkeypatch.setattr(fc_pipeline, "detect_facecam_box", lambda video, start, end: expected)

    r = client.post(f"/api/projects/{p.id}/facecam/detect")
    assert r.status_code == 200, r.text
    assert r.json() == {"facecam_box": expected}

    got = client.get(f"/api/projects/{p.id}").json()
    assert got["project"]["facecam_box"] == expected


def test_api_rerender_all_queues_only_flagged_rendered_clips(client, engine):
    p = _add(engine, Project(status="ready", style=default_style()))
    c_flagged = _add(
        engine,
        Clip(project_id=p.id, origin="ai", rank=1, score=80, status="rendered", needs_rerender=True),
    )
    _add(
        engine,
        Clip(project_id=p.id, origin="ai", rank=2, score=75, status="rendered", needs_rerender=False),
    )
    _add(
        engine,
        Clip(project_id=p.id, origin="ai", rank=3, score=70, status="proposed", needs_rerender=True),
    )

    r = client.post(f"/api/projects/{p.id}/rerender-all")
    assert r.status_code == 200, r.text
    assert r.json() == {"queued": [c_flagged.id]}


def test_create_project_persists_probe_metadata_and_emits_v5_fields(client):
    r = client.post(
        "/api/projects",
        json={"url": VIDEO_URL, "title": "  Judul Probe  ", "channel": "  Ch Utama ", "duration_sec": 1850},
    )
    assert r.status_code == 201, r.text
    body = r.json()
    proj = body["project"]
    assert proj["title"] == "Judul Probe"
    assert proj["channel"] == "Ch Utama"
    assert proj["duration_sec"] == 1850.0
    assert "stage_timings" in proj and proj["stage_timings"] is None

    job = body["job"]
    assert "stage_started_at" in job and job["stage_started_at"] is None
    assert "last_progress_at" in job and job["last_progress_at"] is None
    assert "progress_detail" in job and job["progress_detail"] is None

    blank = client.post("/api/projects", json={"url": VIDEO_URL, "title": "   ", "channel": "", "duration_sec": 0})
    assert blank.status_code == 201, blank.text
    assert blank.json()["project"]["title"] is None
    assert blank.json()["project"]["channel"] is None
    assert blank.json()["project"]["duration_sec"] is None

    neg = client.post("/api/projects", json={"url": VIDEO_URL, "duration_sec": -5})
    assert neg.status_code == 422
    assert neg.json() == {"error": {"code": "VALIDATION", "message": "Durasi video harus berupa angka tidak negatif."}}

    bad_bool = client.post("/api/projects", json={"url": VIDEO_URL, "duration_sec": True})
    assert bad_bool.status_code == 422
    assert bad_bool.json()["error"]["code"] == "VALIDATION"

    bad_title = client.post("/api/projects", json={"url": VIDEO_URL, "title": 123})
    assert bad_title.status_code == 422
    assert bad_title.json()["error"]["code"] == "VALIDATION"


def test_clip_bounds_and_reanalyze_moments_endpoints(client, engine):
    from sqlmodel import Session
    from app.db.tables import Clip, Job, Project

    created = client.post("/api/projects", json={"url": VIDEO_URL}).json()
    project_id = created["project"]["id"]
    first_job_id = created["job"]["id"]
    with Session(engine) as s:
        j = s.get(Job, first_job_id)
        j.status = "succeeded"
        s.add(j)
        p = s.get(Project, project_id)
        p.status = "ready"
        p.last_completed_stage = "prepare"
        s.add(p)
        s.add(Clip(project_id=project_id, origin="ai", rank=1, score=80, status="proposed",
                   hook_text="h1", hook_options=["h1"], pieces=[{"start_sec": 0.0, "end_sec": 20.0}]))
        s.add(Clip(project_id=project_id, origin="ai", rank=2, score=75, status="ready",
                   hook_text="h2", hook_options=["h2"], pieces=[{"start_sec": 25.0, "end_sec": 45.0}]))
        s.add(Clip(project_id=project_id, origin="ai", rank=3, score=90, status="approved",
                   hook_text="h3", hook_options=["h3"], pieces=[{"start_sec": 50.0, "end_sec": 70.0}]))
        s.commit()

    # Extra unknown field forbidden by PATCH /clip-bounds
    extra_r = client.patch(
        f"/api/projects/{project_id}/clip-bounds",
        json={"min_clip_sec": 12, "max_clip_sec": 45, "content_type": "podcast"},
    )
    assert extra_r.status_code == 422

    # Valid update
    ok_r = client.patch(
        f"/api/projects/{project_id}/clip-bounds",
        json={"min_clip_sec": 12, "max_clip_sec": 45},
    )
    assert ok_r.status_code == 200, ok_r.text
    assert ok_r.json()["min_clip_sec"] == 12
    assert ok_r.json()["max_clip_sec"] == 45

    # Invalid bounds (max < min) and StrictInt / non-positive HTTP 422 cases
    for invalid_payload in (
        {"min_clip_sec": 50, "max_clip_sec": 20},
        {"min_clip_sec": "15", "max_clip_sec": 40},
        {"min_clip_sec": 15.5, "max_clip_sec": 40},
        {"min_clip_sec": True, "max_clip_sec": 40},
        {"min_clip_sec": 0, "max_clip_sec": 40},
    ):
        bad_r = client.patch(
            f"/api/projects/{project_id}/clip-bounds",
            json=invalid_payload,
        )
        assert bad_r.status_code == 422

    # Pre-moments reanalyze returns 409
    pre_created = client.post("/api/projects", json={"url": VIDEO_URL}).json()
    pre_id = pre_created["project"]["id"]
    with Session(engine) as s:
        j = s.get(Job, pre_created["job"]["id"])
        j.status = "succeeded"
        s.add(j)
        s.commit()
    assert client.post(f"/api/projects/{pre_id}/reanalyze-moments").status_code == 409

    re_r = client.post(f"/api/projects/{project_id}/reanalyze-moments")
    assert re_r.status_code == 200, re_r.text
    body = re_r.json()
    assert body["replaceable_clip_count"] == 2
    assert body["project"]["status"] == "queued"
    assert body["project"]["last_completed_stage"] == "signals"
    assert body["job"]["type"] == "process" and body["job"]["status"] == "queued"

    # Active process job blocks reanalyze (409)
    blocked = client.post(f"/api/projects/{project_id}/reanalyze-moments")
    assert blocked.status_code == 409

    # Running moments stage blocks PATCH /clip-bounds (409)
    with Session(engine) as s:
        job = s.get(Job, body["job"]["id"])
        job.status = "running"
        job.stage = "moments"
        s.add(job)
        s.commit()

    locked = client.patch(
        f"/api/projects/{project_id}/clip-bounds",
        json={"min_clip_sec": 15, "max_clip_sec": 50},
    )
    assert locked.status_code == 409


def test_upload_ranges_validation_probe_file_checks_and_safe_suffix(client, engine, settings, monkeypatch):
    """C-01, C-03, C-04: validate upload ranges against duration, reject non-video/zero-dur, sanitize temp suffix."""

    # C-04: unsafe suffixes must be stripped before creating temp file
    seen_paths: list[str] = []

    def fake_probe_capture(path, *, original_filename=None):
        from pathlib import Path
        seen_paths.append(Path(path).name)
        return {
            "filename": original_filename or "ok.mp4",
            "title": "ok",
            "duration": 60.0,
            "width": 1920,
            "height": 1080,
            "has_audio": True,
            "chapters": [],
        }

    from pathlib import Path
    from app.services import projects as project_service

    monkeypatch.setattr(project_service, "probe_local_file", fake_probe_capture)
    for bad_name in ("a.mp4:evil", "bad.mp<4", f"long.{'x' * 300}", "good.mp4", "UPPER.MP4", "dua.titik.mp4", "tanpa_ekstensi"):
        r = client.post("/api/projects/probe-file", files={"file": (bad_name, b"bytes", "video/mp4")})
        assert r.status_code == 200
    assert "." not in seen_paths[0]
    assert "." not in seen_paths[1]
    assert "." not in seen_paths[2]
    assert seen_paths[3].endswith(".mp4")
    assert seen_paths[4].endswith(".MP4")
    assert seen_paths[5].endswith(".mp4")
    assert "." not in seen_paths[6]

    # C-01: /upload with ranges out of file duration or <10s returns 422 and leaves no project/file
    monkeypatch.setattr(
        project_service,
        "probe_media_file",
        lambda path, fallback_title=None: {
            "title": "short",
            "duration": 30.0,
            "width": 1280,
            "height": 720,
            "has_audio": True,
            "chapters": [],
        },
    )
    incoming_dir = Path(settings.data_dir) / "uploads" / "_incoming"
    before_upload = set(incoming_dir.iterdir()) if incoming_dir.exists() else set()
    bad_upload = client.post(
        "/api/projects/upload",
        files={"file": ("clip.mp4", b"fakevideo", "video/mp4")},
        data={"ranges": json.dumps([[50, 80]])},
    )
    assert bad_upload.status_code == 422
    assert bad_upload.json()["error"]["code"] == "VALIDATION"
    assert client.get("/api/projects").json() == []
    after_upload = set(incoming_dir.iterdir()) if incoming_dir.exists() else set()
    assert after_upload == before_upload

    too_short_upload = client.post(
        "/api/projects/upload",
        files={"file": ("clip.mp4", b"fakevideo", "video/mp4")},
        data={"ranges": json.dumps([[5, 10]])},
    )
    assert too_short_upload.status_code == 422


def test_probe_endpoint_returns_estimated_download_bytes(client, monkeypatch):
    from app.core.models import VideoMeta
    from app.services import projects as project_service

    monkeypatch.setattr(
        project_service,
        "probe_youtube",
        lambda url, settings, cookies_browser="": VideoMeta(
            source_type="youtube",
            project_id="dQw4w9WgXcQ",
            title="Video Probe",
            duration=20.0,
            video_id="dQw4w9WgXcQ",
            estimated_bytes=2_000_100,
        ),
    )
    r = client.post("/api/projects/probe", json={"url": VIDEO_URL})
    assert r.status_code == 200
    assert r.json()["estimated_download_bytes"] == 2_000_100

    r_range = client.post("/api/projects/probe", json={"url": VIDEO_URL, "ranges": [[0, 10]]})
    assert r_range.status_code == 200
    assert r_range.json()["estimated_download_bytes"] == 1_000_050


def test_cancel_and_resume_project_endpoints(client, engine):
    from sqlmodel import select
    from app.db.tables import Job, Project
    from app.worker import queue

    # 1. Queued project -> immediate cancel
    r_q = client.post("/api/projects", json={"url": VIDEO_URL})
    qid = r_q.json()["project"]["id"]
    r_cancel_q = client.post(f"/api/projects/{qid}/cancel")
    assert r_cancel_q.status_code == 200
    assert r_cancel_q.json()["state"] == "cancelled"
    assert r_cancel_q.json()["project"]["status"] == "cancelled"

    # 2. Retry cancelled project -> queued, then delete cancelled project -> 204
    r_retry = client.post(f"/api/projects/{qid}/retry")
    assert r_retry.status_code == 200
    assert r_retry.json()["project"]["status"] == "queued"
    assert client.post(f"/api/projects/{qid}/cancel").status_code == 200
    assert client.delete(f"/api/projects/{qid}").status_code == 204

    # 3. Running project -> cancelling, idempotent second cancel, active_job.cancel_requested_at exposed
    r_run = client.post("/api/projects", json={"url": VIDEO_URL})
    rid = r_run.json()["project"]["id"]
    with Session(engine) as s:
        queue.claim_next(s)
        p = s.get(Project, rid)
        p.status = "processing"
        s.add(p)
        s.commit()

    r_c1 = client.post(f"/api/projects/{rid}/cancel")
    assert r_c1.status_code == 200
    assert r_c1.json()["state"] == "cancelling"
    r_c2 = client.post(f"/api/projects/{rid}/cancel")
    assert r_c2.status_code == 200
    assert r_c2.json()["state"] == "cancelling"

    detail = client.get(f"/api/projects/{rid}").json()
    assert detail["active_job"]["cancel_requested_at"] is not None
    listed = next(item for item in client.get("/api/projects").json() if item["id"] == rid)
    assert listed["active_job"]["cancel_requested_at"] is not None

    # 4. Ready project -> 409 INVALID_STATE, stays ready
    with Session(engine) as s:
        p = s.get(Project, rid)
        p.status = "ready"
        j = s.exec(select(Job).where(Job.project_id == rid)).one()
        j.status = "succeeded"
        s.add_all([p, j])
        s.commit()
    r_409 = client.post(f"/api/projects/{rid}/cancel")
    assert r_409.status_code == 409
    assert r_409.json()["error"]["code"] == "INVALID_STATE"
    assert client.get(f"/api/projects/{rid}").json()["project"]["status"] == "ready"



def test_burned_subtitles_endpoint_detects_caches_and_suggests_offset(client, engine, settings, monkeypatch):
    """V2 P-17: the review screen asks whether the source already has subtitles in its lower part."""
    import app.services.projects as project_service

    calls: list[str] = []

    def fake_sample(video, n=16):
        calls.append(video.name)
        return ["frame"] * 4

    monkeypatch.setattr(project_service, "sample_frames", fake_sample)
    monkeypatch.setattr(project_service, "detect_burned_subtitles", lambda frames: {
        "detected": True, "band_top": 0.82, "band_bottom": 0.92, "frames_checked": 4, "frames_with_text": 3})
    p = Project(status="ready", style=default_style())
    _add(engine, p)
    pdir = settings.data_dir / "projects" / p.id
    pdir.mkdir(parents=True)
    (pdir / "proxy.mp4").write_bytes(b"x")

    r = client.get(f"/api/projects/{p.id}/burned-subtitles")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["detected"] is True and body["band_top"] == 0.82
    # band top 0.82 -> 346 px from the bottom in a face crop; Kliplah's default 420 already sits above it
    assert body["subtitle_offset_y"] == 420 and body["suggested_offset_y"] == 420
    assert body["overlaps_current"] is False
    again = client.get(f"/api/projects/{p.id}/burned-subtitles").json()
    assert again == body and calls == ["proxy.mp4"]  # cached in the project folder


def test_burned_subtitles_endpoint_without_video_is_404(client, engine):
    p = Project(status="ready")
    _add(engine, p)
    assert client.get(f"/api/projects/{p.id}/burned-subtitles").status_code == 404


def test_burned_subtitles_endpoint_flags_overlap_with_a_low_subtitle(client, engine, settings, monkeypatch):
    import app.services.projects as project_service

    monkeypatch.setattr(project_service, "sample_frames", lambda video, n=16: ["f"])
    monkeypatch.setattr(project_service, "detect_burned_subtitles", lambda frames: {
        "detected": True, "band_top": 0.75, "band_bottom": 0.9, "frames_checked": 1, "frames_with_text": 1})
    style = default_style()
    style["subtitle"]["position"]["offset_y"] = 200
    p = Project(status="ready", style=style)
    _add(engine, p)
    pdir = settings.data_dir / "projects" / p.id
    pdir.mkdir(parents=True)
    (pdir / "source.mp4").write_bytes(b"x")
    body = client.get(f"/api/projects/{p.id}/burned-subtitles").json()
    assert body["overlaps_current"] is True and body["suggested_offset_y"] == 520


def test_upload_without_ranges_prefers_probed_duration_and_survives_probe_failure(client, monkeypatch):
    from app.services import projects
    from app.pipeline.ingest import IngestError

    monkeypatch.setattr(projects, "probe_media_file", lambda path, fallback_title=None: {
        "title": "v", "duration": 95.5, "width": 1280, "height": 720, "has_audio": True, "chapters": []})
    r = client.post("/api/projects/upload", files={"file": ("v.mp4", b"\x00" * 16, "video/mp4")},
                    data={"duration_sec": "0"})
    assert r.status_code == 201, r.text
    assert r.json()["project"]["duration_sec"] == 95.5

    def broken(path, fallback_title=None):
        raise IngestError("VALIDATION", "Gagal membaca metadata file video dengan ffprobe.")

    monkeypatch.setattr(projects, "probe_media_file", broken)
    r2 = client.post("/api/projects/upload", files={"file": ("w.mp4", b"\x00" * 16, "video/mp4")},
                     data={"duration_sec": "42"})
    assert r2.status_code == 201, r2.text  # the worker validates the file again; creation is not blocked
    assert r2.json()["project"]["duration_sec"] == 42.0


def test_clip_bounds_patch_has_an_upper_limit(client):
    created = client.post("/api/projects", json={"url": VIDEO_URL}).json()
    pid = created["project"]["id"]
    r = client.patch(f"/api/projects/{pid}/clip-bounds", json={"min_clip_sec": 10, "max_clip_sec": 10**9})
    assert r.status_code == 422
    assert r.json()["error"]["code"] == "VALIDATION"


def test_probe_file_reports_missing_ffprobe_as_server_error(client, monkeypatch):
    from app.services import projects
    from app.pipeline.ingest import IngestError

    def missing(path, fallback_title=None):
        raise IngestError("FFMPEG_MISSING", "ffprobe tidak ditemukan.")

    monkeypatch.setattr(projects, "probe_media_file", missing)
    r = client.post("/api/projects/probe-file", files={"file": ("v.mp4", b"\x00" * 16, "video/mp4")})
    assert r.status_code == 503
    assert r.json()["error"]["code"] == "FFMPEG_MISSING"


def test_health_is_cached_briefly_so_a_busy_machine_does_not_stall_it(client, monkeypatch):
    from app.api import routes_system

    calls = []

    def collect(settings=None):
        calls.append(1)
        return {"ffmpeg": True, "ollama": True, "ollama_model": True, "disk_free_gb": 10.0}

    monkeypatch.setattr(routes_system.check_setup, "collect", collect)
    first = client.get("/api/system/health").json()
    second = client.get("/api/system/health").json()
    assert first == second and first["ollama"] is True
    assert len(calls) == 1


def test_clip_patch_rejects_non_string_hook_and_upload_ranges_past_the_video(client, engine, monkeypatch):
    # Minor (test gaps): a non-string hook_text and a range past the end of an uploaded file are refused cleanly.
    from app.db.tables import Clip, Project
    from app.services import projects

    p = _add(engine, Project(status="ready", last_completed_stage="prepare", duration_sec=60.0))
    c = _add(engine, Clip(project_id=p.id, origin="ai", rank=1, score=50, status="proposed", hook_text="h",
                          hook_options=["h"], pieces=[{"start_sec": 0.0, "end_sec": 20.0}]))
    r = client.patch(f"/api/clips/{c.id}", json={"hook_text": 123})
    assert r.status_code == 422
    assert r.json()["error"]["code"] == "VALIDATION"

    monkeypatch.setattr(projects, "probe_media_file", lambda path, fallback_title=None: {
        "title": "v", "duration": 100.0, "width": 1280, "height": 720, "has_audio": True, "chapters": []})
    r2 = client.post("/api/projects/upload", files={"file": ("v.mp4", b"\x00" * 16, "video/mp4")},
                     data={"ranges": "[[50, 400]]"})
    assert r2.status_code == 201, r2.text
    assert r2.json()["project"]["ranges"] == [[50.0, 100.0]]  # clamped to the probed length
    r3 = client.post("/api/projects/upload", files={"file": ("w.mp4", b"\x00" * 16, "video/mp4")},
                     data={"ranges": "[[400, 500]]"})
    assert r3.status_code == 422, r3.text
    assert r3.json()["error"]["code"] == "VALIDATION"


def test_health_warns_when_free_ram_below_ollama_plus_whisper_and_cache_clears_on_settings_change(client, monkeypatch):
    from app.api import routes_system
    from app.services import memory

    calls = []

    def collect(settings=None):
        calls.append(1)
        return {"ffmpeg": True, "ollama": True, "ollama_model": True, "disk_free_gb": 20.0, "ram_free_gb": 2.1}

    monkeypatch.setattr(routes_system.check_setup, "collect", collect)
    monkeypatch.setattr(memory, "free_ram_gb", lambda: 2.1)

    h = client.get("/api/system/health").json()
    assert h["ram_free_gb"] == 2.1
    assert h["ram_required_gb"] >= 4.0  # qwen3:4b (4 GB); Whisper is released before Momen
    assert h["ram_warning"] is None  # moments do not run on Ollama by default
    assert len(calls) == 1

    # Updating settings invalidates health cache so next /health re-probes
    r = client.put("/api/system/settings", json={"moment_source": "ollama"})
    assert r.status_code == 200
    client.get("/api/system/health")
    assert len(calls) == 2

    # Updating AI providers also invalidates health cache
    r_ai = client.put("/api/system/ai-providers", json={"moments": ["ollama"]})
    assert r_ai.status_code == 200
    client.get("/api/system/health")
    assert len(calls) == 3


def test_probe_warns_when_free_ram_is_insufficient_for_ollama(client, monkeypatch):
    from app.core.models import VideoMeta
    from app.services import memory, projects

    monkeypatch.setattr(
        projects,
        "probe_youtube",
        lambda url, settings=None, cookies_browser=None: VideoMeta(
            project_id="probe", source_type="youtube", video_id="vid1", title="Test", channel="Ch", duration=120.0,
            subtitles={"manual": [], "auto": []}, heatmap=[], has_live_chat=False,
        ),
    )
    monkeypatch.setattr(memory, "free_ram_gb", lambda: 1.8)
    r = client.post("/api/projects/probe", json={"url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ", "moment_source": "ollama"})
    assert r.status_code == 200
    warnings = r.json()["warnings"]
    assert any("RAM bebas (1.8 GB)" in w for w in warnings)


def test_probe_file_returns_upload_token_and_upload_accepts_token_and_rejects_expired(client, settings, monkeypatch):
    import json
    from pathlib import Path
    from app.services import projects

    monkeypatch.setattr(projects, "probe_media_file", lambda path, fallback_title=None: {
        "title": "Lokal Token", "duration": 60.0, "width": 1280, "height": 720, "has_audio": True, "chapters": []})

    pr = client.post("/api/projects/probe-file", files={"file": ("lokal.mp4", b"video-bytes-123", "video/mp4")})
    assert pr.status_code == 200, pr.text
    token = pr.json()["upload_token"]
    assert token

    # Create project using upload_token (no second file upload)
    up = client.post("/api/projects/upload", data={"upload_token": token, "title": "Pakai Token"})
    assert up.status_code == 201, up.text
    pid = up.json()["project"]["id"]
    assert (Path(settings.data_dir) / "uploads" / pid / "lokal.mp4").read_bytes() == b"video-bytes-123"

    # Reusing consumed token fails cleanly
    reuse = client.post("/api/projects/upload", data={"upload_token": token})
    assert reuse.status_code == 422

    # Expired token (> 1 hour) is rejected and cleaned up
    pr2 = client.post("/api/projects/probe-file", files={"file": ("lama.mp4", b"old-bytes", "video/mp4")})
    assert pr2.status_code == 200
    tok2 = pr2.json()["upload_token"]
    incoming = Path(settings.data_dir) / "uploads" / "_incoming"
    meta_file = incoming / f"{tok2}.json"
    meta = json.loads(meta_file.read_text(encoding="utf-8"))
    meta["created_at"] = 1.0  # epoch -> expired
    meta_file.write_text(json.dumps(meta), encoding="utf-8")

    exp = client.post("/api/projects/upload", data={"upload_token": tok2})
    assert exp.status_code == 422
    assert "kedaluwarsa" in exp.json()["error"]["message"].lower()
    assert not meta_file.exists()


def test_upload_respects_max_upload_gb_setting(client, settings, monkeypatch):
    from pathlib import Path
    from app.api import routes_projects

    assert client.get("/api/system/settings").json()["max_upload_gb"] == 8
    bad = client.put("/api/system/settings", json={"max_upload_gb": 0})
    assert bad.status_code == 422

    monkeypatch.setattr(routes_projects, "_MAX_UPLOAD_BYTES_PER_GB", 10)  # 1 GB -> 10 bytes for test
    assert client.put("/api/system/settings", json={"max_upload_gb": 1}).status_code == 200

    r = client.post("/api/projects/probe-file", files={"file": ("big.mp4", b"0" * 25, "video/mp4")})
    assert r.status_code in (413, 422)
    assert "melebihi batas unggahan" in r.json()["error"]["message"].lower()
    incoming = Path(settings.data_dir) / "uploads" / "_incoming"
    assert not any(incoming.iterdir())


def test_frame_mode_setting_and_project_creation(client, monkeypatch):
    from app.services import projects

    assert client.get("/api/system/settings").json()["frame_mode"] == "auto"
    assert client.put("/api/system/settings", json={"frame_mode": "invalid"}).status_code == 422
    assert client.put("/api/system/settings", json={"frame_mode": "face"}).json()["frame_mode"] == "face"

    # Default from settings when omitted
    r1 = client.post("/api/projects", json={"url": VIDEO_URL})
    assert r1.status_code == 201, r1.text
    assert r1.json()["project"]["frame_mode"] == "face"

    # Explicit override on YouTube project
    r2 = client.post("/api/projects", json={"url": VIDEO_URL, "frame_mode": "full"})
    assert r2.status_code == 201, r2.text
    assert r2.json()["project"]["frame_mode"] == "full"

    # Explicit override on local upload
    monkeypatch.setattr(projects, "probe_media_file", lambda path, fallback_title=None: {
        "title": "v", "duration": 60.0, "width": 1280, "height": 720, "has_audio": True, "chapters": []})
    r3 = client.post(
        "/api/projects/upload",
        files={"file": ("v.mp4", b"\x00" * 16, "video/mp4")},
        data={"frame_mode": "auto"},
    )
    assert r3.status_code == 201, r3.text
    assert r3.json()["project"]["frame_mode"] == "auto"


def test_probe_returns_resolution_options_and_project_stores_download_max_height(client, monkeypatch):
    from app.core.models import VideoMeta
    from app.services import projects

    monkeypatch.setattr(
        projects,
        "probe_youtube",
        lambda url, settings=None, cookies_browser=None: VideoMeta(
            project_id="probe", source_type="youtube", video_id="vid1", title="Test", channel="Ch", duration=100.0,
            subtitles={"manual": [], "auto": []}, heatmap=[], has_live_chat=False,
            estimated_bytes=45_000_000,
            resolution_options=[
                {"height": 720, "label": "720p", "estimated_bytes": 25_000_000},
                {"height": 1080, "label": "1080p", "estimated_bytes": 45_000_000},
                {"height": 1440, "label": "1440p", "estimated_bytes": 85_000_000},
            ],
        ),
    )

    pr = client.post("/api/projects/probe", json={"url": VIDEO_URL})
    assert pr.status_code == 200
    body = pr.json()
    assert body["default_download_height"] == 1080
    assert [o["height"] for o in body["resolution_options"]] == [720, 1080, 1440]

    # With ranges, default follows default_download_height (1080) and scales sizes proportionally
    pr_r = client.post("/api/projects/probe", json={"url": VIDEO_URL, "ranges": [[0, 50]]})
    assert pr_r.status_code == 200
    body_r = pr_r.json()
    assert body_r["default_download_height"] == 1080
    assert body_r["resolution_options"][0]["estimated_bytes"] == 12_500_000

    # Invalid height rejected; valid height saved on project
    bad = client.post("/api/projects", json={"url": VIDEO_URL, "download_max_height": 4320})
    assert bad.status_code == 422

    ok = client.post("/api/projects", json={"url": VIDEO_URL, "download_max_height": 1440})
    assert ok.status_code == 201
    assert ok.json()["project"]["download_max_height"] == 1440


def test_reanalyze_moments_accepts_optional_frame_mode(client, engine):
    from app.db.tables import Project

    p = _add(engine, Project(status="ready", last_completed_stage="prepare", duration_sec=120.0, frame_mode="auto"))

    bad = client.post(f"/api/projects/{p.id}/reanalyze-moments", json={"frame_mode": "invalid"})
    assert bad.status_code == 422

    ok = client.post(f"/api/projects/{p.id}/reanalyze-moments", json={"frame_mode": "full"})
    assert ok.status_code == 200, ok.text
    assert ok.json()["project"]["frame_mode"] == "full"


def _real_ollama_with(monkeypatch, handler):
    import httpx
    from app.providers import llm
    from app.services import projects

    real = llm.OllamaClient
    monkeypatch.setattr(projects, "OllamaClient",
                        lambda *a, **kw: real(*a, transport=httpx.MockTransport(handler), **kw))


def test_suggest_focus_heuristic_uses_description_lines_without_chapters(client):
    r = client.post("/api/projects/suggest-focus", json={
        "title": "Wawancara Lengkap",
        "description": "Cara memulai bisnis kopi\nhttps://contoh.id/link\n#kopi #bisnis\n\nKesalahan umum pemula\n"
                       "Strategi harga yang tepat\n00:00 Pembuka",
    })
    body = r.json()
    assert body["source"] == "deskripsi"
    assert body["suggestions"][:3] == ["Cara memulai bisnis kopi", "Kesalahan umum pemula", "Strategi harga yang tepat"]
    assert not any("http" in s or s.startswith("#") for s in body["suggestions"])


def test_upload_token_survives_a_validation_error_and_can_be_retried(client, settings, monkeypatch):
    from pathlib import Path

    from app.services import projects

    monkeypatch.setattr(projects, "probe_media_file", lambda path, fallback_title=None: {
        "title": "Lokal", "duration": 60.0, "width": 1280, "height": 720, "has_audio": True, "chapters": []})
    token = client.post("/api/projects/probe-file",
                        files={"file": ("lokal.mp4", b"video-bytes", "video/mp4")}).json()["upload_token"]

    bad = client.post("/api/projects/upload", data={"upload_token": token, "frame_mode": "bogus"})
    assert bad.status_code == 422
    assert bad.json()["error"]["code"] == "VALIDATION"

    ok = client.post("/api/projects/upload", data={"upload_token": token})
    assert ok.status_code == 201, ok.text
    pid = ok.json()["project"]["id"]
    assert (Path(settings.data_dir) / "uploads" / pid / "lokal.mp4").read_bytes() == b"video-bytes"


def test_unknown_upload_token_has_its_own_error_code(client):
    r = client.post("/api/projects/upload", data={"upload_token": "b" * 32})
    assert r.status_code == 422
    assert r.json()["error"]["code"] == "UPLOAD_TOKEN_INVALID"


def test_health_ram_warning_only_when_moments_use_ollama(client, settings, monkeypatch):
    from app.api import routes_system
    from app.services import memory

    monkeypatch.setattr(routes_system.check_setup, "collect", lambda settings=None: {
        "ffmpeg": True, "ollama": True, "ollama_model": True, "disk_free_gb": 20.0, "ram_free_gb": 2.1})

    h = client.get("/api/system/health").json()
    assert h["ram_warning"] is None  # default moment source is not Ollama
    # Whisper is released before Momen (V2), so the peak is the larger model, not the sum.
    assert h["ram_required_gb"] == max(memory.estimate_ollama_ram_gb(settings.ollama_model),
                                       memory.estimate_whisper_ram_gb(settings.whisper_model))

    assert client.put("/api/system/settings", json={"moment_source": "ollama"}).status_code == 200
    h2 = client.get("/api/system/health").json()
    assert h2["ram_warning"] is not None and "2.1 GB" in h2["ram_warning"]


def test_probe_file_reports_ram_warning(client, monkeypatch):
    from app.services import memory, projects

    monkeypatch.setattr(projects, "probe_media_file", lambda path, fallback_title=None: {
        "title": "Lokal", "duration": 60.0, "width": 1280, "height": 720, "has_audio": True, "chapters": []})
    monkeypatch.setattr(memory, "free_ram_gb", lambda: 1.5)
    r = client.post("/api/projects/probe-file", files={"file": ("lokal.mp4", b"v", "video/mp4")})
    assert r.status_code == 200, r.text
    assert "1.5 GB" in r.json()["ram_warning"]


def test_apply_frame_mode_endpoint(client, engine):
    from sqlmodel import Session

    from app.db.tables import Clip, Project

    with Session(engine, expire_on_commit=False) as s:
        p = Project(status="ready", whisper_model="small", duration_sec=60.0, last_completed_stage="prepare")
        s.add(p)
        s.commit()
        c = Clip(project_id=p.id, origin="ai", rank=1, score=70, status="proposed",
                 pieces=[{"project_id": p.id, "start": 0.0, "end": 10.0}],
                 layout_segments=[{"start": 0.0, "end": 10.0, "layout": "face_crop", "params": {"x": 0.4, "zoom": 1.0},
                                   "piece_index": 0, "user_override": False}])
        s.add(c)
        s.commit()

    r = client.post(f"/api/projects/{p.id}/apply-frame-mode", json={"frame_mode": "full"})
    assert r.status_code == 200, r.text
    body = r.json()
    assert (body["updated"], body["skipped"]) == (1, 0)
    assert body["project"]["frame_mode"] == "full"
    assert client.get(f"/api/clips/{c.id}").json()["layout_segments"][0]["layout"] == "fit_blur"

    bad = client.post(f"/api/projects/{p.id}/apply-frame-mode", json={"frame_mode": "bogus"})
    assert bad.status_code == 422


def test_suggest_focus_heuristic_skips_promotional_description_lines(client):
    """Real description (GTA video): only promo lines were short enough, so the topic line is used."""
    r = client.post("/api/projects/suggest-focus", json={
        "title": "Kenapa Game Mirip GTA Gagal Semua??",
        "description": "GTA salah satu game minat paling tinggi dari sekian game terkenal yang pasti kamu mainin gak "
                       "sih? penasaran sama cheat GTA VI ada apa aja ya\n\nRekomendasi Barang mas Junta :\n"
                       "https://collshp.com/mainspace\n\nlink Saweran : https://saweria.co/mainspace\n\n"
                       "Endorse dan Kerjasama : business@mindplace.id\nFollow instagram kami\nCara menang lawan bos",
    })
    body = r.json()
    assert body["source"] == "deskripsi"
    assert body["suggestions"] == ["Cara menang lawan bos"]


def test_ram_warning_counts_model_already_loaded_in_ollama(settings, monkeypatch):
    from app.services import memory

    monkeypatch.setattr(memory, "free_ram_gb", lambda: 1.6)
    # qwen3:4b already resident (3.0 GB): 1.6 + 3.0 >= 4.0, so no warning.
    monkeypatch.setattr(memory, "ollama_resident_gb", lambda s: 3.0)
    assert memory.ram_warning(settings) is None
    # Not loaded: the warning stays.
    monkeypatch.setattr(memory, "ollama_resident_gb", lambda s: 0.0)
    assert "1.6 GB" in memory.ram_warning(settings)


def test_ollama_resident_gb_reads_api_ps(settings, monkeypatch):
    import httpx

    from app.services import memory

    def handler(req):
        assert req.url.path == "/api/ps"
        return httpx.Response(200, json={"models": [
            {"name": settings.ollama_model, "size": 3 * 1024 ** 3},
            {"name": "other:1b", "size": 1024 ** 3},
        ]})

    monkeypatch.setattr(memory, "_PS_TRANSPORT", httpx.MockTransport(handler))
    assert memory.ollama_resident_gb(settings) == 3.0

    def down(req):
        raise httpx.ConnectError("down")

    monkeypatch.setattr(memory, "_PS_TRANSPORT", httpx.MockTransport(down))
    assert memory.ollama_resident_gb(settings) == 0.0


def test_get_steps_endpoint_and_current_step_in_project_list(client, engine):
    from datetime import datetime, timedelta, timezone

    from app.db.tables import Job, JobStep

    now = datetime.now(timezone.utc)
    p_run = _add(
        engine,
        Project(status="processing", title="Sedang jalan", max_clips=3, style=default_style()),
    )
    p_idle = _add(
        engine,
        Project(status="ready", title="Sudah selesai", style=default_style()),
    )

    old_job = _add(
        engine,
        Job(
            type="process",
            project_id=p_run.id,
            status="succeeded",
            created_at=now - timedelta(hours=1),
            started_at=now - timedelta(hours=1),
            finished_at=now - timedelta(minutes=45),
        ),
    )
    cur_job = _add(
        engine,
        Job(
            type="process",
            project_id=p_run.id,
            status="running",
            stage="moments",
            progress=0.35,
            created_at=now - timedelta(minutes=10),
            started_at=now - timedelta(minutes=10),
            stage_started_at=now - timedelta(minutes=9),
            last_progress_at=now - timedelta(seconds=3),
        ),
    )

    with Session(engine) as s:
        s.add_all([
            # Job lama: ingest + moments (moments must be superseded by cur_job)
            JobStep(
                job_id=old_job.id, project_id=p_run.id, stage="ingest", seq=1,
                key="ingest.info", label="Mengambil info video", status="done",
                started_at=now - timedelta(minutes=59), finished_at=now - timedelta(minutes=58),
            ),
            JobStep(
                job_id=old_job.id, project_id=p_run.id, stage="moments", seq=2,
                key="moments.window", label="Bagian 1 lama", part=1, total_parts=2, status="done",
                started_at=now - timedelta(minutes=55), finished_at=now - timedelta(minutes=53),
            ),
            # Job baru: moments step 1 done (60s duration, with candidates) + step 2 running (20s elapsed)
            JobStep(
                job_id=cur_job.id, project_id=p_run.id, stage="moments", seq=1,
                key="moments.window", label="Bagian 1 dari 3", part=1, total_parts=3, status="done",
                started_at=now - timedelta(seconds=90), finished_at=now - timedelta(seconds=30),
                detail={
                    "candidates": [
                        {"start": 10.0, "end": 40.0, "hook": "Hook satu", "score": 88},
                        {"start": 100.0, "end": 130.0, "hook": "Hook dua", "score": 76},
                    ]
                },
            ),
            JobStep(
                job_id=cur_job.id, project_id=p_run.id, stage="moments", seq=2,
                key="moments.window", label="Bagian 2 dari 3", part=2, total_parts=3, status="running",
                started_at=now - timedelta(seconds=20), activity="writing",
                detail={"tokens": 150, "tok_per_sec": 2.5},
            ),
        ])
        s.commit()

    clip1 = _add(
        engine,
        Clip(
            project_id=p_run.id, origin="ai", rank=1, score=88, status="proposed",
            pieces=[{"project_id": p_run.id, "start": 20.0, "end": 40.0}],
        ),
    )
    _add(
        engine,
        Clip(
            project_id=p_run.id, origin="ai", rank=2, score=76, status="rejected",
            pieces=[{"project_id": p_run.id, "start": 100.0, "end": 130.0}],
        ),
    )

    # 404 for unknown project
    missing = client.get("/api/projects/tidak-ada/steps")
    assert missing.status_code == 404
    assert missing.json()["error"]["code"] == "NOT_FOUND"

    # Full steps response
    res = client.get(f"/api/projects/{p_run.id}/steps")
    assert res.status_code == 200, res.text
    stages = res.json()["stages"]
    assert set(stages.keys()) == {"ingest", "moments"}
    assert stages["ingest"]["job_id"] == old_job.id
    assert stages["ingest"]["eta_sec"] is None
    assert [s["key"] for s in stages["ingest"]["steps"]] == ["ingest.info"]

    assert stages["moments"]["job_id"] == cur_job.id
    assert stages["moments"]["eta_sec"] is not None
    # avg(120s from old_job, 60s from cur_job) = 90s; remaining = (3-2)*90 + max(0, 90 - 20) = 160s (approx)
    assert stages["moments"]["eta_sec"] == pytest.approx(160.0, abs=5.0)
    m_steps = stages["moments"]["steps"]
    assert [s["seq"] for s in m_steps] == [1, 2]
    cands = m_steps[0]["detail"]["candidates"]
    assert cands[0]["chosen"] is True and cands[0]["clip_id"] == clip1.id
    assert cands[1]["chosen"] is False and cands[1]["clip_id"] is None

    # Stage query filter
    only_m = client.get(f"/api/projects/{p_run.id}/steps?stage=moments")
    assert only_m.status_code == 200
    assert set(only_m.json()["stages"].keys()) == {"moments"}
    empty_p = client.get(f"/api/projects/{p_run.id}/steps?stage=prepare")
    assert empty_p.status_code == 200
    assert empty_p.json() == {"stages": {}}

    # Read-time mark_chosen: rejecting clip1 and adding clip2 updates chosen/clip_id without rewriting steps
    assert client.post(f"/api/clips/{clip1.id}/reject").status_code == 200
    clip2 = _add(
        engine,
        Clip(
            project_id=p_run.id, origin="ai", rank=3, score=90, status="ready",
            pieces=[{"project_id": p_run.id, "start": 100.0, "end": 125.0}],
        ),
    )
    reread = client.get(f"/api/projects/{p_run.id}/steps?stage=moments").json()
    cands2 = reread["stages"]["moments"]["steps"][0]["detail"]["candidates"]
    assert cands2[0]["chosen"] is False and cands2[0]["clip_id"] is None
    assert cands2[1]["chosen"] is True and cands2[1]["clip_id"] == clip2.id

    # Project list summary includes current_step for running job and None for idle project
    plist = client.get("/api/projects").json()
    by_id = {item["id"]: item for item in plist}
    cur_step = by_id[p_run.id]["current_step"]
    assert cur_step is not None
    assert cur_step["stage"] == "moments"
    assert cur_step["label"] == "Bagian 2 dari 3"
    assert cur_step["activity"] == "writing"
    assert cur_step["part"] == 2
    assert cur_step["total_parts"] == 3
    assert cur_step["tokens"] == 150
    assert cur_step["tok_per_sec"] == 2.5
    assert cur_step["eta_sec"] == pytest.approx(160.0, abs=5.0)
    assert cur_step["last_update_at"] is not None
    assert by_id[p_idle.id]["current_step"] is None


def test_clip_out_has_materials_fields(client, engine):
    p = _add(engine, Project(status="ready", style=default_style()))
    pieces = [{"project_id": p.id, "start": 1.0, "end": 40.0}]
    c = _add(
        engine,
        Clip(
            project_id=p.id,
            origin="ai",
            rank=1,
            score=70,
            pieces=pieces,
            materials_pieces=pieces,
        ),
    )
    got = client.get(f"/api/clips/{c.id}").json()
    assert got["materials_status"] == "idle"
    assert got["materials_error"] is None
    assert got["materials_pieces"] == pieces
    assert got["edited_fields"] == []
    assert got["materials_stale"] is False

    with Session(engine) as s:
        db_clip = s.get(Clip, c.id)
        assert db_clip is not None
        db_clip.materials_pieces = [{"project_id": p.id, "start": 2.0, "end": 40.0}]
        s.add(db_clip)
        s.commit()

    got2 = client.get(f"/api/clips/{c.id}").json()
    assert got2["materials_stale"] is True


def test_materials_route_returns_202_running(client, engine, monkeypatch):
    from app.services import materials as mat_svc

    p = _add(engine, Project(status="ready", style=default_style()))
    c = _add(
        engine,
        Clip(
            project_id=p.id,
            origin="ai",
            rank=1,
            score=80,
            pieces=[{"project_id": p.id, "start": 0.0, "end": 10.0}],
            subtitles=[{"id": 0, "start": 0.0, "end": 2.0, "text": "halo dunia", "words": []}],
            status="proposed",
        ),
    )
    monkeypatch.setattr(mat_svc, "_spawn_thread", lambda job: None)
    r = client.post(f"/api/clips/{c.id}/materials")
    assert r.status_code == 202, r.text
    assert r.json()["materials_status"] == "running"


def test_lifespan_resets_running(settings, engine):
    p = _add(engine, Project(status="ready", style=default_style()))
    c = _add(
        engine,
        Clip(
            project_id=p.id,
            origin="ai",
            rank=1,
            score=80,
            materials_status="running",
            status="proposed",
        ),
    )
    with TestClient(create_app(settings)) as c2:
        got = c2.get(f"/api/clips/{c.id}").json()
        assert got["materials_status"] == "failed"
        assert got["materials_error"] == "Server dimulai ulang sebelum selesai; coba lagi."


def test_api_activity_route_not_shadowed_by_project_id(client):
    r = client.get("/api/projects/activity")
    assert r.status_code == 200
    assert r.json() == {"active": [], "recent": []}


def test_api_stage_rates_returns_app_settings(client):
    r = client.get("/api/system/stage-rates")
    assert r.status_code == 200
    body = r.json()
    assert body["app_max_clips"] >= 1
    assert isinstance(body["rates"], list)
    assert {rate["group"] for rate in body["rates"]} == {"utuh", "potongan"}
    assert "app_whisper_model" in body and "app_moment_source" in body


def test_project_out_resolution_class(client, engine):
    from app.db.tables import Project

    p_vert = _add(engine, Project(source_width=1080, source_height=1920))
    p_none = _add(engine, Project())

    r = client.get("/api/projects")
    assert r.status_code == 200
    by_id = {item["id"]: item for item in r.json()}
    assert by_id[p_vert.id]["source_width"] == 1080
    assert by_id[p_vert.id]["source_height"] == 1920
    assert by_id[p_vert.id]["source_resolution_class"] == 1080
    assert by_id[p_none.id]["source_width"] is None
    assert by_id[p_none.id]["source_height"] is None
    assert by_id[p_none.id]["source_resolution_class"] is None


def test_get_clip_includes_active_render_job(client, engine):
    from app.db.tables import Clip, Job, Project

    p = _add(engine, Project(status="ready", last_completed_stage="prepare", duration_sec=30.0))
    c = _add(
        engine,
        Clip(
            project_id=p.id,
            origin="ai",
            rank=1,
            score=80,
            status="approved",
            hook_text="hook",
            pieces=[{"project_id": p.id, "start": 0.0, "end": 10.0}],
        ),
    )

    r_idle = client.get(f"/api/clips/{c.id}")
    assert r_idle.status_code == 200
    assert "active_render_job" in r_idle.json()
    assert r_idle.json()["active_render_job"] is None

    r_patch = client.patch(f"/api/clips/{c.id}", json={"hook_text": "hook baru"})
    assert r_patch.status_code == 200
    assert "active_render_job" in r_patch.json()
    assert r_patch.json()["active_render_job"] is None

    _add(engine, Job(type="render", project_id=p.id, clip_id=c.id, status="queued", progress=0.0))
    r_queued = client.get(f"/api/clips/{c.id}")
    assert r_queued.status_code == 200
    assert r_queued.json()["active_render_job"]["status"] == "queued"

    r_patch_queued = client.patch(f"/api/clips/{c.id}", json={"hook_text": "hook lagi"})
    assert r_patch_queued.status_code == 200
    assert r_patch_queued.json()["active_render_job"]["status"] == "queued"


def test_patch_clip_api_pieces_and_segments_without_transition_key_uses_remap(client, engine):
    from app.db.tables import Clip, Project

    p = _add(engine, Project(status="ready", last_completed_stage="prepare", duration_sec=30.0))
    tr = {"type": "flash", "duration": 0.2}
    c = _add(
        engine,
        Clip(
            project_id=p.id,
            origin="ai",
            rank=1,
            score=80,
            pieces=[
                {"project_id": p.id, "start": 0.0, "end": 5.0},
                {"project_id": p.id, "start": 10.0, "end": 15.0},
            ],
            layout_segments=[
                {
                    "start": 0.0,
                    "end": 5.0,
                    "layout": "fit_blur",
                    "params": {"y": 0.0, "scale": 1.0},
                    "piece_index": 0,
                    "user_override": False,
                },
                {
                    "start": 5.0,
                    "end": 10.0,
                    "layout": "fit_blur",
                    "params": {"y": 0.0, "scale": 1.0},
                    "piece_index": 1,
                    "user_override": False,
                    "transition": tr,
                },
            ],
        ),
    )

    r = client.patch(
        f"/api/clips/{c.id}",
        json={
            "pieces": [
                {"project_id": p.id, "start": 10.0, "end": 15.0},
                {"project_id": p.id, "start": 0.0, "end": 5.0},
            ],
            "layout_segments": [
                {
                    "start": 0.0,
                    "end": 5.0,
                    "layout": "fit_blur",
                    "params": {"y": 0.0, "scale": 1.0},
                    "piece_index": 0,
                    "user_override": False,
                },
                {
                    "start": 5.0,
                    "end": 10.0,
                    "layout": "fit_blur",
                    "params": {"y": 0.0, "scale": 1.0},
                    "piece_index": 1,
                    "user_override": False,
                },
            ],
        },
    )
    assert r.status_code == 200, r.text
    assert all("transition" not in seg for seg in r.json()["layout_segments"])


