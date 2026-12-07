"""Tests for S3 non-target YouTube subtitle plan integration in worker process stages."""
import json

import pytest

from app.core.config import Settings
from app.core.models import Transcript, VideoMeta
from app.db.engine import get_engine, init_db
from app.worker.process import ProcessDeps, run_process_job
from tests.helpers import make_transcript
from tests.worker.test_process import Recorder, _rows, _setup

SUBS_MANUAL_SAMPLE = {
    "events": [
        {"tStartMs": 1000, "dDurationMs": 2000, "segs": [{"utf8": "hello world"}]},
        {"tStartMs": 4500, "dDurationMs": 1500, "segs": [{"utf8": "how are you"}]},
    ]
}


@pytest.fixture
def settings(tmp_path):
    return Settings(_env_file=None, data_dir=tmp_path)


@pytest.fixture
def engine(settings):
    eng = get_engine(settings)
    init_db(eng)
    return eng


def test_process_downloads_non_target_subtitle_and_labels_language(engine, settings):
    pid, jid = _setup(engine, moment_source="claude_manual", transcript_source="auto",
                      source_language=None, target_language="id")
    d = settings.data_dir / "projects" / pid
    rec = Recorder(settings)
    sub_calls: list[tuple] = []

    def fake_ingest(project, s):
        rec._hit("ingest")
        d.mkdir(parents=True, exist_ok=True)
        (d / "source.mp4").write_bytes(b"v")
        return d / "source.mp4", VideoMeta(
            source_type="youtube", project_id=project.id, title="English Talk", channel="Ch",
            duration=20.0, video_id="dQw4w9WgXcQ", subtitles={"manual": ["en"], "auto": []},
        )

    def fake_download_subs(vid, lang, kind, out_dir, s):
        rec._hit("download_subs")
        sub_calls.append((vid, lang, kind, out_dir))
        out_dir.mkdir(parents=True, exist_ok=True)
        dest = out_dir / f"{vid}.{lang}.json3"
        dest.write_text(json.dumps(SUBS_MANUAL_SAMPLE), encoding="utf-8")
        return dest

    deps = rec.deps()
    deps.ingest = fake_ingest
    deps.download_subs = fake_download_subs
    deps.transcribe = lambda *a, **kw: (_ for _ in ()).throw(AssertionError("Whisper must not be called"))

    assert run_process_job(engine, jid, deps) == "paused"
    assert sub_calls == [("dQw4w9WgXcQ", "en", "manual", d / "subs")]

    p, _ = _rows(engine, pid, jid)
    assert p.transcript_source == "youtube_manual"
    assert p.source_language == "en"

    meta = VideoMeta.model_validate_json((d / "meta.json").read_text(encoding="utf-8"))
    assert meta.transcript_source == "youtube_manual"
    assert meta.source_language == "en"

    tpath = d / "transcripts" / "youtube-manual-en" / "transcript.json"
    assert tpath.exists()
    t = Transcript.model_validate_json(tpath.read_text(encoding="utf-8"))
    assert t.language == "en"
    assert [s.text for s in t.sentences] == ["hello world", "how are you"]


def test_s2_project_with_target_subs_unchanged(engine, settings):
    pid, jid = _setup(engine, moment_source="claude_manual", transcript_source="auto",
                      source_language=None, target_language="id")
    d = settings.data_dir / "projects" / pid
    rec = Recorder(settings)
    sub_calls: list[tuple] = []

    def fake_ingest(project, s):
        rec._hit("ingest")
        d.mkdir(parents=True, exist_ok=True)
        (d / "source.mp4").write_bytes(b"v")
        return d / "source.mp4", VideoMeta(
            source_type="youtube", project_id=project.id, title="Video ID", channel="Ch",
            duration=20.0, video_id="dQw4w9WgXcQ", subtitles={"manual": ["id"], "auto": ["id"]},
        )

    def fake_download_subs(vid, lang, kind, out_dir, s):
        rec._hit("download_subs")
        sub_calls.append((vid, lang, kind, out_dir))
        out_dir.mkdir(parents=True, exist_ok=True)
        dest = out_dir / f"{vid}.{lang}.json3"
        dest.write_text(json.dumps(SUBS_MANUAL_SAMPLE), encoding="utf-8")
        return dest

    deps = rec.deps()
    deps.ingest = fake_ingest
    deps.download_subs = fake_download_subs
    deps.transcribe = lambda *a, **kw: (_ for _ in ()).throw(AssertionError("Whisper must not be called"))

    assert run_process_job(engine, jid, deps) == "paused"
    assert sub_calls == [("dQw4w9WgXcQ", "id", "manual", d / "subs")]

    p, _ = _rows(engine, pid, jid)
    assert p.transcript_source == "youtube_manual"
    assert p.source_language == "id"
    tpath = d / "transcripts" / "youtube-manual-id" / "transcript.json"
    assert tpath.exists()
    t = Transcript.model_validate_json(tpath.read_text(encoding="utf-8"))
    assert t.language == "id"


def test_process_explicit_youtube_auto_downloads_spoken_language(engine, settings):
    pid, jid = _setup(engine, moment_source="claude_manual", transcript_source="youtube_auto",
                      source_language=None, target_language="id")
    d = settings.data_dir / "projects" / pid
    rec = Recorder(settings)
    sub_calls: list[tuple] = []

    meta_ko = VideoMeta(
        source_type="youtube", project_id=pid, title="Korean Stream", channel="Ch",
        duration=20.0, video_id="dQw4w9WgXcQ", subtitles={"manual": [], "auto": ["ko"]},
    )

    def fake_ingest(project, s):
        rec._hit("ingest")
        d.mkdir(parents=True, exist_ok=True)
        (d / "source.mp4").write_bytes(b"v")
        return d / "source.mp4", meta_ko

    def fake_download_subs(vid, lang, kind, out_dir, s):
        rec._hit("download_subs")
        sub_calls.append((vid, lang, kind, out_dir))
        out_dir.mkdir(parents=True, exist_ok=True)
        dest = out_dir / f"{vid}.{lang}.json3"
        dest.write_text(json.dumps(SUBS_MANUAL_SAMPLE), encoding="utf-8")
        return dest

    deps = ProcessDeps(
        settings=settings,
        probe=lambda proj, s: meta_ko,
        ingest=fake_ingest,
        extract_audio=rec.extract_audio,
        detect_silences=rec.detect_silences,
        download_subs=fake_download_subs,
        signals=rec.signals,
        transcribe=lambda *a, **kw: (_ for _ in ()).throw(AssertionError("Whisper must not be called")),
    )

    assert run_process_job(engine, jid, deps) == "paused"
    assert sub_calls == [("dQw4w9WgXcQ", "ko", "auto", d / "subs")]

    p, _ = _rows(engine, pid, jid)
    assert p.transcript_source == "youtube_auto"
    assert p.source_language == "ko"
    tpath = d / "transcripts" / "youtube-auto-ko" / "transcript.json"
    assert tpath.exists()
    assert Transcript.model_validate_json(tpath.read_text(encoding="utf-8")).language == "ko"


def test_process_auto_fallback_to_whisper_preserves_explicit_source_language(engine, settings):
    pid, jid = _setup(engine, moment_source="claude_manual", transcript_source="auto",
                      source_language="ko", target_language="id")
    d = settings.data_dir / "projects" / pid
    rec = Recorder(settings)
    seen_lang: list[str | None] = []

    def fake_ingest(project, s):
        rec._hit("ingest")
        d.mkdir(parents=True, exist_ok=True)
        (d / "source.mp4").write_bytes(b"v")
        return d / "source.mp4", VideoMeta(
            source_type="youtube", project_id=project.id, title="No Manual", channel="Ch",
            duration=20.0, video_id="dQw4w9WgXcQ", subtitles={"manual": [], "auto": ["ko"]},
        )

    def fake_transcribe(wav, duration, tdir, model, corrections, on_progress=None,
                        language=None, target_language="id"):
        seen_lang.append(language)
        t = make_transcript(10).model_copy(update={"language": language or "id"})
        (tdir / "transcript.json").write_text(t.model_dump_json(), encoding="utf-8")
        return t

    deps = rec.deps()
    deps.ingest = fake_ingest
    deps.transcribe = fake_transcribe

    assert run_process_job(engine, jid, deps) == "paused"
    assert seen_lang == ["ko"]
    p, _ = _rows(engine, pid, jid)
    assert p.transcript_source == "whisper"
    assert p.source_language == "ko"


def test_process_auto_prefers_requested_source_language_in_manual_subs(engine, settings):
    pid, jid = _setup(engine, moment_source="claude_manual", transcript_source="auto",
                      source_language="ja", target_language="id")
    d = settings.data_dir / "projects" / pid
    rec = Recorder(settings)
    sub_calls: list[tuple] = []

    def fake_ingest(project, s):
        rec._hit("ingest")
        d.mkdir(parents=True, exist_ok=True)
        (d / "source.mp4").write_bytes(b"v")
        return d / "source.mp4", VideoMeta(
            source_type="youtube", project_id=project.id, title="JP Video", channel="Ch",
            duration=20.0, video_id="dQw4w9WgXcQ", subtitles={"manual": ["en", "ja"], "auto": []},
        )

    def fake_download_subs(vid, lang, kind, out_dir, s):
        rec._hit("download_subs")
        sub_calls.append((vid, lang, kind, out_dir))
        out_dir.mkdir(parents=True, exist_ok=True)
        dest = out_dir / f"{vid}.{lang}.json3"
        dest.write_text(json.dumps(SUBS_MANUAL_SAMPLE), encoding="utf-8")
        return dest

    deps = rec.deps()
    deps.ingest = fake_ingest
    deps.download_subs = fake_download_subs
    deps.transcribe = lambda *a, **kw: (_ for _ in ()).throw(AssertionError("Whisper must not be called"))

    assert run_process_job(engine, jid, deps) == "paused"
    assert sub_calls == [("dQw4w9WgXcQ", "ja", "manual", d / "subs")]
    p, _ = _rows(engine, pid, jid)
    assert p.source_language == "ja"
    tpath = d / "transcripts" / "youtube-manual-ja" / "transcript.json"
    assert tpath.exists()
    assert Transcript.model_validate_json(tpath.read_text(encoding="utf-8")).language == "ja"


def test_stage_transcribe_youtube_subs_step(engine, settings):
    from tests.worker.test_process import _job_steps

    # Case 1: Fresh YouTube subtitle download records transcribe.subs -> done
    pid1, jid1 = _setup(
        engine, moment_source="claude_manual", transcript_source="youtube_manual",
        source_language="en", target_language="id",
    )
    d1 = settings.data_dir / "projects" / pid1
    rec = Recorder(settings)
    meta1 = VideoMeta(
        source_type="youtube", project_id=pid1, title="Talk", channel="Ch",
        duration=20.0, video_id="dQw4w9WgXcQ", subtitles={"manual": ["en"], "auto": []},
    )
    seen_running: list[str] = []

    def fake_download_subs(vid, lang, kind, out_dir, s):
        seen_running.extend(st.key for st in _job_steps(engine, jid1, "transcribe") if st.status == "running")
        out_dir.mkdir(parents=True, exist_ok=True)
        dest = out_dir / f"{vid}.{lang}.json3"
        dest.write_text(json.dumps(SUBS_MANUAL_SAMPLE), encoding="utf-8")
        return dest

    deps1 = rec.deps()
    deps1.ingest = lambda proj, s: (d1 / "source.mp4", meta1)
    deps1.download_subs = fake_download_subs
    d1.mkdir(parents=True, exist_ok=True)
    (d1 / "source.mp4").write_bytes(b"v")
    assert run_process_job(engine, jid1, deps1) == "paused"
    assert seen_running == ["transcribe.subs"]
    assert [(st.key, st.label, st.status) for st in _job_steps(engine, jid1, "transcribe")] == [
        ("transcribe.subs", "Mengunduh subtitel YouTube", "done"),
    ]

    # Case 2: Cached transcript.json records transcribe.subs -> cached without calling download_subs
    pid2, jid2 = _setup(
        engine, moment_source="claude_manual", transcript_source="youtube_manual",
        source_language="en", target_language="id", last_completed_stage="audio",
    )
    d2 = settings.data_dir / "projects" / pid2
    tdir2 = d2 / "transcripts" / "youtube-manual-en"
    tdir2.mkdir(parents=True, exist_ok=True)
    (d2 / "meta.json").write_text(
        VideoMeta(
            source_type="youtube", project_id=pid2, title="Talk", duration=20.0,
            video_id="dQw4w9WgXcQ", transcript_source="youtube_manual", source_language="en",
        ).model_dump_json(),
        encoding="utf-8",
    )
    (tdir2 / "transcript.json").write_text(
        make_transcript(4).model_copy(update={"language": "en"}).model_dump_json(),
        encoding="utf-8",
    )
    deps2 = rec.deps()
    deps2.download_subs = lambda *a, **kw: (_ for _ in ()).throw(AssertionError("download_subs must not run when cached"))
    assert run_process_job(engine, jid2, deps2) == "paused"
    assert [(st.key, st.label, st.status) for st in _job_steps(engine, jid2, "transcribe")] == [
        ("transcribe.subs", "Mengunduh subtitel YouTube", "cached"),
    ]

    # Case 3: Failure in download_subs marks transcribe.subs -> failed
    pid3, jid3 = _setup(
        engine, moment_source="claude_manual", transcript_source="youtube_manual",
        source_language="en", target_language="id", last_completed_stage="audio",
    )
    d3 = settings.data_dir / "projects" / pid3
    d3.mkdir(parents=True, exist_ok=True)
    (d3 / "meta.json").write_text(
        VideoMeta(
            source_type="youtube", project_id=pid3, title="Talk", duration=20.0,
            video_id="dQw4w9WgXcQ", transcript_source="youtube_manual", source_language="en",
        ).model_dump_json(),
        encoding="utf-8",
    )
    deps3 = rec.deps()
    deps3.download_subs = lambda *a, **kw: (_ for _ in ()).throw(RuntimeError("sub download failed"))
    assert run_process_job(engine, jid3, deps3) == "done"
    assert [(st.key, st.label, st.status) for st in _job_steps(engine, jid3, "transcribe")] == [
        ("transcribe.subs", "Mengunduh subtitel YouTube", "failed"),
    ]

    # Case 4: Schema-invalid cached transcript.json must fail validation BEFORE creating a cached JobStep
    pid4, jid4 = _setup(
        engine, moment_source="claude_manual", transcript_source="youtube_manual",
        source_language="en", target_language="id", last_completed_stage="audio",
    )
    d4 = settings.data_dir / "projects" / pid4
    tdir4 = d4 / "transcripts" / "youtube-manual-en"
    tdir4.mkdir(parents=True, exist_ok=True)
    (d4 / "meta.json").write_text(
        VideoMeta(
            source_type="youtube", project_id=pid4, title="Talk", duration=20.0,
            video_id="dQw4w9WgXcQ", transcript_source="youtube_manual", source_language="en",
        ).model_dump_json(),
        encoding="utf-8",
    )
    (tdir4 / "transcript.json").write_text(json.dumps({"invalid": "schema"}), encoding="utf-8")
    deps4 = rec.deps()
    deps4.download_subs = lambda *a, **kw: (_ for _ in ()).throw(AssertionError("download_subs should not run"))
    assert run_process_job(engine, jid4, deps4) == "done"
    _, j4 = _rows(engine, pid4, jid4)
    assert j4.status == "failed"
    assert _job_steps(engine, jid4, "transcribe") == []

