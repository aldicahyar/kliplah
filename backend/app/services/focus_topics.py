from __future__ import annotations

import functools
from collections import Counter, defaultdict
from collections.abc import Sequence
from pathlib import Path

from app.core.models import Word

MAX_TOPICS = 6
SEGMENT_SEC = 300
NO_SPACE_LANGS: frozenset[str] = frozenset({"ja", "zh", "th", "lo", "km", "my"})

_DATA_DIR = Path(__file__).resolve().parent.parent / "data"


def lang_base(code: str | None) -> str | None:
    """Return the lowercase base language subtag (e.g. 'en-US' -> 'en')."""
    if not code:
        return None
    cleaned = code.strip().lower()
    if not cleaned:
        return None
    base = cleaned.split("-")[0].split("_")[0]
    return base or None


@functools.cache
def _load_stopwords() -> frozenset[str]:
    words: set[str] = set()
    for filename in ("stopwords_id.txt", "stopwords_focus.txt"):
        path = _DATA_DIR / filename
        if path.exists():
            words.update(path.read_text(encoding="utf-8").split())
    return frozenset(words)


def _is_valid_token(token: str, stopwords: frozenset[str]) -> bool:
    if token in stopwords:
        return False
    if token.isascii():
        return len(token) >= 3
    return len(token) >= 2


def focus_topics(words: Sequence[Word]) -> list[str]:
    """Extract up to MAX_TOPICS representative topic phrases across video segments."""
    tokens: list[tuple[float, str]] = []
    for word in words:
        cleaned = "".join(c for c in word.w.lower() if c.isalpha())
        if cleaned:
            tokens.append((word.start, cleaned))
    if not tokens:
        return []

    stopwords = _load_stopwords()
    duration = tokens[-1][0]

    unigrams = Counter(w for _, w in tokens if _is_valid_token(w, stopwords))
    bigrams: dict[str, list[float]] = defaultdict(list)
    for i in range(len(tokens) - 1):
        a, b = tokens[i][1], tokens[i + 1][1]
        if _is_valid_token(a, stopwords) and _is_valid_token(b, stopwords) and a != b:
            bigrams[f"{a} {b}"].append(tokens[i][0])

    segment_count = max(1, min(MAX_TOPICS, round(duration / SEGMENT_SEC)))
    picked: list[tuple[float, str]] = []
    used_words: set[str] = set()

    for k in range(segment_count):
        lo = k * duration / segment_count
        hi = (k + 1) * duration / segment_count if duration > 0 else 1.0
        candidates: list[tuple[float, str, float]] = []

        for phrase, timestamps in bigrams.items():
            in_seg = sum(1 for t in timestamps if lo <= t < hi)
            if len(timestamps) >= 2 and in_seg >= 2:
                first_in_seg = min(t for t in timestamps if lo <= t < hi)
                candidates.append((100 + in_seg + len(timestamps), phrase, first_in_seg))

        seg_counts = Counter(
            w for t, w in tokens if lo <= t < hi and _is_valid_token(w, stopwords)
        )
        for w, count in seg_counts.items():
            if count >= 3:
                ext = [
                    q
                    for q, timestamps in bigrams.items()
                    if len(timestamps) >= 2
                    and w in q.split()
                    and any(lo <= t < hi for t in timestamps)
                ]
                phrase = max(ext, key=lambda q: len(bigrams[q])) if ext else w
                first_in_seg = min(t for t, x in tokens if x == w and lo <= t < hi)
                candidates.append((count * count / unigrams[w], phrase, first_in_seg))

        candidates.sort(reverse=True)
        for _score, phrase, t0 in candidates:
            phrase_words = set(phrase.split())
            if not (phrase_words & used_words):
                picked.append((t0, phrase))
                used_words |= phrase_words
                break

    for phrase, timestamps in sorted(bigrams.items(), key=lambda kv: -len(kv[1])):
        if len(picked) >= MAX_TOPICS:
            break
        phrase_words = set(phrase.split())
        if len(timestamps) >= 3 and not (phrase_words & used_words):
            picked.append((timestamps[0], phrase))
            used_words |= phrase_words

    return [phrase[0].upper() + phrase[1:] for _, phrase in sorted(picked)]
