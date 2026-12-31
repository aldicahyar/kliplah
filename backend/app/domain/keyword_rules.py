"""Keywords picked by rules alone (V25a): rare words, numbers and names stand out. Pure, so the answer is instant.

Positions are those of ``tokenize_text(text, language)``, like every word mark; see ``app/domain/text_marks.py``.
"""
import math
import re
from collections.abc import Iterator, Mapping
from dataclasses import dataclass

from app.domain.keyword_words import CONTRACTION_ENDINGS, FUNCTION_ENDINGS, FUNCTION_WORDS, NUMBER_WORDS
from app.domain.subtitle_words import tokenize_text
from app.domain.text_marks import word_key
from app.pipeline.words import NO_SPACE_LANGUAGES, _base_language

MIN_WORD_CHARS = 3  # shorter words are only picked when they hold a digit
LENGTH_WEIGHT = 0.1
LENGTH_CAP = 10
NUMBER_BONUS = 3.0
CAPITAL_BONUS = 1.5
MARKED_SHARE = (2, 5)  # at most 2 of 5 lines
REPEATED = "2"  # short for a word said twice: "sama2"
_SENTENCE_ENDS = (".", "?", "!", "\u2026")
_APOSTROPHES = re.compile("['\u2019]")
_JOINTS = re.compile(r"[-/\u2010-\u2014]")  # "sama-sama", "dan/atau"
_CLOSERS = "\"'\u201d\u2019)]"  # may follow the full stop


@dataclass(frozen=True)
class TextLine:
    id: int
    text: str
    language: str | None


@dataclass(frozen=True)
class _Pick:
    line: int  # place in the list of lines
    word: int
    value: float


def has_word_spaces(language: str | None) -> bool:
    """Whether words can be told apart; without spaces every letter would be a word."""
    return _base_language(language) not in NO_SPACE_LANGUAGES


def _is_function_key(key: str) -> bool:
    if key in FUNCTION_WORDS or (key.endswith(REPEATED) and key.removesuffix(REPEATED) in FUNCTION_WORDS):
        return True
    # Short words do not count here: "sikah" is not "si" with an ending.
    return any(key.endswith(end) and len(key) - len(end) >= MIN_WORD_CHARS and key[:-len(end)] in FUNCTION_WORDS
               for end in FUNCTION_ENDINGS)


def _is_function_contraction(word: str) -> bool:
    """Judged by the apostrophe: "he'll" is a function word while "hell" is not."""
    parts = [key for part in _APOSTROPHES.split(word) if (key := word_key(part))]
    if len(parts) != 2:
        return False
    base, ending = parts
    return (ending == "t" and base.endswith("n")) or (ending in CONTRACTION_ENDINGS and base in FUNCTION_WORDS)


def is_function_word(word: str) -> bool:
    """Whether ``word``, as written in a line, only holds a sentence together and says nothing on its own."""
    if _is_function_key(word_key(word)) or _is_function_contraction(word):
        return True
    parts = [key for part in _JOINTS.split(word) if (key := word_key(part))]
    return len(parts) > 1 and all(_is_function_key(key) for key in parts)


def _ends_sentence(word: str) -> bool:
    return word.rstrip(_CLOSERS).endswith(_SENTENCE_ENDS)


def _word_value(word: str, starts_sentence: bool, known: Mapping[str, int], clip_count: int) -> float | None:
    """How much ``word`` stands out, or ``None`` when it may not be picked."""
    key = word_key(word)
    has_digit = any(ch.isdigit() for ch in key)
    if is_function_word(word) or (len(key) < MIN_WORD_CHARS and not has_digit):
        return None
    value = math.log((clip_count + 1) / (known.get(key, 0) + 1)) + min(len(key), LENGTH_CAP) * LENGTH_WEIGHT
    if has_digit or key in NUMBER_WORDS:
        value += NUMBER_BONUS
    first_letter = next((ch for ch in word if ch.isalnum()), "")
    if first_letter.isupper() and not starts_sentence:
        value += CAPITAL_BONUS
    return value


def _best_words(lines: list[TextLine], known: Mapping[str, int], clip_count: int) -> Iterator[_Pick]:
    """The best word of every line that has one; the first of equal words."""
    starts_sentence = True
    for at, line in enumerate(lines):
        best: _Pick | None = None
        can_pick = has_word_spaces(line.language)
        for i, word in enumerate(tokenize_text(line.text, line.language)):
            value = _word_value(word, starts_sentence, known, clip_count) if can_pick else None
            if value is not None and (best is None or value > best.value):
                best = _Pick(at, i, value)
            # A dash or an emoji in front of the first word does not start the sentence.
            starts_sentence = _ends_sentence(word) or (starts_sentence and not word_key(word))
        if best:
            yield best


def pick_keywords(lines: list[TextLine], known: Mapping[str, int], clip_count: int) -> dict[int, list[int]]:
    """Line id -> marked word positions. ``known`` says how many of ``clip_count`` other clips have a word."""
    share, of = MARKED_SHARE
    most = max(1, len(lines) * share // of)
    chosen: dict[int, _Pick] = {}
    for pick in sorted(_best_words(lines, known, clip_count), key=lambda pick: (-pick.value, pick.line)):
        if len(chosen) == most:
            break
        if pick.line - 1 not in chosen and pick.line + 1 not in chosen:
            chosen[pick.line] = pick
    return {lines[at].id: [chosen[at].word] for at in sorted(chosen)}


def pick_title_word(title: TextLine, known: Mapping[str, int], clip_count: int) -> list[int]:
    """Position of the word that stands out most in a title, or nothing."""
    return [pick.word for pick in _best_words([title], known, clip_count)]
