"""Ranged projects: audio, silences and transcript per range file, merged on the original timeline."""
import json
from pathlib import Path

import pytest
from sqlmodel import Session

from app.core.config import Settings
from app.core.models import Transcript, VideoMeta, Word
from app.db.engine import get_engine, init_db
from app.db.tables import Project
from app.services.settings_store import put_app_settings
from app.worker import process
from app.worker.process import run_process_job
from tests.worker.test_process import Recorder, _rows, _setup

RANGES = [{"index": 0, "start": 1800.0, "end": 1830.0, "file": "source_r0.mp4"},
          {"index": 1, "start": 3600.0, "end": 3640.0, "file": "source_r1.mp4"}]


@pytest.fixture
def settings(tmp_path):
    return Settings(_env_file=None, data_dir=tmp_path)


@pytest.fixture
def engine(settings):
    eng = get_engine(settings)
    init_db(eng)
    return eng


class RangeRecorder(Recorder):
    """Recorder whose ingest yields two range files and whose mocks record their arguments."""

    def __init__(self, settings, engine, ids):
        super().__init__(settings)
        self.engine, self.ids = engine, ids
        self.audio_args: list[tuple[str, str]] = []
        self.silence_wavs: list[str] = []
        self.transcribe_args: list[tuple[str, float, Path]] = []
        self.progress_seen: list[float] = []

    def ingest(self, project, settings):
        self._hit("ingest")
        d = Path(settings.data_dir) / "projects" / project.id
        d.mkdir(parents=True, exist_ok=True)
        for r in RANGES:
            (d / r["file"]).write_bytes(b"v")
        return d / "source_r0.mp4", VideoMeta(source_type="youtube", project_id=project.id, title="Judul",
                                              duration=7200.0, video_id="dQw4w9WgXcQ", ranges=RANGES)

    def extract_audio(self, src, wav):
        self.audio_args.append((src.name, wav.name))
        super().extract_audio(src, wav)

    def detect_silences(self, wav):
        self._hit("detect_silences")
        self.silence_wavs.append(wav.name)
        return [(1.0, 1.5)] if wav.name == "audio_r0.wav" else [(0.25, 2.0), (5.0, 6.0)]

    def transcribe(self, wav, duration, tdir, model, corrections, on_progress=None):
        on_progress(0.5)
        self._hit("transcribe")
        self.progress_seen.append(_rows(self.engine, *self.ids)[1].progress)
        self.transcribe_args.append((wav.name, duration, tdir))
        text = "satu dua tiga" if wav.name == "audio_r0.wav" else "empat lima"
        words = [Word(w=w, start=round(0.5 + i * 0.3, 3), end=round(0.75 + i * 0.3, 3))
                 for i, w in enumerate(text.split())]
        t = Transcript(language="id", duration=duration, words=words, sentences=[])
        (tdir / "transcript.json").write_text(t.model_dump_json(), encoding="utf-8")
        return t


def test_process_ranges_creates_audio_and_transcript_per_range(engine, settings):
    pid, jid = _setup(engine, moment_source="claude_manual", ranges=[[1800, 1830], [3600, 3640]],
                      whisper_model="small")
    rec = RangeRecorder(settings, engine, (pid, jid))
    assert run_process_job(engine, jid, rec.deps()) == "paused"
    d = settings.data_dir / "projects" / pid
    tdir = d / "transcripts" / "small"
    assert rec.audio_args == [("source_r0.mp4", "audio_r0.wav"), ("source_r1.mp4", "audio_r1.wav")]
    assert rec.silence_wavs == ["audio_r0.wav", "audio_r1.wav"]
    assert rec.transcribe_args == [("audio_r0.wav", 30.0, tdir / "r0"), ("audio_r1.wav", 40.0, tdir / "r1")]
    # overall progress weighted by range length: 0.5 of 30 s, then 30 s + 0.5 of 40 s, out of 70 s
    assert rec.progress_seen == [pytest.approx(15 / 70, abs=1e-4), pytest.approx(50 / 70, abs=1e-4)]

    silences = json.loads((d / "silences.json").read_text(encoding="utf-8"))
    assert silences == [[1801.0, 1801.5], [3600.25, 3602.0], [3605.0, 3606.0]]

    t = Transcript.model_validate_json((tdir / "transcript.json").read_text(encoding="utf-8"))
    assert [w.w for w in t.words] == ["satu", "dua", "tiga", "empat", "lima"]
    assert [w.start for w in t.words] == [1800.5, 1800.8, 1801.1, 3600.5, 3600.8]
    assert [(s.i, s.word_range) for s in t.sentences] == [(0, (0, 3)), (1, (3, 5))]
    assert t.duration == 7200.0
    assert _rows(engine, pid, jid)[0].last_completed_stage == "signals"


def test_process_legacy_single_source_unchanged(engine, settings):
    pid, jid = _setup(engine, moment_source="claude_manual", whisper_model="small")
    rec = Recorder(settings)
    seen = {}

    def extract_audio(src, wav):
        seen["audio"] = (src.name, wav.name)
        Recorder.extract_audio(rec, src, wav)

    def transcribe(wav, duration, tdir, model, corrections, on_progress=None):
        seen["transcribe"] = (wav.name, duration, tdir)
        return Recorder.transcribe(rec, wav, duration, tdir, model, corrections, on_progress=on_progress)

    deps = rec.deps()
    deps.extract_audio, deps.transcribe = extract_audio, transcribe
    assert run_process_job(engine, jid, deps) == "paused"
    d = settings.data_dir / "projects" / pid
    tdir = d / "transcripts" / "small"
    assert seen == {"audio": ("source.mp4", "audio.wav"), "transcribe": ("audio.wav", 120.0, tdir)}
    assert json.loads((d / "silences.json").read_text(encoding="utf-8")) == [[1.0, 1.5]]
    saved = Transcript.model_validate_json((tdir / "transcript.json").read_text(encoding="utf-8"))
    assert saved == rec.transcript
    assert not (tdir / "r0").exists() and not (d / "audio_r0.wav").exists()


def test_default_ingest_passes_ranges_and_cookies_browser(engine, settings, monkeypatch):
    pid, _ = _setup(engine, ranges=[[1800.0, 1830.0]])
    with Session(engine) as s:
        put_app_settings(s, {"cookies_browser": "firefox", "encode_threads": 2, "range_max_height": 480},
                         settings=settings)
    seen = {}

    def fake_ingest_youtube(url, s, project_id=None, ranges=None, cookies_browser="",
                            encode_threads=None, range_max_height=None):
        seen.update(url=url, project_id=project_id, ranges=ranges, cookies_browser=cookies_browser,
                    encode_threads=encode_threads, range_max_height=range_max_height)

    monkeypatch.setattr(process, "ingest_youtube", fake_ingest_youtube)
    with Session(engine) as s:
        process.default_ingest(s.get(Project, pid), settings)
    assert seen == {
        "url": "https://youtu.be/dQw4w9WgXcQ", "project_id": pid, "ranges": [[1800.0, 1830.0]],
        "cookies_browser": "firefox", "encode_threads": 2, "range_max_height": 480,
    }


def test_ranged_ingest_progress_detail_flushes_part_changes_and_records_timing(engine, settings, monkeypatch):
    from datetime import datetime, timedelta, timezone

    t = datetime(2026, 12, 1, 12, 0, 0, tzinfo=timezone.utc)
    monkeypatch.setattr(process.queue, "now", lambda: t)
    monkeypatch.setattr(process.time, "monotonic", lambda: 10.0)  # frozen so only part/delta changes flush

    def advance(sec: float):
        nonlocal t
        t = t + timedelta(seconds=sec)

    pid, jid = _setup(engine, moment_source="claude_manual", ranges=[[1800, 1830], [3600, 3640]], whisper_model="small")
    rec = RangeRecorder(settings, engine, (pid, jid))
    seen_details: list[tuple[float, dict | None]] = []

    def ranged_ingest_with_progress(project, s, on_progress=None, on_meta=None):
        assert on_progress is not None
        on_progress(0.0, {"phase": "range", "part": 1, "total_parts": 2})
        seen_details.append((_rows(engine, pid, jid)[1].progress, _rows(engine, pid, jid)[1].progress_detail))
        on_progress(0.5, {"phase": "range", "part": 1, "total_parts": 2})
        seen_details.append((_rows(engine, pid, jid)[1].progress, _rows(engine, pid, jid)[1].progress_detail))
        # Same frac=0.5 and frozen monotonic clock, but part changed 1 -> 2: MUST flush immediately
        on_progress(0.5, {"phase": "range", "part": 2, "total_parts": 2})
        seen_details.append((_rows(engine, pid, jid)[1].progress, _rows(engine, pid, jid)[1].progress_detail))
        on_progress(0.99, {"phase": "range", "part": 2, "total_parts": 2})
        seen_details.append((_rows(engine, pid, jid)[1].progress, _rows(engine, pid, jid)[1].progress_detail))
        advance(4.25)
        return rec.ingest(project, s)

    deps = rec.deps()
    deps.ingest = ranged_ingest_with_progress
    assert run_process_job(engine, jid, deps) == "paused"

    assert seen_details == [
        (0.0, {"phase": "range", "part": 1, "total_parts": 2}),
        (0.5, {"phase": "range", "part": 1, "total_parts": 2}),
        (0.5, {"phase": "range", "part": 2, "total_parts": 2}),
        (0.99, {"phase": "range", "part": 2, "total_parts": 2}),
    ]
    p, j = _rows(engine, pid, jid)
    assert p.stage_timings["ingest"] == 4.25
    assert j.progress_detail is None


def test_stage_audio_records_extract_and_silence_steps(engine, settings):
    from tests.worker.test_process import _job_steps

    # Case 1: two range files without cache
    pid1, jid1 = _setup(
        engine, moment_source="claude_manual", ranges=[[1800, 1830], [3600, 3640]], whisper_model="small"
    )
    rec = RangeRecorder(settings, engine, (pid1, jid1))
    assert run_process_job(engine, jid1, rec.deps()) == "paused"
    audio_steps1 = _job_steps(engine, jid1, "audio")
    assert [(s.key, s.label, s.part, s.total_parts, s.status) for s in audio_steps1] == [
        ("audio.extract", "Mengekstrak audio rentang 1 dari 2", 1, 2, "done"),
        ("audio.extract", "Mengekstrak audio rentang 2 dari 2", 2, 2, "done"),
        ("audio.silence", "Mendeteksi jeda hening", None, None, "done"),
    ]

    # Case 2: partial wav cache (r0 cached, r1 fresh) + cached silences.json
    pid2, jid2 = _setup(
        engine,
        moment_source="claude_manual",
        last_completed_stage="ingest",
        ranges=[[1800, 1830], [3600, 3640]],
        whisper_model="small",
    )
    d2 = settings.data_dir / "projects" / pid2
    d2.mkdir(parents=True, exist_ok=True)
    for r in RANGES:
        (d2 / r["file"]).write_bytes(b"v")
    (d2 / "audio_r0.wav").write_bytes(b"w")
    (d2 / "silences.json").write_text("[[1801.0, 1801.5]]", encoding="utf-8")
    (d2 / "meta.json").write_text(
        VideoMeta(
            source_type="youtube", project_id=pid2, title="Judul", duration=7200.0, ranges=RANGES
        ).model_dump_json(),
        encoding="utf-8",
    )
    rec2 = RangeRecorder(settings, engine, (pid2, jid2))
    assert run_process_job(engine, jid2, rec2.deps()) == "paused"
    audio_steps2 = _job_steps(engine, jid2, "audio")
    assert [(s.key, s.label, s.part, s.total_parts, s.status) for s in audio_steps2] == [
        ("audio.extract", "Mengekstrak audio rentang 1 dari 2", 1, 2, "cached"),
        ("audio.extract", "Mengekstrak audio rentang 2 dari 2", 2, 2, "done"),
        ("audio.silence", "Mendeteksi jeda hening", None, None, "cached"),
    ]


def test_stage_ingest_ranged_records_steps_and_cache_variants(engine, settings):
    from tests.worker.test_process import _job_steps

    # Case 1: fresh ranged download
    pid1, jid1 = _setup(
        engine, moment_source="claude_manual", ranges=[[1800, 1830], [3600, 3640]], whisper_model="small"
    )
    rec1 = RangeRecorder(settings, engine, (pid1, jid1))

    def fresh_ranged_ingest(project, s, on_progress=None, on_meta=None):
        on_meta(VideoMeta(source_type="youtube", project_id=project.id, title="Judul", duration=7200.0))
        on_progress(0.0, {"phase": "range", "part": 1, "total_parts": 2})
        on_progress(0.25, {"phase": "range", "part": 1, "total_parts": 2, "downloaded_bytes": 500, "total_bytes": 1000})
        on_progress(0.5, {"phase": "range", "part": 2, "total_parts": 2})
        on_progress(0.75, {"phase": "range", "part": 2, "total_parts": 2, "downloaded_bytes": 750, "total_bytes": 1000})
        return rec1.ingest(project, s)

    deps1 = rec1.deps()
    deps1.ingest = fresh_ranged_ingest
    assert run_process_job(engine, jid1, deps1) == "paused"
    steps1 = _job_steps(engine, jid1, "ingest")
    assert [(s.key, s.label, s.part, s.total_parts, s.status) for s in steps1] == [
        ("ingest.info", "Mengambil info video", None, None, "done"),
        ("ingest.range", "Rentang 1 dari 2", 1, 2, "done"),
        ("ingest.range", "Rentang 2 dari 2", 2, 2, "done"),
    ]

    # Case 2: partial range resume (source_r0.mp4 + .ranges_plan.json pre-exist; part 1 emits no downloaded_bytes)
    pid2, jid2 = _setup(
        engine, moment_source="claude_manual", ranges=[[1800, 1830], [3600, 3640]], whisper_model="small"
    )
    d2 = settings.data_dir / "projects" / pid2
    d2.mkdir(parents=True, exist_ok=True)
    (d2 / "source_r0.mp4").write_bytes(b"cached")
    (d2 / ".ranges_plan.json").write_text(json.dumps(RANGES), encoding="utf-8")
    rec2 = RangeRecorder(settings, engine, (pid2, jid2))

    def partial_resume_ingest(project, s, on_progress=None, on_meta=None):
        on_meta(VideoMeta(source_type="youtube", project_id=project.id, title="Judul", duration=7200.0))
        on_progress(0.5, {"phase": "range", "part": 1, "total_parts": 2})
        on_progress(0.5, {"phase": "range", "part": 2, "total_parts": 2})
        on_progress(0.8, {"phase": "range", "part": 2, "total_parts": 2, "downloaded_bytes": 800, "total_bytes": 1000})
        return rec2.ingest(project, s)

    deps2 = rec2.deps()
    deps2.ingest = partial_resume_ingest
    assert run_process_job(engine, jid2, deps2) == "paused"
    steps2 = _job_steps(engine, jid2, "ingest")
    assert [(s.key, s.label, s.part, s.total_parts, s.status) for s in steps2] == [
        ("ingest.info", "Mengambil info video", None, None, "done"),
        ("ingest.range", "Rentang 1 dari 2", 1, 2, "cached"),
        ("ingest.range", "Rentang 2 dari 2", 2, 2, "done"),
    ]

    # Case 3: full ranged pre-cache (meta.json + all source_r*.mp4 exist) -> cached steps without ingest.info
    pid3, jid3 = _setup(
        engine, moment_source="claude_manual", ranges=[[1800, 1830], [3600, 3640]], whisper_model="small"
    )
    d3 = settings.data_dir / "projects" / pid3
    d3.mkdir(parents=True, exist_ok=True)
    for r in RANGES:
        (d3 / r["file"]).write_bytes(b"v")
    cached_meta = VideoMeta(
        source_type="youtube", project_id=pid3, title="Judul", duration=7200.0, video_id="dQw4w9WgXcQ", ranges=RANGES
    )
    (d3 / "meta.json").write_text(cached_meta.model_dump_json(), encoding="utf-8")
    rec3 = RangeRecorder(settings, engine, (pid3, jid3))
    assert run_process_job(engine, jid3, rec3.deps()) == "paused"
    steps3 = _job_steps(engine, jid3, "ingest")
    assert [(s.key, s.label, s.part, s.total_parts, s.status) for s in steps3] == [
        ("ingest.range", "Rentang 1 dari 2", 1, 2, "cached"),
        ("ingest.range", "Rentang 2 dari 2", 2, 2, "cached"),
    ]


def test_stage_ingest_default_ingest_partial_range_resume_end_to_end(engine, settings, monkeypatch):
    from app.pipeline import ingest as ingest_mod
    from tests.worker.test_process import _job_steps

    pid, jid = _setup(
        engine, moment_source="claude_manual", ranges=[[1800, 1830], [3600, 9999]], whisper_model="small"
    )
    d = settings.data_dir / "projects" / pid
    d.mkdir(parents=True, exist_ok=True)
    (d / "source_r0.mp4").write_bytes(b"cached")
    (d / ".ranges_plan.json").write_text(
        json.dumps([
            {"index": 0, "start": 1800.0, "end": 1830.0, "file": "source_r0.mp4"},
            {"index": 1, "start": 3600.0, "end": 4000.0, "file": "source_r1.mp4"},
        ]),
        encoding="utf-8",
    )

    class FakeYDL:
        def __init__(self, opts):
            self.opts = opts

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def extract_info(self, url, download=False):
            return {"id": "dQw4w9WgXcQ", "title": "Judul Asli", "duration": 4000.0, "formats": []}

        def download(self, urls):
            ph = self.opts["progress_hooks"][0]
            pp = self.opts["postprocessor_hooks"][0]
            ph({"status": "downloading", "downloaded_bytes": 500, "total_bytes": 1000, "speed": 100.0})
            ph({"status": "finished", "downloaded_bytes": 1000})
            pp({"status": "finished"})
            (d / "source_r1.mp4").write_bytes(b"new-range")

    monkeypatch.setattr(ingest_mod, "YoutubeDL", FakeYDL)
    monkeypatch.setattr(ingest_mod, "ensure_disk_space", lambda *_a, **_kw: None)
    monkeypatch.setattr(ingest_mod, "probe_duration", lambda p: 30.0 if p.name == "source_r0.mp4" else 400.0)

    rec = RangeRecorder(settings, engine, (pid, jid))
    deps = rec.deps()
    deps.ingest = process.default_ingest
    assert run_process_job(engine, jid, deps) == "paused"

    steps = _job_steps(engine, jid, "ingest")
    assert [(s.key, s.label, s.part, s.total_parts, s.status) for s in steps] == [
        ("ingest.info", "Mengambil info video", None, None, "done"),
        ("ingest.range", "Rentang 1 dari 2", 1, 2, "cached"),
        ("ingest.range", "Rentang 2 dari 2", 2, 2, "done"),
    ]
    assert steps[2].detail is not None and steps[2].detail["downloaded_bytes"] == 1000


def test_stage_transcribe_ranged_records_load_and_whisper_steps(engine, settings, monkeypatch):
    from tests.worker.test_process import _job_steps

    mono = 200.0
    monkeypatch.setattr(process.time, "monotonic", lambda: mono)

    pid, jid = _setup(
        engine, moment_source="claude_manual", ranges=[[1800, 1830], [3600, 3640]], whisper_model="small"
    )
    rec = RangeRecorder(settings, engine, (pid, jid))
    orig_transcribe = rec.transcribe

    def timed_transcribe(wav, duration, tdir, model, corrections, on_progress=None):
        nonlocal mono
        mono += 1.5
        return orig_transcribe(wav, duration, tdir, model, corrections, on_progress=on_progress)

    deps = rec.deps()
    deps.transcribe = timed_transcribe
    assert run_process_job(engine, jid, deps) == "paused"
    assert [(s.key, s.label, s.status) for s in _job_steps(engine, jid, "transcribe")] == [
        ("transcribe.load", "Memuat model Whisper", "done"),
        ("transcribe.whisper", "Mentranskrip · menit 00:50 dari 01:10", "done"),
    ]


def test_pre_ingest_range_snapshot_ignores_boolean_duration(tmp_path):
    (tmp_path / "source_r0.mp4").write_bytes(b"cached")
    (tmp_path / "meta.json").write_text(
        json.dumps({
            "duration": True,
            "ranges": [{"index": 0, "start": 10.0, "end": 20.0, "file": "source_r0.mp4"}],
        }),
        encoding="utf-8",
    )
    snap = process._PreIngestRangeSnapshot.capture(tmp_path)
    assert snap.meta_duration is None
    assert snap.cached_parts([[10, 20]], None) == {1}


def test_mmss_rounds_nearest_second_and_transcribe_label(engine, settings):
    from tests.worker.test_process import _job_steps

    assert process._mmss(9.999) == "00:10"
    assert process._mmss(-0.4) == "00:00"

    pid, jid = _setup(engine, moment_source="claude_manual", last_completed_stage="audio", whisper_model="small")
    d = settings.data_dir / "projects" / pid
    d.mkdir(parents=True, exist_ok=True)
    (d / "audio.wav").write_bytes(b"w")
    (d / "meta.json").write_text(
        VideoMeta(source_type="youtube", project_id=pid, title="Round", duration=30.0).model_dump_json(),
        encoding="utf-8",
    )
    rec = Recorder(settings)
    seen_labels: list[str] = []

    def rounding_transcribe(wav, duration, tdir, model, corrections, on_progress=None):
        on_progress(0.3333)  # 0.3333 * 30.0 = 9.999s -> rounds to 00:10, not 00:09
        seen_labels.extend(s.label for s in _job_steps(engine, jid, "transcribe") if s.key == "transcribe.whisper")
        t = rec.transcript.model_copy(update={"duration": duration})
        (tdir / "transcript.json").write_text(t.model_dump_json(), encoding="utf-8")
        return t

    deps = rec.deps()
    deps.transcribe = rounding_transcribe
    assert run_process_job(engine, jid, deps) == "paused"
    assert seen_labels == ["Mentranskrip · menit 00:10 dari 00:30"]


def test_cached_ranged_ingest_uses_ingest_step_labels_range_template(engine, settings, monkeypatch):
    from tests.worker.test_process import _job_steps

    monkeypatch.setitem(process.INGEST_STEP_LABELS, "range", "Bagian {part}/{total}")
    pid, jid = _setup(
        engine, moment_source="claude_manual", ranges=[[1800, 1830], [3600, 3640]], whisper_model="small"
    )
    d = settings.data_dir / "projects" / pid
    d.mkdir(parents=True, exist_ok=True)
    for r in RANGES:
        (d / r["file"]).write_bytes(b"v")
    (d / "meta.json").write_text(
        VideoMeta(
            source_type="youtube", project_id=pid, title="Judul", duration=7200.0, video_id="dQw4w9WgXcQ", ranges=RANGES
        ).model_dump_json(),
        encoding="utf-8",
    )
    rec = RangeRecorder(settings, engine, (pid, jid))
    assert run_process_job(engine, jid, rec.deps()) == "paused"
    assert [(s.key, s.label, s.status) for s in _job_steps(engine, jid, "ingest")] == [
        ("ingest.range", "Bagian 1/2", "cached"),
        ("ingest.range", "Bagian 2/2", "cached"),
    ]


def test_ranges_first_chunk_of_each_range_has_no_tail(engine, settings, monkeypatch):
    seen_tails: list[list[str | None]] = []
    pid, jid = _setup(
        engine, moment_source="claude_manual", ranges=[[1800, 1830], [3600, 3640]], whisper_model="large-v3-turbo"
    )
    rec = RangeRecorder(settings, engine, (pid, jid))

    class FakeFW:
        def __init__(self, model_name, language=None, target_language="id", allow_uncatalogued_language=False, title=None):
            self.language = language or "id"
            self.target_language = target_language
            self._tails: list[str | None] = []
            seen_tails.append(self._tails)

        def transcribe_chunk(self, wav, start, end, prompt_tail=None):
            self._tails.append(prompt_tail)
            return [Word(w=f"kata{int(start)}.", start=start + 0.1, end=start + 0.5)]

        def release(self):
            pass

    monkeypatch.setattr(process, "FasterWhisperTranscriber", FakeFW)
    deps = rec.deps()
    deps.transcribe = process.default_transcribe
    assert run_process_job(engine, jid, deps) == "paused"
    assert seen_tails == [[None], [None]]


def test_legacy_project_null_height_uses_range_setting(engine, settings, monkeypatch):
    from app.services.settings_store import put_app_settings

    with Session(engine) as s:
        put_app_settings(s, {"default_download_height": 1440, "range_max_height": 720}, settings=settings)

    pid, jid = _setup(engine, moment_source="claude_manual", ranges=[[60, 120]], download_max_height=None)
    seen: list[dict] = []

    def fake_ingest_youtube(url, s, **kw):
        seen.append(kw)
        d = Path(s.data_dir) / "projects" / pid
        d.mkdir(parents=True, exist_ok=True)
        (d / "source_r0.mp4").write_bytes(b"v")
        return d / "source_r0.mp4", VideoMeta(
            source_type="youtube", project_id=pid, title="Judul", duration=600.0,
            ranges=[{"index": 0, "start": 60.0, "end": 120.0, "file": "source_r0.mp4"}],
        )

    monkeypatch.setattr(process, "ingest_youtube", fake_ingest_youtube)
    rec = RangeRecorder(settings, engine, (pid, jid))
    deps = rec.deps()
    deps.ingest = process.default_ingest
    assert run_process_job(engine, jid, deps) == "paused"
    assert seen and seen[0]["range_max_height"] == 720


