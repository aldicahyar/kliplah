"""Batch LLM translation with strict reply validation, recursive batch splitting, and atomic checkpoints."""
from collections.abc import Callable
import hashlib
import json
import logging
import re
import unicodedata
from pathlib import Path

from app.core.fs import atomic_write_json, read_json
from app.core.models import Sentence
from app.core.steps import NULL_STEPS, StepRecorder
from app.domain.languages import language_name, safe_normalize_language
from app.pipeline.llm_json import parse_llm_json, render_prompt
from app.providers.llm import LLMClient, LLMTimeout

log = logging.getLogger(__name__)

BATCH_SIZE = 40
MAX_CAPPED_BATCH_CHARS = 6000
MAX_EXPANSION = 4.0
MAX_EXPANSION_PAD = 20
_BRACKET_TAG_RE = re.compile(r"\[[^\]]*\]|\([^)]*\)|\{[^}]*\}")

RETRY_SUFFIX = "\n\nRespond with JSON only. No explanations, no markdown. Keep the exact same line count and n numbers."

TRANSLATE_SCHEMA = {
    "type": "object",
    "properties": {
        "lines": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {"n": {"type": "integer"}, "text": {"type": "string"}},
                "required": ["n", "text"],
            },
        }
    },
    "required": ["lines"],
}


def _model_name(llm: LLMClient) -> str:
    return str(getattr(llm, "model", None) or "llm").replace(":", "-").replace("/", "-")


def _batch_hash(source: str, target: str, batch: list[Sentence]) -> str:
    payload = json.dumps(
        {"source": source, "target": target, "lines": [[s.i, s.text] for s in batch]},
        ensure_ascii=False,
        separators=(",", ":"),
    ).encode("utf-8")
    return hashlib.sha256(payload).hexdigest()[:12]


def _checkpoint_path(checkpoint_dir: Path, llm: LLMClient, source: str, target: str, batch: list[Sentence]) -> Path:
    digest = _batch_hash(source, target, batch)
    return checkpoint_dir / f"translate_{_model_name(llm)}_{batch[0].i}_{batch[-1].i}_{digest}.json"


def _save_batch_checkpoint(
    ck: Path,
    batch: list[Sentence],
    translated: dict[int, str],
    *,
    split_merged: bool = False,
) -> None:
    payload: dict[str, object] = {"lines": [{"n": s.i, "text": translated[s.i]} for s in batch]}
    if split_merged:
        payload["split_merged"] = True
    atomic_write_json(ck, payload)


def validate_reply(reply: dict | None, expected: list[Sentence]) -> dict[int, str] | None:
    """Validate LLM translation JSON against expected sentence indices, emptiness, and length bounds."""
    if not isinstance(reply, dict):
        return None
    lines = reply.get("lines")
    if not isinstance(lines, list) or len(lines) != len(expected):
        return None

    expected_by_i = {s.i: s for s in expected}
    if len(expected_by_i) != len(expected):
        return None

    out: dict[int, str] = {}
    for item in lines:
        if not isinstance(item, dict):
            return None
        raw_n = item.get("n")
        if isinstance(raw_n, bool) or not isinstance(raw_n, int):
            return None
        if raw_n in out or raw_n not in expected_by_i:
            return None
        raw_text = item.get("text")
        if not isinstance(raw_text, str):
            return None
        cleaned = " ".join(raw_text.split())
        if not cleaned:
            return None
        orig_len = len(expected_by_i[raw_n].text)
        if len(cleaned) > MAX_EXPANSION * orig_len + MAX_EXPANSION_PAD:
            return None
        out[raw_n] = cleaned

    if set(out) != set(expected_by_i):
        return None
    return out


def _is_interjection(text: str) -> bool:
    """Return True for short or repetitive interjections exempt from echo checks."""
    stripped = _BRACKET_TAG_RE.sub("", text)
    chars = [
        ch.lower()
        for ch in stripped
        if not ch.isspace() and unicodedata.category(ch)[0] not in ("P", "S")
    ]
    return len(chars) <= 4 or len(set(chars)) <= 2


def _is_speech_verbatim(orig_raw: str, translated: str) -> bool:
    """Return True when a non-trivial speech line was echoed verbatim instead of translated."""
    orig = " ".join(orig_raw.split())
    if translated != orig or _is_interjection(orig):
        return False
    stripped = _BRACKET_TAG_RE.sub("", orig)
    letters = [ch for ch in stripped if ch.isalpha()]
    if any(ord(ch) > 0x024F for ch in letters):
        return len(letters) >= 2
    return len(letters) >= 12


def _has_untranslated_echo(out: dict[int, str], batch: list[Sentence], source: str, target: str) -> bool:
    """Reject a multi-sentence batch only when at least 50% of non-interjection speech lines echo verbatim."""
    if len(batch) <= 1:
        return False
    if (safe_normalize_language(source) or source) == (safe_normalize_language(target) or target):
        return False

    speech_total = 0
    echo_count = 0
    for s in batch:
        stripped = _BRACKET_TAG_RE.sub("", s.text)
        if not any(ch.isalpha() for ch in stripped) or _is_interjection(s.text):
            continue
        speech_total += 1
        if _is_speech_verbatim(s.text, out.get(s.i, "")):
            echo_count += 1
    return speech_total > 0 and echo_count * 2 >= speech_total


def _ask_valid_batch(
    batch: list[Sentence],
    source: str,
    target: str,
    source_name: str,
    target_name: str,
    llm: LLMClient,
    attempts: int = 2,
) -> dict[int, str] | None:
    lines_json = json.dumps([{"n": s.i, "text": s.text} for s in batch], ensure_ascii=False)
    prompt = render_prompt(
        "translate",
        source_name=source_name,
        target_name=target_name,
        lines_json=lines_json,
    )
    for attempt in range(attempts):
        raw = llm.complete_json(prompt + (RETRY_SUFFIX if attempt else ""), TRANSLATE_SCHEMA)
        validated = validate_reply(parse_llm_json(raw), batch)
        if validated is not None and not _has_untranslated_echo(validated, batch, source, target):
            return validated
    return None


def _iter_batches(sentences: list[Sentence], llm: LLMClient) -> list[list[Sentence]]:
    """Split sentences into batches respecting ``llm.max_batch_sentences`` and char budget when capped."""
    max_batch = getattr(llm, "max_batch_sentences", None)
    batch_size = min(BATCH_SIZE, max_batch or BATCH_SIZE)
    if max_batch is None:
        return [sentences[start : start + batch_size] for start in range(0, len(sentences), batch_size)]

    batches: list[list[Sentence]] = []
    current: list[Sentence] = []
    current_chars = 0
    for s in sentences:
        s_len = len(s.text)
        if current and (len(current) >= batch_size or current_chars + s_len > MAX_CAPPED_BATCH_CHARS):
            batches.append(current)
            current = [s]
            current_chars = s_len
        else:
            current.append(s)
            current_chars += s_len
    if current:
        batches.append(current)
    return batches


def translate_sentences(
    sentences: list[Sentence],
    source: str,
    target: str,
    llm: LLMClient,
    checkpoint_dir: Path,
    *,
    on_progress: Callable[[float], None] | None = None,
    on_batch: Callable[[int, int], None] | None = None,
    steps: StepRecorder = NULL_STEPS,
) -> tuple[dict[int, str], list[int]]:
    """Translate ``sentences`` from ``source`` to ``target`` in batches with validation and checkpoints.

    Returns ``(translations_by_index, failed_indices)``. Propagates ``LLMUnavailable`` directly.
    """
    if not sentences:
        return {}, []

    ck_dir = Path(checkpoint_dir)
    ck_dir.mkdir(parents=True, exist_ok=True)
    source_name = language_name(source, "en")
    target_name = language_name(target, "en")

    total = len(sentences)
    done = 0

    def advance(count: int) -> None:
        nonlocal done
        done += count
        if on_progress is not None:
            on_progress(min(1.0, round(done / total, 4)))

    def _load_cached_batch(batch: list[Sentence]) -> dict[int, str] | None:
        ck = _checkpoint_path(ck_dir, llm, source, target, batch)
        cached = read_json(ck)
        if cached is not None:
            validated_cache = validate_reply(cached, batch)
            if validated_cache is not None and (
                cached.get("split_merged") is True
                or not _has_untranslated_echo(validated_cache, batch, source, target)
            ):
                return validated_cache
        if len(batch) > 1:
            mid = len(batch) // 2
            left_cached = _load_cached_batch(batch[:mid])
            if left_cached is None:
                return None
            right_cached = _load_cached_batch(batch[mid:])
            if right_cached is None:
                return None
            merged = {**left_cached, **right_cached}
            _save_batch_checkpoint(ck, batch, merged, split_merged=True)
            return merged
        return None

    def run_batch(batch: list[Sentence]) -> tuple[dict[int, str], list[int], bool]:
        cached_map = _load_cached_batch(batch)
        if cached_map is not None:
            advance(len(batch))
            return cached_map, [], True

        ck = _checkpoint_path(ck_dir, llm, source, target, batch)
        try:
            validated = _ask_valid_batch(batch, source, target, source_name, target_name, llm, attempts=2)
        except LLMTimeout:
            if len(batch) <= 1:
                raise
            log.warning(
                "Terjemahan batch %d-%d melewati batas waktu; memecah batch menjadi dua bagian.",
                batch[0].i,
                batch[-1].i,
            )
            validated = None
        if validated is not None:
            _save_batch_checkpoint(ck, batch, validated)
            advance(len(batch))
            return validated, [], False

        if len(batch) > 1:
            mid = len(batch) // 2
            left_ok, left_fail, left_cached = run_batch(batch[:mid])
            right_ok, right_fail, right_cached = run_batch(batch[mid:])
            merged = {**left_ok, **right_ok}
            failed = left_fail + right_fail
            if not failed:
                _save_batch_checkpoint(ck, batch, merged, split_merged=True)
                return merged, failed, left_cached and right_cached
            return merged, failed, False

        log.warning("Kalimat %d gagal diterjemahkan setelah dicoba ulang; teks asli dipertahankan.", batch[0].i)
        advance(1)
        return {}, [batch[0].i], False

    batches = _iter_batches(sentences, llm)
    total_batches = len(batches)
    all_translations: dict[int, str] = {}
    all_failed: list[int] = []
    for batch_idx, batch in enumerate(batches, start=1):
        if on_batch is not None:
            on_batch(batch_idx, total_batches)
        batch_handle = steps.begin(
            "translate.batch",
            f"Kelompok {batch_idx} dari {total_batches}",
            part=batch_idx,
            total_parts=total_batches,
        )
        ok, fail, hit_cache = run_batch(batch)
        if fail:
            batch_handle.end("failed", error=f"{len(fail)} kalimat gagal diterjemahkan")
        elif hit_cache:
            batch_handle.end("cached")
        else:
            batch_handle.end("done")
        all_translations.update(ok)
        all_failed.extend(fail)

    return all_translations, all_failed
