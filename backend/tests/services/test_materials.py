"""Tests for clip materials regeneration service."""
import json

import pytest
from sqlmodel import Session

from app.core.errors import AppError
from app.db.tables import Clip
from app.providers.llm import LLMUnavailable
from app.services import materials as materials_service


class FakeLLM:
    model = "fake"

    def __init__(self, replies):
        self.replies = list(replies)
        self.prompts = []
        self.schemas = []

    def complete_json(self, prompt, schema):
        self.prompts.append(prompt)
        self.schemas.append(schema)
        return self.replies.pop(0) if self.replies else ""


class RaisingLLM:
    model = "down"

    def complete_json(self, prompt, schema):
        raise LLMUnavailable("Ollama tidak berjalan")


def _new_materials_json(*hooks: str, title: str = "Judul Baru") -> str:
    return json.dumps({
        "hooks": list(hooks),
        **{
            p: {"title": f"{title} {p}", "caption": f"Caption {p}.", "hashtags": [f"#{p}", "#klip"]}
            for p in ("tiktok", "reels", "shorts")
        },
    })


def test_regenerate_materials_keeps_user_edited_hook(engine, settings, make_clip):
    old_captions = {
        p: {"title": "Judul Lama", "caption": "Caption lama.", "hashtags": ["#lama"]}
        for p in ("tiktok", "reels", "shorts")
    }
    clip = make_clip(
        hook_text="Hook editan user",
        hook_options=["Hook lama 1", "Hook lama 2"],
        captions=old_captions,
        edited_fields=["hook_text"],
    )
    llm = FakeLLM([
        _new_materials_json(
            "  Hook baru satu dua tiga empat lima enam tujuh delapan sembilan",
            "HOOK BARU SATU DUA TIGA EMPAT LIMA ENAM TUJUH",
            "Anjing gila banget",
            "Hook baru ketiga",
            "Hook keempat dibuang",
        )
    ])

    updated = materials_service.regenerate_materials(engine, clip.id, llm=llm, settings=settings)

    expected_opts = [
        "Hook baru satu dua tiga empat lima enam",
        "A***** gila banget",
        "Hook baru ketiga",
    ]
    assert updated.hook_text == "Hook editan user"
    assert updated.hook_options == expected_opts
    assert updated.captions["tiktok"] == {"title": "Judul Baru tiktok", "caption": "Caption tiktok.", "hashtags": ["#tiktok", "#klip"]}
    assert updated.captions["reels"] == {"title": "Judul Baru reels", "caption": "Caption reels.", "hashtags": ["#reels", "#klip"]}
    assert updated.captions["shorts"] == {"title": "Judul Baru shorts", "caption": "Caption shorts.", "hashtags": ["#shorts", "#klip"]}

    # Subtitle text from clip.subtitles was passed to the LLM prompt
    joined_subs = " ".join(line["text"].strip() for line in clip.subtitles if line.get("text", "").strip())
    assert joined_subs and joined_subs in llm.prompts[0]

    with Session(engine) as s:
        saved = s.get(Clip, clip.id)
        assert saved is not None
        assert saved.hook_text == "Hook editan user"
        assert saved.hook_options == expected_opts
        assert saved.captions == updated.captions


def test_regenerate_materials_updates_untouched_hook(engine, settings, make_clip):
    old_captions = {
        p: {"title": "Judul Lama", "caption": "Caption lama.", "hashtags": ["#lama"]}
        for p in ("tiktok", "reels", "shorts")
    }
    untouched = make_clip(
        rank=1,
        status="rendered",
        hook_text="Hook lama 1",
        hook_options=["Hook lama 1", "Hook lama 2"],
        captions=old_captions,
    )
    blank = make_clip(
        rank=2,
        hook_text="",
        hook_options=[],
        captions=old_captions,
    )

    llm = FakeLLM([
        _new_materials_json("Hook segar A", "Hook segar B", "Hook segar C"),
        _new_materials_json("Hook manual 1", "Hook manual 2"),
    ])

    out_untouched = materials_service.regenerate_materials(engine, untouched.id, llm=llm, settings=settings)
    assert out_untouched.hook_options == ["Hook segar A", "Hook segar B", "Hook segar C"]
    assert out_untouched.hook_text == "Hook segar A"
    assert out_untouched.captions["tiktok"]["title"] == "Judul Baru tiktok"
    assert out_untouched.needs_rerender is True

    out_blank = materials_service.regenerate_materials(engine, blank.id, llm=llm, settings=settings)
    assert out_blank.hook_options == ["Hook manual 1", "Hook manual 2"]
    assert out_blank.hook_text == "Hook manual 1"

    with Session(engine) as s:
        assert s.get(Clip, untouched.id).hook_text == "Hook segar A"
        assert s.get(Clip, blank.id).hook_text == "Hook manual 1"


def test_regenerate_materials_ollama_unavailable_is_503_error(engine, settings, make_clip, monkeypatch):
    old_captions = {
        p: {"title": "Tetap", "caption": "Tetap.", "hashtags": ["#tetap"]}
        for p in ("tiktok", "reels", "shorts")
    }
    clip = make_clip(
        hook_text="Hook awal",
        hook_options=["Hook awal"],
        captions=old_captions,
    )

    with pytest.raises(AppError) as exc_info:
        materials_service.regenerate_materials(engine, clip.id, llm=RaisingLLM(), settings=settings)
    assert exc_info.value.code == "OLLAMA_UNAVAILABLE"
    assert exc_info.value.status == 503

    # Also test default llm=None construction with mocked OllamaClient (no real network)
    seen = {}

    class MockOllamaClient:
        def __init__(self, url, model):
            seen["args"] = (url, model)

        def complete_json(self, prompt, schema):
            raise LLMUnavailable("connection refused")

    monkeypatch.setattr(materials_service, "OllamaClient", MockOllamaClient)
    with pytest.raises(AppError) as exc_default:
        materials_service.regenerate_materials(engine, clip.id, settings=settings)
    assert exc_default.value.code == "OLLAMA_UNAVAILABLE"
    assert exc_default.value.status == 503
    assert seen["args"] == (settings.ollama_url, settings.ollama_model)

    with Session(engine) as s:
        saved = s.get(Clip, clip.id)
        assert saved is not None
        assert saved.hook_text == "Hook awal"
        assert saved.hook_options == ["Hook awal"]
        assert saved.captions == old_captions

    with pytest.raises(AppError) as exc_nf:
        materials_service.regenerate_materials(engine, "tidak-ada", llm=RaisingLLM(), settings=settings)
    assert exc_nf.value.code == "NOT_FOUND"
    assert exc_nf.value.status == 404

    with pytest.raises(AppError) as exc_bad_json:
        materials_service.regenerate_materials(engine, clip.id, llm=FakeLLM(["rusak", "rusak"]), settings=settings)
    assert exc_bad_json.value.code == "OLLAMA_UNAVAILABLE"
    assert exc_bad_json.value.status == 503
    with Session(engine) as s:
        still = s.get(Clip, clip.id)
        assert still is not None and still.hook_options == ["Hook awal"] and still.captions == old_captions


def test_regenerate_materials_rejects_rendering_clip_before_llm(engine, settings, make_clip):
    old_captions = {
        p: {"title": "Judul Render", "caption": "Caption render.", "hashtags": ["#render"]}
        for p in ("tiktok", "reels", "shorts")
    }
    clip = make_clip(
        status="rendering",
        hook_text="Hook sedang render",
        hook_options=["Hook sedang render"],
        captions=old_captions,
    )
    llm = FakeLLM([_new_materials_json("Hook baru 1", "Hook baru 2")])

    with pytest.raises(AppError) as exc_info:
        materials_service.regenerate_materials(engine, clip.id, llm=llm, settings=settings)

    assert exc_info.value.code == "INVALID_STATE"
    assert exc_info.value.status == 409
    assert exc_info.value.message == "Klip sedang dirender; tunggu sampai selesai sebelum mengubahnya."
    assert llm.prompts == []

    with Session(engine) as s:
        saved = s.get(Clip, clip.id)
        assert saved is not None
        assert saved.status == "rendering"
        assert saved.hook_text == "Hook sedang render"
        assert saved.hook_options == ["Hook sedang render"]
        assert saved.captions == old_captions
        assert saved.needs_rerender is False


def test_regenerate_materials_rejects_clip_that_started_rendering_during_llm(engine, settings, make_clip):
    old_captions = {
        p: {"title": "Judul Awal", "caption": "Caption awal.", "hashtags": ["#awal"]}
        for p in ("tiktok", "reels", "shorts")
    }
    clip = make_clip(
        status="approved",
        hook_text="Hook awal",
        hook_options=["Hook awal"],
        captions=old_captions,
    )

    class RenderingStartsDuringLLM(FakeLLM):
        def complete_json(self, prompt, schema):
            with Session(engine) as s:
                row = s.get(Clip, clip.id)
                assert row is not None
                row.status = "rendering"
                s.add(row)
                s.commit()
            return super().complete_json(prompt, schema)

    llm = RenderingStartsDuringLLM([_new_materials_json("Hook baru 1", "Hook baru 2")])

    updated = materials_service.regenerate_materials(engine, clip.id, llm=llm, settings=settings)

    assert len(llm.prompts) == 1
    assert updated.hook_text == "Hook awal"
    assert updated.hook_options == ["Hook baru 1", "Hook baru 2"]

    with Session(engine) as s:
        saved = s.get(Clip, clip.id)
        assert saved is not None
        assert saved.status == "rendering"
        assert saved.hook_text == "Hook awal"
        assert saved.hook_options == ["Hook baru 1", "Hook baru 2"]
        assert saved.captions["tiktok"]["title"] == "Judul Baru tiktok"
        assert saved.needs_rerender is False


def test_regenerate_materials_uses_task_router_for_api_project_and_updates_model(
    engine, settings, ready_project, make_clip, monkeypatch
):
    from app.db.tables import Project
    from app.providers.llm import TaskLLMRouter

    project, _ = ready_project
    with Session(engine) as s:
        proj = s.get(Project, project.id)
        assert proj is not None
        proj.moment_source = "api"
        s.add(proj)
        s.commit()

    clip = make_clip(hook_text="Lama", hook_options=["Lama"])

    class StubProvider:
        model_label = "gemini:gemini-2.5-flash"
        model = "gemini:gemini-2.5-flash"

        def complete_json(self, prompt, schema):
            return _new_materials_json("Hook Gemini 1", "Hook Gemini 2")

    seen_tasks: list[str] = []

    def fake_build_task_router(task, s, routing=None, *, ollama_client=None):
        seen_tasks.append(task)
        return TaskLLMRouter([StubProvider()])

    monkeypatch.setattr("app.services.ai_providers.build_task_router", fake_build_task_router)

    updated = materials_service.regenerate_materials(engine, clip.id, settings=settings)

    assert seen_tasks == ["materials"]
    assert updated.generated_by_model == "gemini:gemini-2.5-flash"
    with Session(engine) as s:
        saved = s.get(Clip, clip.id)
        assert saved is not None
        assert saved.generated_by_model == "gemini:gemini-2.5-flash"


def test_start_materials_runs_and_keeps_edited_fields(engine, settings, ready_project, make_clip):
    project, _ = ready_project
    old_captions = {
        p: {"title": "Judul Lama", "caption": f"Caption lama {p}", "hashtags": ["#lama"]}
        for p in ("tiktok", "reels", "shorts")
    }
    clip = make_clip(
        hook_text="Hook tangan",
        hook_options=["Opsi lama 1", "Opsi lama 2"],
        captions=old_captions,
        edited_fields=["hook_text", "captions.reels.caption"],
    )
    llm = FakeLLM([_new_materials_json("Opsi baru 1", "Opsi baru 2")])

    started = materials_service.start_materials(
        engine, clip.id, settings=settings, llm=llm, runner=lambda f: f()
    )
    assert started.materials_status == "running"

    with Session(engine) as s:
        saved = s.get(Clip, clip.id)
        assert saved is not None
        assert saved.hook_text == "Hook tangan"
        assert saved.hook_options == ["Opsi baru 1", "Opsi baru 2"]
        assert saved.captions["reels"]["caption"] == "Caption lama reels"
        assert saved.captions["reels"]["title"] == "Judul Baru reels"
        assert saved.captions["tiktok"]["caption"] == "Caption tiktok."
        assert saved.materials_status == "idle"
        assert saved.materials_error is None
        assert saved.materials_pieces == saved.pieces


def test_start_materials_replaces_ai_hook(engine, settings, make_clip):
    clip = make_clip(
        hook_text="Opsi lama 2",
        hook_options=["Opsi lama 1", "Opsi lama 2"],
        edited_fields=[],
    )
    llm = FakeLLM([_new_materials_json("Opsi baru 1", "Opsi baru 2")])
    materials_service.start_materials(engine, clip.id, settings=settings, llm=llm, runner=lambda f: f())
    with Session(engine) as s:
        saved = s.get(Clip, clip.id)
        assert saved is not None
        assert saved.hook_text == "Opsi baru 1"


@pytest.mark.parametrize("new_title, edited, expected", [
    ("Opsi baru 1", [], []),
    ("Opsi baru 1", ["hook_text"], [{"i": 1, "by": "user"}]),
    ("Opsi lama 2", [], [{"i": 1, "by": "user"}]),
])
def test_title_marks_go_only_with_a_replaced_title(engine, settings, make_clip, new_title, edited, expected):
    clip = make_clip(hook_text="Opsi lama 2", hook_marks=[{"i": 1, "by": "user"}], edited_fields=edited)
    llm = FakeLLM([_new_materials_json(new_title, "Opsi baru 2")])
    materials_service.start_materials(engine, clip.id, settings=settings, llm=llm, runner=lambda f: f())
    with Session(engine) as s:
        assert s.get(Clip, clip.id).hook_marks == expected


def test_start_materials_rejects_when_running(engine, settings, make_clip):
    clip = make_clip(materials_status="running")
    with pytest.raises(AppError) as exc_info:
        materials_service.start_materials(engine, clip.id, settings=settings, runner=lambda f: None)
    assert exc_info.value.code == "INVALID_STATE"
    assert exc_info.value.message == "Hook dan caption sedang dibuat ulang."


def test_start_materials_rejects_when_rendering(engine, settings, make_clip):
    clip = make_clip(status="rendering")
    with pytest.raises(AppError) as exc_info:
        materials_service.start_materials(engine, clip.id, settings=settings, runner=lambda f: None)
    assert exc_info.value.code == "INVALID_STATE"


def test_start_materials_failure_sets_failed(engine, settings, make_clip):
    clip = make_clip(hook_text="Awal")
    materials_service.start_materials(
        engine, clip.id, settings=settings, llm=RaisingLLM(), runner=lambda f: f()
    )
    with Session(engine) as s:
        saved = s.get(Clip, clip.id)
        assert saved is not None
        assert saved.materials_status == "failed"
        assert saved.materials_error is not None
        assert saved.materials_error.startswith("Ollama tidak tersedia")

    bad_llm = FakeLLM(["bukan json", "bukan json"])
    materials_service.start_materials(
        engine, clip.id, settings=settings, llm=bad_llm, runner=lambda f: f()
    )
    with Session(engine) as s:
        saved = s.get(Clip, clip.id)
        assert saved is not None
        assert saved.materials_status == "failed"
        assert saved.materials_error == "Ollama tidak mengembalikan materi JSON yang valid; coba lagi."


def test_pieces_changed_during_run_stays_stale(engine, settings, ready_project, make_clip):
    from app.api.schemas import ClipOut
    from app.services import clips as clips_service

    project, _ = ready_project
    clip = make_clip(0.0, 10.0)
    started_pieces = list(clip.pieces)

    def run_with_mid_patch(job):
        clips_service.patch_clip(
            engine,
            clip.id,
            {"pieces": [{"project_id": project.id, "start": 1.0, "end": 10.0}]},
            settings=settings,
        )
        job()

    llm = FakeLLM([_new_materials_json("Baru 1", "Baru 2")])
    materials_service.start_materials(
        engine, clip.id, settings=settings, llm=llm, runner=run_with_mid_patch
    )
    with Session(engine) as s:
        saved = s.get(Clip, clip.id)
        assert saved is not None
        assert saved.materials_pieces == started_pieces
        from app.services import clip_versions

        payload = {**saved.model_dump(), "group": clip_versions.groups_for(s, [saved])[saved.id]}
        assert ClipOut.model_validate(payload).materials_stale is True


def test_rendering_at_finish_keeps_hook_text(engine, settings, make_clip):
    clip = make_clip(status="approved", hook_text="Hook sebelum render", hook_options=["Hook sebelum render"])

    def run_while_rendering(job):
        with Session(engine) as s:
            row = s.get(Clip, clip.id)
            assert row is not None
            row.status = "rendering"
            s.add(row)
            s.commit()
        job()

    llm = FakeLLM([_new_materials_json("Opsi baru 1", "Opsi baru 2")])
    materials_service.start_materials(
        engine, clip.id, settings=settings, llm=llm, runner=run_while_rendering
    )
    with Session(engine) as s:
        saved = s.get(Clip, clip.id)
        assert saved is not None
        assert saved.hook_text == "Hook sebelum render"
        assert saved.hook_options == ["Opsi baru 1", "Opsi baru 2"]
        assert saved.captions["tiktok"]["title"] == "Judul Baru tiktok"
        assert saved.materials_status == "idle"


def test_reset_running_materials(engine, make_clip):
    a = make_clip(rank=1, materials_status="running")
    b = make_clip(rank=2, materials_status="running")
    c = make_clip(rank=3, materials_status="idle")

    count = materials_service.reset_running_materials(engine)
    assert count == 2
    with Session(engine) as s:
        for cid in (a.id, b.id):
            row = s.get(Clip, cid)
            assert row is not None
            assert row.materials_status == "failed"
            assert row.materials_error == "Server dimulai ulang sebelum selesai; coba lagi."
        assert s.get(Clip, c.id).materials_status == "idle"

