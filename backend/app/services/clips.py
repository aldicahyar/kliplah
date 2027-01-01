"""Clip service: list/get, PATCH of the clip document, status actions (approve/reject/restore/bulk), manual clips.

`pieces` are on the source timeline; `subtitles`, `overlays` and `layout_segments` on the clip's output timeline.
A change of pieces moves the output-timeline items with `remap_output_items` (spec 10.5) and fills the newly
covered output ranges with subtitle lines grouped from the transcript.
"""
import copy
from collections.abc import Callable
from typing import Any, NamedTuple

from pydantic import BaseModel
from sqlalchemy import Engine, update
from sqlmodel import Session, select

from app.core.config import Settings, get_settings
from app.core.errors import AppError
from app.core.fs import project_dir, read_json
from app.core.models import PlatformCaption, Transcript, VideoMeta
from app.db.engine import begin_immediate, session_scope
from app.db.tables import Clip, Job, Project, utcnow
from app.domain.bumper import normalize_bumpers, read_bumpers
from app.domain.canvas import canvas_for
from app.domain.caption_language import text_language
from app.domain.clip_audio import next_clip_audio, normalize_audio
from app.domain.clip_doc import (
    MAX_SHAPES,
    MAX_STICKERS,
    Overlay,
    SubtitleLineV2,
    remap_effects,
    validate_effects,
)
from app.domain.cover import CardCoverSpec, changes_cover_in_video, normalize_cover, video_label_text
from app.domain.layouts import (
    LayoutSegment,
    carry_transitions_by_time,
    check_layout_requirements,
    remap_transitions,
    split_segments_at_pieces,
    strip_segment_effects,
    validate_layout_params,
)
from app.domain.person_name import carry_names, clip_has_names
from app.domain.ranges import RangeFile, SourceMap
from app.domain.source_label import remap_label_window, source_info, without_source_label
from app.domain.sticker_keyframe_remap import adjust_after_remap, shift_keyframes
from app.domain.style import effective_style, style_diff, without_idle_panel_keys
from app.domain.subtitle_groups import keep_edited_flags, same_joined_lines
from app.domain.subtitle_words import sync_line_words
from app.domain.timeline import Piece, newly_covered_output_spans, output_duration, remap_output_items
from app.domain.translation import Translation, load_translation
from app.pipeline.subtitle_lines import clip_subtitle_lines, resolve_subtitle_source
from app.services._common import domain_errors, err, fetch, is_uploaded_image
from app.services.bumper_refs import NOT_FOR_COMPILATIONS, check_bumper_refs, check_card_pictures
from app.services.clip_delete import cancel_queued_renders
from app.services.clip_marks import check_line_marks, clip_languages, next_hook_marks
from app.services.clip_sound import check_audio_refs
from app.services.clip_versions import check_aspect_free, check_rejectable, groups_for, in_version_group, paginate_clip_rows
from app.services.styles import clip_base_style
from app.services.translation import needs_translation
from app.worker import queue
from app.worker.process import transcript_dir

PATCHABLE = ("pieces", "layout_segments", "style_override", "overlays", "subtitles", "hook_text", "captions", "effects",
             "audio", "aspect", "source_label_on", "source_credit_on", "cover", "bumpers", "hook_marks")
RERENDER_FIELDS = ("pieces", "layout_segments", "style_override", "overlays", "subtitles", "hook_text", "effects",
                   "audio", "aspect", "source_label_on", "bumpers", "hook_marks")
PLATFORMS = ("tiktok", "reels", "shorts")
CAPTION_FIELDS = ("title", "caption", "hashtags")
VALID_CLIP_STATUSES = ("proposed", "ready", "approved", "rejected", "rendering", "rendered", "render_failed")
VALID_CLIP_SORTS = ("score_desc", "created_desc", "rank_asc")
READYABLE = ("proposed", "ready")
APPROVABLE = ("proposed", "rendered", "render_failed", "approved")
RENDERABLE = ("ready", "approved", "rendered", "render_failed")
_EPS = 0.0005


def normalize_platform_uploads(raw: dict | None) -> dict[str, dict[str, str | bool | None]]:
    """Return a complete per-platform upload status dict for tiktok, reels, and shorts."""
    data = raw or {}
    out: dict[str, dict[str, str | bool | None]] = {}
    for p in PLATFORMS:
        entry = data.get(p) if isinstance(data.get(p), dict) else {}
        out[p] = {
            "uploaded": bool(entry.get("uploaded", False)),
            "uploaded_at": entry.get("uploaded_at"),
        }
    return out


# ---------- reads ----------

def list_clips(engine: Engine, project_id: str, include_rejected: bool = False) -> list[Clip]:
    with session_scope(engine) as s:
        fetch(s, Project, project_id, "Project")
        q = select(Clip).where(Clip.project_id == project_id)
        if not include_rejected:
            q = q.where(Clip.status != "rejected")
        return list(s.exec(q.order_by(Clip.rank, Clip.created_at)).all())


def get_clip(engine: Engine, clip_id: str) -> Clip:
    with session_scope(engine) as s:
        return fetch(s, Clip, clip_id, "Klip")


def _clip_duration_sec(clip: Clip) -> float:
    total = 0.0
    for p in clip.pieces or []:
        if isinstance(p, dict):
            total += max(0.0, float(p.get("end", 0.0)) - float(p.get("start", 0.0)))
    return round(max(0.0, total), 2)


def _matches_upload_filter(uploads: dict[str, dict[str, str | bool | None]],
                           platform: str | None, uploaded: bool | None) -> bool:
    if uploaded is None:
        return True
    if platform:
        return bool(uploads[platform]["uploaded"]) is uploaded
    if uploaded:
        return all(bool(uploads[p]["uploaded"]) for p in PLATFORMS)
    return any(not bool(uploads[p]["uploaded"]) for p in PLATFORMS)


def _job_summary(job: Job) -> dict[str, Any]:
    dumped_job = job.model_dump(mode="json")
    return {
        "id": job.id,
        "status": job.status,
        "progress": job.progress,
        "error_code": job.error_code,
        "error_message": job.error_message,
        "started_at": dumped_job["started_at"],
        "last_progress_at": dumped_job["last_progress_at"],
    }


def active_render_job_for(session: Session, clip_id: str) -> dict[str, Any] | None:
    job = session.exec(
        select(Job)
        .where(
            Job.clip_id == clip_id,
            Job.type == "render",
            Job.status.in_(queue.ACTIVE_STATUSES),
        )
        .order_by(Job.created_at.desc())
    ).first()
    return _job_summary(job) if job is not None else None


def list_clips_cross(
    engine: Engine,
    *,
    status: str | None = None,
    project_id: str | None = None,
    min_score: int | None = None,
    platform: str | None = None,
    uploaded: bool | None = None,
    sort: str = "score_desc",
    page: int = 1,
    page_size: int = 25,
    grouped: bool = False,
) -> dict[str, Any]:
    """List clips across projects with filtering, sorting, pagination, status counts, and metadata enrichment."""
    statuses: list[str] = []
    if status is not None and status.strip() != "":
        statuses = [part.strip() for part in status.split(",") if part.strip()]
        invalid = [part for part in statuses if part not in VALID_CLIP_STATUSES]
        if not statuses or invalid:
            raise err("VALIDATION", f"Status klip tidak valid: {', '.join(invalid) or status}.")
    elif status is not None and status != "":
        raise err("VALIDATION", "Parameter 'status' tidak boleh kosong.")

    if min_score is not None and not 0 <= min_score <= 100:
        raise err("VALIDATION", "Parameter 'min_score' harus antara 0 sampai 100.")
    norm_platform = platform.strip() if isinstance(platform, str) and platform.strip() else None
    if norm_platform is not None and norm_platform not in PLATFORMS:
        raise err("VALIDATION", f"Platform harus salah satu dari: {', '.join(PLATFORMS)}.")
    if sort not in VALID_CLIP_SORTS:
        raise err("VALIDATION", f"Urutan harus salah satu dari: {', '.join(VALID_CLIP_SORTS)}.")
    if page < 1:
        raise err("VALIDATION", "Parameter 'page' minimal 1.")
    if not 1 <= page_size <= 100:
        raise err("VALIDATION", "Parameter 'page_size' harus antara 1 sampai 100.")

    with session_scope(engine) as s:
        counts_q = select(Clip.status)
        if project_id:
            counts_q = counts_q.where(Clip.project_id == project_id)
        status_counts = {st: 0 for st in VALID_CLIP_STATUSES}
        for st in s.exec(counts_q).all():
            if st in status_counts:
                status_counts[st] += 1

        q = select(Clip)
        if statuses:
            q = q.where(Clip.status.in_(statuses))
        if project_id:
            q = q.where(Clip.project_id == project_id)
        if min_score is not None:
            q = q.where(Clip.score >= min_score)

        if sort == "score_desc":
            q = q.order_by(Clip.score.desc(), Clip.rank.asc(), Clip.created_at.desc())
        elif sort == "created_desc":
            q = q.order_by(Clip.created_at.desc(), Clip.rank.asc())
        else:
            q = q.order_by(Clip.rank.asc(), Clip.score.desc(), Clip.created_at.desc())

        all_clips = list(s.exec(q).all())

        filtered: list[tuple[Clip, dict[str, dict[str, str | bool | None]]]] = []
        for clip in all_clips:
            uploads = normalize_platform_uploads(clip.platform_uploads)
            if _matches_upload_filter(uploads, norm_platform, uploaded):
                filtered.append((clip, uploads))

        total = len(filtered)
        page_rows, total_pages = paginate_clip_rows(
            filtered, sort=sort, page=page, page_size=page_size, grouped=grouped,
        )
        page_groups = groups_for(s, [c for c, _ in page_rows])

        project_ids = {c.project_id for c, _ in page_rows if c.project_id}
        projects_by_id: dict[str, Project] = {}
        if project_ids:
            for proj in s.exec(select(Project).where(Project.id.in_(project_ids))).all():
                projects_by_id[proj.id] = proj

        clip_ids = [c.id for c, _ in page_rows]
        active_jobs_by_clip: dict[str, dict[str, Any]] = {}
        if clip_ids:
            active_jobs = s.exec(
                select(Job)
                .where(
                    Job.clip_id.in_(clip_ids),
                    Job.type == "render",
                    Job.status.in_(queue.ACTIVE_STATUSES),
                )
                .order_by(Job.created_at.desc())
            ).all()
            for job in active_jobs:
                if job.clip_id and job.clip_id not in active_jobs_by_clip:
                    active_jobs_by_clip[job.clip_id] = _job_summary(job)

        items: list[dict[str, Any]] = []
        for clip, uploads in page_rows:
            proj = projects_by_id.get(clip.project_id) if clip.project_id else None
            data = clip.model_dump(mode="json")
            data["duration_sec"] = _clip_duration_sec(clip)
            data["project_title"] = proj.title if proj else None
            data["project_content_type"] = proj.content_type if proj else None
            data["platform_uploads"] = uploads
            data["active_render_job"] = active_jobs_by_clip.get(clip.id)
            data["group"] = page_groups[clip.id]
            data["source"] = source_info(proj) if proj else None
            items.append(data)

        return {
            "items": items,
            "total": total,
            "total_pages": total_pages,
            "page": page,
            "page_size": page_size,
            "status_counts": status_counts,
        }


# ---------- transcript-based subtitles ----------


def _transcript_loader(
    session: Session, settings: Settings
) -> Callable[[str], tuple[Transcript, Translation | None, str] | None]:
    cache: dict[str, tuple[Transcript, Translation | None, str] | None] = {}

    def load(project_id: str) -> tuple[Transcript, Translation | None, str] | None:
        if project_id not in cache:
            project = session.get(Project, project_id)
            if project is None:
                cache[project_id] = None
            else:
                tdir = transcript_dir(settings, project)
                raw = read_json(tdir / "transcript.json")
                if raw is None:
                    cache[project_id] = None
                else:
                    t = Transcript.model_validate(raw)
                    tr = (
                        load_translation(tdir, project.target_language, t.language)
                        if needs_translation(t.language, project.target_language)
                        else None
                    )
                    cache[project_id] = (t, tr, resolve_subtitle_source(project.transcript_source))
        return cache[project_id]

    return load


def _piece_lines(
    t: Transcript,
    piece: Piece,
    offset: float,
    max_words: int,
    *,
    tr: Translation | None = None,
    source: str = "whisper",
) -> list[dict]:
    """Subtitle lines of one piece from the transcript, shifted to the piece's output offset."""
    lines = clip_subtitle_lines(t, tr, piece.start, piece.end, max_words=max_words, source=source)
    for line in lines:
        for item in (line, *line["words"]):
            item["start"] = round(item["start"] + offset, 3) + 0.0
            item["end"] = round(item["end"] + offset, 3) + 0.0
    return lines


def _overlaps(a: dict, b: dict) -> bool:
    return a["start"] < b["end"] - _EPS and a["end"] > b["start"] + _EPS


def _in_spans(line: dict, spans: list[tuple[float, float]]) -> bool:
    dur = line["end"] - line["start"]
    if dur <= _EPS:
        return False
    covered = sum(max(0.0, min(line["end"], se) - max(line["start"], ss)) for ss, se in spans)
    return covered >= 0.5 * dur - _EPS


def _fill_subtitles(
    existing: list[dict],
    pieces: list[Piece],
    load: Callable[[str], tuple[Transcript, Translation | None, str] | None],
    max_words: int,
    *,
    old_pieces: list[Piece] | None = None,
) -> list[dict]:
    """Add transcript lines that overlap no existing line; renumber ids 0..n-1 in time order."""
    out = list(existing)
    spans = newly_covered_output_spans(old_pieces, pieces) if old_pieces is not None else None
    if spans is not None and not spans:
        return _renumber(out)
    offset = 0.0
    for piece in pieces:
        loaded = load(piece.project_id)
        if loaded is not None:
            t, tr, source = loaded
            out += [
                line for line in _piece_lines(t, piece, offset, max_words, tr=tr, source=source)
                if not any(_overlaps(line, old) for old in existing)
                and (spans is None or _in_spans(line, spans))
            ]
        offset += piece.end - piece.start
    return _renumber(out)


def _renumber(lines: list[dict]) -> list[dict]:
    """Sort subtitle lines by time and number them 0..n-1."""
    lines.sort(key=lambda line: (line["start"], line["end"]))
    for i, line in enumerate(lines):
        line["id"] = i
    return lines


def _r(t: float) -> float:
    return round(t, 3) + 0.0


def _fit_items(items: list[dict], duration: float) -> list[dict]:
    """Round output-timeline items (and their words) to 0.001 s, clip them to [0, duration], drop empty ones."""
    out = []
    for item in copy.deepcopy(items):
        orig_start = float(item["start"])
        start, end = _r(max(orig_start, 0.0)), _r(min(item["end"], duration))
        if end - start <= _EPS:
            continue
        if orig_start < 0.0 and start - orig_start > _EPS:
            item = shift_keyframes(item, start - orig_start)
        item["start"], item["end"] = start, end
        if "words" in item:
            words = []
            for w in item["words"]:
                ws, we = _r(max(w["start"], 0.0)), _r(min(w["end"], duration))
                if we - ws > _EPS:
                    w["start"], w["end"] = ws, we
                    words.append(w)
            item["words"] = words
        out.append(item)
    return out


def _layout_for(segments: list[dict], pieces: list[Piece]) -> list[dict]:
    """Validate params, normalize and split segments at piece boundaries with default-filled params."""
    with domain_errors("layout_segments"):
        validated = [
            {**copy.deepcopy(seg), "params": validate_layout_params(seg["layout"], seg.get("params", {}))}
            for seg in segments
        ]
        split = split_segments_at_pieces(validated, pieces)
        return [{**seg, "params": validate_layout_params(seg["layout"], seg.get("params", {}))} for seg in split]


# ---------- PATCH ----------

def _validated_list(patch: dict, field: str, model: type[BaseModel]) -> list[dict]:
    value = patch[field]
    with domain_errors(field):
        if not isinstance(value, list):
            raise err("VALIDATION", f"Data '{field}' harus berupa daftar.")
        return [model.model_validate(item).model_dump() for item in value]


def _source_map(project: Project, settings: Settings) -> SourceMap | None:
    pdir = project_dir(settings, project.id)
    meta_raw = read_json(pdir / "meta.json")
    if meta_raw and meta_raw.get("ranges"):
        return SourceMap.from_meta(VideoMeta.model_validate(meta_raw), pdir)
    if project.ranges:
        files = [RangeFile(i, float(r[0]), float(r[1]), f"source_r{i}.mp4") for i, r in enumerate(project.ranges)]
        return SourceMap(files, pdir)
    return None


def _check_piece_in_ranges(project: Project, start: float, end: float, settings: Settings) -> None:
    smap = _source_map(project, settings)
    if smap is not None and smap.locate_span(start, end) is None:
        raise err("VALIDATION", "Bagian video ini belum diunduh (di luar rentang project).")


def _project_lookup(session: Session) -> Callable[[str], Project | None]:
    cache: dict[str, Project | None] = {}

    def get(project_id: str) -> Project | None:
        if project_id not in cache:
            cache[project_id] = session.get(Project, project_id)
        return cache[project_id]

    return get


def _check_stack_secondaries(
    segments: list[dict],
    get_project: Callable[[str], Project | None],
    settings: Settings,
) -> None:
    for seg in segments:
        if seg.get("layout") != "stack":
            continue
        sec = seg["params"]["secondary"]
        sec_project = get_project(sec["project_id"])
        if sec_project is None:
            raise err("VALIDATION", f"Project sumber kedua '{sec['project_id']}' tidak ditemukan.")
        start = sec["start"]
        if sec_project.duration_sec and start >= sec_project.duration_sec:
            raise err("VALIDATION", "Waktu mulai sumber kedua melewati durasi video.")
        smap = _source_map(sec_project, settings)
        if smap is not None:
            rf = smap.locate(start)
            if rf is None or smap.locate_span(start, start) is None or start >= rf.end:
                raise err("VALIDATION", "Sumber kedua berada di luar rentang project yang sudah diunduh.")


def _validated_pieces(patch: dict, clip: Clip, session: Session, settings: Settings) -> list[dict]:
    pieces = _validated_list(patch, "pieces", Piece)
    if not pieces:
        raise err("VALIDATION", "Klip harus punya minimal satu potongan.")
    for p in pieces:
        if clip.kind == "single" and p["project_id"] != clip.project_id:
            raise err("VALIDATION", "Potongan klip biasa harus berasal dari project klip itu sendiri.")
        project = session.get(Project, p["project_id"])
        if project is None:
            raise err("VALIDATION", f"Project {p['project_id']} pada potongan tidak ditemukan.")
        if project.duration_sec and p["end"] > project.duration_sec + _EPS:
            raise err("VALIDATION", "Akhir potongan melewati durasi video.")
        _check_piece_in_ranges(project, p["start"], p["end"], settings)
    return pieces


def _validated_captions(value: Any, current: dict) -> dict:
    """Merge per-platform caption fields into the current captions and validate the result."""
    if not isinstance(value, dict) or set(value) - set(PLATFORMS) or not all(isinstance(v, dict)
                                                                              for v in value.values()):
        raise err("VALIDATION", f"Data 'captions' harus objek dengan kunci {', '.join(PLATFORMS)}.")
    out = dict(current)
    with domain_errors("captions"):
        for k, v in value.items():
            merged = {"title": "", "caption": "", "hashtags": [], **current.get(k, {}), **v}
            out[k] = PlatformCaption.model_validate(merged).model_dump()
    return out


def _validate_overlay_refs_and_caps(session: Session, overlays: list[dict]) -> None:
    stickers = sum(1 for o in overlays if o.get("type") in ("sticker", "emoji"))
    if stickers > MAX_STICKERS:
        raise err("VALIDATION", f"Batas {MAX_STICKERS} stiker per klip.")
    shapes = sum(1 for o in overlays if o.get("type") in ("shape", "arrow"))
    if shapes > MAX_SHAPES:
        raise err("VALIDATION", f"Batas {MAX_SHAPES} bentuk per klip.")
    for o in overlays:
        if o.get("type") != "sticker":
            continue
        src = o.get("source") or {}
        if src.get("kind") == "asset" and not is_uploaded_image(session, src.get("asset_id")):
            raise err("VALIDATION", "Gambar stiker tidak ditemukan; hapus atau ganti unsurnya")


def _validated_cover(session: Session, clip: Clip, raw: object) -> dict | None:
    with domain_errors("cover"):
        cover = normalize_cover(raw)
    if cover and cover.get("kind") == "kartu":
        if clip.project_id is None:
            raise err("VALIDATION", NOT_FOR_COMPILATIONS)
        check_card_pictures(session, clip.project_id, CardCoverSpec.model_validate(cover).pictures)
    elif cover and cover["base"]["kind"] == "asset" and not is_uploaded_image(session, cover["base"]["asset_id"]):
        raise err("VALIDATION", "Gambar sampul tidak ditemukan; unggah ulang.")
    return cover


def _validated_bumpers(session: Session, clip: Clip, raw: object) -> dict | None:
    with domain_errors("bumpers"):
        bumpers = normalize_bumpers(raw)
    check_bumper_refs(session, clip.project_id, read_bumpers(bumpers))
    return bumpers


def _changes_video(session: Session, clip: Clip, before: dict, changed: list[str]) -> bool:
    """Whether the ``changed`` fields, already set on ``clip``, show in its video."""
    fields = [f for f in changed if f in RERENDER_FIELDS]
    project = session.get(Project, clip.project_id) if clip.project_id else None
    if changes_cover_in_video(before["cover"], clip.cover):
        return True
    if fields != ["style_override"]:
        return bool(fields)
    base = clip_base_style(session, clip)
    has_label = bool(video_label_text(clip, project))
    has_names = clip_has_names(clip.layout_segments)
    styles = [effective_style(base, ov) for ov in (before["style_override"], clip.style_override)]
    styles = [without_idle_panel_keys(st, keep_name_label=has_names) for st in styles]
    if not has_label:
        styles = [without_source_label(st) for st in styles]
    return styles[0] != styles[1]


def patch_clip(engine: Engine, clip_id: str, patch: dict, *, settings: Settings | None = None) -> Clip:
    """Apply a partial clip document. Items sent together with new `pieces` are taken as already on the new
    output timeline; items not sent are remapped. Rendered clips that really changed get `needs_rerender`."""
    settings = settings or get_settings()
    if not isinstance(patch, dict):
        raise err("VALIDATION", "Perubahan klip harus berupa objek.")
    unknown = sorted(set(patch) - set(PATCHABLE))
    if unknown:
        raise err("VALIDATION", f"Field klip tidak bisa diubah: {', '.join(unknown)}.")

    with session_scope(engine) as s:
        if "aspect" in patch:
            begin_immediate(s)
        clip = fetch(s, Clip, clip_id, "Klip")
        if clip.status == "rendering":
            raise err("INVALID_STATE", "Klip sedang dirender; tunggu sampai selesai sebelum mengubahnya.")
        base_style = clip_base_style(s, clip)
        before = {f: copy.deepcopy(getattr(clip, f)) for f in PATCHABLE}
        new = copy.deepcopy(before)

        if "hook_text" in patch:
            if not isinstance(patch["hook_text"], str):
                raise err("VALIDATION", "Data 'hook_text' harus berupa teks.")
            new["hook_text"] = patch["hook_text"]
        for field in ("source_label_on", "source_credit_on"):
            if field in patch:
                if not isinstance(patch[field], bool):
                    raise err("VALIDATION", f"Data '{field}' harus bernilai true atau false.")
                new[field] = patch[field]
        if "aspect" in patch:
            new["aspect"] = canvas_for(patch["aspect"]).id
            if new["aspect"] != before["aspect"]:
                check_aspect_free(s, clip, new["aspect"], include_self=False)
        if "captions" in patch:
            new["captions"] = _validated_captions(patch["captions"], before["captions"])
        if "style_override" in patch:
            override = patch["style_override"]
            with domain_errors("style_override"):
                if not isinstance(override, dict):
                    raise err("VALIDATION", "Data 'style_override' harus berupa objek.")
                norm_base = effective_style(base_style, {})
                new["style_override"] = style_diff(norm_base, effective_style(norm_base, override))
        has_transition_key = (
            "layout_segments" in patch
            and isinstance(patch["layout_segments"], list)
            and any(isinstance(seg, dict) and "transition" in seg for seg in patch["layout_segments"])
        )
        for field, model in (("subtitles", SubtitleLineV2), ("overlays", Overlay),
                             ("layout_segments", LayoutSegment)):
            if field in patch:
                new[field] = _validated_list(patch, field, model)
        if "overlays" in patch:
            _validate_overlay_refs_and_caps(s, new["overlays"])
        if "cover" in patch:
            new["cover"] = _validated_cover(s, clip, patch["cover"])
        if "bumpers" in patch:
            new["bumpers"] = _validated_bumpers(s, clip, patch["bumpers"])
        if "pieces" in patch:
            new["pieces"] = _validated_pieces(patch, clip, s, settings)

        pieces_changed = new["pieces"] != before["pieces"]
        new_p = [Piece.model_validate(p) for p in new["pieces"]]
        timed_fields = {"subtitles", "overlays", "layout_segments", "effects", "audio"}
        if not new_p and (pieces_changed or timed_fields & set(patch)):
            raise err("VALIDATION", "Klip tidak punya potongan.")
        duration = output_duration(new_p) if new_p else 0.0
        if pieces_changed:
            old_p = [Piece.model_validate(p) for p in before["pieces"]]
            for field in ("subtitles", "overlays", "layout_segments"):
                if field not in patch:
                    new[field] = remap_output_items(before[field], old_p, new_p)
            if "overlays" not in patch:
                new["overlays"] = adjust_after_remap(before["overlays"], new["overlays"], old_p, new_p)
            if "effects" not in patch:
                new["effects"] = remap_effects(before["effects"], old_p, new_p, duration)
            if "style_override" not in patch:
                with domain_errors("style_override"):
                    new["style_override"] = remap_label_window(base_style, before["style_override"], old_p, new_p)
        if "effects" in patch:
            with domain_errors("effects"):
                new["effects"] = validate_effects(patch["effects"], duration)
        with domain_errors("audio"):
            new["audio"] = next_clip_audio(before["audio"], patch, (old_p, new_p) if pieces_changed else None, duration)
        if "audio" in patch:
            check_audio_refs(s, normalize_audio(new["audio"]))
        for field in ("subtitles", "overlays"):
            if pieces_changed or field in patch:
                new[field] = _fit_items(new[field], duration)
        languages = clip_languages(s, clip)
        if "subtitles" in patch:
            check_line_marks(new["subtitles"], languages)
            old_by_id = {line["id"]: line for line in before["subtitles"]}
            new["subtitles"] = [
                sync_line_words(line, old_by_id.get(line["id"]), text_language(line.get("source", "whisper"), languages))
                for line in new["subtitles"]
            ]
            new["subtitles"] = keep_edited_flags(new["subtitles"], before["subtitles"])
        if pieces_changed or "layout_segments" in patch:
            new["layout_segments"] = _layout_for(new["layout_segments"], new_p)
            if pieces_changed and not has_transition_key:
                new["layout_segments"] = remap_transitions(
                    before["layout_segments"], old_p, new["layout_segments"], new_p
                )
            elif "layout_segments" in patch and not has_transition_key:
                new["layout_segments"] = carry_transitions_by_time(
                    before["layout_segments"], new["layout_segments"]
                )
            get_proj = _project_lookup(s)
            facecam_by_piece = [
                (p.facecam_box if (p := get_proj(piece.project_id)) is not None else None)
                for piece in new_p
            ]
            with domain_errors("layout_segments"):
                check_layout_requirements(new["layout_segments"], facecam_by_piece)
            _check_stack_secondaries(new["layout_segments"], get_proj, settings)
        if pieces_changed and "subtitles" not in patch:
            with domain_errors("style_override"):
                max_words = effective_style(base_style, new["style_override"])["subtitle"]["words_per_line"]
            new["subtitles"] = _fill_subtitles(
                new["subtitles"], new_p, _transcript_loader(s, settings), max_words, old_pieces=old_p
            )
        new["hook_marks"] = next_hook_marks(before, new, patch, languages)

        changed = [f for f in PATCHABLE if new[f] != before[f]]
        if not changed:
            return clip
        edited = set(clip.edited_fields or [])
        if "hook_text" in changed:
            opts = {o.strip() for o in (clip.hook_options or []) if isinstance(o, str) and o.strip()}
            trimmed = new["hook_text"].strip()
            if trimmed and trimmed in opts:
                edited.discard("hook_text")
            else:
                edited.add("hook_text")
        if "captions" in changed:
            for platform in PLATFORMS:
                old_cap = before["captions"].get(platform) or {}
                new_cap = new["captions"].get(platform) or {}
                for field in CAPTION_FIELDS:
                    default_val: Any = [] if field == "hashtags" else ""
                    old_val = old_cap.get(field, default_val)
                    new_val = new_cap.get(field, default_val)
                    if new_val != old_val:
                        key = f"captions.{platform}.{field}"
                        is_empty = (len(new_val) == 0) if field == "hashtags" else (new_val == "")
                        if is_empty:
                            edited.discard(key)
                        else:
                            edited.add(key)
        if "subtitles" in patch and not same_joined_lines(new["subtitles"], before["subtitles"]):
            edited.add("subtitles")
        clip.edited_fields = sorted(edited)
        if pieces_changed and clip.materials_pieces is None:
            clip.materials_pieces = copy.deepcopy(before["pieces"])
        for f in changed:
            setattr(clip, f, new[f])  # JSON columns are not mutation-tracked: assign new values
        if pieces_changed:
            clip.auto_layout_segments = None
        elif "layout_segments" in changed:
            new_is_override = any(seg.get("user_override") for seg in new["layout_segments"])
            old_is_override = any(seg.get("user_override") for seg in before["layout_segments"])
            if new_is_override and not old_is_override and clip.auto_layout_segments is None:
                clip.auto_layout_segments = strip_segment_effects(before["layout_segments"])
            elif not new_is_override:
                clip.auto_layout_segments = None
        if clip.status == "rendered" and _changes_video(s, clip, before, changed):
            clip.needs_rerender = True
        clip.updated_at = utcnow()
        s.add(clip)
        return clip


# ---------- status actions ----------

def _set_status(session: Session, clip: Clip, status: str) -> None:
    clip.status = status
    clip.updated_at = utcnow()
    session.add(clip)


def _ready(session: Session, clip: Clip) -> None:
    if clip.status not in READYABLE:
        raise err("INVALID_STATE", f"Klip berstatus '{clip.status}' tidak bisa ditandai siap.")
    if clip.status == "ready":
        return
    _set_status(session, clip, "ready")


def _ensure_sources(session: Session, clip: Clip) -> None:
    """Rendering needs every source video: refuse when one of the clip's projects is archived (P-21)."""
    from app.services.storage import ensure_source_available

    ids = {clip.project_id, *(p.get("project_id") for p in clip.pieces or [])} - {None}
    for pid in sorted(ids):
        project = session.get(Project, pid)
        if project is not None:
            ensure_source_available(project)


def _approve(session: Session, clip: Clip) -> None:
    if clip.status not in APPROVABLE:
        raise err("INVALID_STATE", f"Klip berstatus '{clip.status}' tidak bisa disetujui.")
    _ensure_sources(session, clip)
    _set_status(session, clip, "approved")
    queue.enqueue(session, "render", clip.project_id, clip.id)


def _reject(session: Session, clip: Clip) -> None:
    """Reject the clip and cancel its queued render job, if any."""
    if clip.status == "rendering":
        raise err("INVALID_STATE", "Klip sedang dirender dan tidak bisa ditolak.")
    check_rejectable(session, clip)
    _set_status(session, clip, "rejected")
    cancel_queued_renders(session, clip.id)


def _restore(session: Session, clip: Clip) -> None:
    if clip.status not in ("rejected", "ready"):
        raise err(
            "INVALID_STATE",
            f"Hanya klip yang ditolak atau siap render yang bisa dikembalikan ke antrean (status: '{clip.status}').",
        )
    _set_status(session, clip, "proposed")


def _render(session: Session, clip: Clip) -> None:
    if clip.status not in RENDERABLE:
        raise err("INVALID_STATE", f"Klip berstatus '{clip.status}' tidak bisa dirender; setujui klip dulu.")
    _ensure_sources(session, clip)
    queue.enqueue(session, "render", clip.project_id, clip.id)


ACTIONS: dict[str, Callable[[Session, Clip], None]] = {
    "ready": _ready, "approve": _approve, "reject": _reject, "restore": _restore, "render": _render}


def _act(engine: Engine, clip_id: str, action: Callable[[Session, Clip], None]) -> Clip:
    with session_scope(engine) as s:
        begin_immediate(s)
        clip = fetch(s, Clip, clip_id, "Klip")
        action(s, clip)
        return clip


def ready(engine: Engine, clip_id: str) -> Clip:
    return _act(engine, clip_id, _ready)


def render(engine: Engine, clip_id: str) -> Clip:
    return _act(engine, clip_id, _render)


def approve(engine: Engine, clip_id: str) -> Clip:
    return _act(engine, clip_id, _approve)


def reject(engine: Engine, clip_id: str) -> Clip:
    return _act(engine, clip_id, _reject)


def restore(engine: Engine, clip_id: str) -> Clip:
    return _act(engine, clip_id, _restore)


class RejectBelowResult(NamedTuple):
    rejected: int
    skipped: int


def reject_below(engine: Engine, min_score: int, project_id: str | None = None) -> RejectBelowResult:
    """Reject `proposed` solo clips with `score < min_score`, skipping clips in any version group."""
    with session_scope(engine) as s:
        begin_immediate(s)
        filters = [Clip.status == "proposed", Clip.score < min_score]
        if project_id is not None:
            filters.append(Clip.project_id == project_id)
        grouped = in_version_group()
        skipped = len(s.exec(select(Clip.id).where(*filters, grouped)).all())
        stmt = (
            update(Clip)
            .where(*filters, ~grouped)
            .values(status="rejected", updated_at=utcnow())
            .execution_options(synchronize_session=False)
        )
        return RejectBelowResult(rejected=s.exec(stmt).rowcount, skipped=skipped)


def update_platform_uploads(
    engine: Engine, clip_id: str, platform: str, uploaded: bool, uploaded_at: str | None = None
) -> Clip:
    """Update upload status for a single platform without marking `needs_rerender`."""
    if platform not in PLATFORMS:
        raise err("VALIDATION", f"Platform harus salah satu dari: {', '.join(PLATFORMS)}.")
    with session_scope(engine) as s:
        clip = fetch(s, Clip, clip_id, "Klip")
        uploads = normalize_platform_uploads(clip.platform_uploads)
        resolved_at = uploaded_at if uploaded_at is not None else (utcnow().isoformat() if uploaded else None)
        uploads[platform] = {
            "uploaded": bool(uploaded),
            "uploaded_at": resolved_at if uploaded else None,
        }
        clip.platform_uploads = uploads
        clip.updated_at = utcnow()
        s.add(clip)
        return clip


def bulk(engine: Engine, ids: list[str], action: str) -> dict:
    """Apply one action per clip in its own transaction: `{"ok": [ids], "errors": {id: code}}`."""
    fn = ACTIONS.get(action)
    if fn is None:
        raise err("VALIDATION", f"Aksi massal harus salah satu dari: {', '.join(ACTIONS)}.")
    ok: list[str] = []
    errors: dict[str, str] = {}
    for clip_id in ids:
        try:
            _act(engine, clip_id, fn)
            ok.append(clip_id)
        except AppError as e:  # one bad clip must not stop the others
            errors[clip_id] = e.code
    return {"ok": ok, "errors": errors}


# ---------- manual clips ----------

def create_manual(engine: Engine, project_id: str, start: float, end: float, *,
                  settings: Settings | None = None) -> Clip:
    """A `proposed` clip from a source range chosen by the user (no AI score, empty materials)."""
    settings = settings or get_settings()
    with session_scope(engine) as s:
        project = fetch(s, Project, project_id, "Project")
        if project.status != "ready":
            raise err("INVALID_STATE", f"Klip manual hanya bisa dibuat saat project siap (status: "
                                       f"'{project.status}').")
        with domain_errors("pieces"):
            piece = Piece(project_id=project_id, start=start, end=end)
        if project.duration_sec and piece.end > project.duration_sec + _EPS:
            raise err("VALIDATION", "Akhir klip melewati durasi video.")
        _check_piece_in_ranges(project, piece.start, piece.end, settings)
        loaded = _transcript_loader(s, settings)(project_id)
        if loaded is None:
            raise err("INVALID_STATE", "Transkrip tidak ditemukan; proses ulang project ini.")
        t, tr, source = loaded
        with domain_errors("style"):
            max_words = effective_style(project.style, {})["subtitle"]["words_per_line"]
        ranks = s.exec(select(Clip.rank).where(Clip.project_id == project_id)).all()
        clip = Clip(project_id=project_id, kind="single", aspect=project.clip_aspect, origin="manual",
                    rank=max(ranks, default=0) + 1, score=0, llm_score=None, pieces=[piece.model_dump()],
                    layout_segments=_layout_for([], [piece]),
                    hook_text="", hook_options=[],
                    subtitles=_renumber(_piece_lines(t, piece, 0.0, max_words, tr=tr, source=source)),
                    captions={k: {"title": "", "caption": "", "hashtags": []} for k in PLATFORMS},
                    source_label_on=True, source_credit_on=True, status="proposed")
        s.add(clip)
        return clip


# V3 item 5: change the layout of every unrendered clip at once, without a new AI analysis.
FRAME_MODE_TARGET_STATUSES = ("proposed", "ready", "approved", "render_failed")


def _is_override(segments: list | None) -> bool:
    return any(isinstance(g, dict) and g.get("user_override") for g in segments or [])


def _frame_mode_layout(clip: Clip, frame_mode: str) -> list[dict] | None:
    """The new layout for `clip`, or None to leave it as it is (already there, or no face was ever found)."""
    current = list(clip.layout_segments or [])
    auto = clip.auto_layout_segments if _is_override(current) else current
    if frame_mode == "auto":
        if _is_override(current) and clip.auto_layout_segments:
            return carry_names(current, strip_segment_effects(clip.auto_layout_segments))
        if any(isinstance(g, dict) and g.get("color") is not None for g in current):
            return strip_segment_effects(current)
        return None
    end = round(max((float(g.get("end", 0.0)) for g in current if isinstance(g, dict)), default=0.0), 3)
    if end <= 0:
        return None
    if frame_mode == "full":
        return carry_names(current, [{"start": 0.0, "end": end, "layout": "fit_blur", "params": {}, "piece_index": 0,
                                      "user_override": True}])
    # face: the same as the per-clip "Wajah" button, centred on the longest face the reframe found.
    faces = [g for g in auto or [] if isinstance(g, dict) and g.get("layout") == "face_crop"]
    if not faces:
        return None
    longest = max(faces, key=lambda g: float(g.get("end", 0.0)) - float(g.get("start", 0.0)))
    x = (longest.get("params") or {}).get("x", 0.5)
    return carry_names(current, [{"start": 0.0, "end": end, "layout": "face_crop", "params": {"x": x, "zoom": 1.0},
                                  "piece_index": 0, "user_override": True}])


def apply_frame_mode(engine: Engine, project_id: str, frame_mode: str, *,
                     settings: Settings | None = None) -> dict[str, Any]:
    """Set the project's frame mode and re-lay its unrendered clips now (`auto` restores the saved reframe).
    Rejected, rendering and rendered clips are left alone. Returns counts of clips changed and skipped."""
    from app.services.settings_store import FRAME_MODES

    settings = settings or get_settings()
    if frame_mode not in FRAME_MODES:
        raise err("VALIDATION", f"Bingkai harus salah satu dari: {', '.join(FRAME_MODES)}.")
    with session_scope(engine) as s:
        project = fetch(s, Project, project_id, "Project")
        project.frame_mode = frame_mode
        project.updated_at = utcnow()
        s.add(project)
        targets = list(s.exec(select(Clip).where(Clip.project_id == project_id,
                                                 Clip.status.in_(FRAME_MODE_TARGET_STATUSES))).all())
        plans = [(c.id, _frame_mode_layout(c, frame_mode)) for c in targets]
    updated = skipped = 0
    for clip_id, layout in plans:
        if layout is None:
            if frame_mode == "face":
                skipped += 1  # no face found in this clip: it keeps its layout
            continue
        patch_clip(engine, clip_id, {"layout_segments": layout}, settings=settings)
        updated += 1
    with session_scope(engine) as s:
        project = fetch(s, Project, project_id, "Project")
    return {"project": project, "updated": updated, "skipped": skipped}
