import logging
import re
import wave
from pathlib import Path
from typing import Any, Protocol

import numpy as np

from app.core.models import Word
from app.domain.languages import (
    LANGUAGE_ALIASES,
    LOW_CONFIDENCE_PROB,
    normalize_detected_language,
    normalize_language,
)

log = logging.getLogger(__name__)

SAMPLE_RATE = 16000
MIN_DETECTION_WORDS = 10


class Transcriber(Protocol):
    def transcribe_chunk(self, wav: Path, start: float, end: float, prompt_tail: str | None = None) -> list[Word]:
        """Words for [start, end) of the audio, with absolute times."""
        ...


def _is_large_model(model_name: str) -> bool:
    name = (model_name or "").strip().lower()
    return name == "medium" or name.startswith("large")


def decode_options(model_name: str, prompt: str | None) -> dict[str, Any]:
    """Return faster-whisper decode kwargs for `model_name`."""
    if _is_large_model(model_name):
        opts: dict[str, Any] = {"beam_size": 2, "condition_on_previous_text": True}
        if prompt:
            opts["initial_prompt"] = prompt
        return opts
    return {"beam_size": 2, "condition_on_previous_text": False}


def build_prompt(title: str | None, tail: str | None) -> str | None:
    """Combine a video title (max 200 chars) and previous chunk tail (max 200 chars) into an initial_prompt."""
    clean_title = (title or "").strip()[:200].strip()
    clean_tail = (tail or "").strip()[-200:].strip()
    parts = [p for p in (clean_title, clean_tail) if p]
    return ". ".join(parts) if parts else None


def _normalize_rep_text(text: str) -> str:
    cleaned = re.sub(r"[^\w\s]+", "", (text or "").lower())
    return " ".join(cleaned.split())


def has_repetition_loop(texts: list[str], n: int = 3) -> bool:
    """True when `n` consecutive non-empty normalized segment texts are identical."""
    if n <= 1:
        return any(_normalize_rep_text(t) for t in texts)
    prev = ""
    run = 0
    for text in texts:
        norm = _normalize_rep_text(text)
        if not norm:
            prev = ""
            run = 0
            continue
        if norm == prev:
            run += 1
            if run >= n:
                return True
        else:
            prev = norm
            run = 1
    return False


def read_wav_chunk(wav: Path, start: float, end: float) -> np.ndarray:
    """Read [start, end) seconds of the 16 kHz mono PCM WAV made by extract_audio, as float32.

    Reads only that slice, so long podcasts never sit in memory whole, and it does not depend on
    PyAV (faster-whisper's decode_audio broke with newer PyAV releases).
    """
    with wave.open(str(wav), "rb") as w:
        if w.getnchannels() != 1 or w.getsampwidth() != 2 or w.getframerate() != SAMPLE_RATE:
            raise ValueError(f"{wav} harus WAV 16 kHz mono 16-bit (dibuat oleh extract_audio).")
        first = min(int(start * SAMPLE_RATE), w.getnframes())
        w.setpos(first)
        raw = w.readframes(max(0, int(end * SAMPLE_RATE) - first))
    return np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0


class FasterWhisperTranscriber:
    """faster-whisper on CPU (int8), multilingual with detection, word timestamps, Silero VAD."""

    def __init__(
        self,
        model_name: str,
        language: str | None = None,
        target_language: str = "id",
        allow_uncatalogued_language: bool = False,
        title: str | None = None,
    ):
        self.model_name = model_name
        self.language: str | None = normalize_language(
            language, allow_uncatalogued=allow_uncatalogued_language
        )
        self.target_language: str = normalize_language(target_language) or "id"
        self.title: str | None = title
        self.language_probability: float | None = None
        self._model = None

    def _load_model(self):
        if self._model is None:
            from faster_whisper import WhisperModel

            self._model = WhisperModel(self.model_name, device="cpu", compute_type="int8")
        return self._model

    def ensure_loaded(self) -> None:
        """Load the Whisper model eagerly before chunk progress starts (keputusan V4c)."""
        self._load_model()

    def release(self) -> None:
        """Drop the Whisper model so its memory is free before the LLM loads (V2 P-20)."""
        if self._model is None:
            return
        self._model = None
        import gc

        gc.collect()

    def _lock_language(self, info) -> None:
        raw_lang = getattr(info, "language", None)
        raw_prob = getattr(info, "language_probability", None)
        prob = float(raw_prob) if raw_prob is not None else None
        self.language_probability = prob
        if prob is None or prob < LOW_CONFIDENCE_PROB:
            self.language = self.target_language
            return
        detected = normalize_detected_language(raw_lang)
        if detected is None:
            log.warning("Kode bahasa terdeteksi '%s' tidak dikenal; gunakan target '%s'.",
                        raw_lang, self.target_language)
            self.language = self.target_language
            return
        aliases = LANGUAGE_ALIASES.get(self.target_language, frozenset())
        if detected in aliases or detected == self.target_language:
            self.language = self.target_language
        else:
            self.language = detected

    def _decode_piece(self, piece: np.ndarray, start: float, opts: dict[str, Any]) -> tuple[list[str], list[Word], Any]:
        segments, info = self._load_model().transcribe(
            piece,
            language=self.language,
            word_timestamps=True,
            vad_filter=True,
            **opts,
        )
        seg_texts: list[str] = []
        words: list[Word] = []
        for seg in segments:
            seg_text = getattr(seg, "text", None)
            if not seg_text:
                seg_text = " ".join((w.word or "").strip() for w in (seg.words or []) if (w.word or "").strip())
            seg_texts.append(seg_text)
            for w in seg.words or []:
                text = w.word.strip()
                if text:
                    raw_prob = getattr(w, "probability", None)
                    prob = round(float(raw_prob), 3) if raw_prob is not None else None
                    words.append(Word(w=text, start=round(start + w.start, 3),
                                      end=round(start + w.end, 3), prob=prob))
        return seg_texts, words, info

    def transcribe_chunk(self, wav: Path, start: float, end: float, prompt_tail: str | None = None) -> list[Word]:
        piece = read_wav_chunk(wav, start, end)
        if len(piece) == 0:
            return []
        prompt = build_prompt(self.title, prompt_tail)
        opts = decode_options(self.model_name, prompt)
        seg_texts, words, info = self._decode_piece(piece, start, opts)
        has_context = bool(opts.get("condition_on_previous_text")) or "initial_prompt" in opts
        looped = has_repetition_loop(seg_texts)
        if looped and not has_context:
            # Already decoded without context: a retry would be identical, so keep the result.
            log.warning("Terdeteksi pengulangan pada potongan %.1f-%.1f (%s); tanpa konteks, tidak diulang.",
                        start, end, self.model_name)
        elif looped:
            log.warning("Terdeteksi pengulangan pada potongan %.1f-%.1f (%s); mengulang tanpa konteks.",
                        start, end, self.model_name)
            seg_texts, words, info = self._decode_piece(
                piece, start, {"beam_size": 2, "condition_on_previous_text": False}
            )
            if has_repetition_loop(seg_texts):
                log.warning("Pengulangan masih muncul setelah mengulang tanpa konteks pada %.1f-%.1f.", start, end)
        if self.language is None and len(words) >= MIN_DETECTION_WORDS and info is not None:
            self._lock_language(info)
        return words
