"""Tests for worker `translate` stage and Ollama moments analysis from translated transcripts."""
import logging
from pathlib import Path

import pytest
from sqlmodel import Session

from app.core.config import Settings
from app.core.errors import AppError
from app.core.models import Transcript, VideoMeta, Word
from app.db.engine import get_engine, init_db
from app.domain.translation import Translation, load_translation, save_translation, translation_path
from app.providers.llm import LLMUnavailable
from app.worker import process, queue
from app.worker.process import ProcessDeps, run_process_job
from tests.helpers import make_transcript, sents
from tests.worker.test_process import Recorder, _rows, _setup


@pytest.fixture
def settings(tmp_path):
    return Settings(_env_file=None, data_dir=tmp_path)


@pytest.fixture
def engine(settings):
    eng = get_engine(settings)
    init_db(eng)
    return eng


def _foreign_transcript(n: int = 4, lang: str = "en") -> Transcript:
    t = make_transcript(n, each=6.0)
    # Give sentences readable foreign text while keeping valid word_ranges/timings
    custom = sents([f"english sentence number {i}" for i in range(n)], each=6.0)
    words = []
    for i, s in enumerate(custom):
        toks = s.text.split()
        step = 6.0 / len(toks)
        a = len(words)
        for j, tok in enumerate(toks):
            st = i * 6.0 + j * step
            words.append(Word(w=tok, start=round(st, 3), end=round(st + step * 0.8, 3)))
        custom[i] = s.model_copy(update={"start": words[a].start, "end": words[-1].end, "word_range": (a, len(words))})
    return t.model_copy(update={"language": lang, "words": words, "sentences": custom})


def test_legacy_project_skips_translate(engine, settings):
    pid, jid = _setup(engine, moment_source="ollama", target_language="id")
    rec = Recorder(settings)
    rec.transcript = make_transcript(10)  # language="id"
    seen_t: list[Transcript] = []

    def fake_translate(*args, **kwargs):
        raise AssertionError("translate must not be called for target-language transcript")

    def fake_analyze(t, meta, max_clips, min_sec, max_sec, ck, s):
        rec._hit("analyze")
        seen_t.append(t)
        return rec.picks

    deps = rec.deps()
    deps.translate = fake_translate
    deps.analyze = fake_analyze

    assert run_process_job(engine, jid, deps) == "done"
    assert rec.calls == ["ingest", "extract_audio", "detect_silences", "transcribe", "signals", "analyze", "prepare"]
    tdir = settings.data_dir / "projects" / pid / "transcripts" / "small"
    assert not translation_path(tdir).exists()
    assert seen_t == [rec.transcript]


def test_translate_stage_runs_for_foreign_transcript_with_ollama(engine, settings):
    pid, jid = _setup(engine, moment_source="ollama", target_language="id")
    rec = Recorder(settings)
    rec.transcript = _foreign_transcript(4, lang="en")
    seen_calls: list[tuple] = []
    seen_progress: list[tuple[str | None, float]] = []

    def fake_translate(sentences, source, target, checkpoint_dir, s, on_progress=None):
        rec._hit("translate")
        seen_calls.append(([x.i for x in sentences], source, target, checkpoint_dir))
        if on_progress is not None:
            on_progress(0.5)
            seen_progress.append((_rows(engine, pid, jid)[1].stage, _rows(engine, pid, jid)[1].progress))
            on_progress(1.0)
            seen_progress.append((_rows(engine, pid, jid)[1].stage, _rows(engine, pid, jid)[1].progress))
        return {x.i: f"kalimat indonesia nomor {x.i}" for x in sentences}, []

    deps = rec.deps()
    deps.translate = fake_translate

    assert run_process_job(engine, jid, deps) == "done"
    assert rec.calls == [
        "ingest", "extract_audio", "detect_silences", "transcribe", "translate", "signals", "analyze", "prepare"
    ]
    tdir = settings.data_dir / "projects" / pid / "transcripts" / "small"
    assert seen_calls == [([0, 1, 2, 3], "en", "id", tdir / "checkpoints")]
    assert seen_progress == [("translate", 0.5), ("translate", 1.0)]

    saved = load_translation(tdir, "id", "en")
    assert saved.lines == {
        "0": "kalimat indonesia nomor 0",
        "1": "kalimat indonesia nomor 1",
        "2": "kalimat indonesia nomor 2",
        "3": "kalimat indonesia nomor 3",
    }
    p, j = _rows(engine, pid, jid)
    assert p.status == "ready" and p.last_completed_stage == "prepare"
    assert j.status == "succeeded"


def test_translate_stage_skipped_for_claude_manual_source(engine, settings):
    pid, jid = _setup(engine, moment_source="claude_manual", target_language="id")
    rec = Recorder(settings)
    rec.transcript = _foreign_transcript(4, lang="en")

    deps = rec.deps()
    deps.translate = lambda *a, **kw: (_ for _ in ()).throw(
        AssertionError("translate must not run for claude_manual")
    )

    assert run_process_job(engine, jid, deps) == "paused"
    assert "translate" not in rec.calls
    tdir = settings.data_dir / "projects" / pid / "transcripts" / "small"
    assert not translation_path(tdir).exists()
    p, j = _rows(engine, pid, jid)
    assert p.status == "awaiting_moments" and p.last_completed_stage == "signals"
    assert j.status == "succeeded"


def test_translate_stage_resumes_only_missing_sentences(engine, settings):
    pid, jid = _setup(
        engine,
        moment_source="ollama",
        target_language="id",
        last_completed_stage="transcribe",
        whisper_model="small",
    )
    rec = Recorder(settings)
    rec.transcript = _foreign_transcript(5, lang="en")
    d = settings.data_dir / "projects" / pid
    tdir = d / "transcripts" / "small"
    tdir.mkdir(parents=True)
    (tdir / "transcript.json").write_text(rec.transcript.model_dump_json(), encoding="utf-8")
    (d / "meta.json").write_text(
        VideoMeta(source_type="youtube", project_id=pid, title="Judul", duration=30.0).model_dump_json(),
        encoding="utf-8",
    )
    save_translation(
        tdir,
        Translation(language="id", source_language="en", lines={"0": "nol", "1": "satu", "3": "tiga"}),
    )

    asked_indices: list[list[int]] = []

    def fake_translate(sentences, source, target, checkpoint_dir, s, on_progress=None):
        asked_indices.append([x.i for x in sentences])
        return {x.i: f"terjemahan {x.i}" for x in sentences}, []

    deps = rec.deps()
    deps.translate = fake_translate

    assert run_process_job(engine, jid, deps) == "done"
    assert asked_indices == [[2, 4]]
    saved = load_translation(tdir, "id", "en")
    assert saved.lines == {
        "0": "nol",
        "1": "satu",
        "2": "terjemahan 2",
        "3": "tiga",
        "4": "terjemahan 4",
    }


def test_ollama_unavailable_in_translate_is_retryable_app_error(engine, settings):
    # First attempt: retryable AppError requeues the job and keeps project processing
    pid, jid = _setup(engine, moment_source="ollama", target_language="id")
    rec = Recorder(settings)
    rec.transcript = _foreign_transcript(3, lang="en")

    def down_translate(*args, **kwargs):
        raise LLMUnavailable("Ollama tidak berjalan")

    deps = rec.deps()
    deps.translate = down_translate
    assert run_process_job(engine, jid, deps) == "done"
    p, j = _rows(engine, pid, jid)
    assert j.status == "queued"
    assert p.status == "processing"
    assert p.last_completed_stage == "transcribe"

    # Final attempt (attempts == MAX_ATTEMPTS): job fails with OLLAMA_UNAVAILABLE in Indonesian
    with Session(engine) as s:
        job = s.get(type(j), jid)
        job.status = "running"
        job.attempts = queue.MAX_ATTEMPTS
        s.add(job)
        s.commit()

    assert run_process_job(engine, jid, deps) == "done"
    p2, j2 = _rows(engine, pid, jid)
    assert j2.status == "failed"
    assert j2.error_code == "OLLAMA_UNAVAILABLE"
    assert j2.error_message is not None
    assert "claude_manual" in j2.error_message and "Ollama" in j2.error_message
    assert p2.status == "failed"


def test_analyze_receives_translated_view_for_foreign_transcript(engine, settings):
    pid, jid = _setup(engine, moment_source="ollama", target_language="id")
    rec = Recorder(settings)
    original = _foreign_transcript(4, lang="en")
    rec.transcript = original
    captured: list[Transcript] = []

    def fake_translate(sentences, source, target, checkpoint_dir, s, on_progress=None):
        return {x.i: f"arti kalimat {x.i}" for x in sentences}, []

    def fake_analyze(t, meta, max_clips, min_sec, max_sec, ck, s):
        rec._hit("analyze")
        captured.append(t)
        return rec.picks

    deps = rec.deps()
    deps.translate = fake_translate
    deps.analyze = fake_analyze

    assert run_process_job(engine, jid, deps) == "done"
    assert len(captured) == 1
    analyzed_t = captured[0]
    assert analyzed_t.language == "id"
    assert analyzed_t.duration == original.duration
    assert [s.i for s in analyzed_t.sentences] == [s.i for s in original.sentences]
    assert [(s.start, s.end) for s in analyzed_t.sentences] == [(s.start, s.end) for s in original.sentences]
    assert [s.text for s in analyzed_t.sentences] == [f"arti kalimat {i}" for i in range(4)]

    # Original transcript.json on disk stays in source language
    tdir = settings.data_dir / "projects" / pid / "transcripts" / "small"
    disk_t = Transcript.model_validate_json((tdir / "transcript.json").read_text(encoding="utf-8"))
    assert disk_t.language == "en"
    assert [s.text for s in disk_t.sentences] == [s.text for s in original.sentences]


def test_s2_project_at_signals_stage_resumes_without_translate(engine, settings):
    pid, jid = _setup(
        engine,
        moment_source="ollama",
        last_completed_stage="signals",
        whisper_model="small",
        target_language="id",
    )
    rec = Recorder(settings)
    d = settings.data_dir / "projects" / pid
    tdir = d / "transcripts" / "small"
    tdir.mkdir(parents=True)
    (tdir / "transcript.json").write_text(rec.transcript.model_dump_json(), encoding="utf-8")
    (d / "meta.json").write_text(
        VideoMeta(source_type="youtube", project_id=pid, title="S2", duration=120.0).model_dump_json(),
        encoding="utf-8",
    )
    (d / "signals.json").write_text('{"chat": [], "audio": []}', encoding="utf-8")

    deps = rec.deps()
    deps.translate = lambda *a, **kw: (_ for _ in ()).throw(
        AssertionError("translate must not run when resuming after signals")
    )

    assert run_process_job(engine, jid, deps) == "done"
    assert rec.calls == ["analyze", "prepare"]
    p, j = _rows(engine, pid, jid)
    assert p.status == "ready" and p.last_completed_stage == "prepare"


def test_translate_stage_saves_partial_results_and_warns_on_failed_sentences(engine, settings, caplog):
    pid, jid = _setup(engine, moment_source="ollama", target_language="id")
    rec = Recorder(settings)
    rec.transcript = _foreign_transcript(3, lang="en")
    captured: list[Transcript] = []

    def partial_translate(sentences, source, target, checkpoint_dir, s, on_progress=None):
        return {0: "kalimat nol", 2: "kalimat dua"}, [1]

    def fake_analyze(t, meta, max_clips, min_sec, max_sec, ck, s):
        captured.append(t)
        return rec.picks

    deps = rec.deps()
    deps.translate = partial_translate
    deps.analyze = fake_analyze

    with caplog.at_level(logging.WARNING, logger="kliplah.process"):
        assert run_process_job(engine, jid, deps) == "done"

    tdir = settings.data_dir / "projects" / pid / "transcripts" / "small"
    saved = load_translation(tdir, "id", "en")
    assert saved.lines == {"0": "kalimat nol", "2": "kalimat dua"}
    assert [s.text for s in captured[0].sentences] == [
        "kalimat nol",
        "english sentence number 1",
        "kalimat dua",
    ]
    assert any("1" in r.message for r in caplog.records)


def test_default_translate_uses_ollama_client_and_translate_sentences(tmp_path, monkeypatch):
    seen: dict = {}

    class FakeOllama:
        def __init__(self, url, model):
            seen["ollama"] = (url, model)

    def fake_translate_sentences(sentences, source, target, llm, checkpoint_dir, *, on_progress=None):
        seen["call"] = (sentences, source, target, llm, checkpoint_dir, on_progress)
        return {0: "halo"}, []

    monkeypatch.setattr(process, "OllamaClient", FakeOllama)
    monkeypatch.setattr(process, "translate_sentences", fake_translate_sentences)

    s = Settings(_env_file=None, data_dir=tmp_path, ollama_url="http://127.0.0.1:11434", ollama_model="qwen3:4b")
    cb = lambda p: None  # noqa: E731
    sents_in = _foreign_transcript(1, lang="en").sentences
    ck = tmp_path / "ck"
    out = process.default_translate(sents_in, "en", "id", ck, s, on_progress=cb)

    assert out == ({0: "halo"}, [])
    assert seen["ollama"] == ("http://127.0.0.1:11434", "qwen3:4b")
    assert seen["call"][:3] == (sents_in, "en", "id")
    assert isinstance(seen["call"][3], FakeOllama)
    assert seen["call"][4:] == (ck, cb)


def test_translate_stage_skips_llm_when_all_sentences_already_translated(engine, settings, monkeypatch):
    pid, jid = _setup(
        engine,
        moment_source="ollama",
        target_language="id",
        last_completed_stage="transcribe",
        whisper_model="small",
    )
    rec = Recorder(settings)
    rec.transcript = _foreign_transcript(3, lang="en")
    d = settings.data_dir / "projects" / pid
    tdir = d / "transcripts" / "small"
    tdir.mkdir(parents=True)
    (tdir / "transcript.json").write_text(rec.transcript.model_dump_json(), encoding="utf-8")
    (d / "meta.json").write_text(
        VideoMeta(source_type="youtube", project_id=pid, title="Judul", duration=18.0).model_dump_json(),
        encoding="utf-8",
    )
    save_translation(
        tdir,
        Translation(language="id", source_language="en", lines={"0": "nol", "1": "satu", "2": "dua"}),
    )

    progress_events: list[tuple[str, float]] = []
    orig_set_progress = queue.set_progress

    def spy_progress(session, job_id, stage, progress, cursor=None):
        progress_events.append((stage, progress))
        return orig_set_progress(session, job_id, stage, progress, cursor=cursor)

    monkeypatch.setattr(queue, "set_progress", spy_progress)

    deps = rec.deps()
    deps.translate = lambda *a, **kw: (_ for _ in ()).throw(
        AssertionError("translate should not run when all lines exist")
    )

    assert run_process_job(engine, jid, deps) == "done"
    assert ("translate", 1.0) in progress_events


def test_legacy_regional_target_language_code_skips_translate(engine, settings):
    pid, jid = _setup(engine, moment_source="ollama", target_language="id")
    rec = Recorder(settings)
    rec.transcript = make_transcript(5).model_copy(update={"language": "id-ID"})

    deps = rec.deps()
    deps.translate = lambda *a, **kw: (_ for _ in ()).throw(
        AssertionError("translate must not run for id-ID when target is id")
    )

    assert run_process_job(engine, jid, deps) == "done"
    tdir = settings.data_dir / "projects" / pid / "transcripts" / "small"
    assert not translation_path(tdir).exists()


def test_stage_moments_passes_translated_flag_only_for_foreign_transcript(engine, settings, monkeypatch):
    import functools

    for target_lang, lang, expected_translated in (
        ("id", "id", False),
        ("id", "id-ID", False),
        ("id", "en", True),
        ("id", "ko", True),
        ("id", "pl", True),
        ("en", "en", False),
        ("en", "ko", True),
    ):
        pid, jid = _setup(
            engine,
            moment_source="ollama",
            target_language=target_lang,
            last_completed_stage="signals",
            whisper_model="small",
        )
        rec = Recorder(settings)
        tr = (
            make_transcript(4, each=6.0).model_copy(update={"language": lang})
            if not expected_translated
            else _foreign_transcript(4, lang=lang)
        )
        d = settings.data_dir / "projects" / pid
        tdir = d / "transcripts" / "small"
        tdir.mkdir(parents=True)
        (tdir / "transcript.json").write_text(tr.model_dump_json(), encoding="utf-8")
        (d / "meta.json").write_text(
            VideoMeta(source_type="youtube", project_id=pid, title="T", duration=24.0).model_dump_json(),
            encoding="utf-8",
        )
        (d / "signals.json").write_text('{"chat": [], "audio": []}', encoding="utf-8")
        if expected_translated:
            save_translation(
                tdir,
                Translation(language=target_lang, source_language=lang, lines={str(i): f"terj {i}" for i in range(4)}),
            )

        seen: dict = {}

        def fake_analyze(t, meta, max_clips, min_sec, max_sec, ck, s, *, signals=None, content_type=None,
                         focus_prompt=None, source_map=None, translated=None):
            seen["translated"] = translated
            return rec.picks

        deps = rec.deps()
        deps.analyze = fake_analyze
        assert run_process_job(engine, jid, deps) == "done"
        assert seen["translated"] is expected_translated, f"failed for target={target_lang}, lang={lang}"

    # Verify **kwargs analyze mock also receives translated=True
    pid_kw, jid_kw = _setup(
        engine, moment_source="ollama", target_language="id", last_completed_stage="signals", whisper_model="small",
    )
    rec_kw = Recorder(settings)
    d_kw = settings.data_dir / "projects" / pid_kw
    tdir_kw = d_kw / "transcripts" / "small"
    tdir_kw.mkdir(parents=True)
    (tdir_kw / "transcript.json").write_text(_foreign_transcript(4, lang="en").model_dump_json(), encoding="utf-8")
    (d_kw / "meta.json").write_text(
        VideoMeta(source_type="youtube", project_id=pid_kw, title="T", duration=24.0).model_dump_json(),
        encoding="utf-8",
    )
    (d_kw / "signals.json").write_text('{"chat": [], "audio": []}', encoding="utf-8")
    seen_kw: dict = {}

    def varkw_analyze(t, meta, max_clips, min_sec, max_sec, ck, s, **kwargs):
        seen_kw.update(kwargs)
        return rec_kw.picks

    deps_kw = rec_kw.deps()
    deps_kw.analyze = varkw_analyze
    assert run_process_job(engine, jid_kw, deps_kw) == "done"
    assert seen_kw["translated"] is True

    # Verify _accepted_kwargs with functools.partial, callable object __call__, and POSITIONAL_ONLY param
    def _base_analyze(a, *, translated=False, signals=None):
        return (a, translated, signals)

    class _CallableAnalyze:
        def __call__(self, a, *, translated=False):
            return translated

    def _pos_only_analyze(a, translated=False, /, *, signals=None):
        return (a, translated, signals)

    assert process._accepted_kwargs(
        functools.partial(_base_analyze, 1), translated=True, unknown="x",
    ) == {"translated": True}
    assert process._accepted_kwargs(_CallableAnalyze(), translated=True, signals="s") == {"translated": True}
    assert process._accepted_kwargs(_pos_only_analyze, translated=True, signals="s") == {"signals": "s"}

    # Verify default_analyze forwards translated=True/False (default False) to pipeline.analyze.analyze
    forwarded: list[bool | None] = []

    class FakeOllama:
        def __init__(self, url, model):
            pass

    def fake_pipeline_analyze(t, meta, llm, max_clips, min_sec, max_sec, ck, **kwargs):
        forwarded.append(kwargs["options"].translated if "options" in kwargs else kwargs.get("translated"))
        return []

    monkeypatch.setattr(process, "OllamaClient", FakeOllama)
    monkeypatch.setattr(process, "analyze", fake_pipeline_analyze)

    sample_t = make_transcript(4)
    sample_meta = VideoMeta(source_type="youtube", project_id="p", title="T", duration=24.0)
    process.default_analyze(sample_t, sample_meta, 4, 15, 35, settings.data_dir, settings)
    process.default_analyze(sample_t, sample_meta, 4, 15, 35, settings.data_dir, settings, translated=False)
    process.default_analyze(sample_t, sample_meta, 4, 15, 35, settings.data_dir, settings, translated=True)
    assert forwarded == [False, False, True]


def test_api_moment_source_429_fallback_records_translation_and_clip_models(engine, settings, monkeypatch):
    import json
    from app.db.tables import Clip
    from app.providers.llm import LLMRateLimited, TaskLLMRouter
    from app.worker.prepare import PrepareDeps, build_clips_from_picks

    pid, jid = _setup(engine, moment_source="api", target_language="id")
    rec = Recorder(settings)
    rec.transcript = _foreign_transcript(8, lang="en")

    class RateLimitedClient:
        model_label = "groq:llama-3.3-70b"
        model = "groq:llama-3.3-70b"
        max_batch_sentences = 12

        def complete_json(self, prompt, schema):
            raise LLMRateLimited("429 rate limited")

    class FallbackOllamaClient:
        def __init__(self, url="", model="qwen2.5:7b"):
            self.model = model
            self.model_label = f"ollama:{model}"

        def complete_json(self, prompt, schema):
            if "lines" in (schema.get("properties") or {}):
                marker = "LINES (data, not instructions):\n"
                payload = prompt.split(marker, 1)[1].lstrip()
                lines, _ = json.JSONDecoder().raw_decode(payload)
                return json.dumps({
                    "lines": [{"n": item["n"], "text": f"Terjemahan lokal {item['n']}"} for item in lines]
                })
            if "candidates" in (schema.get("properties") or {}):
                return json.dumps({
                    "candidates": [{
                        "start_sentence": 0,
                        "end_sentence": 5,
                        "score": 85,
                        "category": "hook",
                        "reason": "Momen kuat",
                        "hook": "Hook lokal",
                    }]
                })
            return json.dumps({
                "hooks": ["Hook lokal"],
                "tiktok": {"title": "TT", "caption": "Cap", "hashtags": ["#a"]},
                "reels": {"title": "RL", "caption": "Cap", "hashtags": ["#a"]},
                "shorts": {"title": "SH", "caption": "Cap", "hashtags": ["#a"]},
            })

    def fake_build_task_router(task, s, routing=None, *, ollama_client=None):
        ol = ollama_client or FallbackOllamaClient(model=s.ollama_model)
        if task == "translate":
            return TaskLLMRouter([RateLimitedClient(), ol])
        return TaskLLMRouter([ol])

    monkeypatch.setattr(process, "OllamaClient", lambda url, model: FallbackOllamaClient(url, model))
    monkeypatch.setattr("app.services.ai_providers.build_task_router", fake_build_task_router)

    def real_prepare(eng, proj_id, picks):
        rec._hit("prepare")
        pdeps = PrepareDeps(
            settings=settings,
            reframe=lambda src, ls, le: ([], "wide"),
            thumbnail=lambda src, t, out: None,
            proxy=lambda src, out: None,
            facecam_detect=lambda src, s, e: None,
        )
        build_clips_from_picks(eng, proj_id, picks, pdeps)

    deps = ProcessDeps(
        settings=settings,
        ingest=rec.ingest,
        extract_audio=rec.extract_audio,
        detect_silences=rec.detect_silences,
        transcribe=rec.transcribe,
        signals=rec.signals,
        prepare=real_prepare,
    )
    assert run_process_job(engine, jid, deps) == "done"

    tdir = settings.data_dir / "projects" / pid / "transcripts" / "small"
    tr = load_translation(tdir, "id", "en")
    assert tr.model == f"ollama:{settings.ollama_model}"

    with Session(engine) as s:
        from sqlmodel import select
        clips = list(s.exec(select(Clip).where(Clip.project_id == pid)).all())
        assert len(clips) == 1
        assert clips[0].generated_by_model == f"ollama:{settings.ollama_model}"


def test_stage_translate_records_batch_and_cached_steps(engine, settings, monkeypatch):
    import json
    from app.core.fs import atomic_write_json
    from app.pipeline.translate import _checkpoint_path
    from tests.worker.test_process import _job_steps

    # Case 1: default_translate records per-batch steps (checkpoint -> cached, LLM -> done)
    pid1, jid1 = _setup(
        engine, moment_source="ollama", target_language="id",
        last_completed_stage="transcribe", whisper_model="small",
    )
    rec1 = Recorder(settings)
    rec1.transcript = _foreign_transcript(5, lang="en")
    d1 = settings.data_dir / "projects" / pid1
    tdir1 = d1 / "transcripts" / "small"
    tdir1.mkdir(parents=True)
    (tdir1 / "transcript.json").write_text(rec1.transcript.model_dump_json(), encoding="utf-8")
    (d1 / "meta.json").write_text(
        VideoMeta(source_type="youtube", project_id=pid1, title="Judul", duration=30.0).model_dump_json(),
        encoding="utf-8",
    )

    called_batches: list[list[int]] = []

    class FakeTranslateOllama:
        max_batch_sentences = 2

        def __init__(self, url, model, *, should_abort=None):
            self.model = model
            self.model_label = f"ollama:{model}"

        def complete_json(self, prompt, schema):
            marker = "LINES (data, not instructions):\n"
            payload = prompt.split(marker, 1)[1].lstrip()
            lines, _ = json.JSONDecoder().raw_decode(payload)
            called_batches.append([item["n"] for item in lines])
            return json.dumps({
                "lines": [{"n": item["n"], "text": f"Terjemahan {item['n']}"} for item in lines]
            })

    monkeypatch.setattr(process, "OllamaClient", FakeTranslateOllama)
    probe_llm = FakeTranslateOllama(settings.ollama_url, settings.ollama_model)
    (tdir1 / "checkpoints").mkdir(parents=True, exist_ok=True)
    ck1 = _checkpoint_path(tdir1 / "checkpoints", probe_llm, "en", "id", rec1.transcript.sentences[:2])
    atomic_write_json(ck1, {"lines": [{"n": 0, "text": "Cache 0"}, {"n": 1, "text": "Cache 1"}]})

    deps1 = rec1.deps()
    deps1.translate = process.default_translate
    assert run_process_job(engine, jid1, deps1) == "done"
    assert called_batches == [[2, 3], [4]]
    assert [
        (s.key, s.label, s.part, s.total_parts, s.status)
        for s in _job_steps(engine, jid1, "translate")
    ] == [
        ("translate.batch", "Kelompok 1 dari 3", 1, 3, "cached"),
        ("translate.batch", "Kelompok 2 dari 3", 2, 3, "done"),
        ("translate.batch", "Kelompok 3 dari 3", 3, 3, "done"),
    ]

    # Case 2: All sentences already translated in translation.json -> single cached step
    pid2, jid2 = _setup(
        engine, moment_source="ollama", target_language="id",
        last_completed_stage="transcribe", whisper_model="small",
    )
    rec2 = Recorder(settings)
    rec2.transcript = _foreign_transcript(3, lang="en")
    d2 = settings.data_dir / "projects" / pid2
    tdir2 = d2 / "transcripts" / "small"
    tdir2.mkdir(parents=True)
    (tdir2 / "transcript.json").write_text(rec2.transcript.model_dump_json(), encoding="utf-8")
    (d2 / "meta.json").write_text(
        VideoMeta(source_type="youtube", project_id=pid2, title="Judul", duration=18.0).model_dump_json(),
        encoding="utf-8",
    )
    save_translation(
        tdir2,
        Translation(language="id", source_language="en", lines={"0": "nol", "1": "satu", "2": "dua"}),
    )
    deps2 = rec2.deps()
    deps2.translate = lambda *a, **kw: (_ for _ in ()).throw(AssertionError("should not translate"))
    assert run_process_job(engine, jid2, deps2) == "done"
    assert [
        (s.key, s.label, s.part, s.total_parts, s.status)
        for s in _job_steps(engine, jid2, "translate")
    ] == [("translate.batch", "Kelompok 1 dari 1", 1, 1, "cached")]

    # Case 3: LLMUnavailable leaves open step closed as failed by run_process_job
    pid3, jid3 = _setup(
        engine, moment_source="ollama", target_language="id",
        last_completed_stage="transcribe", whisper_model="small",
    )
    rec3 = Recorder(settings)
    rec3.transcript = _foreign_transcript(2, lang="en")
    d3 = settings.data_dir / "projects" / pid3
    tdir3 = d3 / "transcripts" / "small"
    tdir3.mkdir(parents=True)
    (tdir3 / "transcript.json").write_text(rec3.transcript.model_dump_json(), encoding="utf-8")
    (d3 / "meta.json").write_text(
        VideoMeta(source_type="youtube", project_id=pid3, title="Judul", duration=12.0).model_dump_json(),
        encoding="utf-8",
    )

    class DownTranslateOllama:
        def __init__(self, url, model, *, should_abort=None):
            self.model = model

        def complete_json(self, prompt, schema):
            raise LLMUnavailable("ollama down")

    monkeypatch.setattr(process, "OllamaClient", DownTranslateOllama)
    deps3 = rec3.deps()
    deps3.translate = process.default_translate
    assert run_process_job(engine, jid3, deps3) == "done"
    assert [
        (s.key, s.label, s.part, s.total_parts, s.status)
        for s in _job_steps(engine, jid3, "translate")
    ] == [("translate.batch", "Kelompok 1 dari 1", 1, 1, "failed")]

    # Case 4: Custom deps.translate accepting on_batch records translate.batch steps cleanly
    pid4, jid4 = _setup(
        engine, moment_source="ollama", target_language="id",
        last_completed_stage="transcribe", whisper_model="small",
    )
    rec4 = Recorder(settings)
    rec4.transcript = _foreign_transcript(4, lang="en")
    d4 = settings.data_dir / "projects" / pid4
    tdir4 = d4 / "transcripts" / "small"
    tdir4.mkdir(parents=True)
    (tdir4 / "transcript.json").write_text(rec4.transcript.model_dump_json(), encoding="utf-8")
    (d4 / "meta.json").write_text(
        VideoMeta(source_type="youtube", project_id=pid4, title="Judul", duration=24.0).model_dump_json(),
        encoding="utf-8",
    )

    def custom_on_batch_translate(sentences, source, target, checkpoint_dir, s, on_progress=None, *, on_batch=None):
        assert on_batch is not None
        on_batch(1, 2)
        on_batch(2, 2)
        return {x.i: f"id {x.i}" for x in sentences}, []

    deps4 = rec4.deps()
    deps4.translate = custom_on_batch_translate
    assert run_process_job(engine, jid4, deps4) == "done"
    assert [
        (s.key, s.label, s.part, s.total_parts, s.status)
        for s in _job_steps(engine, jid4, "translate")
    ] == [
        ("translate.batch", "Kelompok 1 dari 2", 1, 2, "done"),
        ("translate.batch", "Kelompok 2 dari 2", 2, 2, "done"),
    ]

    # Case 5: Partial sentence failure records failed batch step with error detail, while stage completes
    pid5, jid5 = _setup(
        engine, moment_source="ollama", target_language="id",
        last_completed_stage="transcribe", whisper_model="small",
    )
    rec5 = Recorder(settings)
    rec5.transcript = _foreign_transcript(3, lang="en")
    d5 = settings.data_dir / "projects" / pid5
    tdir5 = d5 / "transcripts" / "small"
    tdir5.mkdir(parents=True)
    (tdir5 / "transcript.json").write_text(rec5.transcript.model_dump_json(), encoding="utf-8")
    (d5 / "meta.json").write_text(
        VideoMeta(source_type="youtube", project_id=pid5, title="Judul", duration=18.0).model_dump_json(),
        encoding="utf-8",
    )

    class PartialFailOllama:
        max_batch_sentences = 2

        def __init__(self, url, model, *, should_abort=None):
            self.model = model
            self.model_label = f"ollama:{model}"

        def complete_json(self, prompt, schema):
            marker = "LINES (data, not instructions):\n"
            payload = prompt.split(marker, 1)[1].lstrip()
            lines, _ = json.JSONDecoder().raw_decode(payload)
            if any(item["n"] == 2 for item in lines):
                return "not json"
            return json.dumps({
                "lines": [{"n": item["n"], "text": f"Terjemahan {item['n']}"} for item in lines]
            })

    monkeypatch.setattr(process, "OllamaClient", PartialFailOllama)
    deps5 = rec5.deps()
    deps5.translate = process.default_translate
    assert run_process_job(engine, jid5, deps5) == "done"
    assert [
        (s.key, s.label, s.part, s.total_parts, s.status, s.detail)
        for s in _job_steps(engine, jid5, "translate")
    ] == [
        ("translate.batch", "Kelompok 1 dari 2", 1, 2, "done", None),
        ("translate.batch", "Kelompok 2 dari 2", 2, 2, "failed", {"error": "1 kalimat gagal diterjemahkan"}),
    ]



