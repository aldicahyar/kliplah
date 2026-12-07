"""Extend candidate clip bounds to complete sentence/topic units without exceeding max_sec."""
from functools import lru_cache
import json
from pathlib import Path

from app.core.models import Candidate, Transcript
from app.domain.ranges import SourceMap

_DATA_PATH = Path(__file__).resolve().parents[1] / "data" / "connectives.json"
_LEADING_WRAP = "\"'“”‘’«»()[]"
_TRAILING_WRAP = "\"'“”‘’«»()[] "
_WORD_STRIP = ".,!?;:\"'“”‘’()[]"
MAX_EXTEND_PER_SIDE = 3


@lru_cache(maxsize=1)
def _load_connectives() -> dict[str, dict[str, frozenset[str]]]:
    raw = json.loads(_DATA_PATH.read_text(encoding="utf-8"))
    out: dict[str, dict[str, frozenset[str]]] = {}
    for lang, groups in raw.items():
        out[lang.lower()] = {
            "start_markers": frozenset(m.strip().lower() for m in groups.get("start_markers", []) if m.strip()),
            "end_markers": frozenset(m.strip().lower() for m in groups.get("end_markers", []) if m.strip()),
        }
    return out


def span_candidate(t: Transcript, c: Candidate, s: int, e: int) -> Candidate:
    """Return a copy of `c` updated to sentence range `[s, e]` and its timestamps."""
    return c.model_copy(
        update={
            "start_sentence": s,
            "end_sentence": e,
            "start": t.sentences[s].start,
            "end": t.sentences[e].end,
        }
    )


def _starts_lowercase(text: str) -> bool:
    stripped = (text or "").lstrip().lstrip(_LEADING_WRAP).lstrip()
    if not stripped:
        return False
    ch = stripped[0]
    return ch.isalpha() and ch.islower()


def _ends_with(text: str, chars: tuple[str, ...]) -> bool:
    stripped = (text or "").rstrip(_TRAILING_WRAP)
    return bool(stripped) and stripped[-1] in chars


def _ends_closed(text: str) -> bool:
    return _ends_with(text, (".", "?", "!"))


def _starts_with_marker(text: str, markers: frozenset[str]) -> bool:
    if not markers:
        return False
    stripped = (text or "").lstrip().lstrip(_LEADING_WRAP).lstrip()
    words = [w.strip(_WORD_STRIP).lower() for w in stripped.split()[:3]]
    words = [w for w in words if w]
    for k in (1, 2, 3):
        if len(words) >= k and " ".join(words[:k]) in markers:
            return True
    return False


def complete_bounds(
    c: Candidate,
    t: Transcript,
    max_sec: int,
    boundaries: list[int],
    source_map: SourceMap | None = None,
) -> Candidate:
    """Expand `c` backward then forward to avoid mid-sentence or mid-thought cuts.

    Never trims, never exceeds `max_sec`, never crosses `boundaries` or `source_map` ranges,
    and adds at most 3 sentences per side.
    """
    sents = t.sentences
    s, e = c.start_sentence, c.end_sentence
    if not sents or not (0 <= s <= e < len(sents)):
        return c

    lang = (t.language or "id").strip().lower()
    markers = _load_connectives().get(lang, {})
    start_markers = markers.get("start_markers", frozenset())
    end_markers = markers.get("end_markers", frozenset())
    boundary_set = set(boundaries)

    def can_step(ns: int, ne: int) -> bool:
        if not (0 <= ns <= ne < len(sents)):
            return False
        if sents[ne].end - sents[ns].start > max_sec:
            return False
        return source_map is None or source_map.locate_span(sents[ns].start, sents[ne].end) is not None

    back = 0
    while back < MAX_EXTEND_PER_SIDE and s > 0:
        if s in boundary_set:
            break
        cur = sents[s].text
        prev = sents[s - 1].text
        if not (_starts_with_marker(cur, start_markers) or _starts_lowercase(cur) or not _ends_closed(prev)):
            break
        if not can_step(s - 1, e):
            break
        s -= 1
        back += 1

    fwd = 0
    while fwd < MAX_EXTEND_PER_SIDE and e < len(sents) - 1:
        if (e + 1) in boundary_set:
            break
        cur = sents[e].text
        nxt = sents[e + 1].text
        if not (
            _starts_with_marker(nxt, end_markers)
            or _starts_lowercase(nxt)
            or not _ends_closed(cur)
            or _ends_with(cur, ("?",))
        ):
            break
        if not can_step(s, e + 1):
            break
        e += 1
        fwd += 1

    return span_candidate(t, c, s, e) if (s, e) != (c.start_sentence, c.end_sentence) else c
