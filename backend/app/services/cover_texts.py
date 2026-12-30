"""Words suggested for a clip's cover, and the prompt for a picture made elsewhere, kept in its cover folder."""
import logging
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path

from sqlalchemy import Engine
from sqlmodel import Session

from app.core.config import Settings
from app.core.errors import AppError
from app.core.fs import atomic_write_json, atomic_write_text, read_json
from app.db.engine import session_scope
from app.db.tables import Clip, Project
from app.domain.caption_language import CaptionLanguages, text_language
from app.domain.cover import COVER_LIMITS
from app.domain.render_spec import cover_dir
from app.pipeline.cover_texts import CoverTexts, fallback_text, image_prompt, text_key, write_cover_texts, write_scene
from app.providers.llm import LLMClient, LLMUnavailable
from app.services.materials import _client_for, _clip_text_from_subtitles

log = logging.getLogger(__name__)

TEXTS_FILE, SCENE_FILE = "texts.json", "image_prompt.txt"

_NOTE_UNREACHABLE = "AI tidak bisa dihubungi. Tulis teksnya sendiri, atau coba lagi."
_NOTE_NOTHING_FITS = "AI belum menemukan teks yang cocok. Tulis sendiri, atau coba lagi."
_NO_WORDS = "Klip ini belum punya teks untuk diolah AI."
_NOTE_NO_WORDS = f"{_NO_WORDS} Tulis sendiri teksnya."


@dataclass(frozen=True)
class StoredTexts:
    main: list[str] = field(default_factory=list)
    small: list[str] = field(default_factory=list)
    note: str | None = None


@dataclass(frozen=True)
class _Words:
    """What the AI may read about a clip."""

    text: str
    hook: str
    titles: list[str]
    known: set[str]
    language: str | None
    moment_source: str
    folder: Path


def stored_texts(clip: Clip, settings: Settings) -> StoredTexts:
    path = cover_dir(clip, settings) / TEXTS_FILE
    stored = read_json(path)
    try:
        return StoredTexts(**stored) if stored is not None else StoredTexts()
    except TypeError as exc:
        log.warning("Pilihan teks di %s tidak bisa dibaca: %s", path, exc)
        return StoredTexts()


def stored_image_prompt(clip: Clip, settings: Settings) -> str | None:
    """Only the scene is stored, so the prompt always names the clip's current shape."""
    path = cover_dir(clip, settings) / SCENE_FILE
    return image_prompt(path.read_text(encoding="utf-8"), clip.aspect) if path.is_file() else None


def _words_of(session: Session, settings: Settings, clip: Clip) -> _Words:
    project = session.get(Project, clip.project_id) if clip.project_id else None
    languages = CaptionLanguages(project.source_language, project.target_language) if project else CaptionLanguages()
    subtitles, hook = clip.subtitles or [], clip.hook_text or ""
    captions = [caption for caption in (clip.captions or {}).values() if isinstance(caption, dict)]
    titles = list(dict.fromkeys(caption["title"] for caption in captions if caption.get("title")))
    old = stored_texts(clip, settings)
    known = {text_key(text) for text in (hook, *(clip.hook_options or []), *titles, *old.main, *old.small)}
    return _Words(
        text=_clip_text_from_subtitles(subtitles),
        hook=hook,
        titles=titles,
        known=known - {""},
        language=text_language(subtitles[0].get("source", ""), languages) if subtitles else None,
        moment_source=project.moment_source if project else "ollama",
        folder=cover_dir(clip, settings),
    )


def _suggest_texts(words: _Words, client: LLMClient) -> tuple[CoverTexts, str | None]:
    """New texts and, when the AI did not help, a note about that."""
    note = _NOTE_NOTHING_FITS
    try:
        texts = write_cover_texts(words.text, words.hook, words.titles, words.known, words.language, client)
    except LLMUnavailable as exc:
        log.warning("Teks sampul tanpa AI: %s", exc)
        texts, note = CoverTexts((), ()), _NOTE_UNREACHABLE
    if texts.main:
        return texts, None
    opening = fallback_text(words.hook, words.text, words.known, words.language)
    return CoverTexts((opening,) if opening else (), texts.small), note


def write_texts(engine: Engine, settings: Settings, clip_id: str, *, llm: LLMClient | None = None) -> None:
    """Add new suggestions for the words on the cover (background work)."""
    with session_scope(engine) as session:
        clip = session.get(Clip, clip_id)
        if clip is None:
            return
        words = _words_of(session, settings, clip)
    if words.text:
        texts, note = _suggest_texts(words, llm or _client_for(engine, settings, words.moment_source))
    else:
        texts, note = CoverTexts((), ()), _NOTE_NO_WORDS
    with session_scope(engine) as session:
        clip = session.get(Clip, clip_id)
        if clip is None:
            return
        old = stored_texts(clip, settings)
    words.folder.mkdir(parents=True, exist_ok=True)
    atomic_write_json(words.folder / TEXTS_FILE, {
        "main": [*texts.main, *old.main][:COVER_LIMITS["texts"]],
        "small": [*texts.small, *old.small][:COVER_LIMITS["small_texts"]],
        "note": note,
    })


@dataclass(frozen=True)
class SceneWork:
    """A description the AI writes about a clip, and where it is kept."""

    ask: Callable[[str, LLMClient], str | None]
    path_of: Callable[[Clip], Path]
    failure: str


def write_scene_file(
    engine: Engine, settings: Settings, clip_id: str, work: SceneWork, *, llm: LLMClient | None = None
) -> None:
    """Have a scene described and keep it (background work)."""
    with session_scope(engine) as session:
        clip = session.get(Clip, clip_id)
        if clip is None:
            return
        words, path = _words_of(session, settings, clip), work.path_of(clip)
    if not words.text:
        raise AppError("INVALID_STATE", _NO_WORDS, status=409)
    try:
        scene = work.ask(words.text, llm or _client_for(engine, settings, words.moment_source))
    except LLMUnavailable as exc:
        log.warning("Prompt %s untuk klip %s gagal: %s", path.name, clip_id, exc)
        scene = None
    if scene is None:
        raise AppError("OLLAMA_UNAVAILABLE", work.failure, status=503)
    with session_scope(engine) as session:
        if session.get(Clip, clip_id) is None:
            return
    atomic_write_text(path, scene)


def write_image_prompt(engine: Engine, settings: Settings, clip_id: str, *, llm: LLMClient | None = None) -> None:
    """Describe a background picture the user can have made elsewhere (background work)."""
    write_scene_file(engine, settings, clip_id, SceneWork(
        ask=write_scene, path_of=lambda clip: cover_dir(clip, settings) / SCENE_FILE,
        failure="Prompt gambar gagal dibuat. Coba lagi."), llm=llm)
