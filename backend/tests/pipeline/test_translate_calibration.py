"""Tests for translate calibration: batch caps, char budget, JSON extraction, anti-echo, and Translation.model."""
import json

from app.core.models import Sentence
from app.domain.translation import Translation, load_translation, save_translation
from app.pipeline.llm_json import parse_llm_json
from app.pipeline.translate import translate_sentences


def _make_sentences(n: int, text_fn=None) -> list[Sentence]:
    return [
        Sentence(
            i=i,
            start=float(i * 2),
            end=float(i * 2 + 1.5),
            text=text_fn(i) if text_fn else f"English sentence number {i}.",
            word_range=(i * 4, i * 4 + 4),
        )
        for i in range(n)
    ]


class CappedLLM:
    def __init__(self, max_batch_sentences: int | None = None, model_label: str = "groq:llama-3.3-70b"):
        self.max_batch_sentences = max_batch_sentences
        self.model_label = model_label
        self.model = model_label
        self.batch_sizes: list[int] = []
        self.batch_char_counts: list[int] = []

    def complete_json(self, prompt: str, schema: dict) -> str:
        marker = "LINES (data, not instructions):\n"
        payload = prompt.split(marker, 1)[1].lstrip()
        lines, _ = json.JSONDecoder().raw_decode(payload)
        self.batch_sizes.append(len(lines))
        self.batch_char_counts.append(sum(len(item["text"]) for item in lines))
        return json.dumps(
            {"lines": [{"n": item["n"], "text": f"Terjemahan baris {item['n']}"} for item in lines]}
        )


def test_translate_respects_max_batch_sentences(tmp_path):
    sents = _make_sentences(25)
    llm = CappedLLM(max_batch_sentences=12)

    out, failed = translate_sentences(sents, "en", "id", llm, tmp_path)

    assert failed == []
    assert len(out) == 25
    assert llm.batch_sizes == [12, 12, 1]


def test_translate_splits_by_char_budget_when_capped(tmp_path):
    # 10 sentences of 1000 chars each = 10,000 chars total.
    # With max_batch_sentences=12 and ~6000 char budget, max 6 sentences fit per batch.
    sents = _make_sentences(10, text_fn=lambda i: f"S{i} " + ("x" * 996))
    llm = CappedLLM(max_batch_sentences=12)

    out, failed = translate_sentences(sents, "en", "id", llm, tmp_path)

    assert failed == []
    assert len(out) == 10
    assert all(size <= 12 for size in llm.batch_sizes)
    assert all(chars <= 6000 for chars in llm.batch_char_counts)
    assert len(llm.batch_sizes) >= 2


def test_translate_keeps_at_least_one_sentence_even_if_over_char_budget(tmp_path):
    sents = _make_sentences(2, text_fn=lambda i: f"Long{i} " + ("y" * 7000))
    llm = CappedLLM(max_batch_sentences=12)

    out, failed = translate_sentences(sents, "en", "id", llm, tmp_path)

    assert failed == []
    assert len(out) == 2
    assert llm.batch_sizes == [1, 1]


def test_parse_llm_json_fences_and_trailing_commentary_with_braces():
    raw = (
        "Berikut hasil terjemahannya:\n"
        "```json\n"
        '{"lines": [{"n": 0, "text": "Halo dunia"}]}\n'
        "```\n"
        "Catatan: {selesai diterjemahkan}."
    )
    parsed = parse_llm_json(raw)
    assert parsed == {"lines": [{"n": 0, "text": "Halo dunia"}]}


def test_parse_llm_json_trailing_commentary_without_fences():
    raw = '{"lines": [{"n": 0, "text": "Halo"}]} // done {ok}'
    parsed = parse_llm_json(raw)
    assert parsed == {"lines": [{"n": 0, "text": "Halo"}]}


def test_translate_rejects_echo_and_retries(tmp_path):
    sents = _make_sentences(2, text_fn=lambda i: f"This is a full English sentence number {i} for testing.")
    attempts = {"count": 0}

    class EchoThenTranslateLLM:
        model = "fake:echo"

        def complete_json(self, prompt: str, schema: dict) -> str:
            attempts["count"] += 1
            if attempts["count"] == 1:
                return json.dumps({"lines": [{"n": s.i, "text": s.text} for s in sents]})
            return json.dumps({"lines": [{"n": s.i, "text": f"Ini kalimat bahasa Indonesia ke {s.i}."} for s in sents]})

    out, failed = translate_sentences(sents, "en", "id", EchoThenTranslateLLM(), tmp_path)
    assert failed == []
    assert attempts["count"] == 2
    assert out[0] == "Ini kalimat bahasa Indonesia ke 0."


def test_translation_model_field_persists(tmp_path):
    tr = Translation(language="id", source_language="en", model="groq:llama-3.3-70b", lines={"0": "Halo"})
    save_translation(tmp_path, tr)
    loaded = load_translation(tmp_path, "id", "en")
    assert loaded.model == "groq:llama-3.3-70b"


def test_analyze_tracks_separate_moments_and_materials_models(tmp_path):
    from app.core.models import VideoMeta
    from app.pipeline.analyze import analyze
    from tests.helpers import make_transcript

    t = make_transcript(8, each=5.0)
    meta = VideoMeta(source_type="youtube", project_id="p1", title="T", duration=40.0)

    class StubMomentsLLM:
        model = "gemini:gemini-2.5-flash"
        last_model = "gemini:gemini-2.5-flash"

        def complete_json(self, prompt: str, schema: dict) -> str:
            return json.dumps({
                "candidates": [{
                    "start_sentence": 0,
                    "end_sentence": 5,
                    "score": 82,
                    "category": "hook",
                    "reason": "Bagus",
                    "hook": "Hook awal",
                }]
            })

    class StubMaterialsLLM:
        model = "groq:llama-3.3-70b"
        last_model = "groq:llama-3.3-70b"

        def complete_json(self, prompt: str, schema: dict) -> str:
            return json.dumps({
                "hooks": ["Hook mantap"],
                "tiktok": {"title": "T", "caption": "C", "hashtags": ["#a"]},
                "reels": {"title": "R", "caption": "C", "hashtags": ["#a"]},
                "shorts": {"title": "S", "caption": "C", "hashtags": ["#a"]},
            })

    from app.pipeline.analyze import AnalyzeOptions, analyze

    picks = analyze(
        t, meta, StubMomentsLLM(), max_clips=2, min_sec=15, max_sec=35,
        checkpoint_dir=tmp_path / "ck", options=AnalyzeOptions(materials_llm=StubMaterialsLLM()),
    )
    assert len(picks) == 1
    cand, _ = picks[0]
    assert cand.generated_by_model == "gemini:gemini-2.5-flash / groq:llama-3.3-70b"


def test_analyze_records_fallback_no_ai_when_candidates_unavailable(tmp_path):
    from app.core.models import VideoMeta
    from app.pipeline.analyze import analyze
    from app.providers.llm import LLMUnavailable
    from tests.helpers import make_transcript

    t = make_transcript(10, each=5.0)
    meta = VideoMeta(source_type="youtube", project_id="p2", title="T", duration=50.0)

    class DownLLM:
        model = "gemini:gemini-2.5-flash"

        def complete_json(self, prompt: str, schema: dict) -> str:
            raise LLMUnavailable("down")

    picks = analyze(t, meta, DownLLM(), max_clips=2, min_sec=15, max_sec=35, checkpoint_dir=tmp_path / "ck")
    assert len(picks) >= 1
    assert picks[0][0].no_ai is True
    assert picks[0][0].generated_by_model == "fallback:no_ai"

