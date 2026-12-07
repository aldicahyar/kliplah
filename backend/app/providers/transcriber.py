import logging
import wave
from pathlib import Path
from typing import Protocol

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
    def transcribe_chunk(self, wav: Path, start: float, end: float) -> list[Word]:
        """Words for [start, end) of the audio, with absolute times."""
        ...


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
    ):
        self.model_name = model_name
        self.language: str | None = normalize_language(
            language, allow_uncatalogued=allow_uncatalogued_language
        )
        self.target_language: str = normalize_language(target_language) or "id"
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

    def transcribe_chunk(self, wav: Path, start: float, end: float) -> list[Word]:
        piece = read_wav_chunk(wav, start, end)
        if len(piece) == 0:
            return []
        segments, info = self._load_model().transcribe(
            piece, language=self.language, word_timestamps=True, vad_filter=True,
            condition_on_previous_text=False, beam_size=2)
        words: list[Word] = []
        for seg in segments:
            for w in seg.words or []:
                text = w.word.strip()
                if text:
                    raw_prob = getattr(w, "probability", None)
                    prob = round(float(raw_prob), 3) if raw_prob is not None else None
                    words.append(Word(w=text, start=round(start + w.start, 3),
                                      end=round(start + w.end, 3), prob=prob))
        if self.language is None and len(words) >= MIN_DETECTION_WORDS and info is not None:
            self._lock_language(info)
        return words
