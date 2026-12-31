"""Keywords the AI picks from one part of a clip (V25a); only words that are really in the text are kept.

Positions are those of ``tokenize_text(text, language)``. In languages written without spaces that is one per letter, so
the limits below count letters there.
"""
import json
import math
import re
from dataclasses import dataclass

from app.domain.keyword_rules import MARKED_SHARE, TextLine, is_function_word
from app.domain.subtitle_words import tokenize_text
from app.domain.text_marks import word_key
from app.pipeline.llm_json import ask_json, render_prompt
from app.providers.llm import LLMClient

BATCH_LINES = 20
MAX_LINE_WORDS, MAX_TITLE_WORDS = 3, 4
_ATTEMPTS = 2
_CHOICE = re.compile(r"\s*([0-9]{1,4})\s*\|(.*)", re.DOTALL)
_TITLE_RULE = (
    '- "title" holds the strongest 1 or 2 words of the title, at most 4, neighbouring and copied exactly from it. '
    "For \"Harga beras naik tajam\" write \"naik tajam\", not the whole title.\n"
)


class UnreadableAnswer(Exception):
    """The AI answered, but not in the shape that was asked for."""


@dataclass(frozen=True)
class KeywordAnswer:
    lines: dict[int, list[int]]  # line id -> word positions; lines without a keyword are left out
    title: list[int]


def _find_words(text: str, language: str | None, phrase: object, most: int) -> list[int]:
    """Positions of ``phrase`` where it first stands in ``text``; empty when it may not be a keyword."""
    if not isinstance(phrase, str):
        return []
    words = tokenize_text(text, language)
    keys = [word_key(word) for word in words]
    wanted = [word_key(word) for word in tokenize_text(phrase, language)]
    while wanted and not wanted[-1]:  # punctuation around the phrase is not part of it
        wanted.pop()
    while wanted and not wanted[0]:
        wanted.pop(0)
    size = len(wanted)
    if not 1 <= size <= most:
        return []
    start = next((at for at in range(len(keys) - size + 1) if keys[at:at + size] == wanted), None)
    if start is None:
        return []
    found = list(range(start, start + size))
    return [] if all(is_function_word(words[i]) for i in found if keys[i]) else found


def _pick_lines(choices: list, lines: list[TextLine], most: int) -> dict[int, list[int]]:
    """The usable choices; the first one counts when a line is chosen twice."""
    picked: dict[int, list[int]] = {}
    for choice in choices:
        match = _CHOICE.fullmatch(choice) if isinstance(choice, str) else None
        number = int(match[1]) if match else 0
        if match is None or not 1 <= number <= len(lines) or len(picked) == most:
            continue
        line = lines[number - 1]
        if line.id not in picked and (found := _find_words(line.text, line.language, match[2], MAX_LINE_WORDS)):
            picked[line.id] = found
    return picked


def _question(lines: list[TextLine], title: str | None, most: int) -> tuple[str, dict]:
    """The prompt and the shape of its answer."""
    data: dict[str, object] = {"lines": [f"{number}|{line.text}" for number, line in enumerate(lines, start=1)]}
    properties: dict[str, dict] = {"k": {"type": "array", "items": {"type": "string"}, "maxItems": most}}
    shape: dict[str, object] = {"k": ["number|keyword"]}
    if title is not None:
        data = {"title": title, **data}
        properties["title"] = {"type": "string"}
        shape["title"] = "..."
    prompt = render_prompt(
        "pick_keywords",
        most=most,
        title_rule="" if title is None else _TITLE_RULE,
        shape=json.dumps(shape),
        data_json=json.dumps(data, ensure_ascii=False, indent=1),  # last, so nothing is filled in inside the texts
    )
    return prompt, {"type": "object", "properties": properties, "required": list(properties)}


def ask_keywords(lines: list[TextLine], title: str | None, client: LLMClient) -> KeywordAnswer:
    """Ask for the keywords of one part. ``title`` is split into words like the first line; ``None`` leaves it out.

    Raises ``LLMUnavailable`` when the AI cannot be reached and ``UnreadableAnswer`` when it answers in no usable shape.
    """
    asked = [line for line in lines if word_key(line.text)]
    if title is not None and not word_key(title):
        title = None
    if not asked and title is None:
        return KeywordAnswer({}, [])
    share, of = MARKED_SHARE
    most = max(1, math.ceil(len(asked) * share / of))
    answer = ask_json(client, *_question(asked, title, most), _ATTEMPTS)
    if answer is None or not isinstance(answer.get("k"), list):
        raise UnreadableAnswer("jawaban AI bukan daftar kata kunci")
    language = lines[0].language if lines else None
    title_words = [] if title is None else _find_words(title, language, answer.get("title"), MAX_TITLE_WORDS)
    return KeywordAnswer(_pick_lines(answer["k"], asked, most), title_words)
