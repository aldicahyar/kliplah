"""The `prepare` stage: chosen moments (picks) -> v2 Clip rows, thumbnails and the 480p preview proxy.

Edge snapping, reframing and subtitle grouping are lifted from the M1 CLI (`finish_clips`).
`pieces` are on the source timeline; `layout_segments` and `subtitles` on the clip's output timeline.
"""
import inspect
import logging
import shutil
import subprocess
import uuid
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path

from sqlalchemy import Engine
from sqlmodel import Session, col, select

from app.core.config import Settings, get_settings
from app.core.errors import AppError
from app.core.fs import project_dir, read_json
from app.core.models import ReframeSegment, Sentence, Transcript, VideoMeta
from app.core.steps import NULL_STEPS, StepRecorder
from app.db.engine import begin_immediate
from app.db.tables import Clip, Job, Project, utcnow
from app.domain.layouts import FACECAM_LAYOUTS, split_segments_at_pieces
from app.domain.profiles import profile_for
from app.domain.ranges import RangeFile, SourceMap
from app.domain.style import effective_style
from app.domain.timeline import Piece
from app.domain.translation import Translation, load_translation, merge_lines, missing_sentences, save_translation
from app.pipeline.facecam import detect_facecam_box
from app.pipeline.layout_proposals import propose_layout_segments
from app.pipeline.reframe import reframe_clip
from app.pipeline.signals import load_signals
from app.pipeline.snap import neighbor_bounds, snap_edges
from app.pipeline.subtitle_lines import clip_subtitle_lines, resolve_subtitle_source
from app.pipeline.subtitles import EPS
from app.pipeline.translate import translate_sentences
from app.providers.llm import LLMClient, LLMUnavailable
from app.services.clip_versions import promote_survivors
from app.services.translation import needs_translation
from app.worker import queue
from app.worker.process import Pick, _build_task_llm, _effective_model, default_translate, transcript_dir

log = logging.getLogger(__name__)

SNAP_SLACK = 3.0  # edge refinement may stretch a clip slightly past max_sec (same as M1)
THUMB_WIDTH = 360
PROXY_HEIGHT = 480



def keep_face_group(content_type: str) -> bool:
    """V2 P-16: frame everyone in the shot instead of cropping to the speaker, except for podcasts,
    where the speaker crop is the point (two hosts side by side, one talking)."""
    return content_type != "podcast"

def make_thumbnail(src: Path, t: float, out: Path) -> None:
    """One JPEG frame at `t` seconds, 360 px wide."""
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_name(out.stem + ".partial.jpg")
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", f"{t:.3f}", "-i", str(src), "-frames:v", "1",
                    "-vf", f"scale={THUMB_WIDTH}:-2", "-q:v", "3", str(tmp)], check=True)
    tmp.replace(out)


def make_proxy(src: Path, out: Path) -> None:
    """480p H.264/AAC preview with faststart. Skipped when `out` already exists (checkpoint)."""
    if out.exists():
        return
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_name(out.stem + ".partial.mp4")
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(src), "-vf", f"scale=-2:{PROXY_HEIGHT}",
                    "-c:v", "libx264", "-preset", "veryfast", "-crf", "28", "-pix_fmt", "yuv420p",
                    "-c:a", "aac", "-b:a", "96k", "-movflags", "+faststart", str(tmp)], check=True)
    tmp.replace(out)


@dataclass
class PrepareDeps:
    """Media functions used by the stage; every one can be replaced in tests."""
    settings: Settings = field(default_factory=get_settings)
    reframe: Callable[[Path, float, float], tuple[list[ReframeSegment], str]] | None = None
    thumbnail: Callable[[Path, float, Path], None] | None = None
    proxy: Callable[[Path, Path], None] | None = None
    translate: Callable[
        [list[Sentence], str, str, Path, Settings, Callable[[float], None] | None],
        tuple[dict[int, str], list[int]],
    ] | None = None
    facecam_detect: Callable[[Path, float, float], dict | None] | None = None


def _load(d: Path, tdir: Path) -> tuple[VideoMeta, Transcript, list[tuple[float, float]]]:
    meta = read_json(d / "meta.json")
    transcript = read_json(tdir / "transcript.json")
    silences = read_json(d / "silences.json")
    if meta is None or transcript is None or silences is None:
        raise AppError("INVALID_STATE", "Data video, transkrip, atau jeda tidak ditemukan; proses ulang project ini.")
    return VideoMeta.model_validate(meta), Transcript.model_validate(transcript), [tuple(s) for s in silences]


def _overlapping_sentence_indices(sentences: list[Sentence], spans: list[tuple[float, float]]) -> set[int]:
    """Return indices of sentences overlapping any snapped clip span `[s, e]`."""
    return {
        sent.i
        for sent in sentences
        if any(sent.end > s + EPS and sent.start < e - EPS for s, e in spans)
    }


def _call_translate(
    translate_fn: Callable[..., tuple[dict[int, str], list[int]]],
    sentences: list[Sentence],
    source: str,
    target: str,
    checkpoint_dir: Path,
    settings: Settings,
) -> tuple[dict[int, str], list[int]]:
    """Invoke `translate_fn`, supplying `None` for `on_progress` only when the 6th arg is required."""
    params = inspect.signature(translate_fn).parameters
    positional = [
        p for p in params.values()
        if p.kind in (inspect.Parameter.POSITIONAL_ONLY, inspect.Parameter.POSITIONAL_OR_KEYWORD)
    ]
    if len(positional) >= 6 and positional[5].default is inspect.Parameter.empty:
        return translate_fn(sentences, source, target, checkpoint_dir, settings, None)
    return translate_fn(sentences, source, target, checkpoint_dir, settings)


def _ensure_clip_translations(
    t: Transcript,
    tdir: Path,
    project_id: str,
    target_language: str,
    spans: list[tuple[float, float]],
    deps: PrepareDeps,
    *,
    moment_source: str = "ollama",
    engine: Engine | None = None,
) -> Translation | None:
    """Translate missing sentences overlapping `spans` and persist them; fall back gracefully on failure."""
    if not needs_translation(t.language, target_language):
        return None
    tr = load_translation(tdir, target_language, t.language)
    needed = _overlapping_sentence_indices(t.sentences, spans)
    missing = missing_sentences(t, tr, indices=needed)
    if not missing:
        return tr
    used_llm: LLMClient | None = None
    try:
        if deps.translate is None:
            used_llm = _build_task_llm("translate", moment_source, deps.settings, engine=engine)
            translated, failed = translate_sentences(missing, t.language, target_language, used_llm, tdir / "checkpoints")
        else:
            translated, failed = _call_translate(
                deps.translate, missing, t.language, target_language, tdir / "checkpoints", deps.settings
            )
    except LLMUnavailable as e:
        log.warning(
            "Ollama tidak tersedia saat menerjemahkan subtitle klip untuk project %s (%s); teks asli dipakai.",
            project_id,
            e,
        )
        return tr
    changed = merge_lines(tr, translated, valid={s.i for s in missing})
    if used_llm is not None and translated:
        tr.model = _effective_model(used_llm)
    if changed > 0 or (used_llm is not None and translated):
        save_translation(tdir, tr)
    if failed:
        log.warning(
            "%d kalimat gagal diterjemahkan untuk project %s; teks asli dipertahankan.",
            len(failed),
            project_id,
        )
    return tr


def build_clips_from_picks(
    engine: Engine,
    project_id: str,
    picks: list[Pick],
    deps: PrepareDeps,
    steps: StepRecorder = NULL_STEPS,
) -> list[str]:
    """Replace the project's `proposed` and `ready` clips with clips built from `picks`; returns the new clip ids.

    Clips the user already acted on (approved, rendering, rendered, render_failed, rejected) are kept as they are.
    New clips are ranked 1..N by score among themselves.
    """
    with Session(engine) as session:
        project = session.get(Project, project_id)
        if project is None:
            raise AppError("NOT_FOUND", f"Project {project_id} tidak ditemukan", status=404)
        tdir = transcript_dir(deps.settings, project)
        target_language = project.target_language
        project_source = project.transcript_source
        moment_source = project.moment_source
        content_type = project.content_type
        frame_mode = getattr(project, "frame_mode", "auto") or "auto"
        clip_aspect = project.clip_aspect
        project_style = dict(project.style or {})
        facecam_box = dict(project.facecam_box) if isinstance(project.facecam_box, dict) else project.facecam_box
        profile = profile_for(content_type)
        max_sec = project.max_clip_sec or profile.max_sec
        words_per_line = effective_style(project_style, {})["subtitle"]["words_per_line"]
        needs_facecam = facecam_box is None and any(
            layout in FACECAM_LAYOUTS for layout in profile.default_layouts
        )

    d = project_dir(deps.settings, project_id)
    meta, t, silences = _load(d, tdir)
    signals = load_signals(d / "signals.json")
    smap = SourceMap.from_meta(meta, d, t)
    sub_source = resolve_subtitle_source(project_source, meta.transcript_source)

    if needs_facecam and smap.files:
        rf0 = smap.files[0]
        src0 = smap.path(rf0)
        local_end = smap.to_local(rf0, rf0.end)
        try:
            if deps.facecam_detect is None:
                detected_box = detect_facecam_box(
                    src0,
                    0.0,
                    local_end,
                    models_dir=Path(deps.settings.data_dir) / "models",
                )
            else:
                detected_box = deps.facecam_detect(src0, 0.0, local_end)
        except Exception as e:
            log.warning("Deteksi kotak facecam gagal untuk project %s: %s", project_id, e)
            detected_box = None
        if detected_box is not None:
            with Session(engine) as session:
                project = session.get(Project, project_id)
                if project is not None and project.facecam_box is None:
                    project.facecam_box = dict(detected_box)
                    project.updated_at = utcnow()
                    session.add(project)
                    session.commit()
                if project is not None and project.facecam_box is not None:
                    facecam_box = dict(project.facecam_box)
                elif facecam_box is None:
                    facecam_box = dict(detected_box)

    by_time = sorted(picks, key=lambda p: p[0].start)
    spans = [(c.start, c.end) for c, _ in by_time]
    prepared: list[tuple[Pick, RangeFile, float, float]] = []
    for i, (cand, mats) in enumerate(by_time):
        rf = smap.locate_span(cand.start, cand.end)
        if rf is None:
            log.warning("Kandidat %.3f-%.3f melewati batas rentang; dilewati.", cand.start, cand.end)
            continue
        lower, upper = neighbor_bounds(spans, i, max(meta.duration, rf.end))
        lower, upper = max(lower, rf.start), min(upper, rf.end)
        s, e = snap_edges(cand.start, cand.end, t.words, t.sentences, silences, lower=lower, upper=upper,
                          max_len=max_sec + SNAP_SLACK)
        prepared.append(((cand, mats), rf, s, e))

    tr = _ensure_clip_translations(
        t, tdir, project_id, target_language, [(s, e) for _, _, s, e in prepared], deps,
        moment_source=moment_source, engine=engine,
    )

    clips: list[Clip] = []
    created_clip_dirs: list[Path] = []
    thumb_fn = make_thumbnail if deps.thumbnail is None else deps.thumbnail
    total_clips = len(prepared)
    try:
        for idx, ((cand, mats), rf, s, e) in enumerate(prepared, start=1):
            h = steps.begin(
                "prepare.clip",
                f"Klip {idx} dari {total_clips}",
                part=idx,
                total_parts=total_clips,
            )
            h.activity("reframe")
            src = smap.path(rf)
            ls = max(0.0, smap.to_local(rf, s))
            le = max(ls, smap.to_local(rf, e))
            if deps.reframe is not None:
                segs, _ = deps.reframe(src, ls, le)
            elif frame_mode == "full" or (profile.key == "stream" and bool(facecam_box)):
                segs = []
            else:
                keep_group = False if frame_mode == "face" else keep_face_group(profile.key)
                segs, _ = reframe_clip(src, ls, le, models_dir=Path(deps.settings.data_dir) / "models",
                                       keep_group=keep_group)

            h.activity("layout")
            cid = uuid.uuid4().hex
            piece = Piece(project_id=project_id, start=s, end=e)
            proposed_layouts = propose_layout_segments(
                content_type=content_type,
                style=project_style,
                facecam_box=facecam_box,
                reframe=segs,
                signals=signals,
                clip_start=piece.start,
                clip_end=piece.end,
                frame_mode=frame_mode,
            )
            hook_options = mats.hook_options or ([mats.hook] if mats.hook else [])
            hook_text = hook_options[0] if hook_options else mats.hook
            clips.append(Clip(
                id=cid, project_id=project_id, kind="single", aspect=clip_aspect,
                origin="fallback" if cand.no_ai else "ai",
                rank=0, score=cand.score, llm_score=cand.llm_score, heatmap_bonus=cand.heatmap_bonus,
                signal_bonus=cand.signal_bonus,
                category=cand.category or "", reason=cand.reason, pieces=[piece.model_dump()],
                layout_segments=split_segments_at_pieces(proposed_layouts, [piece]),
                hook_text=hook_text, hook_options=hook_options,
                subtitles=clip_subtitle_lines(t, tr, s, e, max_words=words_per_line, source=sub_source),
                captions={"tiktok": mats.tiktok.model_dump(), "reels": mats.reels.model_dump(),
                          "shorts": mats.shorts.model_dump()},
                generated_by_model=cand.generated_by_model,
                source_label_on=True, source_credit_on=True,
                status="proposed"))

            h.activity("thumbnail")
            local_t = max(0.0, smap.to_local(rf, s + min(1.0, (e - s) / 2)))
            clip_dir = d / "clips" / cid
            created_clip_dirs.append(clip_dir)
            thumb_fn(src, local_t, clip_dir / "thumb.jpg")
            h.end("done")

        clips.sort(key=lambda c: c.score, reverse=True)
        for rank, c in enumerate(clips, 1):
            c.rank = rank
        clip_ids = [c.id for c in clips]

        deletable_ids: list[str] = []
        with Session(engine) as session:
            # A version duplicated between this read and the delete would point to a deleted primary.
            begin_immediate(session)
            stale = session.exec(
                select(Clip).where(
                    Clip.project_id == project_id,
                    col(Clip.status).in_(("proposed", "ready")),
                )
            ).all()
            candidate_ids = [c.id for c in stale]
            if candidate_ids:
                clip_jobs = session.exec(
                    select(Job).where(col(Job.clip_id).in_(candidate_ids))
                ).all()
                busy_clip_ids = {
                    j.clip_id
                    for j in clip_jobs
                    if j.clip_id is not None and j.status in queue.ACTIVE_STATUSES
                }
                deletable = [c for c in stale if c.id not in busy_clip_ids]
                deletable_id_set = {c.id for c in deletable}
                deletable_ids = [c.id for c in deletable]
                if deletable_id_set:
                    promote_survivors(session, deletable_id_set)
                    for job in clip_jobs:
                        if job.clip_id in deletable_id_set:
                            job.clip_id = None
                            session.add(job)
                    session.flush()
                    for c in deletable:
                        session.delete(c)
            session.add_all(clips)
            session.commit()
    except BaseException:
        for cdir in created_clip_dirs:
            shutil.rmtree(cdir, ignore_errors=True)
        raise

    for cid in deletable_ids:
        shutil.rmtree(d / "clips" / cid, ignore_errors=True)
    return clip_ids


def prepare_project_clips(
    engine: Engine,
    project_id: str,
    picks: list[Pick],
    settings: Settings | None = None,
    steps: StepRecorder = NULL_STEPS,
) -> None:
    """Default `ProcessDeps.prepare`: build the clips, then the 480p preview proxy."""
    deps = PrepareDeps(settings=settings or get_settings())
    build_clips_from_picks(engine, project_id, picks, deps, steps=steps)
    d = project_dir(deps.settings, project_id)
    meta_raw = read_json(d / "meta.json")
    proxy_fn = make_proxy if deps.proxy is None else deps.proxy
    if meta_raw and meta_raw.get("ranges"):
        smap = SourceMap.from_meta(VideoMeta.model_validate(meta_raw), d)
        total = len(smap.files)
        for idx, rf in enumerate(smap.files, 1):
            out_path = d / f"proxy_r{rf.index}.mp4"
            was_cached = out_path.exists()
            h = steps.begin(
                "prepare.proxy",
                f"Membuat pratinjau rentang {idx} dari {total}",
                part=idx,
                total_parts=total,
            )
            try:
                proxy_fn(smap.path(rf), out_path)
            except Exception as exc:
                h.end("failed", error=str(exc))
                raise
            h.end("cached" if was_cached else "done")
    else:
        out_path = d / "proxy.mp4"
        was_cached = out_path.exists()
        h = steps.begin("prepare.proxy", "Membuat pratinjau")
        try:
            proxy_fn(d / "source.mp4", out_path)
        except Exception as exc:
            h.end("failed", error=str(exc))
            raise
        h.end("cached" if was_cached else "done")
