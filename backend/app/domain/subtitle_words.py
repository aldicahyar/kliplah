"""Pure helpers to keep per-word timings in sync when subtitle lines are edited (spec 5.2)."""
import copy

from app.pipeline.words import NO_SPACE_LANGUAGES, _base_language

_EPS = 1e-6


def _r(t: float) -> float:
    return round(t, 3) + 0.0


def tokenize_text(text: str, language: str | None = None) -> list[str]:
    """Split subtitle text into word tokens using the same language rule as line building."""
    if _base_language(language) in NO_SPACE_LANGUAGES:
        return [ch for ch in text if not ch.isspace()]
    return text.split()


def words_match_text(words: list[dict] | list, text: str, language: str | None = None) -> bool:
    """Return True when ``words`` is non-empty, has no ``approx`` entries, and matches token count."""
    if not words:
        return False
    tokens = tokenize_text(text, language)
    if len(words) != len(tokens):
        return False
    for w in words:
        approx = w.get("approx", False) if isinstance(w, dict) else getattr(w, "approx", False)
        if approx:
            return False
    return True


def spread_words(tokens: list[str], start: float, end: float) -> list[dict]:
    """Words of ``tokens`` with equal, estimated times between ``start`` and ``end``."""
    if not tokens:
        return []
    n = len(tokens)
    step = (end - start) / n
    out: list[dict] = []
    for i, tok in enumerate(tokens):
        ws = _r(start + i * step)
        we = _r(end if i == n - 1 else start + (i + 1) * step)
        out.append({"w": tok, "start": ws, "end": we, "prob": None, "approx": True})
    return out


def _valid_sent_words(words: list[dict], token_count: int, line_start: float, line_end: float) -> bool:
    if token_count == 0 or len(words) != token_count:
        return False
    prev_end = line_start - _EPS
    for w in words:
        if w.get("approx", False):
            return False
        ws = float(w["start"])
        we = float(w["end"])
        if ws < line_start - _EPS or we > line_end + _EPS or we - ws <= _EPS:
            return False
        if ws < prev_end - _EPS:
            return False
        prev_end = we
    return True


def _clamp_words(words: list[dict], tokens: list[str] | None, line_start: float, line_end: float) -> list[dict] | None:
    clamped: list[dict] = []
    for idx, w in enumerate(words):
        ws = _r(max(line_start, float(w["start"])))
        we = _r(min(line_end, float(w["end"])))
        if we - ws <= _EPS:
            if tokens is not None:
                return None
            continue
        item = copy.deepcopy(w)
        if tokens is not None:
            item["w"] = tokens[idx]
            item["approx"] = False
        item["start"] = ws
        item["end"] = we
        clamped.append(item)
    return clamped


def _normalized_sent_words(
    sent_words: list[dict],
    tokens: list[str],
    line_start: float,
    line_end: float,
) -> list[dict] | None:
    if not _valid_sent_words(sent_words, len(tokens), line_start, line_end):
        return None
    return [
        {
            **copy.deepcopy(w),
            "w": tok,
            "start": _r(max(line_start, float(w["start"]))),
            "end": _r(min(line_end, float(w["end"]))),
            "approx": False,
        }
        for w, tok in zip(sent_words, tokens)
    ]


def _sync_unchanged_text_words(
    out: dict,
    old: dict,
    tokens: list[str],
    line_start: float,
    line_end: float,
) -> list[dict]:
    if _r(float(old["start"])) == line_start and _r(float(old["end"])) == line_end:
        return copy.deepcopy(old.get("words") or [])
    normalized = _normalized_sent_words(out.get("words") or [], tokens, line_start, line_end)
    if normalized is not None:
        return normalized
    source_words = old.get("words") or out.get("words") or []
    clamped = _clamp_words(source_words, None, line_start, line_end)
    return clamped if clamped else spread_words(tokens, line_start, line_end)


def _reuse_old_exact_words(
    old_words: list[dict],
    tokens: list[str],
    line_start: float,
    line_end: float,
) -> list[dict] | None:
    if len(old_words) != len(tokens) or not tokens or any(w.get("approx", False) for w in old_words):
        return None
    reused = _clamp_words(old_words, tokens, line_start, line_end)
    if reused is not None and len(reused) == len(tokens):
        return reused
    return None


def sync_line_words(line: dict, old: dict | None, language: str | None = None) -> dict:
    """Synchronize ``words`` and ``edited`` for a patched subtitle line per spec 5.2 rules 1-6."""
    out = copy.deepcopy(line)
    line_start = _r(float(out["start"]))
    line_end = _r(float(out["end"]))
    out["start"], out["end"] = line_start, line_end
    tokens = tokenize_text(out["text"], language)

    text_changed = old is None or out["text"] != old["text"]
    out["edited"] = True if text_changed else bool(old.get("edited", False))

    if not text_changed and old is not None:
        out["words"] = _sync_unchanged_text_words(out, old, tokens, line_start, line_end)
        return out

    normalized = _normalized_sent_words(out.get("words") or [], tokens, line_start, line_end)
    if normalized is not None:
        out["words"] = normalized
        return out

    if old is not None:
        reused = _reuse_old_exact_words(old.get("words") or [], tokens, line_start, line_end)
        if reused is not None:
            out["words"] = reused
            return out

    out["words"] = spread_words(tokens, line_start, line_end)
    return out
