"""Keyword suggestions (V25a) from the texts open in the editor; nothing is stored."""
from collections import Counter
from dataclasses import dataclass

from sqlalchemy import Engine
from sqlmodel import select

from app.db.engine import session_scope
from app.db.tables import Clip
from app.domain.keyword_rules import TextLine, pick_keywords, pick_title_word
from app.domain.text_marks import word_key
from app.services import clips
from app.services._common import err


@dataclass(frozen=True)
class KeywordSuggestion:
    lines: dict[int, list[int]]  # line id -> word positions; lines without a keyword are left out
    title: list[int]


def _clip_words(subtitles: list[dict]) -> set[str]:
    return {key for line in subtitles for word in line.get("text", "").split() if (key := word_key(word))}


def word_counts(engine: Engine, clip_id: str) -> tuple[dict[str, int], int]:
    """In how many other clips each word is used, and how many other clips there are."""
    with session_scope(engine) as s:
        rows = s.exec(select(Clip.subtitles).where(Clip.id != clip_id)).all()
    counts: Counter[str] = Counter()
    for subtitles in rows:
        counts.update(_clip_words(subtitles or []))
    return dict(counts), len(rows)


def check_line_ids(lines: list[TextLine]) -> None:
    """Refuse two lines with one id: an answer per id could not tell them apart."""
    if len({line.id for line in lines}) != len(lines):
        raise err("VALIDATION", "Id baris tidak boleh sama.")


def suggest_keywords(engine: Engine, clip_id: str, lines: list[TextLine], hook_text: str) -> KeywordSuggestion:
    """Marks for ``lines`` and the title, which is split into words like the first line."""
    check_line_ids(lines)
    clips.get_clip(engine, clip_id)
    known, clip_count = word_counts(engine, clip_id)
    title = TextLine(id=0, text=hook_text, language=lines[0].language if lines else None)
    return KeywordSuggestion(pick_keywords(lines, known, clip_count), pick_title_word(title, known, clip_count))
