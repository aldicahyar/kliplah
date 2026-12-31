"""Word marks of a subtitle line or a title (V25a): which words stand out in the video.

A mark points at a position in ``tokenize_text(text, language)``, so it has to move whenever the text, its split into
lines, or its language changes. ``shared/text_mark_cases.json`` holds the cases the editor follows as well.
"""
import math
import unicodedata
from collections.abc import Callable
from typing import Annotated, Literal, NamedTuple

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, StrictInt, TypeAdapter
from pydantic_core import PydanticCustomError

from app.core.errors import AppError
from app.domain.caption_language import CaptionLanguages, text_language
from app.domain.subtitle_words import spread_words, tokenize_text, words_match_text

_EPS_S = 1e-3
MIN_COLOR_SHARE = 0.5  # part of the shorter line that must be shared to pass on a color


class TextMark(BaseModel):
    """One marked word: its position in the tokenized text, and who marked it."""

    model_config = ConfigDict(extra="forbid")

    i: StrictInt = Field(ge=0)
    by: Literal["auto", "user"] = "auto"


def checked_marks(marks: list[TextMark]) -> list[TextMark]:
    """Return the marks in word order; two marks on one word are rejected."""
    if len({mark.i for mark in marks}) != len(marks):
        raise PydanticCustomError("duplicate_mark",
                                  "Tanda kata kunci tidak boleh menunjuk kata yang sama dua kali.")
    return sorted(marks, key=lambda mark: mark.i)


_MARK_LIST = TypeAdapter(Annotated[list[TextMark], AfterValidator(checked_marks)])


def normalize_marks(raw: object) -> list[dict]:
    """Validate marks from a request and return them as stored."""
    return [mark.model_dump() for mark in _MARK_LIST.validate_python(raw)]


def check_marks_fit(text: str, marks: list[dict], language: str | None, what: str) -> None:
    """Refuse marks behind the last word of ``text``; ``what`` names the text in the message."""
    if marks and max(mark["i"] for mark in marks) >= len(tokenize_text(text, language)):
        raise AppError("VALIDATION", f"Tanda kata kunci di {what} menunjuk kata yang tidak ada.")


# ---------- phrases ----------

def keyword_phrases(marks: list[int]) -> list[tuple[int, int]]:
    """Join neighbouring marked positions into ``(start, end)`` phrases; ``end`` is exclusive."""
    phrases: list[tuple[int, int]] = []
    for i in sorted(set(marks)):
        if phrases and phrases[-1][1] == i:
            phrases[-1] = (phrases[-1][0], i + 1)
        else:
            phrases.append((i, i + 1))
    return phrases


# ---------- edited text ----------

def word_key(word: str) -> str:
    """``word`` in lower case with only its letters (and their accents) and digits; may be empty."""
    return "".join(ch for ch in word.lower() if unicodedata.category(ch)[0] in "LMN")


def _word_key(word: str) -> str:
    """``word`` without case and punctuation; a word of punctuation only stays as it is."""
    return word_key(word) or word


def _paired_words(old: list[str], new: list[str]) -> dict[int, int]:
    """Old position -> new position of the words in the longest common subsequence."""
    lengths = [[0] * (len(new) + 1) for _ in range(len(old) + 1)]
    for i in reversed(range(len(old))):
        for j in reversed(range(len(new))):
            same = old[i] == new[j]
            lengths[i][j] = 1 + lengths[i + 1][j + 1] if same else max(lengths[i + 1][j], lengths[i][j + 1])
    pairs: dict[int, int] = {}
    i = j = 0
    while i < len(old) and j < len(new):
        if old[i] == new[j]:
            pairs[i] = j
            i, j = i + 1, j + 1
        elif lengths[i + 1][j] >= lengths[i][j + 1]:
            i += 1
        else:
            j += 1
    return pairs


def carry_marks(old_text: str, new_text: str, marks: list[dict], language: str | None) -> list[dict]:
    """Marks for ``new_text``: same positions while the word count stays, otherwise they follow the kept words."""
    if not marks or old_text == new_text:
        return marks
    old, new = tokenize_text(old_text, language), tokenize_text(new_text, language)
    if len(old) == len(new):
        return [mark for mark in marks if mark["i"] < len(new)]
    pairs = _paired_words([_word_key(word) for word in old], [_word_key(word) for word in new])
    return [{**mark, "i": pairs[mark["i"]]} for mark in marks if mark["i"] in pairs]


# ---------- positions in the letters ----------

def _word_spans(text: str, language: str | None) -> list[tuple[int, int]]:
    """Range of every word in ``text`` without its spaces."""
    spans: list[tuple[int, int]] = []
    at = 0
    for word in tokenize_text(text, language):
        spans.append((at, at + len(word)))
        at += len(word)
    return spans


def mark_char_ranges(text: str, marks: list[int], language: str | None) -> list[tuple[int, int]]:
    """Ranges of the marked words in ``text`` without its spaces; neighbouring words form one range."""
    spans = _word_spans(text, language)
    ranges: list[tuple[int, int]] = []
    for start, end in (spans[i] for i in sorted(marks) if i < len(spans)):
        if ranges and ranges[-1][1] == start:
            start = ranges.pop()[0]
        ranges.append((start, end))
    return ranges


def remark_for_language(text: str, marks: list[dict], old: str | None, new: str | None) -> list[dict]:
    """The same letters marked after the language of ``text``, and so its split into words, changed."""
    old_spans, new_spans = _word_spans(text, old), _word_spans(text, new)
    marked = [mark for mark in marks if mark["i"] < len(old_spans)]
    if old_spans == new_spans:
        return marked
    out: list[dict] = []
    for i, (start, end) in enumerate(new_spans):
        makers = {mark["by"] for mark in marked if old_spans[mark["i"]][0] < end and old_spans[mark["i"]][1] > start}
        if makers:
            out.append({"i": i, "by": "user" if "user" in makers else "auto"})
    return out


# ---------- rebuilt lines ----------

_Span = tuple[float, float]


class _TimedWord(NamedTuple):
    line: int
    i: int
    key: str
    span: _Span


def _span(item: dict) -> _Span:
    return item["start"], item["end"]


def _shared_time(a: _Span, b: _Span) -> float:
    """Seconds ``a`` and ``b`` share; negative is the gap between them."""
    return min(a[1], b[1]) - max(a[0], b[0])


def _timed_words(lines: list[dict], languages: CaptionLanguages) -> list[_TimedWord]:
    """Words of all lines with their time: the measured one when it belongs to the text, else spread evenly."""
    out: list[_TimedWord] = []
    for at, line in enumerate(lines):
        language = text_language(line.get("source") or "whisper", languages)
        tokens, words = tokenize_text(line["text"], language), line.get("words") or []
        if not words_match_text(words, line["text"], language):
            words = spread_words(tokens, line["start"], line["end"])
        out += [_TimedWord(at, i, _word_key(token), _span(word)) for i, (token, word) in enumerate(zip(tokens, words))]
    return out


def _seconds(span: _Span) -> range:
    """Whole seconds ``span`` touches."""
    return range(math.floor(span[0]), math.floor(span[1]) + 1)


def _spoken_together(old: list[_TimedWord], new: list[_TimedWord]) -> dict[int, int]:
    """Old position -> new position of equal words that share time, the most shared time first."""
    # Looked up by text and second: comparing every word with every other takes seconds in a long clip.
    spoken: dict[tuple[str, int], list[int]] = {}
    for b, word in enumerate(new):
        for second in _seconds(word.span):
            spoken.setdefault((word.key, second), []).append(b)
    near = {(a, b) for a, word in enumerate(old) for second in _seconds(word.span)
            for b in spoken.get((word.key, second), ())}
    candidates = sorted(
        (-shared, a, b) for a, b in near if (shared := _shared_time(old[a].span, new[b].span)) > _EPS_S
    )
    pairs: dict[int, int] = {}
    taken: set[int] = set()
    for _, a, b in candidates:
        if a not in pairs and b not in taken:
            pairs[a] = b
            taken.add(b)
    return pairs


def _same_ends(old_count: int, new_count: int, is_same: Callable[[int, int], bool]) -> dict[int, int]:
    """Old position -> new position of the equal words at the start and at the end of two texts.

    Words that fit both ends stay out: when one of two twins was removed, only its time tells which one.
    """
    shorter = min(old_count, new_count)
    front = next((i for i in range(shorter) if not is_same(i, i)), shorter)
    back = next((i for i in range(shorter) if not is_same(old_count - 1 - i, new_count - 1 - i)), shorter)
    unclear = max(0, front + back - shorter)
    pairs = {i: i for i in range(front - unclear)}
    pairs.update((old_count - 1 - i, new_count - 1 - i) for i in range(back - unclear))
    return pairs


def _add_neighbours(pairs: dict[int, int], is_same: Callable[[int, int], bool]) -> None:
    """Pair equal words directly beside a pair as well, and the ones beside those.

    Spread times can miss each other although the text is the same.
    """
    taken = set(pairs.values())
    queue = list(pairs.items())
    for a, b in queue:  # grows while pairs are found
        for x, y in ((a - 1, b - 1), (a + 1, b + 1)):
            if x not in pairs and y not in taken and is_same(x, y):
                pairs[x] = y
                taken.add(y)
                queue.append((x, y))


def _pair_changed_text(
    old: list[_TimedWord], new: list[_TimedWord], is_same: Callable[[int, int], bool]
) -> dict[int, int]:
    """Old position -> new position: the equal ends in order, the changed middle by time."""
    pairs = _same_ends(len(old), len(new), is_same)
    used = set(pairs.values())
    rest_old = [a for a in range(len(old)) if a not in pairs]
    rest_new = [b for b in range(len(new)) if b not in used]
    by_time = _spoken_together([old[a] for a in rest_old], [new[b] for b in rest_new])
    pairs.update((rest_old[a], rest_new[b]) for a, b in by_time.items())
    _add_neighbours(pairs, is_same)
    return pairs


def _carried_marks(old: list[dict], new: list[dict], languages: CaptionLanguages) -> dict[int, list[dict]]:
    """New line index -> marks. Unmarked old words claim their new word too, so a mark does not jump to a twin."""
    makers = {(at, mark["i"]): mark["by"] for at, line in enumerate(old) for mark in line.get("marks") or []}
    if not makers:
        return {}
    old_words, new_words = _timed_words(old, languages), _timed_words(new, languages)

    def is_same(a: int, b: int) -> bool:
        """Equal words in lines that share time; positions outside the text match nothing."""
        if not (0 <= a < len(old_words) and 0 <= b < len(new_words)) or old_words[a].key != new_words[b].key:
            return False
        return _shared_time(_span(old[old_words[a].line]), _span(new[new_words[b].line])) > _EPS_S

    if [word.key for word in old_words] == [word.key for word in new_words]:
        pairs = {at: at for at in range(len(old_words))}  # only cut elsewhere: no guessing by time
    else:
        pairs = _pair_changed_text(old_words, new_words, is_same)
    out: dict[int, list[dict]] = {}
    for a, b in sorted(pairs.items(), key=lambda pair: pair[1]):
        maker = makers.get(old_words[a][:2])
        if maker is not None:
            out.setdefault(new_words[b].line, []).append({"i": new_words[b].i, "by": maker})
    return out


def _carried_colors(old: list[dict], new: list[dict]) -> dict[int, str]:
    """New line index -> color.

    A new line takes the color, or none, of the old line it shares the most time with. A color without a place then
    goes to the line it shares the most time with, if that has no color. Both need ``MIN_COLOR_SHARE`` of the shorter
    line to be shared. When two colors melt into one new line, one of them is lost.
    """
    shared = {(a, b): round(_shared_time(_span(old_line), _span(new_line)), 3)
              for a, old_line in enumerate(old) for b, new_line in enumerate(new)}

    def is_enough(a: int, b: int) -> bool:
        shorter = min(end - start for start, end in (_span(old[a]), _span(new[b])))
        return shared[a, b] > 0 and shared[a, b] >= round(shorter * MIN_COLOR_SHARE, 3)

    out: dict[int, str] = {}
    placed: set[int] = set()
    for b in range(len(new)):
        # On a tie the line without a color wins: the color still finds its own best line below.
        best = max(range(len(old)), key=lambda a: (shared[a, b], not old[a].get("color")), default=None)
        if best is not None and old[best].get("color") and is_enough(best, b):
            out[b] = old[best]["color"]
            placed.add(best)
    for a in sorted((a for a in range(len(old)) if old[a].get("color") and a not in placed),
                    key=lambda a: -max((shared[a, b] for b in range(len(new))), default=0)):
        best = max(range(len(new)), key=lambda b: shared[a, b], default=None)
        if best is not None and best not in out and is_enough(a, best):
            out[best] = old[a]["color"]
    return out


def carry_line_looks(old: list[dict], new: list[dict], languages: CaptionLanguages) -> list[dict]:
    """Copies of the rebuilt lines ``new`` with the marks and colors of ``old``, which may be cut elsewhere."""
    marks, colors = _carried_marks(old, new, languages), _carried_colors(old, new)
    return [
        {**line, **({"marks": marks[at]} if at in marks else {}), **({"color": colors[at]} if at in colors else {})}
        for at, line in enumerate(new)
    ]
