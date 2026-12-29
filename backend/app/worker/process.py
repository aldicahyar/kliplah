"""The staged `process` job: ingest -> audio -> transcribe -> translate -> signals -> moments -> prepare.

Stage logic is lifted from the M1 CLI (`prepare_project` / `process_project`) and keeps its checkpoints:
`projects/<id>/meta.json`, `silences.json`, `signals.json`, `transcripts/<model>/` (transcript + analysis checkpoints).
A project downloaded as time ranges has one `source_r<i>.mp4` / `audio_r<i>.wav` / `transcripts/<model>/r<i>/`
per range; `silences.json`, `signals.json` and the merged `transcript.json` are on the original video timeline.
A run resumes after `Project.last_completed_stage` and yields between stages when a render is waiting.
"""
import inspect
import logging
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal

from sqlalchemy import Engine
from sqlmodel import Session

from app.core.config import Settings, get_settings
from app.core.errors import AppError
from app.core.fs import atomic_write_json, project_dir, read_json
from app.core.models import Candidate, Materials, Sentence, Transcript, VideoMeta, Word
from app.core.steps import NULL_STEPS, StepHandle, StepRecorder
from app.db.engine import get_engine, session_scope
from app.db.tables import Job, Project, utcnow
from app.domain.languages import safe_normalize_language
from app.domain.profiles import profile_for
from app.domain.ranges import RangeFile, SourceMap, normalize_ranges
from app.domain.translation import load_translation, merge_lines, missing_sentences, save_translation, translated_view
from app.pipeline.analyze import AnalysisReport, AnalyzeOptions, analyze
from app.pipeline.audio import detect_silences, extract_audio
from app.pipeline.audio_peaks import audio_loudness, audio_peaks
from app.pipeline.corrections import apply_corrections, load_corrections
from app.pipeline.ingest import (
    IngestError,
    _cached_meta,
    _range_files,
    ingest_file,
    ingest_youtube,
    probe_media_file,
    probe_youtube,
)
from app.pipeline.live_chat import chat_peaks, download_live_chat, load_chat_keywords, parse_live_chat
from app.pipeline.render import RenderError
from app.pipeline.sentences import PAUSE_SPLIT_SEC
from app.pipeline.signals import Signals, load_signals, save_signals
from app.pipeline.transcribe import merge_range_transcripts, transcribe
from app.pipeline.translate import translate_sentences
from app.pipeline.youtube_subs import (
    SUBTITLE_PAUSE_SPLIT_SEC,
    clip_words_to_ranges,
    download_subs,
    parse_json3,
    resolve_subtitle_plan,
)
from app.providers.llm import LLMClient, LLMUnavailable, OllamaClient
from app.providers.transcriber import FasterWhisperTranscriber
from app.services.settings_store import get_app_settings
from app.services.steps import DbStepRecorder, phase_steps
from app.worker import queue
from app.worker.cancel import JobCancelled

log = logging.getLogger("kliplah.process")

STAGES = ("ingest", "audio", "transcribe", "translate", "signals", "moments", "prepare")
INGEST_STEP_LABELS = {
    "info": "Mengambil info video",
    "downloading": "Mengunduh",
    "range": "Rentang {part} dari {total}",
    "merging": "Menggabungkan",
    "file": "Memeriksa file",
}
Pick = tuple[Candidate, Materials]
Outcome = Literal["done", "paused", "yield"]


def save_picks(path: Path, picks: list[Pick]) -> None:
    atomic_write_json(path, [{"candidate": c.model_dump(), "materials": m.model_dump()} for c, m in picks])


def load_picks(path: Path) -> list[Pick]:
    raw = read_json(path)
    if raw is None:
        raise AppError("INVALID_STATE", "Daftar momen (picks.json) tidak ditemukan untuk project ini.")
    return [(Candidate.model_validate(p["candidate"]), Materials.model_validate(p["materials"])) for p in raw]


def _safe(name: str) -> str:
    return name.replace(":", "-").replace("/", "-")


def _mmss(sec: float) -> str:
    s = max(0, round(sec))
    return f"{s // 60:02d}:{s % 60:02d}"


def _transcribe_label(cur_sec: float, total_sec: float) -> str:
    return f"Mentranskrip · menit {_mmss(cur_sec)} dari {_mmss(total_sec)}"


def _detection_locked(out_dir: Path, model: str) -> bool:
    """Return True if a range locked auto-detection (or was produced by a mock without checkpoints/)."""
    ck = out_dir / "checkpoints"
    return (not ck.is_dir()) or (ck / f"transcribe_{model}_lang.json").exists()


def transcript_dir(settings: Settings, project: Project) -> Path:
    """`projects/<id>/transcripts/<source>/`: transcript and analysis checkpoints for the project's source."""
    src = project.transcript_source
    lang = _safe(project.source_language or project.target_language)
    if src == "youtube_manual":
        sub = f"youtube-manual-{lang}"
    elif src == "youtube_auto":
        sub = f"youtube-auto-{lang}"
    else:  # "auto" (S1 projects) and "whisper" share the Whisper folder
        sub = _safe(project.whisper_model)
    return Path(settings.data_dir) / "projects" / project.id / "transcripts" / sub


def _app_settings(settings: Settings) -> dict:
    with session_scope(get_engine(settings)) as session:
        return get_app_settings(session, settings=settings)


def _cookies_browser(settings: Settings) -> str:
    return _app_settings(settings)["cookies_browser"]


def default_probe(project: Project, settings: Settings) -> VideoMeta | None:
    """Probe YouTube metadata without downloading."""
    if project.source_type != "youtube":
        return None
    return probe_youtube(project.youtube_url or "", settings, cookies_browser=_cookies_browser(settings))


def default_ingest(
    project: Project,
    settings: Settings,
    on_progress: Callable[[float, dict[str, Any] | None], None] | None = None,
    on_meta: Callable[[VideoMeta], None] | None = None,
) -> tuple[Path, VideoMeta]:
    """YouTube link, or the upload stored at `DATA_DIR/uploads/<project_id>/<original_filename>`.

    Passes the project's time ranges and app settings (`cookies_browser`, `encode_threads`, `range_max_height`).
    """
    if project.source_type == "upload":
        path = Path(settings.data_dir) / "uploads" / project.id / (project.original_filename or "")
        return ingest_file(path, settings, project_id=project.id, ranges=project.ranges)
    app = _app_settings(settings)
    dl_height = getattr(project, "download_max_height", None)
    extra = _accepted_kwargs(ingest_youtube, on_progress=on_progress, on_meta=on_meta, max_height=dl_height)
    return ingest_youtube(
        project.youtube_url or "", settings, project_id=project.id, ranges=project.ranges,
        cookies_browser=app["cookies_browser"], encode_threads=app["encode_threads"],
        range_max_height=dl_height if dl_height is not None else app["range_max_height"], **extra,
    )


def default_download_subs(video_id: str, lang: str, kind: Literal["manual", "auto"],
                          out: Path, settings: Settings) -> Path:
    return download_subs(video_id, lang, kind, out, settings, cookies_browser=_cookies_browser(settings))


def default_transcribe(wav: Path, duration: float, tdir: Path, whisper_model: str,
                       corrections: list[tuple[str, str]],
                       on_progress: Callable[[float], None] | None = None,
                       language: str | None = None, target_language: str = "id",
                       title: str | None = None) -> Transcript:
    transcriber = FasterWhisperTranscriber(
        whisper_model,
        language=language,
        target_language=target_language,
        allow_uncatalogued_language=True,
        title=title,
    )
    try:
        return transcribe(wav, duration, tdir, transcriber, whisper_model, corrections,
                          on_progress=on_progress, language=language)
    finally:
        release = getattr(transcriber, "release", None)
        if callable(release):
            release()  # V2 P-20: free Whisper before Ollama loads its model in the Momen stage


def _effective_model(llm: LLMClient | None) -> str:
    return str(
        getattr(llm, "last_model", None)
        or getattr(llm, "model_label", None)
        or getattr(llm, "model", None)
        or "llm"
    )


def _build_task_llm(
    task: str,
    moment_source: str,
    settings: Settings,
    engine: Engine | None = None,
    should_abort: Callable[[], bool] | None = None,
) -> LLMClient:
    extra = _accepted_kwargs(OllamaClient, should_abort=should_abort) if should_abort is not None else {}
    ollama = OllamaClient(settings.ollama_url, settings.ollama_model, **extra)
    if moment_source != "api":
        return ollama
    from app.services.ai_providers import build_task_router
    from app.services.settings_store import get_ai_routing

    with session_scope(engine or get_engine(settings)) as s:
        routing = get_ai_routing(s)
    router_extra = _accepted_kwargs(build_task_router, should_abort=should_abort) if should_abort is not None else {}
    return build_task_router(task, settings, routing, ollama_client=ollama, **router_extra)


def default_translate(
    sentences: list[Sentence],
    source: str,
    target: str,
    checkpoint_dir: Path,
    settings: Settings,
    on_progress: Callable[[float], None] | None = None,
) -> tuple[dict[int, str], list[int]]:
    """Translate transcript sentences via Ollama with batch checkpoints."""
    llm = OllamaClient(settings.ollama_url, settings.ollama_model)
    return translate_sentences(sentences, source, target, llm, checkpoint_dir, on_progress=on_progress)


def default_signals(
    project: Project,
    meta: VideoMeta,
    smap: SourceMap,
    settings: Settings,
    *,
    steps: StepRecorder = NULL_STEPS,
) -> Signals:
    """Collect profile-relevant signals (live chat and audio peaks) on the original video timeline."""
    profile = profile_for(project.content_type)
    pdir = project_dir(settings, project.id)
    recorded_any = False
    if bool(meta.heatmap):
        steps.begin("signals.heatmap", "Membaca heatmap YouTube").end("done")
        recorded_any = True

    chat_list: list[dict] = []
    vid = meta.video_id or project.video_id
    if "live_chat" in profile.signals and meta.has_live_chat and vid:
        recorded_any = True
        chat_h = steps.begin("signals.chat", "Membaca live chat")
        try:
            until_sec = smap.files[-1].end if meta.ranges and smap.files else None
            chat_path = download_live_chat(vid, pdir / "live_chat.json", settings,
                                           cookies_browser=_cookies_browser(settings), until_sec=until_sec)
            if chat_path is not None:
                msgs = parse_live_chat(chat_path)
                chat_list = chat_peaks(msgs, meta.duration, load_chat_keywords())
            chat_h.end("done")
        except JobCancelled:
            raise
        except Exception as e:
            log.warning("Gagal mengambil live chat untuk project %s: %s", project.id, e)
            chat_h.end("failed", error=str(e)[:300])

    audio_list: list[dict] = []
    if "audio_peak" in profile.signals:
        recorded_any = True
        audio_h = steps.begin("signals.audio", "Mencari puncak suara")
        try:
            for rf in smap.files:
                wav = pdir / (f"audio_r{rf.index}.wav" if meta.ranges else "audio.wav")
                if wav.exists():
                    audio_list.extend(audio_peaks(audio_loudness(wav), offset=rf.start))
            audio_h.end("done")
        except JobCancelled:
            raise
        except Exception as e:
            log.warning("Gagal mengambil puncak suara untuk project %s: %s", project.id, e)
            audio_list = []
            audio_h.end("failed", error=str(e)[:300])

    if not recorded_any:
        steps.begin("signals.none", "Tidak ada sinyal yang berlaku untuk video ini").end("skipped")
    return Signals(chat=chat_list, audio=audio_list)


def default_analyze(
    t: Transcript, meta: VideoMeta, max_clips: int, min_sec: int, max_sec: int,
    checkpoint_dir: Path, settings: Settings, *, signals: Signals | None = None,
    content_type: str = "general", focus_prompt: str | None = None,
    source_map: SourceMap | None = None, translated: bool = False,
    on_progress: Callable[[float, dict[str, Any] | None], None] | None = None,
    steps: StepRecorder = NULL_STEPS,
) -> list[Pick]:
    llm = OllamaClient(settings.ollama_url, settings.ollama_model)
    options = AnalyzeOptions(
        signals=signals,
        content_type=content_type,
        focus_prompt=focus_prompt,
        source_map=source_map,
        translated=translated,
        on_progress=on_progress,
        steps=steps,
    )
    return analyze(t, meta, llm, max_clips, min_sec, max_sec, checkpoint_dir, options=options)


def _accepted_kwargs(fn: Callable[..., object], **kwargs: object) -> dict[str, object]:
    """Return the subset of `kwargs` accepted by `fn` by name or `**kwargs`."""
    params = inspect.signature(fn).parameters
    if any(v.kind == inspect.Parameter.VAR_KEYWORD for v in params.values()):
        return kwargs
    return {
        k: v
        for k, v in kwargs.items()
        if k in params and params[k].kind != inspect.Parameter.POSITIONAL_ONLY
    }


def default_prepare(
    engine: Engine,
    project_id: str,
    picks: list[Pick],
    settings: Settings | None = None,
    steps: StepRecorder = NULL_STEPS,
) -> None:
    from app.worker.prepare import prepare_project_clips  # prepare imports this module

    extra = _accepted_kwargs(prepare_project_clips, steps=steps)
    if settings is None:
        prepare_project_clips(engine, project_id, picks, **extra)
    else:
        prepare_project_clips(engine, project_id, picks, settings=settings, **extra)


@dataclass
class ProcessDeps:
    """Pipeline functions used by the job; every one can be replaced in tests."""
    settings: Settings = field(default_factory=get_settings)
    probe: Callable[[Project, Settings], VideoMeta | None] | None = None
    ingest: Callable[..., tuple[Path, VideoMeta]] = default_ingest
    extract_audio: Callable[[Path, Path], None] = extract_audio
    detect_silences: Callable[[Path], list[tuple[float, float]]] = detect_silences
    transcribe: Callable[..., Transcript] = default_transcribe
    download_subs: Callable[..., Path] = default_download_subs
    translate: Callable[..., tuple[dict[int, str], list[int]]] = default_translate
    signals: Callable[..., Signals] = default_signals
    analyze: Callable[..., list[Pick]] = default_analyze
    prepare: Callable[..., None] = default_prepare


def to_app_error(e: Exception) -> AppError:
    if isinstance(e, AppError):
        return e
    if isinstance(e, (IngestError, RenderError)):
        return AppError(e.code, str(e), retryable=getattr(e, "retryable", False))
    return AppError("UNKNOWN", f"Terjadi kesalahan tak terduga saat memproses video ({type(e).__name__}: {e}).")


@dataclass(frozen=True)
class _PreIngestRangeSnapshot:
    existing_files: frozenset[str]
    saved_plan: Any
    meta_duration: float | None

    @classmethod
    def capture(cls, project_dir: Path) -> "_PreIngestRangeSnapshot":
        prev_meta = read_json(project_dir / "meta.json")
        saved = read_json(project_dir / ".ranges_plan.json")
        meta_dur: float | None = None
        if isinstance(prev_meta, dict):
            if saved is None:
                saved = prev_meta.get("ranges")
            raw_dur = prev_meta.get("duration")
            if isinstance(raw_dur, (int, float)) and not isinstance(raw_dur, bool) and raw_dur > 0:
                meta_dur = float(raw_dur)
        existing = frozenset(p.name for p in project_dir.glob("source_r*.mp4") if p.is_file())
        return cls(existing_files=existing, saved_plan=saved, meta_duration=meta_dur)

    def cached_parts(self, ranges: list | None, duration: float | None) -> set[int]:
        if not ranges or not self.existing_files:
            return set()
        eff_dur = duration or self.meta_duration or None
        try:
            norm = normalize_ranges(ranges, eff_dur)
        except AppError:
            return set()
        if not norm:
            return set()
        files = _range_files(norm)
        wanted = [(f.start, f.end) for f in files]
        if self.saved_plan is not None:
            if not isinstance(self.saved_plan, list):
                return set()
            try:
                have = [(float(r["start"]), float(r["end"])) for r in self.saved_plan]
            except (KeyError, TypeError, ValueError):
                return set()
            if have != wanted:
                return set()
        return {idx for idx, rf in enumerate(files, start=1) if rf.file in self.existing_files}


def _accumulate_stage_timing(project: Project, stage: str, elapsed: float) -> dict[str, float]:
    timings = dict(project.stage_timings or {})
    timings[stage] = round(float(timings.get(stage, 0.0)) + elapsed, 2)
    return timings


class _Run:
    """One pass over the remaining stages of a project. State not produced in this pass is read from disk."""

    def __init__(self, session: Session, engine: Engine, job_id: str, project: Project, deps: ProcessDeps):
        self.session, self.engine, self.job_id, self.project, self.deps = session, engine, job_id, project, deps
        self.settings = deps.settings
        self.dir = project_dir(self.settings, project.id)
        self._meta: VideoMeta | None = None
        self._transcript: Transcript | None = None
        self._last_cancel_check: float | None = None
        self._cancel_lock = threading.Lock()

    def check_cancel(self, force: bool = False) -> None:
        """Poll `Job.cancel_requested_at` at most every 0.5s (or immediately when `force=True`)."""
        with self._cancel_lock:
            now_ts = time.monotonic()
            if not force and self._last_cancel_check is not None and (now_ts - self._last_cancel_check) < 0.5:
                return
            self._last_cancel_check = now_ts
            with Session(self.engine) as cancel_session:
                if queue.is_cancel_requested(cancel_session, self.job_id):
                    raise JobCancelled("Dibatalkan pengguna")

    def _should_abort(self) -> bool:
        try:
            self.check_cancel()
            return False
        except JobCancelled:
            return True

    @property
    def tdir(self) -> Path:
        return transcript_dir(self.settings, self.project)

    @property
    def meta(self) -> VideoMeta:
        if self._meta is None:
            raw = read_json(self.dir / "meta.json")
            if raw is None:
                raise AppError("INVALID_STATE", "Data video (meta.json) tidak ditemukan; proses ulang project ini.")
            self._meta = VideoMeta.model_validate(raw)
        return self._meta

    @property
    def transcript(self) -> Transcript:
        if self._transcript is None:
            raw = read_json(self.tdir / "transcript.json")
            if raw is None:
                raise AppError("INVALID_STATE", "Transkrip tidak ditemukan; proses ulang project ini.")
            self._transcript = Transcript.model_validate(raw)
        return self._transcript

    def save_project(self, **fields) -> None:
        for k, v in fields.items():
            setattr(self.project, k, v)
        self.project.updated_at = utcnow()
        self.session.add(self.project)
        self.session.commit()

    def _progress_reporter(
        self, stage: str, *, throttle_sec: float = 0.5, min_delta: float = 0.01
    ) -> Callable[[float, dict[str, Any] | None], None]:
        last_frac: float | None = None
        last_ts: float | None = None
        last_key: tuple[Any, Any] | None = None

        def report(frac: float, detail: dict[str, Any] | None = None) -> None:
            nonlocal last_frac, last_ts, last_key
            self.check_cancel()
            clamped = min(1.0, max(0.0, float(frac)))
            if last_frac is not None:
                clamped = max(last_frac, clamped)
            now_ts = time.monotonic()
            key = (detail.get("phase"), detail.get("part")) if detail is not None else (None, None)
            should_flush = (
                last_frac is None
                or last_ts is None
                or key != last_key
                or clamped >= 1.0
                or (clamped - last_frac) >= min_delta
                or (now_ts - last_ts) >= throttle_sec
            )
            if not should_flush:
                return
            last_frac = clamped
            last_ts = now_ts
            last_key = key
            queue.set_progress(self.session, self.job_id, stage, clamped)
            if detail is not None:
                queue.set_progress_detail(self.session, self.job_id, detail)

        return report

    def _meta_fields(self, meta: VideoMeta) -> dict[str, Any]:
        return {
            "title": self.project.title or meta.title,
            "channel": self.project.channel or meta.channel,
            "duration_sec": self.project.duration_sec or meta.duration,  # 0/None = unknown, use the probe
            "video_id": self.project.video_id or meta.video_id,
            "has_heatmap": bool(self.project.has_heatmap or meta.heatmap),
            "file_source_platform": self.project.file_source_platform or meta.file_source_platform,
            "file_source_name": self.project.file_source_name or meta.file_source_name,
        }

    def _on_early_meta(self, meta: VideoMeta) -> None:
        self.save_project(**self._meta_fields(meta))

    def stage_ingest(self) -> None:
        recorder = DbStepRecorder(self.session, self.job_id, self.project.id, "ingest", clock=time.monotonic)
        cached = _cached_meta(self.dir / "meta.json", self.dir, self.project.ranges)
        reporter = self._progress_reporter("ingest")

        if cached is not None:
            extra = _accepted_kwargs(
                self.deps.ingest,
                on_progress=reporter,
                on_meta=self._on_early_meta,
            )
            _, meta = self.deps.ingest(self.project, self.settings, **extra)
            if self.project.source_type == "upload":
                recorder.begin("ingest.file", INGEST_STEP_LABELS["file"]).end("cached")
            elif cached.ranges:
                total = len(cached.ranges)
                for i in range(1, total + 1):
                    recorder.begin(
                        "ingest.range",
                        INGEST_STEP_LABELS["range"].format(part=i, total=total),
                        part=i,
                        total_parts=total,
                    ).end("cached")
            else:
                recorder.begin("ingest.downloading", INGEST_STEP_LABELS["downloading"]).end("cached")
        elif self.project.source_type == "upload":
            file_handle = recorder.begin("ingest.file", INGEST_STEP_LABELS["file"])
            extra = _accepted_kwargs(
                self.deps.ingest,
                on_progress=reporter,
                on_meta=self._on_early_meta,
            )
            _, meta = self.deps.ingest(self.project, self.settings, **extra)
            file_handle.end("done")
        else:
            info_handle = recorder.begin("ingest.info", INGEST_STEP_LABELS["info"])
            if (self.project.source_type == "youtube"
                    and self.project.transcript_source in ("youtube_manual", "youtube_auto")):
                probe_fn = self.deps.probe or (default_probe if self.deps.ingest is default_ingest else None)
                if probe_fn is not None:
                    probed = probe_fn(self.project, self.settings)
                    if probed is not None:
                        resolve_subtitle_plan(
                            self.project.transcript_source, probed,
                            self.project.target_language, self.project.source_language,
                        )

            range_snapshot = _PreIngestRangeSnapshot.capture(self.dir) if self.project.ranges else None

            def _ingest_end_status(phase: str, part: int | None, detail: dict[str, Any]) -> str:
                if (
                    range_snapshot is not None
                    and phase == "range"
                    and part is not None
                    and detail.get("downloaded_bytes") is None
                    and part in range_snapshot.cached_parts(self.project.ranges, self.project.duration_sec)
                ):
                    return "cached"
                return "done"

            steps_cb = phase_steps(
                recorder,
                INGEST_STEP_LABELS,
                key_prefix="ingest",
                initial_handle=info_handle,
                end_status=_ingest_end_status,
            )

            def on_progress(frac: float, detail: dict[str, Any] | None = None) -> None:
                reporter(frac, detail)
                steps_cb(frac, detail)

            def on_early_meta(early: VideoMeta) -> None:
                steps_cb.close_initial()
                self._on_early_meta(early)

            extra = _accepted_kwargs(
                self.deps.ingest,
                on_progress=on_progress,
                on_meta=on_early_meta,
            )
            _, meta = self.deps.ingest(self.project, self.settings, **extra)
            steps_cb.close()

        plan = resolve_subtitle_plan(
            self.project.transcript_source, meta,
            self.project.target_language, self.project.source_language,
        )
        is_yt_sub = plan.source in ("youtube_manual", "youtube_auto")
        meta = meta.model_copy(update={
            "transcript_source": plan.source,
            "source_language": plan.language if is_yt_sub else meta.source_language,
        })
        atomic_write_json(self.dir / "meta.json", meta.model_dump())
        self._meta = meta
        updates: dict = {"transcript_source": plan.source}
        if is_yt_sub:
            updates["source_language"] = plan.language
        first_source = self.dir / (meta.ranges[0]["file"] if meta.ranges else "source.mp4")
        try:
            probed_dims = probe_media_file(first_source)
            w, h = probed_dims.get("width"), probed_dims.get("height")
            if isinstance(w, int) and w > 0 and isinstance(h, int) and h > 0:
                updates["source_width"] = w
                updates["source_height"] = h
        except Exception as e:
            log.warning("Gagal membaca resolusi sumber untuk project %s: %s", self.project.id, e)
        self.save_project(**self._meta_fields(meta), **updates)

    @property
    def ranged(self) -> bool:
        return bool(self.meta.ranges)

    def wav(self, rf: RangeFile) -> Path:
        """`audio_r<i>.wav` per range file; `audio.wav` for a single-source (S1) project."""
        return self.dir / (f"audio_r{rf.index}.wav" if self.ranged else "audio.wav")

    def stage_audio(self) -> None:
        recorder = DbStepRecorder(self.session, self.job_id, self.project.id, "audio", clock=time.monotonic)
        smap = SourceMap.from_meta(self.meta, self.dir)
        files = smap.files
        total = len(files)
        is_ranged = self.ranged
        for i, rf in enumerate(files, start=1):
            wav_path = self.wav(rf)
            was_cached = wav_path.exists()
            if is_ranged:
                handle = recorder.begin(
                    "audio.extract",
                    f"Mengekstrak audio rentang {i} dari {total}",
                    part=i,
                    total_parts=total,
                )
            else:
                handle = recorder.begin("audio.extract", "Mengekstrak audio")
            self.deps.extract_audio(smap.path(rf), wav_path)
            handle.end("cached" if was_cached else "done")

        silence_handle = recorder.begin("audio.silence", "Mendeteksi jeda hening")
        if read_json(self.dir / "silences.json") is not None:
            silence_handle.end("cached")
            return
        if not is_ranged:  # S1 layout, values unchanged
            atomic_write_json(self.dir / "silences.json", self.deps.detect_silences(self.dir / "audio.wav"))
            silence_handle.end("done")
            return
        silences: list[tuple[float, float]] = []
        for rf in files:
            silences.extend((smap.to_original(rf, a), smap.to_original(rf, b))
                            for a, b in self.deps.detect_silences(self.wav(rf)))
        atomic_write_json(self.dir / "silences.json", sorted(silences))
        silence_handle.end("done")

    def _transcribe_youtube_subs(
        self, corrections: list[tuple[str, str]], recorder: StepRecorder = NULL_STEPS
    ) -> Transcript:
        cached = read_json(self.tdir / "transcript.json")
        if cached is not None:
            t = Transcript.model_validate(cached)
            recorder.begin("transcribe.subs", "Mengunduh subtitel YouTube").end("cached")
            return t
        handle = recorder.begin("transcribe.subs", "Mengunduh subtitel YouTube")
        lang = self.project.source_language or self.project.target_language
        kind: Literal["manual", "auto"] = "manual" if self.project.transcript_source == "youtube_manual" else "auto"
        vid = self.meta.video_id or self.project.video_id
        if not vid:
            raise AppError("INVALID_STATE", "Video ID YouTube tidak ditemukan.")
        sub_path = self.deps.download_subs(vid, lang, kind, self.dir / "subs", self.settings)
        raw = read_json(sub_path)
        if not isinstance(raw, dict):
            raise AppError("INVALID_STATE", f"File subtitle {sub_path.name} tidak valid atau tidak ditemukan.")
        words = apply_corrections(parse_json3(raw), corrections)
        files = (
            SourceMap.from_meta(self.meta, self.dir).files
            if self.ranged
            else [RangeFile(0, 0.0, round(max(self.meta.duration, words[-1].end if words else 0.0), 3), "source.mp4")]
        )
        parts = clip_words_to_ranges(words, files)
        duration = self.meta.duration or (words[-1].end if words else 0.0)
        t = merge_range_transcripts(parts, SUBTITLE_PAUSE_SPLIT_SEC, lang, duration)
        atomic_write_json(self.tdir / "transcript.json", t.model_dump())
        queue.set_progress(self.session, self.job_id, "transcribe", 1.0)
        handle.end("done")
        return t

    def _call_transcribe(self, wav: Path, duration: float, tdir: Path, model: str,
                         corrections: list[tuple[str, str]], on_progress: Callable[[float], None],
                         language: str | None) -> Transcript:
        extra = _accepted_kwargs(
            self.deps.transcribe,
            language=language,
            target_language=self.project.target_language,
            title=self.project.title or self.meta.title,
        )
        return self.deps.transcribe(wav, duration, tdir, model, corrections, on_progress=on_progress, **extra)

    def stage_transcribe(self) -> None:
        self.tdir.mkdir(parents=True, exist_ok=True)
        recorder = DbStepRecorder(self.session, self.job_id, self.project.id, "transcribe", clock=time.monotonic)
        corrections = load_corrections(Path(self.settings.data_dir) / "corrections.json")
        if self.project.transcript_source in ("youtube_manual", "youtube_auto"):
            self._transcript = self._transcribe_youtube_subs(corrections, recorder)
            return
        model = self.project.whisper_model
        lang = self.project.source_language
        files = SourceMap.from_meta(self.meta, self.dir).files if self.ranged else []
        total_audio_sec = (
            sum(max(0.0, rf.end - rf.start) for rf in files)
            if self.ranged
            else float(self.meta.duration or 0.0)
        )
        cached_raw = read_json(self.tdir / "transcript.json")
        if cached_raw:
            self._transcript = Transcript.model_validate(cached_raw)
            recorder.begin("transcribe.whisper", _transcribe_label(total_audio_sec, total_audio_sec)).end("cached")
            queue.set_progress(self.session, self.job_id, "transcribe", 1.0)
            lang = self._transcript.language
        else:
            load_handle: StepHandle | None = recorder.begin("transcribe.load", "Memuat model Whisper")
            whisper_handle: StepHandle | None = None

            def report_progress(overall: float) -> None:
                nonlocal load_handle, whisper_handle
                queue.set_progress(self.session, self.job_id, "transcribe", overall)
                clamped = min(1.0, max(0.0, float(overall)))
                label = _transcribe_label(clamped * total_audio_sec, total_audio_sec)
                if whisper_handle is None:
                    if load_handle is not None:
                        load_handle.end("done")
                        load_handle = None
                    whisper_handle = recorder.begin("transcribe.whisper", label)
                else:
                    whisper_handle.update(label=label, progress=clamped)

            if not self.ranged:
                self._transcript = self._call_transcribe(
                    self.dir / "audio.wav", self.meta.duration, self.tdir, model, corrections,
                    report_progress, lang)
                lang = self._transcript.language
            else:
                total = total_audio_sec
                done = 0.0
                parts: list[tuple[RangeFile, list[Word]]] = []
                for rf in files:
                    length = round(rf.end - rf.start, 3)
                    out_dir = self.tdir / f"r{rf.index}"
                    out_dir.mkdir(parents=True, exist_ok=True)

                    def progress(p: float, base: float = done, length: float = length) -> None:
                        overall = round((base + p * length) / total, 4) if total > 0 else 0.0
                        report_progress(overall)

                    part = self._call_transcribe(self.wav(rf), length, out_dir, model, corrections, progress, lang)
                    if lang is None and part.language and _detection_locked(out_dir, model):
                        lang = part.language
                    parts.append((rf, part.words))
                    done += length
                self._transcript = merge_range_transcripts(
                    parts, PAUSE_SPLIT_SEC, lang or self.project.target_language or "id", self.meta.duration)
                lang = self._transcript.language
                atomic_write_json(self.tdir / "transcript.json", self._transcript.model_dump())

            if load_handle is not None:
                load_handle.end("done")
            if whisper_handle is not None:
                whisper_handle.end("done")
        if self.project.source_language is None and lang:
            self.save_project(source_language=lang)
        meta = self.meta.model_copy(update={"source_language": lang or self.project.source_language})
        atomic_write_json(self.dir / "meta.json", meta.model_dump())
        self._meta = meta

    @property
    def needs_translation(self) -> bool:
        return (safe_normalize_language(self.transcript.language) or "") != (
            safe_normalize_language(self.project.target_language) or ""
        )

    def stage_translate(self) -> None:
        if self.project.moment_source not in ("ollama", "api") or not self.needs_translation:
            return
        recorder = DbStepRecorder(self.session, self.job_id, self.project.id, "translate", clock=time.monotonic)
        source = self.transcript.language
        target = self.project.target_language
        tr = load_translation(self.tdir, target, source)
        missing = missing_sentences(self.transcript, tr)
        if not missing:
            recorder.begin("translate.batch", "Kelompok 1 dari 1", part=1, total_parts=1).end("cached")
            queue.set_progress(self.session, self.job_id, "translate", 1.0)
            return
        used_llm: LLMClient | None = None
        batch_handle: StepHandle | None = None
        try:
            if self.deps.translate is default_translate:
                used_llm = _build_task_llm(
                    "translate",
                    self.project.moment_source,
                    self.settings,
                    engine=self.engine,
                    should_abort=self._should_abort,
                )
                extra = _accepted_kwargs(translate_sentences, steps=recorder)
                translated, failed = translate_sentences(
                    missing,
                    source,
                    target,
                    used_llm,
                    self.tdir / "checkpoints",
                    on_progress=lambda p: queue.set_progress(self.session, self.job_id, "translate", p),
                    **extra,
                )
            else:
                extra = _accepted_kwargs(self.deps.translate, steps=recorder)
                if not extra:
                    def on_batch(batch_idx: int, total_batches: int) -> None:
                        nonlocal batch_handle
                        if batch_handle is not None:
                            batch_handle.end("done")
                        batch_handle = recorder.begin(
                            "translate.batch",
                            f"Kelompok {batch_idx} dari {total_batches}",
                            part=batch_idx,
                            total_parts=total_batches,
                        )

                    extra = _accepted_kwargs(self.deps.translate, on_batch=on_batch)
                translated, failed = self.deps.translate(
                    missing,
                    source,
                    target,
                    self.tdir / "checkpoints",
                    self.settings,
                    lambda p: queue.set_progress(self.session, self.job_id, "translate", p),
                    **extra,
                )
                if batch_handle is not None:
                    if failed:
                        batch_handle.end("failed", error=f"{len(failed)} kalimat gagal diterjemahkan")
                    else:
                        batch_handle.end("done")
                    batch_handle = None
        except LLMUnavailable as e:
            raise AppError(
                "OLLAMA_UNAVAILABLE",
                f"Ollama tidak tersedia ({e}); gunakan moment_source claude_manual atau nyalakan Ollama.",
                retryable=True,
            ) from e
        merge_lines(tr, translated, valid={s.i for s in self.transcript.sentences})
        if used_llm is not None and translated:
            tr.model = _effective_model(used_llm)
        save_translation(self.tdir, tr)
        queue.set_progress(self.session, self.job_id, "translate", 1.0)
        if failed:
            log.warning("%d kalimat gagal diterjemahkan untuk project %s; teks asli dipertahankan.",
                        len(failed), self.project.id)

    def stage_signals(self) -> None:
        recorder = DbStepRecorder(self.session, self.job_id, self.project.id, "signals", clock=time.monotonic)
        smap = SourceMap.from_meta(self.meta, self.dir)
        sig_path = self.dir / "signals.json"
        if read_json(sig_path) is not None:
            sigs = load_signals(sig_path)
            recorder.begin("signals.cached", "Sinyal dari cache").end("cached")
        else:
            extra = _accepted_kwargs(self.deps.signals, steps=recorder)
            sigs = self.deps.signals(self.project, self.meta, smap, self.settings, **extra)
            save_signals(sig_path, sigs)
        avail = {
            "heatmap": bool(self.meta.heatmap),
            "live_chat": bool(sigs.chat or (self.dir / "live_chat.json").exists()),
            "audio_peak": bool(sigs.audio),
        }
        self.save_project(signals_available=avail)

    def stage_moments(self) -> None:
        p = self.project
        profile = profile_for(p.content_type)
        sigs = load_signals(self.dir / "signals.json")
        smap = SourceMap.from_meta(self.meta, self.dir, self.transcript)
        min_sec = p.min_clip_sec or profile.min_sec
        max_sec = p.max_clip_sec or profile.max_sec
        ck = self.tdir / "checkpoints"
        t = (
            translated_view(self.transcript, load_translation(self.tdir, p.target_language, self.transcript.language))
            if self.needs_translation
            else self.transcript
        )
        progress_cb = self._progress_reporter("moments", throttle_sec=0.0, min_delta=0.0)
        recorder = DbStepRecorder(self.session, self.job_id, p.id, "moments")
        report = AnalysisReport()
        if self.deps.analyze is default_analyze:
            moments_llm = _build_task_llm(
                "moments", p.moment_source, self.settings, engine=self.engine, should_abort=self._should_abort
            )
            materials_llm = (
                _build_task_llm(
                    "materials", p.moment_source, self.settings, engine=self.engine, should_abort=self._should_abort
                )
                if p.moment_source == "api"
                else moments_llm
            )
            options = AnalyzeOptions(
                signals=sigs,
                content_type=p.content_type,
                focus_prompt=p.focus_prompt,
                source_map=smap,
                translated=self.needs_translation,
                materials_llm=materials_llm,
                on_progress=progress_cb,
                report=report,
                steps=recorder,
            )
            extra = {"report": report}
            picks = analyze(t, self.meta, moments_llm, p.max_clips, min_sec, max_sec, ck, options=options)
        else:
            extra = _accepted_kwargs(
                self.deps.analyze,
                signals=sigs,
                content_type=p.content_type,
                focus_prompt=p.focus_prompt,
                source_map=smap,
                translated=self.needs_translation,
                on_progress=progress_cb,
                report=report,
                steps=recorder,
            )
            picks = self.deps.analyze(t, self.meta, p.max_clips, min_sec, max_sec, ck, self.settings, **extra)
        save_picks(self.dir / "picks.json", picks)
        self.save_project(ai_report=report.to_dict() if "report" in extra else None)

    def stage_prepare(self) -> None:
        recorder = DbStepRecorder(self.session, self.job_id, self.project.id, "prepare", clock=time.monotonic)
        picks = load_picks(self.dir / "picks.json")
        if self.deps.prepare is default_prepare:
            default_prepare(self.engine, self.project.id, picks, settings=self.settings, steps=recorder)
        else:
            extra = _accepted_kwargs(self.deps.prepare, steps=recorder)
            self.deps.prepare(self.engine, self.project.id, picks, **extra)

    def run(self) -> Outcome:
        done = self.project.last_completed_stage
        start = STAGES.index(done) + 1 if done else 0
        for i in range(start, len(STAGES)):
            self.check_cancel(force=True)
            stage = STAGES[i]
            queue.start_stage(self.session, self.job_id, stage)
            queue.set_progress(self.session, self.job_id, stage, 0.0)
            fresh = self.session.get(Project, self.project.id, populate_existing=True)
            if fresh is not None:
                self.project = fresh
            if stage == "moments" and self.project.moment_source not in ("ollama", "api"):
                if self.project.moment_source != "claude_manual":
                    raise AppError("VALIDATION", f"Sumber momen '{self.project.moment_source}' tidak dikenal.")
                self.save_project(status="awaiting_moments")  # picks arrive via import (Task 7)
                queue.finish_job(self.session, self.job_id)
                return "paused"
            stage_started = queue.now()
            succeeded = False
            try:
                getattr(self, f"stage_{stage}")()
                succeeded = True
            finally:
                elapsed = max(0.0, (queue.now() - stage_started).total_seconds())
                if succeeded:
                    timings = _accumulate_stage_timing(self.project, stage, elapsed)
                    self.save_project(last_completed_stage=stage, stage_timings=timings)
                    queue.set_progress(self.session, self.job_id, stage, 1.0)
                    queue.set_progress_detail(self.session, self.job_id, None)
                else:
                    self.session.rollback()
                    proj = self.session.get(Project, self.project.id, populate_existing=True)
                    if proj is not None:
                        self.project = proj
                        proj.stage_timings = _accumulate_stage_timing(proj, stage, elapsed)
                        proj.updated_at = utcnow()
                        self.session.add(proj)
                        self.session.commit()
            if i < len(STAGES) - 1:
                from app.services import settings_store

                if queue.has_queued_render(
                    self.session, allow_render=not settings_store.is_render_paused(self.session)
                ):
                    return "yield"
        self.save_project(status="ready")
        queue.finish_job(self.session, self.job_id)
        return "done"


def _drop_if_deleted(session: Session, settings: Settings, project_id: str) -> bool:
    """The project was deleted while this job ran (P-21): remove the folder a stage may have recreated, stop."""
    if session.get(Project, project_id, populate_existing=True) is not None:
        return False
    import shutil

    shutil.rmtree(Path(settings.data_dir) / "projects" / project_id, ignore_errors=True)
    return True


def run_process_job(engine: Engine, job_id: str, deps: ProcessDeps) -> Outcome:
    """Run the remaining stages of a claimed process job.

    "done": the job's status is final (succeeded, failed, or queued again for a retry after an error);
    "paused": waiting for Claude-manual moments (job succeeded, project awaiting_moments);
    "yield": a render is queued; the job is left `running` for the worker loop to requeue.
    """
    with Session(engine, expire_on_commit=False) as session:
        job = session.get(Job, job_id)
        if job is None or job.project_id is None:
            raise AppError("NOT_FOUND", f"Job {job_id} tidak ditemukan", status=404)
        project_id = job.project_id
        try:
            project = session.get(Project, project_id)
            if project is None:
                raise AppError("NOT_FOUND", f"Project {project_id} tidak ditemukan", status=404)
            run = _Run(session, engine, job_id, project, deps)
            run.save_project(status="processing")
            return run.run()
        except JobCancelled:
            log.info("process job %s cancelled", job_id)
            session.rollback()
            if _drop_if_deleted(session, deps.settings, project_id):
                return "done"
            queue.mark_cancelled(session, job_id)
            project = session.get(Project, project_id, populate_existing=True)
            if project is not None:
                project.status = "cancelled"
                project.updated_at = utcnow()
                session.add(project)
                session.commit()
            return "done"
        except Exception as e:
            log.exception("process job %s failed", job_id)
            session.rollback()
            if _drop_if_deleted(session, deps.settings, project_id):
                return "done"
            queue.fail_job(session, job_id, to_app_error(e))
            project = session.get(Project, project_id, populate_existing=True)
            if project is not None and session.get(Job, job_id, populate_existing=True).status == "failed":
                project.status = "failed"
                project.updated_at = utcnow()
                session.add(project)
                session.commit()
            return "done"
