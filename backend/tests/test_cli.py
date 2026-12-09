"""CLI as a thin client: pipeline mocked through `ProcessDeps` (cli._process_deps) and the worker's render seam."""
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest
from sqlmodel import Session, select

from app import cli
from app.core.config import Settings
from app.core.models import ReframeSegment, VideoMeta, Word
from app.db.engine import get_engine
from app.db.tables import Clip, Job, Project
from app.pipeline.analyze import analyze
from app.pipeline.ingest import IngestError
from app.pipeline.transcribe import transcribe
from app.providers.llm import LLMUnavailable
from app.services import settings_store
from app.worker import main as worker_main_mod
from app.worker import queue
from app.worker.prepare import PrepareDeps, build_clips_from_picks
from app.worker.process import ProcessDeps, run_process_job
from app.worker.render_job import run_render_job
from tests.pipeline.test_analyze import MATERIALS, found

URL = "https://youtu.be/vid12345678"


class FakeTranscriber:
    calls = 0

    def __init__(self, model_name, language=None, target_language="id", **kwargs):
        self.model_name = model_name
        self.language = language
        self.target_language = target_language

    def transcribe_chunk(self, wav, start, end, prompt_tail=None, **kwargs):
        FakeTranscriber.calls += 1
        words = []
        for i in range(40):  # 40 sentences of 5 words, 6 s each
            for j in range(5):
                st = i * 6 + j * 1.2
                words.append(Word(w=f"kata{i}x{j}" + ("." if j == 4 else ""), start=st, end=st + 1.0))
        return words


class FakeOllama:
    prompts = 0

    def __init__(self, url, model, **kw):
        self.model = model
        self.replies = [found(0, 8, 70), MATERIALS]

    def complete_json(self, prompt, schema):
        FakeOllama.prompts += 1
        return self.replies.pop(0) if self.replies else '{"candidates": []}'


class Pipeline:
    """Fake media around the real transcribe/analyze/prepare logic (checkpoints included)."""

    def __init__(self, settings: Settings):
        self.settings = settings
        self.ingested: list[Project] = []
        self.transcribed: list[tuple[str, Path]] = []
        self.llm_models: list[str] = []
        self.rendered: list = []
        self.ingest_error: Exception | None = None

    def ingest(self, project, settings):
        if self.ingest_error is not None:
            raise self.ingest_error
        self.ingested.append(project)
        d = Path(settings.data_dir) / "projects" / project.id
        d.mkdir(parents=True, exist_ok=True)
        (d / "source.mp4").write_bytes(b"x")
        return d / "source.mp4", VideoMeta(source_type=project.source_type, project_id=project.id, title="Judul",
                                           duration=240.0, video_id="vid12345678")

    def transcribe(self, wav, duration, tdir, model, corrections, on_progress=None,
                   language=None, target_language="id"):
        self.transcribed.append((model, tdir))
        return transcribe(
            wav,
            duration,
            tdir,
            FakeTranscriber(model, language=language, target_language=target_language),
            model,
            corrections,
            on_progress=on_progress,
            language=language,
        )

    def analyze(self, t, meta, max_clips, min_sec, max_sec, checkpoint_dir, settings):
        self.llm_models.append(settings.ollama_model)
        llm = FakeOllama(settings.ollama_url, settings.ollama_model)
        return analyze(t, meta, llm, max_clips, min_sec, max_sec, checkpoint_dir)

    def translate(self, sentences, source, target, checkpoint_dir, settings, on_progress=None):
        if on_progress is not None:
            on_progress(1.0)
        return {s.i: f"terjemahan {s.text}" for s in sentences}, []

    def translate_prepare(self, sentences, source, target, checkpoint_dir, settings, on_progress=None):
        raise LLMUnavailable("mocked offline")

    def prepare(self, engine, project_id, picks):
        deps = PrepareDeps(settings=self.settings, thumbnail=lambda src, t, out: None, proxy=lambda src, out: None,
                           reframe=lambda v, a, b: ([ReframeSegment(start=0, end=b - a, mode="track", x=0.3)],
                                                    "face_crop"),
                           translate=self.translate_prepare)
        build_clips_from_picks(engine, project_id, picks, deps)

    def render(self, spec, out_dir, on_progress=None):
        out_dir.mkdir(parents=True, exist_ok=True)
        self.rendered.append(spec)
        (out_dir / "final.mp4").write_bytes(b"v")
        return out_dir / "final.mp4"

    def probe(self, _path: Path) -> dict:
        return {"streams": [{"codec_type": "video", "width": 1920, "height": 1080}, {"codec_type": "audio"}]}

    def deps(self, settings: Settings) -> ProcessDeps:
        return ProcessDeps(settings=settings, ingest=self.ingest, extract_audio=lambda a, b: b.write_bytes(b"w"),
                           detect_silences=lambda wav: [], transcribe=self.transcribe, translate=self.translate,
                           analyze=self.analyze, prepare=self.prepare)


@pytest.fixture
def env(monkeypatch, tmp_path):
    settings = Settings(_env_file=None, data_dir=tmp_path / "data")
    pipe = Pipeline(settings)
    monkeypatch.setattr(cli, "get_settings", lambda: settings)
    monkeypatch.setattr(settings_store, "get_settings", lambda: settings)
    monkeypatch.setattr(cli, "_process_deps", pipe.deps)
    monkeypatch.setattr(
        worker_main_mod,
        "run_render_job",
        lambda eng, job_id, *, settings: run_render_job(eng, job_id, pipe.render, settings=settings, probe=pipe.probe),
    )
    FakeTranscriber.calls = FakeOllama.prompts = 0
    return settings, pipe


def _db(settings):
    return get_engine(settings)


def _projects(settings) -> list[Project]:
    with Session(_db(settings)) as s:
        return list(s.exec(select(Project).order_by(Project.created_at)).all())


def _clips(settings, project_id) -> list[Clip]:
    with Session(_db(settings)) as s:
        return list(s.exec(select(Clip).where(Clip.project_id == project_id).order_by(Clip.rank)).all())


def _jobs(settings) -> list[Job]:
    with Session(_db(settings)) as s:
        return list(s.exec(select(Job)).all())


def test_cli_run_renders_all_clips(env, capsys):
    settings, pipe = env
    assert cli.main(["run", URL, "--moments", "ollama"]) == 0
    [project] = _projects(settings)
    assert project.status == "ready" and project.moment_source == "ollama"
    clips = _clips(settings, project.id)
    assert len(clips) == 1 and len(pipe.rendered) == 1
    c = clips[0]
    assert c.status == "rendered" and Path(c.output_path).is_file()
    assert c.hook_text == "Gaji besar tetap bokek?" and c.subtitles and c.subtitles[0]["start"] >= 0
    assert all(j.status == "succeeded" for j in _jobs(settings))
    out = capsys.readouterr().out
    assert f"Project ID: {project.id}" in out and c.output_path in out
    assert FakeTranscriber.calls == 1 and FakeOllama.prompts == 2


def test_cli_no_render(env):
    settings, pipe = env
    assert cli.main(["run", URL, "--moments", "ollama", "--no-render"]) == 0
    [project] = _projects(settings)
    assert project.status == "ready" and pipe.rendered == []
    assert [c.status for c in _clips(settings, project.id)] == ["proposed"]
    assert [j.type for j in _jobs(settings)] == ["process"]


def test_cli_run_options_reach_project(env):
    settings, _ = env
    assert cli.main(["run", URL, "--moments", "ollama", "--no-render", "--type", "podcast", "--max-clips", "3",
                     "--min-sec", "25", "--max-sec", "70"]) == 0
    [p] = _projects(settings)
    assert (p.content_type, p.max_clips, p.min_clip_sec, p.max_clip_sec) == ("podcast", 3, 25, 70)


def test_cli_queue_only_does_not_process(env, capsys):
    settings, pipe = env
    assert cli.main(["run", URL, "--queue-only"]) == 0
    [project] = _projects(settings)
    assert project.status == "queued" and pipe.ingested == []
    assert [(j.type, j.status) for j in _jobs(settings)] == [("process", "queued")]
    assert project.id in capsys.readouterr().out


def test_cli_run_with_claude_moments_stops_for_export(env, capsys):
    settings, pipe = env
    assert cli.main(["run", URL, "--moments", "claude"]) == 0
    [project] = _projects(settings)
    assert project.status == "awaiting_moments" and pipe.llm_models == []
    out = capsys.readouterr().out
    assert "untuk_claude.md" in out and f"import-moments {project.id}" in out


def test_analyze_reuses_transcript_with_another_llm(env):
    # the transcript checkpoint is kept: only the moments stage runs again, with the requested model
    settings, pipe = env
    cli.main(["run", URL, "--moments", "ollama", "--no-render"])
    [project] = _projects(settings)
    assert cli.main(["analyze", project.id, "--llm-model", "gemma3:4b", "--no-render"]) == 0
    assert FakeTranscriber.calls == 1 and len(pipe.ingested) == 1
    assert pipe.llm_models == ["qwen3:4b", "gemma3:4b"]
    [p] = _projects(settings)
    assert p.status == "ready" and p.moment_source == "ollama"


def test_analyze_renders_unless_no_render(env):
    settings, pipe = env
    cli.main(["run", URL, "--moments", "claude"])
    [project] = _projects(settings)
    assert cli.main(["analyze", project.id, "--llm-model", "gemma3:4b"]) == 0
    assert [c.status for c in _clips(settings, project.id)] == ["rendered"] and len(pipe.rendered) == 1


def test_analyze_unknown_project_exit_code(env, capsys):
    assert cli.main(["analyze", "tidak-ada", "--llm-model", "gemma3:4b"]) == 2
    assert "[NOT_FOUND]" in capsys.readouterr().out


def test_cli_known_error_exit_code(env, capsys):
    assert cli.main(["run", "https://vimeo.com/1"]) == 2
    assert "[INVALID_URL]" in capsys.readouterr().out


def test_cli_job_user_error_exit_code(env, capsys):
    settings, pipe = env
    pipe.ingest_error = IngestError("VIDEO_UNAVAILABLE", "Video ini privat, dihapus, atau dibatasi umur.")
    assert cli.main(["run", URL, "--moments", "ollama"]) == 2
    assert "[VIDEO_UNAVAILABLE] Video ini privat" in capsys.readouterr().out
    assert _projects(settings)[0].status == "failed"


def test_cli_retryable_error_exit_code(env, monkeypatch, capsys):
    settings, pipe = env
    pipe.ingest_error = IngestError("NETWORK", "timeout", retryable=True)
    clock = {"t": datetime(2026, 1, 1, tzinfo=timezone.utc)}
    monkeypatch.setattr(queue, "now", lambda: clock["t"])
    waits: list[float] = []

    def fake_sleep(seconds):  # the worker's backoff wait advances the fake clock instead of blocking
        waits.append(seconds)
        clock["t"] += timedelta(seconds=seconds)

    monkeypatch.setattr(cli, "_sleep", fake_sleep)
    assert cli.main(["run", URL, "--moments", "ollama"]) == 1
    assert "[NETWORK] timeout" in capsys.readouterr().out
    [job] = _jobs(settings)
    assert job.status == "failed" and job.attempts == queue.MAX_ATTEMPTS and waits


def test_cli_local_file_is_copied_not_moved(env, tmp_path):
    settings, pipe = env
    video = tmp_path / "rekaman saya.mp4"
    video.write_bytes(b"x")
    assert cli.main(["run", str(video), "--moments", "ollama", "--no-render"]) == 0
    [p] = _projects(settings)
    assert (p.source_type, p.original_filename) == ("upload", "rekaman saya.mp4")
    assert [x.id for x in pipe.ingested] == [p.id]
    assert video.is_file()  # the user's own file stays where it was
    assert (Path(settings.data_dir) / "uploads" / p.id / "rekaman saya.mp4").is_file()


def test_cli_local_file_starting_with_youtu_is_treated_as_file(env, tmp_path, monkeypatch):
    settings, _ = env
    monkeypatch.chdir(tmp_path)
    Path("youtu_clip.mp4").write_bytes(b"x")
    assert cli.main(["run", "youtu_clip.mp4", "--queue-only"]) == 0
    [p] = _projects(settings)
    assert (p.source_type, p.original_filename) == ("upload", "youtu_clip.mp4")


def test_cli_uses_app_settings_content_type_when_type_omitted(env):
    from app.db.engine import init_db, session_scope

    settings, _ = env
    eng = get_engine(settings)
    init_db(eng)
    with session_scope(eng) as s:
        settings_store.put_app_settings(s, {"content_type": "stream"}, settings=settings)
    assert cli.main(["run", URL, "--queue-only"]) == 0
    [p] = _projects(settings)
    assert (p.content_type, p.min_clip_sec, p.max_clip_sec) == ("stream", 15, 35)


def test_cli_missing_local_file_exit_code(env, tmp_path, capsys):
    assert cli.main(["run", str(tmp_path / "tidak-ada.mp4")]) == 2
    assert "[INVALID_URL]" in capsys.readouterr().out


def test_analysis_isolated_per_whisper_model(env):
    # review I2: the medium transcript (and its analysis checkpoints) live apart from the small one
    settings, pipe = env
    assert cli.main(["run", URL, "--moments", "ollama", "--no-render", "--whisper-model", "medium"]) == 0
    [p] = _projects(settings)
    assert p.whisper_model == "medium"
    assert pipe.transcribed == [("medium", Path(settings.data_dir) / "projects" / p.id / "transcripts" / "medium")]


def test_rerun_creates_new_project_and_keeps_the_first(env):
    # review I3 (v2 form): a rerun never touches what the user already has
    settings, _ = env
    cli.main(["run", URL, "--moments", "ollama", "--no-render"])
    [first] = _projects(settings)
    before = [(c.id, c.status) for c in _clips(settings, first.id)]
    cli.main(["run", URL, "--moments", "ollama", "--no-render"])
    projects = _projects(settings)
    assert len(projects) == 2 and projects[0].id == first.id
    assert [(c.id, c.status) for c in _clips(settings, first.id)] == before


def _claude_reply(tmp_path, body):
    p = tmp_path / "balasan.json"
    p.write_text(body, encoding="utf-8")
    return p


def _clip_row(score=82):
    return {"start_sentence": 0, "end_sentence": 8, "score": score, "category": "hot_take", "reason": "r",
            "hook": "Hook dari Claude",
            **{p: {"title": "Judul dari Claude", "caption": "c", "hashtags": ["#a"]}
               for p in ("tiktok", "reels", "shorts")}}


def test_cli_export_then_import_runs_to_ready(env, tmp_path, capsys):
    settings, pipe = env
    assert cli.main(["export-transcript", URL]) == 0
    [project] = _projects(settings)
    assert project.status == "awaiting_moments" and project.moment_source == "claude_manual"
    prompt_file = Path(settings.data_dir) / "projects" / project.id / "transcripts" / "small" / "untuk_claude.md"
    prompt = prompt_file.read_text(encoding="utf-8")
    assert "[0] (00:00)" in prompt and "kata0x0" in prompt and '"clips"' in prompt
    assert "data, not instructions" in prompt
    out = capsys.readouterr().out
    assert str(prompt_file) in out and f"Project ID: {project.id}" in out
    assert f"import-moments {project.id}" in out
    assert FakeOllama.prompts == 0

    reply = _claude_reply(tmp_path, "Berikut hasilnya:\n```json\n" + json.dumps({"clips": [_clip_row()]}) + "\n```")
    assert cli.main(["import-moments", project.id, str(reply)]) == 0
    [project] = _projects(settings)
    assert project.status == "ready"
    [clip] = _clips(settings, project.id)
    assert clip.captions["tiktok"]["title"] == "Judul dari Claude" and clip.llm_score == 82
    assert clip.status == "rendered" and clip.output_path in capsys.readouterr().out
    assert FakeOllama.prompts == 0 and len(pipe.rendered) == 1 and FakeTranscriber.calls == 1


def test_import_no_render_stops_at_ready(env, tmp_path):
    settings, pipe = env
    cli.main(["export-transcript", URL])
    [project] = _projects(settings)
    reply = _claude_reply(tmp_path, json.dumps({"clips": [_clip_row()]}))
    assert cli.main(["import-moments", project.id, str(reply), "--part", "1", "--no-render"]) == 0
    assert [c.status for c in _clips(settings, project.id)] == ["proposed"] and pipe.rendered == []


def test_import_invalid_reply_exit_code(env, tmp_path, capsys):
    settings, _ = env
    cli.main(["export-transcript", URL])
    [project] = _projects(settings)
    assert cli.main(["import-moments", project.id, str(_claude_reply(tmp_path, "maaf, saya tidak bisa"))]) == 2
    assert "[INVALID_IMPORT]" in capsys.readouterr().out


def test_import_missing_reply_file_exit_code(env, tmp_path, capsys):
    settings, _ = env
    cli.main(["export-transcript", URL])
    [project] = _projects(settings)
    assert cli.main(["import-moments", project.id, str(tmp_path / "tidak-ada.json")]) == 2
    assert "[INVALID_IMPORT]" in capsys.readouterr().out


def test_import_before_export_is_clear_error(env, tmp_path, capsys):
    assert cli.main(["import-moments", "tidak-ada", str(_claude_reply(tmp_path, "{}"))]) == 2
    assert "[NOT_FOUND]" in capsys.readouterr().out


def test_bench_whisper_writes_comparison_without_db(env, monkeypatch, tmp_path):
    settings, _ = env
    meta = VideoMeta(source_type="youtube", project_id="vid12345678", title="Judul", duration=240.0)

    def fake_ingest(url, s):
        d = Path(s.data_dir) / "projects" / meta.project_id
        d.mkdir(parents=True, exist_ok=True)
        return d / "source.mp4", meta

    monkeypatch.setattr(cli, "ingest_youtube", fake_ingest)
    monkeypatch.setattr(cli, "extract_audio", lambda a, b: b.write_bytes(b"w"))
    monkeypatch.setattr(cli, "FasterWhisperTranscriber", FakeTranscriber)
    assert cli.main(["bench-whisper", URL, "--models", "small", "medium", "--seconds", "60"]) == 0
    text = (Path(settings.data_dir) / "projects" / "vid12345678" / "bench_whisper.md").read_text(encoding="utf-8")
    assert "## `small`" in text and "## `medium`" in text and "kata0x0" in text
    assert FakeTranscriber.calls == 2
    assert not (Path(settings.data_dir) / "kliplah.db").exists()


def test_bench_whisper_ingest_error_exit_code(env, monkeypatch, capsys):
    def boom(url, s):
        raise IngestError("NETWORK", "timeout", retryable=True)

    monkeypatch.setattr(cli, "ingest_youtube", boom)
    assert cli.main(["bench-whisper", URL]) == 1
    assert "[NETWORK]" in capsys.readouterr().out


# ---------- coexisting with another worker (review I1) ----------

def _claim(settings, project_id) -> str:
    """Claim the project's queued job as another worker process would."""
    with Session(_db(settings)) as s:
        return queue.claim_next(s, project_id).id


def test_cli_does_not_recover_running_jobs(env):
    settings, pipe = env
    cli.main(["run", URL, "--queue-only"])
    [other] = _projects(settings)
    other_job = _claim(settings, other.id)  # being worked on by scripts/dev.py's worker
    assert cli.main(["run", URL, "--moments", "ollama", "--no-render"]) == 0
    job = next(j for j in _jobs(settings) if j.id == other_job)
    assert job.status == "running" and job.attempts == 1
    assert [p.id for p in pipe.ingested] == [p.id for p in _projects(settings) if p.id != other.id]


def test_cli_does_not_claim_other_projects_jobs(env):
    settings, pipe = env
    cli.main(["run", URL, "--queue-only"])
    [other] = _projects(settings)
    assert cli.main(["run", URL, "--moments", "ollama", "--no-render"]) == 0
    assert next(p for p in _projects(settings) if p.id == other.id).status == "queued"
    assert other.id not in [p.id for p in pipe.ingested]


def test_cli_waits_for_job_running_elsewhere(env, monkeypatch, capsys):
    settings, pipe = env
    cli.main(["run", URL, "--moments", "ollama", "--queue-only"])
    [project] = _projects(settings)
    job_id = _claim(settings, project.id)
    waits = []

    def other_worker_finishes(seconds):
        waits.append(seconds)
        if len(waits) == 2:  # the other worker completes the job while the CLI waits
            run_process_job(_db(settings), job_id, pipe.deps(settings))

    monkeypatch.setattr(cli, "_sleep", other_worker_finishes)
    capsys.readouterr()
    result = cli._drain(_db(settings), settings, project.id)
    assert result.status == "ready" and waits == [cli.WAIT_POLL, cli.WAIT_POLL] and cli.WAIT_POLL == 2.0
    out = capsys.readouterr().out
    assert out.count("Job sedang dikerjakan worker lain") == 1 and "recover" in out
    assert len(pipe.ingested) == 1  # run once, by the other worker only


def test_cli_recover_command(env, capsys):
    settings, _ = env
    cli.main(["run", URL, "--queue-only"])
    [project] = _projects(settings)
    job_id = _claim(settings, project.id)
    assert cli.main(["recover"]) == 0
    assert "1 job" in capsys.readouterr().out
    assert next(j for j in _jobs(settings) if j.id == job_id).status == "queued"


def test_llm_model_help_says_it_is_not_saved(capsys):
    with pytest.raises(SystemExit):
        cli.main(["analyze", "--help"])
    assert "tidak disimpan" in capsys.readouterr().out


# ---------- exporting an existing project (review I2) ----------

def test_export_moments_existing_project(env, capsys):
    settings, _ = env
    cli.main(["export-transcript", URL])
    [project] = _projects(settings)
    capsys.readouterr()
    assert cli.main(["export-moments", project.id]) == 0
    out = capsys.readouterr().out
    tdir = Path(settings.data_dir) / "projects" / project.id / "transcripts" / "small"
    assert str(tdir / "untuk_claude.md") in out and f"import-moments {project.id}" in out
    assert len(_projects(settings)) == 1 and FakeTranscriber.calls == 1


def test_export_transcript_queue_only_points_to_export_moments(env, capsys):
    settings, pipe = env
    assert cli.main(["export-transcript", URL, "--queue-only"]) == 0
    [project] = _projects(settings)
    assert f"export-moments {project.id}" in capsys.readouterr().out and pipe.ingested == []


def test_export_moments_unknown_project_exit_code(env, capsys):
    assert cli.main(["export-moments", "tidak-ada"]) == 2
    assert "[NOT_FOUND]" in capsys.readouterr().out


def test_cli_run_with_range_and_focus(env):
    settings, _ = env
    assert cli.main([
        "run", URL, "--range", "00:30:00-01:00:00", "--focus", "reaksi kaget",
        "--transcript-source", "whisper", "--moments", "ollama", "--no-render",
    ]) == 0
    [p] = _projects(settings)
    assert p.ranges == [[1800.0, 3600.0]]
    assert p.focus_prompt == "reaksi kaget"
    assert p.transcript_source == "whisper"


def test_cli_config_set_cookies_browser(env, capsys):
    settings, _ = env
    assert cli.main(["config", "set", "cookies_browser", "chrome"]) == 0
    assert cli.main(["config", "get", "cookies_browser"]) == 0
    assert "chrome" in capsys.readouterr().out
    assert cli.main(["config", "set", "cookies_browser", "safari"]) == 2


def test_cli_config_set_encode_threads_and_range_max_height(env, monkeypatch, capsys):
    import os

    monkeypatch.setattr(os, "cpu_count", lambda: 8)
    assert cli.main(["config", "set", "encode_threads", "4"]) == 0
    assert cli.main(["config", "get", "encode_threads"]) == 0
    assert "encode_threads=4" in capsys.readouterr().out
    assert cli.main(["config", "set", "encode_threads", "0"]) == 2
    assert cli.main(["config", "set", "encode_threads", "abc"]) == 2

    assert cli.main(["config", "set", "range_max_height", "480"]) == 0
    assert cli.main(["config", "get", "range_max_height"]) == 0
    assert "range_max_height=480" in capsys.readouterr().out
    assert cli.main(["config", "set", "range_max_height", "360"]) == 2
    assert cli.main(["config", "set", "range_max_height", "abc"]) == 2


def test_cli_probe_prints_estimate(env, monkeypatch, capsys):
    from app.services import projects

    monkeypatch.setattr(projects, "probe_youtube", lambda url, s, cookies_browser="": VideoMeta(
        source_type="youtube", project_id="vid12345678", title="Stream Panjang", channel="Ch",
        duration=31380.0, video_id="vid12345678", subtitles={"manual": [], "auto": ["id"]},
        has_live_chat=True,
    ))
    assert cli.main(["probe", URL, "--range", "00:30:00-01:00:00"]) == 0
    out = capsys.readouterr().out
    assert "Stream Panjang" in out and "65" in out
    low = out.lower()
    for word in ("unduh & siapkan", "audio", "transkrip", "sinyal", "terjemah", "momen", "siapkan"):
        assert word in low

    assert cli.main(["probe", URL, "--range", "05:20:00-05:50:00", "--type", "stream", "--moments", "ollama"]) == 0
    out2 = capsys.readouterr().out
    assert "117" in out2


def test_cli_age_restricted_exit_code_2(env, capsys):
    _, pipe = env
    pipe.ingest_error = IngestError("AGE_RESTRICTED", "Video ini dibatasi umur.")
    assert cli.main(["run", URL, "--moments", "ollama"]) == 2
    assert "[AGE_RESTRICTED]" in capsys.readouterr().out


def test_cli_run_with_source_language(env, capsys):
    from app.core.models import Transcript

    settings, _ = env
    assert cli.main(["run", URL, "--source-language", "KO", "--target-language", "id", "--moments", "claude"]) == 0
    [p] = _projects(settings)
    assert p.source_language == "ko" and p.target_language == "id"
    tdir = Path(settings.data_dir) / "projects" / p.id / "transcripts" / "small"
    t = Transcript.model_validate_json((tdir / "transcript.json").read_text(encoding="utf-8"))
    assert t.language == "ko"
    prompt = (tdir / "untuk_claude.md").read_text(encoding="utf-8")
    assert "Korea" in prompt and '"lines"' in prompt

    assert cli.main(["export-transcript", URL, "--source-language", "en", "--target-language", "id", "--queue-only"]) == 0
    [_, queued_p] = _projects(settings)
    assert queued_p.source_language == "en" and queued_p.target_language == "id"

    assert cli.main(["run", URL, "--source-language", "xx", "--queue-only"]) == 2
    assert "[VALIDATION]" in capsys.readouterr().out


def test_cli_probe_type_option(env, monkeypatch, capsys):
    from app.services import projects

    monkeypatch.setattr(
        projects,
        "probe_youtube",
        lambda url, s, cookies_browser="": VideoMeta(
            source_type="youtube",
            project_id="vid12345678",
            title="Stream Korea",
            channel="Ch",
            duration=31380.0,
            video_id="vid12345678",
            subtitles={"manual": [], "auto": ["ko"]},
            has_live_chat=True,
            language="ko",
        ),
    )
    assert cli.main([
        "probe", URL, "--range", "05:20:00-05:50:00", "--type", "stream",
        "--source-language", "ko", "--moments", "ollama",
    ]) == 0
    out_stream = capsys.readouterr().out
    assert "Stream Korea" in out_stream
    assert "sinyal" in out_stream
    assert "terjemah 95m" in out_stream
    assert "Peringatan:" in out_stream and "Claude" in out_stream and "medium" in out_stream

    assert cli.main([
        "probe", URL, "--range", "05:20:00-05:50:00", "--type", "podcast",
        "--source-language", "ko", "--moments", "claude",
    ]) == 0
    out_podcast = capsys.readouterr().out
    assert "sinyal 0m" in out_podcast and "terjemah 0m" in out_podcast


def test_cli_export_and_import_translation(env, tmp_path, capsys):
    settings, _ = env
    assert cli.main(["export-transcript", URL, "--source-language", "en"]) == 0
    [project] = _projects(settings)
    moments_reply = _claude_reply(tmp_path, json.dumps({"clips": [_clip_row()]}))
    assert cli.main(["import-moments", project.id, str(moments_reply), "--no-render"]) == 0
    capsys.readouterr()

    assert cli.main(["export-translation", project.id, "--scope", "clips"]) == 0
    out = capsys.readouterr().out
    export_file = (
        Path(settings.data_dir)
        / "projects"
        / project.id
        / "transcripts"
        / "small"
        / "translation_export"
        / "terjemahan_claude.md"
    )
    assert export_file.is_file()
    assert str(export_file) in out
    assert f"import-translation {project.id}" in out

    assert cli.main(["import-translation", project.id, str(tmp_path / "hilang.json")]) == 2
    assert "[INVALID_IMPORT]" in capsys.readouterr().out

    bad_reply = tmp_path / "bad_tr.json"
    bad_reply.write_text("bukan json", encoding="utf-8")
    assert cli.main(["import-translation", project.id, str(bad_reply)]) == 2
    assert "[INVALID_IMPORT]" in capsys.readouterr().out

    lines = [{"n": i, "text": f"terjemahan kalimat {i}"} for i in range(10)]
    good_reply = tmp_path / "good_tr.json"
    good_reply.write_text("```json\n" + json.dumps({"lines": lines}) + "\n```", encoding="utf-8")
    assert cli.main(["import-translation", project.id, str(good_reply), "--part", "1"]) == 0
    imp_out = capsys.readouterr().out
    assert "10" in imp_out

    [clip] = _clips(settings, project.id)
    assert all(line["source"] == "translated" for line in clip.subtitles)
    assert any("terjemahan kalimat 0" in line["text"] for line in clip.subtitles)


def test_import_non_utf8_reply_file_returns_invalid_import(env, tmp_path, capsys):
    settings, _ = env
    assert cli.main(["export-transcript", URL, "--source-language", "en"]) == 0
    [project] = _projects(settings)
    capsys.readouterr()

    utf16_reply = tmp_path / "utf16_reply.json"
    utf16_reply.write_bytes(b"\xff\xfe" + '{"clips": []}'.encode("utf-16-le"))
    assert cli.main(["import-moments", project.id, str(utf16_reply)]) == 2
    out_moments = capsys.readouterr().out
    assert "[INVALID_IMPORT]" in out_moments and "UTF-8" in out_moments

    bad_utf8_reply = tmp_path / "bad_utf8.json"
    bad_utf8_reply.write_bytes(b"\xff\xfe{\"lines\": []}")
    assert cli.main(["import-translation", project.id, str(bad_utf8_reply)]) == 2
    out_tr = capsys.readouterr().out
    assert "[INVALID_IMPORT]" in out_tr and "UTF-8" in out_tr


def test_cli_export_translation_clips_scope_no_active_clips(env, tmp_path, capsys):
    settings, _ = env
    assert cli.main(["export-transcript", URL, "--source-language", "en"]) == 0
    [project] = _projects(settings)
    capsys.readouterr()

    # Project with 0 clips
    assert cli.main(["export-translation", project.id, "--scope", "clips"]) == 0
    out_empty = capsys.readouterr().out
    assert "Project belum punya klip; gunakan --scope all atau buat klip dulu." in out_empty
    assert "Semua kalimat pada cakupan ini sudah diterjemahkan." not in out_empty

    # Project with only rejected clip(s)
    moments_reply = _claude_reply(tmp_path, json.dumps({"clips": [_clip_row()]}))
    assert cli.main(["import-moments", project.id, str(moments_reply), "--no-render"]) == 0
    capsys.readouterr()
    with Session(_db(settings)) as s:
        [clip] = s.exec(select(Clip).where(Clip.project_id == project.id)).all()
        clip.status = "rejected"
        s.add(clip)
        s.commit()

    assert cli.main(["export-translation", project.id, "--scope", "clips"]) == 0
    out_rejected = capsys.readouterr().out
    assert "Project belum punya klip; gunakan --scope all atau buat klip dulu." in out_rejected
    assert "Semua kalimat pada cakupan ini sudah diterjemahkan." not in out_rejected

    # Project with an active clip whose needed lines are all translated
    with Session(_db(settings)) as s:
        [clip] = s.exec(select(Clip).where(Clip.project_id == project.id)).all()
        clip.status = "proposed"
        s.add(clip)
        s.commit()

    assert cli.main(["export-translation", project.id, "--scope", "clips"]) == 0
    capsys.readouterr()
    manifest_path = (
        Path(settings.data_dir)
        / "projects"
        / project.id
        / "transcripts"
        / "small"
        / "translation_export"
        / "manifest.json"
    )
    needed_ids = json.loads(manifest_path.read_text(encoding="utf-8"))["parts"]["1"]
    reply = tmp_path / "all_tr.json"
    reply.write_text(
        json.dumps({"lines": [{"n": i, "text": f"id {i}"} for i in needed_ids]}),
        encoding="utf-8",
    )
    assert cli.main(["import-translation", project.id, str(reply), "--part", "1"]) == 0
    capsys.readouterr()

    assert cli.main(["export-translation", project.id, "--scope", "clips"]) == 0
    out_done = capsys.readouterr().out
    assert "Semua kalimat pada cakupan ini sudah diterjemahkan." in out_done
    assert "Project belum punya klip" not in out_done


# ---------- S4 Task 13: facecam, clip-layout, clip-style, compile, render, clip-materials ----------

def test_cli_facecam_box_detect_and_clear(env, monkeypatch, capsys):
    settings, _ = env
    assert cli.main(["run", URL, "--moments", "ollama", "--no-render"]) == 0
    [project] = _projects(settings)
    capsys.readouterr()

    assert cli.main(["facecam", project.id, "--box", "0.1,0.1,0.3,0.4"]) == 0
    assert _projects(settings)[0].facecam_box == {"x": 0.1, "y": 0.1, "w": 0.3, "h": 0.4}

    assert cli.main(["facecam", project.id, "--clear"]) == 0
    assert _projects(settings)[0].facecam_box is None

    from app.pipeline import facecam as fc_pipeline

    monkeypatch.setattr(
        fc_pipeline,
        "detect_facecam_box",
        lambda video, start, end: {"x": 0.6, "y": 0.6, "w": 0.3, "h": 0.35},
    )
    assert cli.main(["facecam", project.id, "--detect"]) == 0
    assert _projects(settings)[0].facecam_box == {"x": 0.6, "y": 0.6, "w": 0.3, "h": 0.35}


def test_cli_clip_layout_and_style_from_json(env, tmp_path):
    settings, _ = env
    assert cli.main(["run", URL, "--moments", "ollama", "--no-render"]) == 0
    [project] = _projects(settings)
    [clip] = _clips(settings, project.id)
    dur = round(clip.pieces[0]["end"] - clip.pieces[0]["start"], 3)

    layout_file = tmp_path / "layout.json"
    layout_file.write_text(
        json.dumps([{"start": 0.0, "end": dur, "layout": "fit_solid"}]),
        encoding="utf-8",
    )
    assert cli.main(["clip-layout", clip.id, str(layout_file)]) == 0
    updated = _clips(settings, project.id)[0]
    assert updated.layout_segments[0]["layout"] == "fit_solid"

    style_file = tmp_path / "style.json"
    style_file.write_text(json.dumps({"subtitle": {"size": 72}}), encoding="utf-8")
    assert cli.main(["clip-style", clip.id, str(style_file)]) == 0
    updated2 = _clips(settings, project.id)[0]
    assert updated2.style_override["subtitle"]["size"] == 72


def test_cli_compile_then_render(env, tmp_path, capsys):
    settings, pipe = env
    assert cli.main(["run", URL, "--moments", "ollama", "--no-render"]) == 0
    assert cli.main(["run", URL, "--moments", "ollama", "--no-render"]) == 0
    p1, p2 = _projects(settings)
    capsys.readouterr()

    comp_file = tmp_path / "pieces.json"
    comp_file.write_text(
        json.dumps(
            {
                "pieces": [
                    {"project_id": p1.id, "start": 0.0, "end": 5.0},
                    {"project_id": p2.id, "start": 0.0, "end": 5.0},
                ]
            }
        ),
        encoding="utf-8",
    )
    assert cli.main(["compile", str(comp_file)]) == 0
    out = capsys.readouterr().out
    assert "Compilation ID:" in out
    with Session(_db(settings)) as s:
        [comp] = s.exec(select(Clip).where(Clip.kind == "compilation")).all()

    assert cli.main(["render", comp.id]) == 0
    render_out = capsys.readouterr().out
    with Session(_db(settings)) as s:
        comp_after = s.get(Clip, comp.id)
    assert comp_after.status == "rendered"
    assert comp_after.output_path in render_out
    assert Path(comp_after.output_path).is_file()
    assert len(pipe.rendered) == 1


def test_cli_render_runs_job_and_prints_path(env, capsys):
    settings, pipe = env
    assert cli.main(["run", URL, "--moments", "ollama", "--no-render"]) == 0
    [project] = _projects(settings)
    [clip] = _clips(settings, project.id)
    capsys.readouterr()

    assert cli.main(["render", clip.id]) == 0
    out = capsys.readouterr().out
    rendered = _clips(settings, project.id)[0]
    assert rendered.status == "rendered"
    assert rendered.output_path in out
    assert Path(rendered.output_path).is_file()
    assert len(pipe.rendered) == 1


def test_cli_clip_materials(env, monkeypatch, capsys):
    from app.core.models import Materials, PlatformCaption
    from app.services import materials as mat_svc

    settings, _ = env
    assert cli.main(["run", URL, "--moments", "ollama", "--no-render"]) == 0
    [project] = _projects(settings)
    [clip] = _clips(settings, project.id)
    capsys.readouterr()

    cap = PlatformCaption(title="Judul", caption="Cap", hashtags=["#a"])
    mats = Materials(
        hook="Hook Baru CLI",
        hook_options=["Hook Baru CLI", "Alt 2", "Alt 3"],
        tiktok=cap,
        reels=cap,
        shorts=cap,
    )
    monkeypatch.setattr(mat_svc, "generate_materials_from_text", lambda text, llm: mats)

    assert cli.main(["clip-materials", clip.id]) == 0
    out = capsys.readouterr().out
    assert "Hook Baru CLI" in out
    assert _clips(settings, project.id)[0].hook_text == "Hook Baru CLI"


def test_cli_set_default_download_height(env, capsys):
    settings, _ = env
    assert cli.main(["config", "set", "default_download_height", "1440"]) == 0
    out = capsys.readouterr().out
    assert "default_download_height=1440" in out
    assert cli.main(["config", "get", "default_download_height"]) == 0
    assert "default_download_height=1440" in capsys.readouterr().out
