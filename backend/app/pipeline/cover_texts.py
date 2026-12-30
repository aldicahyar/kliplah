"""Words for a cover: ask the AI, keep what follows the rules, and describe a background picture."""
import json
import logging
import math
import re
import unicodedata
from dataclasses import dataclass

from app.domain.cover import COVER_LIMITS
from app.domain.subtitle_words import tokenize_text
from app.pipeline.clip_materials import censor_profanity
from app.pipeline.llm_json import RETRY_SUFFIX, ask_json, parse_llm_json, render_prompt
from app.pipeline.words import join_words
from app.providers.llm import LLMClient, LLMUnavailable

log = logging.getLogger(__name__)

ENOUGH_MAIN_TEXTS = 3
MAIN_TEXTS_PER_RUN, SMALL_TEXTS_PER_RUN = 5, 3
CHARS_PER_WORD = 3  # in languages written without spaces
MAX_SCENE_CHARS = 600
_ATTEMPTS = 2

_APOSTROPHE = re.compile(r"(?<=\w)['’](?=\w)")
_FORBIDDEN_CHARS = frozenset("#\"'`“”„«»‘’‚‹›「」『』")

_TEXTS_SCHEMA = {
    "type": "object",
    "properties": {
        "main": {"type": "array", "items": {"type": "string"}},
        "small": {"type": "array", "items": {"type": "string"}},
    },
    "required": ["main", "small"],
}
_SCENE_SCHEMA = {"type": "object", "properties": {"scene": {"type": "string"}}, "required": ["scene"]}
_IMAGE_RULES = (
    "Natural photo look, realistic light. No text, letters, logos or watermarks. "
    "No people, faces or recognizable persons."
)


@dataclass(frozen=True)
class TextRules:
    min_words: int
    max_words: int
    max_chars: int


MAIN_RULES = TextRules(2, 4, COVER_LIMITS["text"])
SMALL_RULES = TextRules(1, 6, COVER_LIMITS["small_text"])


@dataclass(frozen=True)
class CoverTexts:
    main: tuple[str, ...]
    small: tuple[str, ...]


def text_key(text: str) -> str:
    """``text`` without case and punctuation, to recognise the same words."""
    return " ".join("".join(ch if ch.isalnum() else " " for ch in text.casefold()).split())


def _joins_without_spaces(language: str | None) -> bool:
    return join_words(["a", "b"], language) == "ab"


def _word_count(text: str, language: str | None) -> int:
    """Words of ``text``; without spaces every few characters count as one, so a whole sentence is not one word."""
    tokens = tokenize_text(text, language)
    return math.ceil(len(tokens) / CHARS_PER_WORD) if _joins_without_spaces(language) else len(tokens)


def _follows_rules(text: str, rules: TextRules, language: str | None) -> bool:
    bare = _APOSTROPHE.sub("", text)
    return (
        rules.min_words <= _word_count(text, language) <= rules.max_words
        and len(text) <= rules.max_chars
        and text.count("!") <= 1
        and not any(ch in _FORBIDDEN_CHARS or unicodedata.category(ch) == "So" for ch in bare)  # So: emoji and symbols
    )


def pick_texts(raw: object, rules: TextRules, forbidden: set[str], language: str | None, limit: int) -> list[str]:
    """Usable texts from an AI answer. ``forbidden`` holds the ``text_key`` of everything already known."""
    if not isinstance(raw, list):
        return []
    seen, picked = set(forbidden), []
    for item in raw:
        if not isinstance(item, str) or len(picked) == limit:
            continue
        text = censor_profanity(" ".join(item.split()).rstrip(".,;:"))
        key = text_key(text)
        if key and key not in seen and _follows_rules(text, rules, language):
            seen.add(key)
            picked.append(text)
    return picked


def write_cover_texts(
    clip_text: str, hook: str, titles: list[str], forbidden: set[str], language: str | None, llm: LLMClient
) -> CoverTexts:
    """Ask once, and once more when fewer than three main texts are usable."""
    prompt = render_prompt(
        "write_cover",
        hook_json=json.dumps(hook, ensure_ascii=False),
        titles_json=json.dumps(titles, ensure_ascii=False),
        clip_text_json=json.dumps(clip_text, ensure_ascii=False),
    )
    main: list[str] = []
    small: list[str] = []
    for attempt in range(_ATTEMPTS):
        try:
            answer = parse_llm_json(llm.complete_json(prompt + (RETRY_SUFFIX if attempt else ""), _TEXTS_SCHEMA)) or {}
        except LLMUnavailable as exc:
            if not main:
                raise
            log.warning("Permintaan teks sampul kedua gagal, hasil pertama dipakai: %s", exc)
            break
        known = forbidden | {text_key(text) for text in (*main, *small)}
        main += pick_texts(answer.get("main"), MAIN_RULES, known, language, MAIN_TEXTS_PER_RUN - len(main))
        known |= {text_key(text) for text in main}
        small += pick_texts(answer.get("small"), SMALL_RULES, known, language, SMALL_TEXTS_PER_RUN - len(small))
        if len(main) >= ENOUGH_MAIN_TEXTS:
            break
    return CoverTexts(tuple(main), tuple(small))


def fallback_text(hook: str, clip_text: str, forbidden: set[str], language: str | None) -> str | None:
    """The first words of the hook, else of the clip, when the AI has nothing to offer."""
    size = MAIN_RULES.max_words * (CHARS_PER_WORD if _joins_without_spaces(language) else 1)
    openings = [join_words(tokenize_text(text, language)[:size], language) for text in (hook, clip_text)]
    return next(iter(pick_texts(openings, MAIN_RULES, forbidden, language, 1)), None)


def write_scene(
    clip_text: str, llm: LLMClient, template: str = "write_cover_image", **values: str
) -> str | None:
    """A description of a background picture, or of what ``template`` asks for with ``values`` filled in; ``None``
    when the AI gives no usable one."""
    prompt = render_prompt(template, **values, clip_text_json=json.dumps(clip_text, ensure_ascii=False))
    answer = ask_json(llm, prompt, _SCENE_SCHEMA, _ATTEMPTS)
    scene = answer.get("scene") if answer is not None else None
    return " ".join(scene.split())[:MAX_SCENE_CHARS] or None if isinstance(scene, str) else None


def image_prompt(scene: str, aspect: str) -> str:
    """``scene`` with the rules every picture must follow; these never depend on the AI."""
    return f"{' '.join(scene.split()).rstrip('.')}. {_IMAGE_RULES} Aspect ratio {aspect}."
