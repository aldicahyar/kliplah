"""Clip materials regeneration service (S4): refresh hook alternatives and platform captions via Ollama."""
from sqlalchemy import Engine
from sqlmodel import Session

from app.core.config import Settings, get_settings
from app.db.engine import session_scope
from app.db.tables import Clip, Project, utcnow
from app.pipeline.analyze import generate_materials_from_text
from app.providers.llm import LLMClient, LLMUnavailable, OllamaClient
from app.services._common import err, fetch


def _fetch_editable_clip(session: Session, clip_id: str) -> Clip:
    """Fetch a clip and reject mutations while a render job owns it."""
    clip = fetch(session, Clip, clip_id, "Klip")
    if clip.status == "rendering":
        raise err("INVALID_STATE", "Klip sedang dirender; tunggu sampai selesai sebelum mengubahnya.")
    return clip


def regenerate_materials(
    engine: Engine,
    clip_id: str,
    *,
    llm: LLMClient | None = None,
    settings: Settings | None = None,
) -> Clip:
    """Regenerate hook_options and captions for a clip from its subtitles; preserve user-edited hook_text."""
    settings = settings or get_settings()
    with session_scope(engine) as s:
        clip = _fetch_editable_clip(s, clip_id)
        subtitles = list(clip.subtitles or [])
        proj = s.get(Project, clip.project_id) if clip.project_id else None
        moment_source = proj.moment_source if proj is not None else "ollama"

    clip_text = " ".join(
        line["text"].strip()
        for line in subtitles
        if isinstance(line, dict) and isinstance(line.get("text"), str) and line["text"].strip()
    )
    if llm is not None:
        client = llm
    elif moment_source == "api":
        from app.services.ai_providers import build_task_router
        from app.services.settings_store import get_ai_routing

        with session_scope(engine) as s:
            routing = get_ai_routing(s)
        ollama = OllamaClient(settings.ollama_url, settings.ollama_model)
        client = build_task_router("materials", settings, routing, ollama_client=ollama)
    else:
        client = OllamaClient(settings.ollama_url, settings.ollama_model)
    try:
        mats = generate_materials_from_text(clip_text, client)
    except LLMUnavailable as e:
        raise err("OLLAMA_UNAVAILABLE", f"Ollama tidak tersedia ({e}).") from e
    if mats is None:
        raise err("OLLAMA_UNAVAILABLE", "Ollama tidak mengembalikan materi JSON yang valid; coba lagi.")

    effective_model = str(
        getattr(client, "last_model", None)
        or getattr(client, "model_label", None)
        or getattr(client, "model", None)
        or ""
    )
    new_options = mats.hook_options or ([mats.hook] if mats.hook else [])
    new_captions = {
        "tiktok": mats.tiktok.model_dump(),
        "reels": mats.reels.model_dump(),
        "shorts": mats.shorts.model_dump(),
    }
    with session_scope(engine) as s:
        clip = _fetch_editable_clip(s, clip_id)
        old_opts = list(clip.hook_options or [])
        old_hook_text = clip.hook_text
        clip.hook_options = new_options
        clip.captions = new_captions
        if effective_model:
            clip.generated_by_model = effective_model
        if (not clip.hook_text or (old_opts and clip.hook_text == old_opts[0])) and new_options:
            clip.hook_text = new_options[0]
        if clip.status == "rendered" and clip.hook_text != old_hook_text:
            clip.needs_rerender = True
        clip.updated_at = utcnow()
        s.add(clip)
        return clip
