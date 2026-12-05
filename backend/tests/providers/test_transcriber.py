import logging
import wave
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest

from app.core.errors import AppError
from app.providers.transcriber import SAMPLE_RATE, FasterWhisperTranscriber, read_wav_chunk


def _write_wav(path: Path, seconds: float) -> np.ndarray:
    # a ramp so each sample position is identifiable
    n = int(seconds * SAMPLE_RATE)
    samples = (np.arange(n) % 30000).astype(np.int16)
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(SAMPLE_RATE)
        w.writeframes(samples.tobytes())
    return samples


def test_read_wav_chunk_returns_float32_slice(tmp_path):
    p = tmp_path / "a.wav"
    samples = _write_wav(p, 3.0)
    chunk = read_wav_chunk(p, 1.0, 2.0)
    assert chunk.dtype == np.float32 and len(chunk) == SAMPLE_RATE
    expected = samples[SAMPLE_RATE: 2 * SAMPLE_RATE].astype(np.float32) / 32768.0
    assert np.allclose(chunk, expected)


def test_read_wav_chunk_clamps_past_end(tmp_path):
    p = tmp_path / "a.wav"
    _write_wav(p, 1.5)
    assert len(read_wav_chunk(p, 1.0, 10.0)) == SAMPLE_RATE // 2


def test_read_wav_chunk_rejects_wrong_format(tmp_path):
    p = tmp_path / "stereo.wav"
    with wave.open(str(p), "wb") as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(44100)
        w.writeframes(b"\x00" * 400)
    with pytest.raises(ValueError):
        read_wav_chunk(p, 0.0, 1.0)


class _FakeModel:
    def __init__(self, responses):
        self._responses = list(responses)
        self.languages: list[str | None] = []

    def transcribe(self, audio, *, language=None, **kwargs):
        self.languages.append(language)
        segments, info = self._responses.pop(0)
        return (s for s in segments), info


def _seg(n_words: int, prob: float | None = 0.9):
    words = [
        SimpleNamespace(word=f" kata{i}", start=i * 0.1, end=i * 0.1 + 0.08,
                        **({} if prob is None else {"probability": prob}))
        for i in range(n_words)
    ]
    return [SimpleNamespace(words=words)]


def test_words_carry_probability(tmp_path):
    p = tmp_path / "a.wav"
    _write_wav(p, 2.0)
    seg = SimpleNamespace(words=[
        SimpleNamespace(word=" halo", start=0.1, end=0.5, probability=0.4321),
        SimpleNamespace(word=" dunia", start=0.6, end=1.0),
    ])
    t = FasterWhisperTranscriber("small")
    t._model = _FakeModel([([seg], SimpleNamespace(language="id", language_probability=0.95))])
    words = t.transcribe_chunk(p, 1.0, 2.0)
    assert [w.w for w in words] == ["halo", "dunia"]
    assert words[0].start == 1.1 and words[0].end == 1.5
    assert words[0].prob == 0.432
    assert words[1].prob is None


def test_detected_malay_is_treated_as_indonesian_target(tmp_path):
    p = tmp_path / "a.wav"
    _write_wav(p, 2.0)
    model = _FakeModel([(_seg(12), SimpleNamespace(language="ms", language_probability=0.9))])
    t = FasterWhisperTranscriber("small", target_language="id")
    t._model = model
    t.transcribe_chunk(p, 0.0, 1.0)
    assert model.languages == [None]
    assert t.language == "id"
    assert t.language_probability == 0.9


def test_low_confidence_detection_falls_back_to_target(tmp_path):
    from app.domain.languages import LOW_CONFIDENCE_PROB

    assert LOW_CONFIDENCE_PROB == 0.6
    p = tmp_path / "a.wav"
    _write_wav(p, 2.0)
    t = FasterWhisperTranscriber("small", target_language="id")
    t._model = _FakeModel([(_seg(12), SimpleNamespace(language="ko", language_probability=0.4))])
    t.transcribe_chunk(p, 0.0, 1.0)
    assert t.language == "id"
    assert t.language_probability == 0.4


def test_detection_waits_for_speech_chunk(tmp_path):
    p = tmp_path / "a.wav"
    _write_wav(p, 4.0)
    model = _FakeModel([
        (_seg(3), SimpleNamespace(language="ko", language_probability=0.9)),
        (_seg(40), SimpleNamespace(language="en", language_probability=0.95)),
        (_seg(15), SimpleNamespace(language="fr", language_probability=0.99)),
    ])
    t = FasterWhisperTranscriber("small")
    t._model = model

    t.transcribe_chunk(p, 0.0, 1.0)
    assert t.language is None
    assert t.language_probability is None

    t.transcribe_chunk(p, 1.0, 2.0)
    assert t.language == "en"
    assert t.language_probability == 0.95

    t.transcribe_chunk(p, 2.0, 3.0)
    assert model.languages == [None, None, "en"]
    assert t.language == "en"


def test_explicit_language_skips_detection(tmp_path):
    p = tmp_path / "a.wav"
    _write_wav(p, 2.0)
    model = _FakeModel([(_seg(15), SimpleNamespace(language="en", language_probability=0.99))])
    t = FasterWhisperTranscriber("small", language="ko")
    t._model = model
    t.transcribe_chunk(p, 0.0, 1.0)
    assert model.languages == ["ko"]
    assert t.language == "ko"
    assert t.language_probability is None


def test_uncatalogued_detected_language_is_locked_not_forced_to_target(tmp_path, caplog):
    p = tmp_path / "a.wav"
    _write_wav(p, 3.0)
    model = _FakeModel([
        (_seg(12), SimpleNamespace(language="pl", language_probability=0.95)),
        (_seg(12), SimpleNamespace(language="pl", language_probability=0.95)),
    ])
    t = FasterWhisperTranscriber("small", target_language="id")
    t._model = model
    with caplog.at_level(logging.WARNING, logger="app.providers.transcriber"):
        t.transcribe_chunk(p, 0.0, 1.0)
        t.transcribe_chunk(p, 1.0, 2.0)
    assert t.language == "pl"
    assert t.language_probability == 0.95
    assert model.languages == [None, "pl"]
    assert not any(r.levelno >= logging.WARNING for r in caplog.records)


@pytest.mark.parametrize("bad_code", ["xx1", "zzzz", "", None])
def test_garbage_detected_code_falls_back_to_target(tmp_path, caplog, bad_code):
    p = tmp_path / "a.wav"
    _write_wav(p, 2.0)
    t = FasterWhisperTranscriber("small", target_language="id")
    t._model = _FakeModel([(_seg(12), SimpleNamespace(language=bad_code, language_probability=0.9))])
    with caplog.at_level(logging.WARNING, logger="app.providers.transcriber"):
        t.transcribe_chunk(p, 0.0, 1.0)
    assert t.language == "id"
    assert any(r.levelno == logging.WARNING for r in caplog.records)


def test_explicit_unknown_language_raises_validation():
    with pytest.raises(AppError) as exc:
        FasterWhisperTranscriber("small", language="xx")
    assert exc.value.code == "VALIDATION" and exc.value.status == 422


def test_allow_uncatalogued_language_accepts_valid_iso_and_rejects_garbage():
    t = FasterWhisperTranscriber("small", language="pl", allow_uncatalogued_language=True)
    assert t.language == "pl"

    assert FasterWhisperTranscriber("small", language="auto", allow_uncatalogued_language=True).language is None
    assert FasterWhisperTranscriber("small", language="", allow_uncatalogued_language=True).language is None

    for bad in ("xx1", "zzzz"):
        with pytest.raises(AppError) as exc:
            FasterWhisperTranscriber("small", language=bad, allow_uncatalogued_language=True)
        assert exc.value.code == "VALIDATION" and exc.value.status == 422

    with pytest.raises(AppError) as exc:
        FasterWhisperTranscriber("small", language="pl")
    assert exc.value.code == "VALIDATION" and exc.value.status == 422


def test_detection_word_count_boundary_9_vs_10(tmp_path):
    from app.providers.transcriber import MIN_DETECTION_WORDS

    assert MIN_DETECTION_WORDS == 10
    p = tmp_path / "a.wav"
    _write_wav(p, 4.0)

    # 9 words does not lock yet; chunk 2 still receives language=None and locks once >=10 words
    model_9 = _FakeModel([
        (_seg(9), SimpleNamespace(language="en", language_probability=0.95)),
        (_seg(10), SimpleNamespace(language="en", language_probability=0.95)),
        (_seg(10), SimpleNamespace(language="en", language_probability=0.95)),
    ])
    t_9 = FasterWhisperTranscriber("small", target_language="id")
    t_9._model = model_9

    t_9.transcribe_chunk(p, 0.0, 1.0)
    assert t_9.language is None
    assert t_9.language_probability is None

    t_9.transcribe_chunk(p, 1.0, 2.0)
    assert t_9.language == "en"
    assert t_9.language_probability == 0.95

    t_9.transcribe_chunk(p, 2.0, 3.0)
    assert model_9.languages == [None, None, "en"]

    # 10 words locks immediately on chunk 1; chunk 2 receives language="en"
    model_10 = _FakeModel([
        (_seg(10), SimpleNamespace(language="en", language_probability=0.95)),
        (_seg(10), SimpleNamespace(language="en", language_probability=0.95)),
    ])
    t_10 = FasterWhisperTranscriber("small", target_language="id")
    t_10._model = model_10

    t_10.transcribe_chunk(p, 0.0, 1.0)
    assert t_10.language == "en"
    assert t_10.language_probability == 0.95

    t_10.transcribe_chunk(p, 1.0, 2.0)
    assert model_10.languages == [None, "en"]


def test_detection_confidence_boundary_059_vs_060(tmp_path):
    from app.domain.languages import LOW_CONFIDENCE_PROB

    assert LOW_CONFIDENCE_PROB == 0.6
    p = tmp_path / "a.wav"
    _write_wav(p, 3.0)

    # 0.59 falls back to target_language ("id")
    model_low = _FakeModel([
        (_seg(10), SimpleNamespace(language="en", language_probability=0.59)),
        (_seg(10), SimpleNamespace(language="en", language_probability=0.95)),
    ])
    t_low = FasterWhisperTranscriber("small", target_language="id")
    t_low._model = model_low

    t_low.transcribe_chunk(p, 0.0, 1.0)
    assert t_low.language == "id"
    assert t_low.language_probability == 0.59

    t_low.transcribe_chunk(p, 1.0, 2.0)
    assert model_low.languages == [None, "id"]

    # 0.6 locks detected language ("en")
    model_ok = _FakeModel([
        (_seg(10), SimpleNamespace(language="en", language_probability=0.6)),
        (_seg(10), SimpleNamespace(language="en", language_probability=0.95)),
    ])
    t_ok = FasterWhisperTranscriber("small", target_language="id")
    t_ok._model = model_ok

    t_ok.transcribe_chunk(p, 0.0, 1.0)
    assert t_ok.language == "en"
    assert t_ok.language_probability == 0.6

    t_ok.transcribe_chunk(p, 1.0, 2.0)
    assert model_ok.languages == [None, "en"]


def test_release_drops_loaded_model_and_is_idempotent():
    from app.providers.transcriber import FasterWhisperTranscriber

    tr = FasterWhisperTranscriber("small")
    tr._model = object()
    tr.release()
    assert tr._model is None
    tr.release()  # nothing loaded: no error


def test_default_transcribe_releases_whisper_even_when_transcription_fails(monkeypatch, tmp_path):
    import app.worker.process as process

    released: list[bool] = []

    class FakeTranscriber:
        def __init__(self, *a, **k):
            pass

        def release(self):
            released.append(True)

    def boom(*a, **k):
        raise RuntimeError("decode failed")

    monkeypatch.setattr(process, "FasterWhisperTranscriber", FakeTranscriber)
    monkeypatch.setattr(process, "transcribe", boom)
    import pytest

    with pytest.raises(RuntimeError):
        process.default_transcribe(tmp_path / "a.wav", 10.0, tmp_path, "small", [])
    assert released == [True]
