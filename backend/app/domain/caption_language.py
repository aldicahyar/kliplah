"""Language of one subtitle line, which decides how its text is split into words and joined again.

A project has two languages, and one clip can mix them: translated lines are in the target language,
while lines whose translation failed stay in the source language. Same rules as
``frontend/src/editor/captionLanguage.ts`` (``shared/caption_language_cases.json``).
"""
from dataclasses import dataclass

TRANSLATED_SOURCE = "translated"


@dataclass(frozen=True)
class CaptionLanguages:
    source: str | None = None
    target: str | None = None


def text_language(line_source: str, languages: CaptionLanguages) -> str | None:
    """Return the language of a line's ``text``."""
    if line_source == TRANSLATED_SOURCE:
        return languages.target or languages.source
    return languages.source or languages.target


def title_language(subtitles: list[dict], languages: CaptionLanguages) -> str | None:
    """A title has no language of its own: it is split into words like the first subtitle line."""
    return text_language(subtitles[0].get("source") or "whisper", languages) if subtitles else None


def shown_language(
    line_source: str,
    text_original: str | None,
    language_mode: str,
    languages: CaptionLanguages,
) -> str | None:
    """Return the language of the main text drawn for a line; ``original`` mode falls back to ``text``."""
    if language_mode == "original" and text_original and text_original.strip():
        return languages.source or languages.target
    return text_language(line_source, languages)
