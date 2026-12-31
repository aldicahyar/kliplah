"""Clip materials regeneration service (S4 / V8): refresh hook alternatives and platform captions."""
import copy
import logging
import threading
from collections.abc import Callable
from typing import Any

from sqlalchemy import Engine, update
from sqlmodel import Session

from app.core.config import Settings, get_settings
from app.core.errors import AppError
from app.core.models import Materials
from app.db.engine import session_scope
from app.db.tables import Clip, Project, utcnow
from app.pipeline.clip_materials import generate_materials_from_text
from app.providers.llm import LLMClient, LLMUnavailable, OllamaClient
from app.services._common import err, fetch

log = logging.getLogger(__name__)

_PLATFORMS = ("tiktok", "reels", "shorts")
_CAPTION_FIELDS = ("title", "caption", "hashtags")


def _fetch_editable_clip(session: Session, clip_id: str) -> Clip:
    """Fetch a clip and reject mutations while a render job owns it."""
    clip = fetch(session, Clip, clip_id, "Klip")
    if clip.status == "rendering":
        raise err("INVALID_STATE", "Klip sedang dirender; tunggu sampai selesai sebelum mengubahnya.")
    return clip


def _clip_text_from_subtitles(subtitles: list[Any]) -> str:
    return " ".join(
        line["text"].strip()
        for line in subtitles
        if isinstance(line, dict) and isinstance(line.get("text"), str) and line["text"].strip()
    )


def _client_for(engine: Engine, settings: Settings, moment_source: str) -> LLMClient:
    if moment_source == "api":
        from app.services.ai_providers import build_task_router
        from app.services.settings_store import get_ai_routing

        with session_scope(engine) as s:
            routing = get_ai_routing(s)
        ollama = OllamaClient(settings.ollama_url, settings.ollama_model)
        return build_task_router("materials", settings, routing, ollama_client=ollama)
    return OllamaClient(settings.ollama_url, settings.ollama_model)


def _effective_model(client: Any) -> str:
    return str(
        getattr(client, "last_model", None)
        or getattr(client, "model_label", None)
        or getattr(client, "model", None)
        or ""
    )


def merge_materials(clip: Clip, mats: Materials, started_pieces: list, model: str) -> None:
    """Apply generated materials onto `clip` in place, preserving user-edited fields and rendering hook."""
    edited = set(clip.edited_fields or [])
    new_options = mats.hook_options or ([mats.hook] if mats.hook else [])
    new_captions = {
        "tiktok": mats.tiktok.model_dump(),
        "reels": mats.reels.model_dump(),
        "shorts": mats.shorts.model_dump(),
    }
    old_hook_text = clip.hook_text
    clip.hook_options = new_options

    current_captions = clip.captions or {}
    merged_captions: dict[str, Any] = {}
    for platform in _PLATFORMS:
        old_p = current_captions.get(platform) if isinstance(current_captions.get(platform), dict) else {}
        new_p = new_captions[platform]
        merged_p: dict[str, Any] = {}
        for field in _CAPTION_FIELDS:
            if f"captions.{platform}.{field}" in edited:
                merged_p[field] = old_p.get(field, [] if field == "hashtags" else "")
            else:
                merged_p[field] = new_p[field]
        merged_captions[platform] = merged_p
    clip.captions = merged_captions

    if model:
        clip.generated_by_model = model
    if clip.status != "rendering" and "hook_text" not in edited and new_options:
        clip.hook_text = new_options[0]
    if clip.hook_text != old_hook_text:
        clip.hook_marks = []  # they were chosen for the words of the old title
        if clip.status == "rendered":
            clip.needs_rerender = True
    clip.materials_pieces = copy.deepcopy(started_pieces)
    clip.materials_status = "idle"
    clip.materials_error = None
    clip.updated_at = utcnow()


def _generate(clip_text: str, client: LLMClient) -> Materials:
    try:
        mats = generate_materials_from_text(clip_text, client)
    except LLMUnavailable as e:
        raise err("OLLAMA_UNAVAILABLE", f"Ollama tidak tersedia ({e}).") from e
    if mats is None:
        raise err("OLLAMA_UNAVAILABLE", "Ollama tidak mengembalikan materi JSON yang valid; coba lagi.")
    return mats


def _mark_failed(engine: Engine, clip_id: str, message: str) -> None:
    with session_scope(engine) as s:
        clip = s.get(Clip, clip_id)
        if clip is None:
            return
        clip.materials_status = "failed"
        clip.materials_error = message
        clip.updated_at = utcnow()
        s.add(clip)


def _spawn_thread(job: Callable[[], None]) -> None:
    threading.Thread(target=job, daemon=True).start()


def start_materials(
    engine: Engine,
    clip_id: str,
    *,
    settings: Settings | None = None,
    llm: LLMClient | None = None,
    runner: Callable[[Callable[[], None]], None] | None = None,
) -> Clip:
    """Validate and mark `materials_status='running'`, then launch background regeneration."""
    settings = settings or get_settings()
    with session_scope(engine) as s:
        clip = _fetch_editable_clip(s, clip_id)
        if clip.materials_status == "running":
            raise err("INVALID_STATE", "Hook dan caption sedang dibuat ulang.")
        subtitles = list(clip.subtitles or [])
        started_pieces = copy.deepcopy(clip.pieces or [])
        proj = s.get(Project, clip.project_id) if clip.project_id else None
        moment_source = proj.moment_source if proj is not None else "ollama"
        clip.materials_status = "running"
        clip.materials_error = None
        clip.updated_at = utcnow()
        s.add(clip)
        started_clip = clip

    def job() -> None:
        try:
            clip_text = _clip_text_from_subtitles(subtitles)
            client = llm if llm is not None else _client_for(engine, settings, moment_source)
            mats = _generate(clip_text, client)
            effective_model = _effective_model(client)
            with session_scope(engine) as s:
                c = s.get(Clip, clip_id)
                if c is None:
                    return
                merge_materials(c, mats, started_pieces, effective_model)
                s.add(c)
        except AppError as exc:
            _mark_failed(engine, clip_id, exc.message)
        except Exception:
            log.exception("Failed to regenerate materials for clip %s", clip_id)
            _mark_failed(engine, clip_id, "Gagal membuat ulang hook dan caption.")

    (runner or _spawn_thread)(job)
    return started_clip


def reset_running_materials(engine: Engine) -> int:
    """Reset any clips left in `materials_status='running'` on API startup."""
    with session_scope(engine) as s:
        res = s.exec(
            update(Clip)
            .where(Clip.materials_status == "running")
            .values(
                materials_status="failed",
                materials_error="Server dimulai ulang sebelum selesai; coba lagi.",
                updated_at=utcnow(),
            )
        )
        return int(res.rowcount or 0)


def regenerate_materials(
    engine: Engine,
    clip_id: str,
    *,
    llm: LLMClient | None = None,
    settings: Settings | None = None,
) -> Clip:
    """Synchronous materials regeneration sharing `merge_materials` rules (used by CLI/tests)."""
    settings = settings or get_settings()
    with session_scope(engine) as s:
        clip = _fetch_editable_clip(s, clip_id)
        subtitles = list(clip.subtitles or [])
        started_pieces = copy.deepcopy(clip.pieces or [])
        proj = s.get(Project, clip.project_id) if clip.project_id else None
        moment_source = proj.moment_source if proj is not None else "ollama"

    clip_text = _clip_text_from_subtitles(subtitles)
    client = llm if llm is not None else _client_for(engine, settings, moment_source)
    mats = _generate(clip_text, client)
    effective_model = _effective_model(client)
    with session_scope(engine) as s:
        clip = fetch(s, Clip, clip_id, "Klip")
        merge_materials(clip, mats, started_pieces, effective_model)
        s.add(clip)
        return clip
