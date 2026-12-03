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

    with pytest.raises(AppError) as exc_info:
        materials_service.regenerate_materials(engine, clip.id, llm=llm, settings=settings)

    assert exc_info.value.code == "INVALID_STATE"
    assert exc_info.value.status == 409
    assert exc_info.value.message == "Klip sedang dirender; tunggu sampai selesai sebelum mengubahnya."
    assert len(llm.prompts) == 1

    with Session(engine) as s:
        saved = s.get(Clip, clip.id)
        assert saved is not None
        assert saved.status == "rendering"
        assert saved.hook_text == "Hook awal"
        assert saved.hook_options == ["Hook awal"]
        assert saved.captions == old_captions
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

