import json
from pathlib import Path

import pytest
from sqlmodel import Session

from app.core.config import Settings
from app.core.models import Candidate, Materials, PlatformCaption, VideoMeta
from app.db.engine import get_engine, init_db
from app.db.tables import Job, Project
from app.pipeline.ingest import IngestError
from app.pipeline.signals import Signals
from app.worker import process, queue
from app.worker.process import STAGES, ProcessDeps, load_picks, run_process_job, save_picks
from tests.helpers import make_transcript


def _pick(start=0.0, end=40.0) -> tuple[Candidate, Materials]:
    cap = PlatformCaption(title="judul", caption="isi", hashtags=["#a"])
    c = Candidate(start_sentence=0, end_sentence=6, start=start, end=end, llm_score=80, category="cerita",
                  reason="alasan", hook="hook", score=80)
    return c, Materials(hook="hook", tiktok=cap, reels=cap, shorts=cap)


@pytest.fixture
def settings(tmp_path):
    return Settings(_env_file=None, data_dir=tmp_path)


@pytest.fixture
def engine(settings):
    eng = get_engine(settings)
    init_db(eng)
    return eng


class Recorder:
    """Mocked pipeline that records the order of calls."""

    def __init__(self, settings: Settings):
        self.settings = settings
        self.calls: list[str] = []
        self.after = None  # optional hook(name) run after each mocked call
        self.transcript = make_transcript(20)
        self.picks = [_pick()]
        self.prepared = None
        self.progress: list[float] = []

    def _hit(self, name):
        self.calls.append(name)
        if self.after:
            self.after(name)

    def ingest(self, project, settings):
        self._hit("ingest")
        d = Path(settings.data_dir) / "projects" / project.id
        d.mkdir(parents=True, exist_ok=True)
        (d / "source.mp4").write_bytes(b"v")
        return d / "source.mp4", VideoMeta(source_type="youtube", project_id=project.id, title="Judul",
                                           channel="Kanal", duration=120.0, video_id="dQw4w9WgXcQ",
                                           heatmap=[{"start": 0, "end": 1, "value": 1.0}])

    def extract_audio(self, src, wav):
        self._hit("extract_audio")
        wav.write_bytes(b"w")

    def detect_silences(self, wav):
        self._hit("detect_silences")
        return [(1.0, 1.5)]

    def transcribe(self, wav, duration, tdir, model, corrections, on_progress=None):
        on_progress(0.5)
        self._hit("transcribe")
        (tdir / "transcript.json").write_text(self.transcript.model_dump_json(), encoding="utf-8")
        return self.transcript

    def signals(self, project, meta, smap, settings):
        self._hit("signals")
        return Signals()

    def analyze(self, t, meta, max_clips, min_sec, max_sec, checkpoint_dir, settings):
        self._hit("analyze")
        return self.picks

    def prepare(self, engine, project_id, picks):
        self._hit("prepare")
        self.prepared = picks

    def deps(self) -> ProcessDeps:
        return ProcessDeps(settings=self.settings, ingest=self.ingest, extract_audio=self.extract_audio,
                           detect_silences=self.detect_silences, transcribe=self.transcribe,
                           signals=self.signals, analyze=self.analyze, prepare=self.prepare)


def _setup(engine, **fields) -> tuple[str, str]:
    """A project plus its claimed (running) process job."""
    fields.setdefault("youtube_url", "https://youtu.be/dQw4w9WgXcQ")
    with Session(engine, expire_on_commit=False) as s:
        p = Project(**fields)
        s.add(p)
        s.commit()
        job = queue.enqueue(s, "process", p.id)
        assert queue.claim_next(s).id == job.id
        return p.id, job.id


def _rows(engine, pid, jid) -> tuple[Project, Job]:
    with Session(engine) as s:
        return s.get(Project, pid), s.get(Job, jid)


def test_stages_constant():
    assert STAGES == ("ingest", "audio", "transcribe", "translate", "signals", "moments", "prepare")


def test_process_runs_all_stages_with_ollama_source(engine, settings):
    pid, jid = _setup(engine, moment_source="ollama")
    rec = Recorder(settings)
    assert run_process_job(engine, jid, rec.deps()) == "done"
    assert rec.calls == ["ingest", "extract_audio", "detect_silences", "transcribe", "signals", "analyze", "prepare"]
    p, j = _rows(engine, pid, jid)
    assert p.status == "ready" and p.last_completed_stage == "prepare"
    assert j.status == "succeeded" and j.progress == 1.0
    assert (p.title, p.channel, p.duration_sec, p.video_id, p.has_heatmap) == (
        "Judul", "Kanal", 120.0, "dQw4w9WgXcQ", True)
    d = settings.data_dir / "projects" / pid
    assert json.loads((d / "silences.json").read_text(encoding="utf-8")) == [[1.0, 1.5]]
    assert json.loads((d / "meta.json").read_text(encoding="utf-8"))["project_id"] == pid
    assert load_picks(d / "picks.json") == rec.picks
    assert rec.prepared == rec.picks


def test_transcribe_progress_is_reported(engine, settings):
    pid, jid = _setup(engine)
    rec = Recorder(settings)
    seen = []
    rec.after = lambda name: name == "transcribe" and seen.append(_rows(engine, pid, jid)[1])
    run_process_job(engine, jid, rec.deps())
    assert (seen[0].stage, seen[0].progress) == ("transcribe", 0.5)


def test_claude_manual_pauses_after_transcribe(engine, settings):
    pid, jid = _setup(engine, moment_source="claude_manual")
    rec = Recorder(settings)
    assert run_process_job(engine, jid, rec.deps()) == "paused"
    assert "analyze" not in rec.calls and "prepare" not in rec.calls
    p, j = _rows(engine, pid, jid)
    assert p.status == "awaiting_moments" and p.last_completed_stage == "signals"
    assert j.status == "succeeded"


def test_resume_skips_completed_stages(engine, settings):
    pid, jid = _setup(engine, moment_source="ollama", last_completed_stage="transcribe", whisper_model="org/m:v3")
    rec = Recorder(settings)
    d = settings.data_dir / "projects" / pid
    tdir = d / "transcripts" / "org-m-v3"
    tdir.mkdir(parents=True)
    (tdir / "transcript.json").write_text(rec.transcript.model_dump_json(), encoding="utf-8")
    meta = VideoMeta(source_type="youtube", project_id=pid, title="Judul", duration=120.0)
    (d / "meta.json").write_text(meta.model_dump_json(), encoding="utf-8")
    seen = {}

    def analyze(t, m, max_clips, min_sec, max_sec, checkpoint_dir, s):
        rec._hit("analyze")
        seen.update(t=t, meta=m, ck=checkpoint_dir)
        return rec.picks

    deps = rec.deps()
    deps.analyze = analyze
    assert run_process_job(engine, jid, deps) == "done"
    assert rec.calls == ["signals", "analyze", "prepare"]
    assert seen == {"t": rec.transcript, "meta": meta, "ck": tdir / "checkpoints"}
    assert _rows(engine, pid, jid)[0].status == "ready"


def test_resume_prepare_reads_saved_picks(engine, settings):
    pid, jid = _setup(engine, moment_source="claude_manual", last_completed_stage="moments")
    rec = Recorder(settings)
    picks = [_pick(0, 40), _pick(60, 100)]
    d = settings.data_dir / "projects" / pid
    d.mkdir(parents=True)
    save_picks(d / "picks.json", picks)
    assert run_process_job(engine, jid, rec.deps()) == "done"
    assert rec.calls == ["prepare"] and rec.prepared == picks


def test_yields_between_stages_when_render_queued(engine, settings):
    pid, jid = _setup(engine, moment_source="ollama")
    rec = Recorder(settings)

    def queue_render(name):
        if name == "detect_silences":
            with Session(engine) as s:
                queue.enqueue(s, "render", pid)

    rec.after = queue_render
    assert run_process_job(engine, jid, rec.deps()) == "yield"
    assert "transcribe" not in rec.calls
    p, j = _rows(engine, pid, jid)
    assert p.last_completed_stage == "audio" and p.status == "processing"
    assert j.status == "running"  # the worker loop requeues it


def test_ingest_error_maps_to_app_error(engine, settings):
    pid, jid = _setup(engine)
    deps = Recorder(settings).deps()

    def boom(project, s):
        raise IngestError("VIDEO_UNAVAILABLE", "Video ini privat, dihapus, atau dibatasi umur.")

    deps.ingest = boom
    run_process_job(engine, jid, deps)
    p, j = _rows(engine, pid, jid)
    assert j.status == "failed" and j.error_code == "VIDEO_UNAVAILABLE"
    assert j.error_message == "Video ini privat, dihapus, atau dibatasi umur."
    assert p.status == "failed" and p.last_completed_stage is None


def test_retryable_error_requeues_job_and_keeps_project_processing(engine, settings):
    pid, jid = _setup(engine)
    deps = Recorder(settings).deps()

    def flaky(project, s):
        raise IngestError("NETWORK", "Gagal mengunduh", retryable=True)

    deps.ingest = flaky
    run_process_job(engine, jid, deps)
    p, j = _rows(engine, pid, jid)
    assert j.status == "queued" and p.status == "processing"


def test_unknown_exception_fails_job_with_unknown(engine, settings):
    pid, jid = _setup(engine)
    deps = Recorder(settings).deps()
    deps.detect_silences = lambda wav: 1 / 0
    run_process_job(engine, jid, deps)
    p, j = _rows(engine, pid, jid)
    assert j.status == "failed" and j.error_code == "UNKNOWN"
    assert p.status == "failed" and p.last_completed_stage == "ingest"


def test_clip_durations_default_from_profile(engine, settings):
    pid, jid = _setup(engine, moment_source="ollama", content_type="stream", min_clip_sec=0, max_clip_sec=0)
    rec = Recorder(settings)
    seen = {}

    def analyze(t, meta, max_clips, min_sec, max_sec, checkpoint_dir, s):
        seen.update(min=min_sec, max=max_sec, n=max_clips)
        return rec.picks

    deps = rec.deps()
    deps.analyze = analyze
    assert run_process_job(engine, jid, deps) == "done"
    assert seen == {"min": 15, "max": 35, "n": 8}


def test_default_ingest_upload_path_from_project_row(engine, settings, monkeypatch):
    pid, jid = _setup(engine, source_type="upload", youtube_url=None, original_filename="rekaman.mp4")
    seen = {}

    def fake_ingest_file(path, s, project_id=None, ranges=None):
        seen.update(path=path, project_id=project_id, ranges=ranges)
        raise IngestError("INVALID_URL", "stop")

    monkeypatch.setattr(process, "ingest_file", fake_ingest_file)
    deps = Recorder(settings).deps()
    deps.ingest = process.default_ingest
    run_process_job(engine, jid, deps)
    assert seen == {"path": settings.data_dir / "uploads" / pid / "rekaman.mp4", "project_id": pid, "ranges": None}


def test_default_ingest_youtube_uses_project_id(engine, settings, monkeypatch):
    import os

    pid, _ = _setup(engine)
    seen = {}
    monkeypatch.setattr(
        process, "ingest_youtube",
        lambda url, s, project_id=None, ranges=None, cookies_browser="", encode_threads=None, range_max_height=None:
        seen.update(url=url, project_id=project_id, ranges=ranges, cookies_browser=cookies_browser,
                    encode_threads=encode_threads, range_max_height=range_max_height),
    )
    with Session(engine) as s:
        process.default_ingest(s.get(Project, pid), settings)
    assert seen == {
        "url": "https://youtu.be/dQw4w9WgXcQ", "project_id": pid, "ranges": None,
        "cookies_browser": "", "encode_threads": max(1, (os.cpu_count() or 1) - 2), "range_max_height": 720,
    }


def test_picks_roundtrip(tmp_path):
    picks = [_pick(0, 40), _pick(50, 95)]
    save_picks(tmp_path / "picks.json", picks)
    raw = json.loads((tmp_path / "picks.json").read_text(encoding="utf-8"))
    assert set(raw[0]) == {"candidate", "materials"}
    assert load_picks(tmp_path / "picks.json") == picks


def test_default_prepare_delegates_to_prepare_stage(monkeypatch):
    from app.worker import prepare

    seen = []
    monkeypatch.setattr(prepare, "prepare_project_clips",
                        lambda engine, pid, picks, **kw: seen.append((engine, pid, picks, kw.get("settings"))))
    ProcessDeps().prepare("eng", "x", [])
    custom = Settings(_env_file=None, data_dir=Path("custom-dir"))
    process.default_prepare("eng", "y", [], settings=custom)
    assert seen == [("eng", "x", [], None), ("eng", "y", [], custom)]


def test_run_process_job_forwards_custom_settings_to_default_prepare(engine, settings, monkeypatch):
    from app.worker import prepare

    pid, jid = _setup(engine, moment_source="claude_manual", last_completed_stage="moments")
    d = settings.data_dir / "projects" / pid
    d.mkdir(parents=True)
    save_picks(d / "picks.json", [_pick(0, 40)])
    seen = {}

    def fake_prepare(eng, project_id, picks, *, settings=None):
        seen.update(engine=eng, project_id=project_id, count=len(picks), settings=settings)

    monkeypatch.setattr(prepare, "prepare_project_clips", fake_prepare)
    assert run_process_job(engine, jid, ProcessDeps(settings=settings)) == "done"
    assert seen == {"engine": engine, "project_id": pid, "count": 1, "settings": settings}


def test_stage_timings_accumulated_across_all_stages_and_job_timestamps(engine, settings, monkeypatch):
    from datetime import datetime, timedelta, timezone

    t = datetime(2026, 12, 1, 10, 0, 0, tzinfo=timezone.utc)

    def now():
        return t

    def advance(sec: float):
        nonlocal t
        t = t + timedelta(seconds=sec)

    monkeypatch.setattr(queue, "now", now)
    pid, jid = _setup(engine, moment_source="ollama")
    rec = Recorder(settings)

    stage_durations = {
        "ingest": 2.5,
        "extract_audio": 0.7,
        "detect_silences": 0.5,
        "transcribe": 3.0,
        "signals": 0.8,
        "analyze": 4.5,
        "prepare": 1.5,
    }
    rec.after = lambda name: advance(stage_durations[name])

    started: list[str] = []
    progress_calls: list[tuple[str, float]] = []
    orig_start = queue.start_stage
    orig_prog = queue.set_progress

    def spy_start(session, job_id, stage):
        started.append(stage)
        return orig_start(session, job_id, stage)

    def spy_prog(session, job_id, stage, progress, cursor=None):
        progress_calls.append((stage, progress))
        return orig_prog(session, job_id, stage, progress, cursor=cursor)

    monkeypatch.setattr(queue, "start_stage", spy_start)
    monkeypatch.setattr(queue, "set_progress", spy_prog)

    assert run_process_job(engine, jid, rec.deps()) == "done"
    p, j = _rows(engine, pid, jid)
    assert started == list(STAGES)
    for st in STAGES:
        assert (st, 0.0) in progress_calls
        assert (st, 1.0) in progress_calls
    assert p.stage_timings == {
        "ingest": 2.5,
        "audio": 1.2,
        "transcribe": 3.0,
        "translate": 0.0,
        "signals": 0.8,
        "moments": 4.5,
        "prepare": 1.5,
    }
    assert j.progress_detail is None
    assert j.stage == "prepare" and j.progress == 1.0


def test_stage_timings_accumulates_across_failure_and_retry(engine, settings, monkeypatch):
    from datetime import datetime, timedelta, timezone

    t = datetime(2026, 12, 1, 10, 0, 0, tzinfo=timezone.utc)
    monkeypatch.setattr(queue, "now", lambda: t)

    def advance(sec: float):
        nonlocal t
        t = t + timedelta(seconds=sec)

    pid, jid = _setup(engine, moment_source="claude_manual")
    rec = Recorder(settings)
    attempt = 0

    def flaky_ingest(project, s):
        nonlocal attempt
        attempt += 1
        if attempt == 1:
            advance(3.2)
            raise IngestError("NETWORK", "timeout", retryable=True)
        advance(1.8)
        return rec.ingest(project, s)

    audio_attempt = 0

    def flaky_audio(src, wav):
        nonlocal audio_attempt
        audio_attempt += 1
        if audio_attempt == 1:
            advance(2.1)
            raise RuntimeError("audio crash")
        advance(0.9)
        return rec.extract_audio(src, wav)

    deps = rec.deps()
    deps.ingest = flaky_ingest
    deps.extract_audio = flaky_audio

    # Attempt 1 fails in ingest after 3.2s -> retryable, requeued
    assert run_process_job(engine, jid, deps) == "done"
    p1, j1 = _rows(engine, pid, jid)
    assert j1.status == "queued" and p1.status == "processing"
    assert p1.last_completed_stage is None
    assert p1.stage_timings == {"ingest": 3.2}

    # Re-claim after backoff and fail in audio (non-retryable)
    advance(5.0)
    with Session(engine) as s:
        assert queue.claim_next(s).id == jid
    assert run_process_job(engine, jid, deps) == "done"
    p2, j2 = _rows(engine, pid, jid)
    assert j2.status == "failed" and p2.status == "failed"
    assert p2.last_completed_stage == "ingest"
    assert p2.stage_timings == {"ingest": 5.0, "audio": 2.1}

    # Manual retry resumes from last_completed_stage="ingest" -> succeeds audio and pauses at claude_manual moments
    with Session(engine) as s:
        p_row = s.get(Project, pid)
        p_row.status = "queued"
        s.add(p_row)
        s.commit()
        jid2 = queue.enqueue(s, "process", pid).id
        assert queue.claim_next(s).id == jid2

    advance(100.0)  # idle gap before manual retry must not affect timings
    assert run_process_job(engine, jid2, deps) == "paused"
    p3, j3 = _rows(engine, pid, jid2)
    assert p3.status == "awaiting_moments" and p3.last_completed_stage == "signals"
    assert j3.status == "succeeded" and j3.stage == "moments" and j3.progress_detail is None
    assert p3.stage_timings["ingest"] == 5.0
    assert p3.stage_timings["audio"] == 3.0
    assert "moments" not in p3.stage_timings


def test_stage_ingest_wires_progress_throttled_and_early_meta_preserving_probe(engine, settings, monkeypatch):
    # Case 1: project ALREADY has probe metadata saved at creation -> preserved by _on_early_meta
    pid1, jid1 = _setup(
        engine, moment_source="claude_manual", title="Judul Probe", channel="Kanal Probe", duration_sec=600.0
    )
    mono = 100.0
    monkeypatch.setattr(process.time, "monotonic", lambda: mono)

    orig_set_progress = queue.set_progress
    orig_set_detail = queue.set_progress_detail
    flushed: list[tuple[str, float, dict | None]] = []

    def spy_prog(session, job_id, stage, progress, cursor=None):
        orig_set_progress(session, job_id, stage, progress, cursor=cursor)
        if stage == "ingest":
            flushed.append((stage, progress, None))

    def spy_detail(session, job_id, detail):
        orig_set_detail(session, job_id, detail)
        if flushed:
            flushed[-1] = (flushed[-1][0], flushed[-1][1], detail)

    monkeypatch.setattr(queue, "set_progress", spy_prog)
    monkeypatch.setattr(queue, "set_progress_detail", spy_detail)

    mid_state: list[tuple[Project, Job]] = []
    cur_jid = jid1

    def fake_ingest_with_callbacks(project, s, on_progress=None, on_meta=None):
        nonlocal mono
        assert on_progress is not None and on_meta is not None
        on_meta(VideoMeta(
            source_type="youtube", project_id=project.id, title="Judul YT", channel="Kanal YT",
            duration=120.0, video_id="dQw4w9WgXcQ", heatmap=[{"start": 0, "end": 1, "value": 0.9}],
        ))
        on_progress(0.0, {"phase": "downloading", "downloaded_bytes": 0, "total_bytes": 1000, "eta_sec": 10})
        mono += 0.1
        on_progress(0.005, {"phase": "downloading", "downloaded_bytes": 5, "total_bytes": 1000, "eta_sec": 9})  # throttled
        mono += 0.1
        on_progress(0.02, {"phase": "downloading", "downloaded_bytes": 20, "total_bytes": 1000, "eta_sec": 8})  # min_delta
        mono += 0.6
        on_progress(0.021, {"phase": "downloading", "downloaded_bytes": 21, "total_bytes": 1000, "eta_sec": 7})  # time
        mono += 0.01
        on_progress(0.021, {"phase": "merging"})  # phase changed -> immediate flush
        mid_state.append(_rows(engine, project.id, cur_jid))
        d = Path(s.data_dir) / "projects" / project.id
        d.mkdir(parents=True, exist_ok=True)
        (d / "source.mp4").write_bytes(b"v")
        return d / "source.mp4", VideoMeta(
            source_type="youtube", project_id=project.id, title="Judul YT", channel="Kanal YT",
            duration=120.0, video_id="dQw4w9WgXcQ", heatmap=[{"start": 0, "end": 1, "value": 0.9}],
        )

    rec = Recorder(settings)
    deps = rec.deps()
    deps.ingest = fake_ingest_with_callbacks
    assert run_process_job(engine, jid1, deps) == "paused"

    mid_p1, mid_j1 = mid_state[0]
    assert mid_p1.title == "Judul Probe"
    assert mid_p1.channel == "Kanal Probe"
    assert mid_p1.duration_sec == 600.0
    assert mid_p1.video_id == "dQw4w9WgXcQ"
    assert mid_p1.has_heatmap is True
    assert mid_j1.progress == pytest.approx(0.021)
    assert mid_j1.progress_detail == {"phase": "merging"}
    assert flushed == [
        ("ingest", 0.0, None),
        ("ingest", 0.0, {"phase": "downloading", "downloaded_bytes": 0, "total_bytes": 1000, "eta_sec": 10}),
        ("ingest", 0.02, {"phase": "downloading", "downloaded_bytes": 20, "total_bytes": 1000, "eta_sec": 8}),
        ("ingest", 0.021, {"phase": "downloading", "downloaded_bytes": 21, "total_bytes": 1000, "eta_sec": 7}),
        ("ingest", 0.021, {"phase": "merging"}),
        ("ingest", 1.0, None),
    ]

    # Case 2: project WITHOUT probe metadata -> _on_early_meta populates all fields mid-ingest
    pid2, jid2 = _setup(engine, moment_source="claude_manual")
    cur_jid = jid2
    flushed.clear()
    mid_state.clear()
    assert run_process_job(engine, jid2, deps) == "paused"
    mid_p2, _ = mid_state[0]
    assert (mid_p2.title, mid_p2.channel, mid_p2.duration_sec, mid_p2.video_id, mid_p2.has_heatmap) == (
        "Judul YT", "Kanal YT", 120.0, "dQw4w9WgXcQ", True
    )


def test_stage_moments_forwards_unthrottled_progress_and_detail(engine, settings, monkeypatch):
    pid, jid = _setup(engine, moment_source="ollama", last_completed_stage="signals", whisper_model="small")
    d = settings.data_dir / "projects" / pid
    (d / "transcripts" / "small").mkdir(parents=True)
    rec = Recorder(settings)
    (d / "transcripts" / "small" / "transcript.json").write_text(rec.transcript.model_dump_json(), encoding="utf-8")
    (d / "meta.json").write_text(
        VideoMeta(source_type="youtube", project_id=pid, title="Judul", duration=120.0).model_dump_json(),
        encoding="utf-8",
    )
    (d / "signals.json").write_text(Signals().model_dump_json(), encoding="utf-8")

    # Freeze monotonic clock so throttling would drop rapid tiny updates if throttle were enabled
    monkeypatch.setattr(process.time, "monotonic", lambda: 500.0)
    seen_details: list[tuple[float, dict | None]] = []

    def fake_pipeline_analyze(t, meta, llm, max_clips, min_sec, max_sec, ck, **kwargs):
        cb = kwargs.get("on_progress")
        assert cb is not None
        cb(0.0, {"phase": "windows", "part": 1, "total_parts": 4})
        seen_details.append((_rows(engine, pid, jid)[1].progress, _rows(engine, pid, jid)[1].progress_detail))
        cb(0.002, {"phase": "windows", "part": 1, "total_parts": 4})
        seen_details.append((_rows(engine, pid, jid)[1].progress, _rows(engine, pid, jid)[1].progress_detail))
        cb(0.92, {"phase": "materials", "part": 1, "total_parts": 2})
        seen_details.append((_rows(engine, pid, jid)[1].progress, _rows(engine, pid, jid)[1].progress_detail))
        return rec.picks

    class DummyOllama:
        def __init__(self, url, model):
            pass

    monkeypatch.setattr(process, "OllamaClient", DummyOllama)
    monkeypatch.setattr(process, "analyze", fake_pipeline_analyze)

    deps = rec.deps()
    deps.analyze = process.default_analyze
    assert run_process_job(engine, jid, deps) == "done"

    assert seen_details == [
        (0.0, {"phase": "windows", "part": 1, "total_parts": 4}),
        (0.002, {"phase": "windows", "part": 1, "total_parts": 4}),
        (0.92, {"phase": "materials", "part": 1, "total_parts": 2}),
    ]
    _, j_final = _rows(engine, pid, jid)
    assert j_final.progress_detail is None and j_final.progress == 1.0


def test_default_ingest_forwards_callbacks_when_accepted(engine, settings, monkeypatch):
    pid, _ = _setup(engine)
    seen = {}

    def fake_ingest_youtube(url, s, project_id=None, ranges=None, cookies_browser="",
                            encode_threads=None, range_max_height=None, on_progress=None, on_meta=None):
        seen.update(on_progress=on_progress, on_meta=on_meta)
        return Path("x.mp4"), VideoMeta(source_type="youtube", project_id=pid, title="T", duration=10.0)

    monkeypatch.setattr(process, "ingest_youtube", fake_ingest_youtube)
    prog = lambda f, d=None: None  # noqa: E731
    meta = lambda m: None  # noqa: E731
    with Session(engine) as s:
        process.default_ingest(s.get(Project, pid), settings, on_progress=prog, on_meta=meta)
    assert seen == {"on_progress": prog, "on_meta": meta}


def test_yield_clears_progress_detail_from_completed_stage(engine, settings):
    pid, jid = _setup(engine, moment_source="ollama", last_completed_stage="signals", whisper_model="small")
    d = settings.data_dir / "projects" / pid
    (d / "transcripts" / "small").mkdir(parents=True)
    rec = Recorder(settings)
    (d / "transcripts" / "small" / "transcript.json").write_text(rec.transcript.model_dump_json(), encoding="utf-8")
    (d / "meta.json").write_text(
        VideoMeta(source_type="youtube", project_id=pid, title="Judul", duration=120.0).model_dump_json(),
        encoding="utf-8",
    )
    (d / "signals.json").write_text(Signals().model_dump_json(), encoding="utf-8")

    def fake_analyze(t, meta, llm, max_clips, min_sec, max_sec, ck, **kwargs):
        kwargs["on_progress"](0.5, {"phase": "windows", "part": 2, "total_parts": 4})
        with Session(engine) as s:
            queue.enqueue(s, "render", pid)
        return rec.picks

    deps = rec.deps()
    deps.analyze = fake_analyze
    assert run_process_job(engine, jid, deps) == "yield"
    p, j = _rows(engine, pid, jid)
    assert p.last_completed_stage == "moments"
    assert j.progress == 1.0
    assert j.progress_detail is None


def test_process_refreshes_clip_bounds_updated_before_moments(engine, settings):
    from app.services import projects as project_service

    pid, jid = _setup(engine, moment_source="ollama", last_completed_stage=None, whisper_model="small")
    with Session(engine) as s:
        p = s.get(Project, pid)
        p.min_clip_sec = 30
        p.max_clip_sec = 90
        s.add(p)
        s.commit()

    rec = Recorder(settings)
    seen_bounds: list[tuple[int, int]] = []

    def fake_ingest(project, cfg):
        project_service.update_clip_bounds(engine, pid, 12, 42)
        return rec.ingest(project, cfg)

    def fake_analyze(t, meta, max_clips, min_sec, max_sec, ck, cfg):
        seen_bounds.append((min_sec, max_sec))
        return rec.analyze(t, meta, max_clips, min_sec, max_sec, ck, cfg)

    deps = rec.deps()
    deps.ingest = fake_ingest
    deps.analyze = fake_analyze
    assert run_process_job(engine, jid, deps) == "done"
    assert seen_bounds == [(12, 42)]


def test_progress_reporter_flushes_unknown_total_bytes_and_refreshes_last_progress_at(engine, settings, monkeypatch):
    from datetime import timedelta

    pid, jid = _setup(engine, moment_source="claude_manual")
    mono = 100.0
    now_dt = queue.now()
    monkeypatch.setattr("app.worker.process.time.monotonic", lambda: mono)
    monkeypatch.setattr(queue, "now", lambda: now_dt)
    seen_snapshots: list[tuple[float, dict | None, object]] = []

    def fake_ingest_unknown_total(project, s, on_progress=None):
        nonlocal mono, now_dt
        assert on_progress is not None
        on_progress(0.0, {"phase": "downloading", "downloaded_bytes": 1_000_000, "total_bytes": None, "speed_bps": 500_000.0})
        with Session(engine) as check:
            j1 = check.get(Job, jid)
            seen_snapshots.append((j1.progress, dict(j1.progress_detail or {}), j1.last_progress_at))
        mono += 0.6
        now_dt = now_dt + timedelta(seconds=1)
        on_progress(0.0, {"phase": "downloading", "downloaded_bytes": 2_000_000, "total_bytes": None, "speed_bps": 600_000.0})
        with Session(engine) as check:
            j2 = check.get(Job, jid)
            seen_snapshots.append((j2.progress, dict(j2.progress_detail or {}), j2.last_progress_at))
        return Recorder(s).ingest(project, s)

    rec = Recorder(settings)
    deps = rec.deps()
    deps.ingest = fake_ingest_unknown_total
    assert run_process_job(engine, jid, deps) == "paused"
    assert len(seen_snapshots) == 2
    assert seen_snapshots[0][0] == 0.0 and seen_snapshots[1][0] == 0.0
    assert seen_snapshots[1][1]["downloaded_bytes"] == 2_000_000
    assert seen_snapshots[1][1]["speed_bps"] == 600_000.0
    assert seen_snapshots[1][2] > seen_snapshots[0][2]


def test_job_cancelled_passes_through_ytdlp_unwrapped():
    from yt_dlp.utils import DownloadCancelled, DownloadError
    from app.worker.cancel import JobCancelled

    assert issubclass(JobCancelled, DownloadCancelled)
    assert not issubclass(JobCancelled, DownloadError)


def test_cancel_during_ingest_progress_stops_job(engine, settings, monkeypatch):
    pid, jid = _setup(engine, moment_source="claude_manual")
    mono = 100.0
    monkeypatch.setattr("app.worker.process.time.monotonic", lambda: mono)

    def fake_ingest(project, s, on_progress=None):
        nonlocal mono
        assert on_progress is not None
        on_progress(0.1, {"phase": "downloading", "downloaded_bytes": 100, "total_bytes": 1000})
        with Session(engine) as api_s:
            queue.request_cancel(api_s, jid)
        mono += 0.6
        on_progress(0.2, {"phase": "downloading", "downloaded_bytes": 200, "total_bytes": 1000})
        raise AssertionError("should have raised JobCancelled")

    rec = Recorder(settings)
    deps = rec.deps()
    deps.ingest = fake_ingest
    outcome = run_process_job(engine, jid, deps)
    assert outcome == "done"

    with Session(engine) as s:
        j = s.get(Job, jid)
        p = s.get(Project, pid)
        assert j.status == "cancelled"
        assert j.error_code is None
        assert j.progress_detail is None
        assert p.status == "cancelled"
        assert p.last_completed_stage is None
        assert "ingest" in (p.stage_timings or {})


def test_cancel_between_stages_stops_at_next_stage(engine, settings):
    pid, jid = _setup(engine, moment_source="claude_manual")
    rec = Recorder(settings)
    orig_extract = rec.extract_audio

    def audio_then_cancel(src, wav):
        orig_extract(src, wav)
        with Session(engine) as api_s:
            queue.request_cancel(api_s, jid)

    deps = rec.deps()
    deps.extract_audio = audio_then_cancel
    outcome = run_process_job(engine, jid, deps)
    assert outcome == "done"

    with Session(engine) as s:
        p = s.get(Project, pid)
        j = s.get(Job, jid)
        assert p.last_completed_stage == "audio"
        assert p.status == "cancelled"
        assert j.status == "cancelled"
    assert "transcribe" not in rec.calls


def test_cancelled_job_is_not_retried_or_failed(engine, settings, monkeypatch):
    from app.worker.main import run_next

    mono = 100.0
    monkeypatch.setattr("app.worker.process.time.monotonic", lambda: mono)
    with Session(engine, expire_on_commit=False) as s:
        p = Project(youtube_url="https://youtu.be/dQw4w9WgXcQ")
        s.add(p)
        s.commit()
        job = queue.enqueue(s, "process", p.id)
        pid, jid = p.id, job.id

    rec = Recorder(settings)

    def cancel_during_ingest(project, s, on_progress=None):
        nonlocal mono
        with Session(engine) as api_s:
            queue.request_cancel(api_s, jid)
        mono += 0.6
        if on_progress is not None:
            on_progress(0.1, {"phase": "downloading", "downloaded_bytes": 10, "total_bytes": 100})
        return rec.ingest(project, s)

    deps = rec.deps()
    deps.ingest = cancel_during_ingest
    assert run_next(engine, settings, process_deps=deps) is True

    with Session(engine) as s:
        j = s.get(Job, jid)
        p = s.get(Project, pid)
        assert j.status == "cancelled"
        assert j.error_code is None
        assert j.status != "queued"
        assert p.status == "cancelled"


def test_part_file_kept_on_cancel(engine, settings, monkeypatch):
    from app.core.fs import project_dir

    pid, jid = _setup(engine, moment_source="claude_manual")
    pdir = project_dir(settings, pid)
    pdir.mkdir(parents=True, exist_ok=True)
    part = pdir / "source.mp4.part"
    part.write_bytes(b"partial-data")

    mono = 100.0
    monkeypatch.setattr("app.worker.process.time.monotonic", lambda: mono)

    def fake_ingest(project, s, on_progress=None):
        nonlocal mono
        with Session(engine) as api_s:
            queue.request_cancel(api_s, jid)
        mono += 0.6
        if on_progress is not None:
            on_progress(0.3, {"phase": "downloading", "downloaded_bytes": 300, "total_bytes": 1000})
        raise AssertionError("should have cancelled")

    rec = Recorder(settings)
    deps = rec.deps()
    deps.ingest = fake_ingest
    assert run_process_job(engine, jid, deps) == "done"
    assert part.exists()
    assert part.read_bytes() == b"partial-data"


def test_cancel_during_range_download_leaves_no_complete_looking_file(settings, tmp_path, monkeypatch):
    from app.core.fs import project_dir
    from app.pipeline import ingest as ingest_mod
    from app.worker.cancel import JobCancelled

    pid = "proj_range_cancel"
    pdir = project_dir(settings, pid)
    pdir.mkdir(parents=True, exist_ok=True)
    fake_info = {
        "id": "dQw4w9WgXcQ",
        "title": "Range Cancel",
        "duration": 120.0,
        "formats": [],
    }

    class FakeYDL:
        def __init__(self, opts):
            self.opts = opts

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def extract_info(self, url, download=False):
            return fake_info

        def download(self, urls):
            out = pdir / "source_r0.mp4"
            out.write_bytes(b"incomplete-range")
            raise JobCancelled()

    monkeypatch.setattr(ingest_mod, "YoutubeDL", FakeYDL)
    with pytest.raises(JobCancelled):
        ingest_mod.ingest_youtube(
            "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
            settings,
            project_id=pid,
            ranges=[[0, 30]],
        )
    assert not (pdir / "source_r0.mp4").exists()


def test_moments_stage_forwards_should_abort_to_ollama_client(engine, settings, monkeypatch):
    import httpx
    import json
    import time

    pid, jid = _setup(engine, moment_source="ollama", last_completed_stage="signals", whisper_model="small")
    d = settings.data_dir / "projects" / pid
    (d / "transcripts" / "small").mkdir(parents=True)
    rec = Recorder(settings)
    (d / "transcripts" / "small" / "transcript.json").write_text(rec.transcript.model_dump_json(), encoding="utf-8")
    (d / "meta.json").write_text(
        VideoMeta(source_type="youtube", project_id=pid, title="Judul", duration=120.0).model_dump_json(),
        encoding="utf-8",
    )
    (d / "signals.json").write_text(Signals().model_dump_json(), encoding="utf-8")

    seen = {}

    def fake_ollama_ctor(url, model, *, should_abort=None):
        seen["should_abort"] = should_abort

        class AbortableStream(httpx.SyncByteStream):
            def __iter__(self):
                yield json.dumps({"response": '{"candidates":', "done": False}).encode("utf-8") + b"\n"
                with Session(engine) as s:
                    queue.request_cancel(s, jid)
                time.sleep(0.55)  # allow _Run.check_cancel 0.5s throttle to elapse
                yield json.dumps({"response": " []}", "done": True}).encode("utf-8") + b"\n"

        return process.OllamaClient.__new__(process.OllamaClient) if False else _make_client(url, model, should_abort, AbortableStream)

    def _make_client(url, model, should_abort, stream_cls):
        from app.providers.llm import OllamaClient as RealOllamaClient

        return RealOllamaClient(
            url,
            model,
            transport=httpx.MockTransport(lambda r: httpx.Response(200, stream=stream_cls())),
            should_abort=should_abort,
        )

    monkeypatch.setattr(process, "OllamaClient", fake_ollama_ctor)

    deps = ProcessDeps(settings=settings)
    assert run_process_job(engine, jid, deps) == "done"
    assert seen["should_abort"] is not None
    p, j = _rows(engine, pid, jid)
    assert p.status == "cancelled"
    assert j.status == "cancelled"




def test_moments_stage_saves_ai_report_on_project(engine, settings):
    """V2 P-14/P-20: how the AI search went is kept on the project after the stage ends."""
    pid, jid = _setup(engine, moment_source="ollama", last_completed_stage="signals", whisper_model="small")
    d = settings.data_dir / "projects" / pid
    (d / "transcripts" / "small").mkdir(parents=True)
    rec = Recorder(settings)
    (d / "transcripts" / "small" / "transcript.json").write_text(rec.transcript.model_dump_json(), encoding="utf-8")
    (d / "meta.json").write_text(
        VideoMeta(source_type="youtube", project_id=pid, title="Judul", duration=120.0).model_dump_json(),
        encoding="utf-8",
    )
    (d / "signals.json").write_text(Signals().model_dump_json(), encoding="utf-8")

    def fake_analyze(t, meta, max_clips, min_sec, max_sec, ck, cfg, *, report=None):
        report.windows_total, report.windows_ok = 3, 2
        report.failed_windows = [1]
        report.reason = "timeout"
        return rec.picks

    deps = rec.deps()
    deps.analyze = fake_analyze
    assert run_process_job(engine, jid, deps) == "done"
    p, _ = _rows(engine, pid, jid)
    assert p.ai_report["status"] == "partial"
    assert p.ai_report["windows_total"] == 3 and p.ai_report["windows_ok"] == 2
    assert p.ai_report["failed_windows"] == [1] and p.ai_report["reason"] == "timeout"


def test_stage_moments_writes_job_steps(engine, settings, monkeypatch):
    import httpx
    from sqlmodel import select
    from app.db.tables import JobStep
    from app.providers.llm import OllamaClient as RealOllamaClient

    pid, jid = _setup(engine, moment_source="ollama", last_completed_stage="signals", whisper_model="small")
    d = settings.data_dir / "projects" / pid
    (d / "transcripts" / "small").mkdir(parents=True)
    rec = Recorder(settings)
    t = make_transcript(20, each=6.0)
    (d / "transcripts" / "small" / "transcript.json").write_text(t.model_dump_json(), encoding="utf-8")
    (d / "meta.json").write_text(
        VideoMeta(source_type="youtube", project_id=pid, title="Judul", duration=t.duration).model_dump_json(),
        encoding="utf-8",
    )
    (d / "signals.json").write_text(Signals().model_dump_json(), encoding="utf-8")

    window_reply = json.dumps({
        "candidates": [{
            "start_sentence": 0, "end_sentence": 6, "score": 78,
            "category": "hot_take", "reason": "alasan", "hook": "hook singkat",
        }]
    })
    materials_reply = json.dumps({
        "hooks": ["hook singkat"],
        **{p_name: {"title": "Judul", "caption": "Cap", "hashtags": ["#a"]} for p_name in ("tiktok", "reels", "shorts")},
    })
    replies = [window_reply, materials_reply]

    def handler(request: httpx.Request) -> httpx.Response:
        reply_text = replies.pop(0)
        mid = len(reply_text) // 2
        body = "\n".join([
            json.dumps({"response": reply_text[:mid], "done": False}),
            json.dumps({"response": reply_text[mid:], "done": True}),
        ])
        return httpx.Response(200, content=body.encode("utf-8"))

    monkeypatch.setattr(
        process,
        "OllamaClient",
        lambda url, model, *, should_abort=None: RealOllamaClient(
            url, model, transport=httpx.MockTransport(handler), should_abort=should_abort,
        ),
    )

    deps = rec.deps()
    deps.analyze = process.default_analyze
    assert run_process_job(engine, jid, deps) == "done"

    with Session(engine) as s:
        steps = list(s.exec(select(JobStep).where(JobStep.job_id == jid).order_by(JobStep.seq)).all())

    assert len(steps) == 3
    assert all(st.stage == "moments" and st.project_id == pid for st in steps)
    assert [st.key for st in steps] == ["moments.window", "moments.select", "moments.materials"]
    assert steps[0].status == "done"
    assert steps[0].detail["tokens"] == 2
    assert len(steps[0].detail["candidates"]) == 1
    assert steps[1].label == "Menyeleksi dan menggabungkan kandidat"
    assert steps[1].detail["chosen"] == 1
    assert steps[2].label == "Bahan klip 1 dari 1"
    assert steps[2].status == "done"


def test_stage_moments_cancel_mid_stream_marks_open_step_cancelled(engine, settings, monkeypatch):
    import httpx
    import time
    from sqlmodel import select
    from app.db.tables import JobStep
    from app.providers.llm import OllamaClient as RealOllamaClient

    pid, jid = _setup(engine, moment_source="ollama", last_completed_stage="signals", whisper_model="small")
    d = settings.data_dir / "projects" / pid
    (d / "transcripts" / "small").mkdir(parents=True)
    t = make_transcript(20, each=6.0)
    (d / "transcripts" / "small" / "transcript.json").write_text(t.model_dump_json(), encoding="utf-8")
    (d / "meta.json").write_text(
        VideoMeta(source_type="youtube", project_id=pid, title="Judul", duration=t.duration).model_dump_json(),
        encoding="utf-8",
    )
    (d / "signals.json").write_text(Signals().model_dump_json(), encoding="utf-8")

    class CancelStream(httpx.SyncByteStream):
        def __iter__(self):
            yield json.dumps({"response": '{"candidates":', "done": False}).encode("utf-8") + b"\n"
            with Session(engine) as s:
                queue.request_cancel(s, jid)
            time.sleep(0.55)
            yield json.dumps({"response": " []}", "done": True}).encode("utf-8") + b"\n"

    monkeypatch.setattr(
        process,
        "OllamaClient",
        lambda url, model, *, should_abort=None: RealOllamaClient(
            url, model, transport=httpx.MockTransport(lambda _r: httpx.Response(200, stream=CancelStream())),
            should_abort=should_abort,
        ),
    )

    assert run_process_job(engine, jid, ProcessDeps(settings=settings)) == "done"

    with Session(engine) as s:
        steps = list(s.exec(select(JobStep).where(JobStep.job_id == jid).order_by(JobStep.seq)).all())
    assert len(steps) == 1
    assert steps[0].key == "moments.window"
    assert steps[0].status == "cancelled"
    assert steps[0].activity is None
    assert steps[0].finished_at is not None


def test_stage_moments_passes_steps_to_custom_analyze_when_accepted(engine, settings):
    from sqlmodel import select
    from app.db.tables import JobStep

    pid, jid = _setup(engine, moment_source="ollama", last_completed_stage="signals", whisper_model="small")
    d = settings.data_dir / "projects" / pid
    (d / "transcripts" / "small").mkdir(parents=True)
    rec = Recorder(settings)
    (d / "transcripts" / "small" / "transcript.json").write_text(rec.transcript.model_dump_json(), encoding="utf-8")
    (d / "meta.json").write_text(
        VideoMeta(source_type="youtube", project_id=pid, title="Judul", duration=120.0).model_dump_json(),
        encoding="utf-8",
    )
    (d / "signals.json").write_text(Signals().model_dump_json(), encoding="utf-8")

    def custom_analyze(t, meta, max_clips, min_sec, max_sec, ck, cfg, *, steps=None):
        assert steps is not None
        steps.begin("moments.select", "Menyeleksi dan menggabungkan kandidat").end("done", chosen=1)
        return rec.picks

    deps = rec.deps()
    deps.analyze = custom_analyze
    assert run_process_job(engine, jid, deps) == "done"

    with Session(engine) as s:
        steps = list(s.exec(select(JobStep).where(JobStep.job_id == jid)).all())
    assert len(steps) == 1 and steps[0].key == "moments.select" and steps[0].status == "done"
