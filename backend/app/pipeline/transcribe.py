"""Chunked, resumable transcription: each ~10 min chunk is a checkpoint."""
from collections.abc import Callable
from pathlib import Path

from app.core.fs import atomic_write_json, read_json
from app.core.models import Sentence, Transcript, Word
from app.domain.ranges import RangeFile
from app.pipeline.corrections import apply_corrections
from app.pipeline.sentences import split_sentences
from app.providers.transcriber import Transcriber


def chunk_bounds(duration: float, chunk_sec: float = 600.0) -> list[tuple[float, float]]:
    out, t = [], 0.0
    while t < duration:
        out.append((t, min(t + chunk_sec, duration)))
        t += chunk_sec
    return out


def prompt_tail_from_words(words: list[Word], max_chars: int = 200) -> str:
    """Return trailing words joined with spaces, cut from the front on a word boundary to <= max_chars."""
    if not words or max_chars <= 0:
        return ""
    chosen: list[str] = []
    total = 0
    for w in reversed(words):
        tok = (w.w or "").strip()
        if not tok:
            continue
        added = len(tok) + (1 if chosen else 0)
        if total + added > max_chars:
            if not chosen:
                return tok[-max_chars:]
            break
        chosen.append(tok)
        total += added
    chosen.reverse()
    return " ".join(chosen)


def transcribe(wav: Path, duration: float, out_dir: Path, transcriber: Transcriber, model_name: str,
               corrections: list[tuple[str, str]],
               on_progress: Callable[[float], None] | None = None, language: str | None = None) -> Transcript:
    """Transcribe one audio file; word times are local to that file."""
    final = out_dir / "transcript.json"
    cached = read_json(final)
    if cached:
        return Transcript.model_validate(cached)

    ck = out_dir / "checkpoints"
    ck.mkdir(parents=True, exist_ok=True)
    lang_path = ck / f"transcribe_{model_name}_lang.json"
    resumed_lang: str | None = language or getattr(transcriber, "language", None)
    if resumed_lang is None:
        lang_raw = read_json(lang_path)
        if isinstance(lang_raw, dict):
            cached_lang = lang_raw.get("language")
            if isinstance(cached_lang, str) and cached_lang.strip():
                resumed_lang = cached_lang
                if hasattr(transcriber, "language"):
                    try:
                        transcriber.language = resumed_lang
                    except AttributeError:
                        pass

    bounds = chunk_bounds(duration)
    cached_parts = [
        read_json(ck / f"transcribe_{model_name}_{idx}.json")
        for idx in range(len(bounds))
    ]
    if any(p is None for p in cached_parts):
        ensure_loaded = getattr(transcriber, "ensure_loaded", None)
        if callable(ensure_loaded):
            ensure_loaded()

    words: list[Word] = []
    prev_words: list[Word] = []
    for idx, ((a, b), part) in enumerate(zip(bounds, cached_parts)):
        if on_progress and duration > 0:
            on_progress(round(a / duration, 4))
        path = ck / f"transcribe_{model_name}_{idx}.json"
        if part is None:
            tail = prompt_tail_from_words(prev_words) or None
            part = [w.model_dump() for w in transcriber.transcribe_chunk(wav, a, b, prompt_tail=tail)]
            atomic_write_json(path, part)
            detected = getattr(transcriber, "language", None)
            if language is None and detected and resumed_lang is None:
                resumed_lang = detected
                atomic_write_json(lang_path, {"language": detected})
        chunk_words = [Word.model_validate(w) for w in part]
        words.extend(chunk_words)
        prev_words = chunk_words
        if on_progress and duration > 0:
            on_progress(round(b / duration, 4))

    words = apply_corrections(words, corrections)
    used_lang = (
        getattr(transcriber, "language", None)
        or resumed_lang
        or language
        or getattr(transcriber, "target_language", None)
        or "id"
    )
    t = Transcript(language=used_lang, duration=duration, words=words,
                   sentences=split_sentences(words, language=used_lang))
    atomic_write_json(final, t.model_dump())
    return t


def merge_range_transcripts(parts: list[tuple[RangeFile, list[Word]]], pause_sec: float, language: str,
                            duration: float) -> Transcript:
    """One transcript on the original video timeline from per-range words (local times).

    Words are shifted by their range start; sentences are split per range, so no sentence spans two
    ranges, then numbered globally with `word_range` indexing the merged word list.
    """
    words: list[Word] = []
    sentences: list[Sentence] = []
    for rf, local in parts:
        shifted = [w.model_copy(update={"start": round(w.start + rf.start, 3), "end": round(w.end + rf.start, 3)})
                   for w in local]
        offset = len(words)
        for s in split_sentences(shifted, pause_sec, language=language):
            a, b = s.word_range
            sentences.append(s.model_copy(update={"i": len(sentences), "word_range": (a + offset, b + offset)}))
        words.extend(shifted)
    return Transcript(language=language, duration=duration, words=words, sentences=sentences)
