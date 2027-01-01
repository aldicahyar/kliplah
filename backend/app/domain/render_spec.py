"""Compose a complete, DB-free v2 ``RenderSpec`` and resolve source media on disk."""
import copy
import math
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol

from pydantic import ValidationError
from sqlalchemy import Engine
from sqlalchemy.orm import Session as SASession
from sqlmodel import Session

from app.core.config import Settings
from app.core.errors import AppError
from app.core.fs import atomic_write_text, read_json
from app.core.models import VideoMeta
from app.db.engine import get_engine, session_scope
from app.db.tables import Clip, Project
from app.domain.bumper import footage_label_text
from app.domain.canvas import canvas_for, style_for_canvas
from app.domain.caption_language import CaptionLanguages, title_language
from app.domain.clip_doc import Overlay, _m1_lines, validate_effects
from app.domain.fonts import FONTS_DIR
from app.domain.layouts import (
    FACECAM_LAYOUTS,
    LayoutSegment,
    check_layout_requirements,
    split_segments_at_pieces,
    validate_layout_params,
)
from app.domain.ranges import RangeFile, SourceMap
from app.domain.color_filter import resolve_filter
from app.domain.style import effective_style
from app.domain.timeline import Piece, output_duration
from app.domain.video_effects import effective_transitions
from app.pipeline.ass_keyword import keyword_block_tops
from app.pipeline.ass_recolor import title_char_ranges
from app.pipeline.ass_v2 import build_ass_v2
from app.pipeline.hdr import hdr_transfer_of
from app.pipeline.layout_filters import _validate_facecam_box
from app.pipeline.overlays import overlay_pngs, resolve_logo
from app.pipeline.render import _probe
from app.pipeline.render_v2 import LogoInput, PieceInput, RenderSpec, SecondaryInput, SegmentSpec, VideoFx

_EPS = 0.0005
_PROBED_DUR_TOL = 0.5
_ERR_PIECE_PAST_END = "Akhir potongan melewati durasi video."


def _r(value: float) -> float:
    return round(value, 3) + 0.0


def _check_finite(value: object, name: str) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise AppError("VALIDATION", f"Nilai '{name}' harus berupa angka valid.", status=422)
    return float(value)


def _validation_error(prefix: str, exc: ValidationError) -> AppError:
    first = exc.errors()[0]
    loc = ".".join(str(p) for p in first["loc"])
    at = f"{prefix}.{loc}" if loc else prefix
    return AppError("VALIDATION", f"Data '{at}' tidak valid: {first['msg']}", status=422)


class SourceResolver(Protocol):
    """Resolves piece/secondary media files and per-project facecam boxes for ``compose_render_spec``."""

    def piece(self, project_id: str, start: float, end: float) -> PieceInput: ...

    def secondary(self, project_id: str, start: float) -> SecondaryInput: ...

    def facecam_box(self, project_id: str) -> dict | None: ...


def clip_output_dir(clip: Clip, settings: Settings) -> Path:
    """Output directory for ``clip`` (single clip under its project, compilation under ``compilations/``)."""
    if clip.project_id is None:
        return Path(settings.data_dir) / "compilations" / clip.id
    return Path(settings.data_dir) / "projects" / clip.project_id / "clips" / clip.id


def clip_thumbnail_path(clip: Clip, settings: Settings) -> Path:
    return clip_output_dir(clip, settings) / "thumb.jpg"


def cover_dir(clip: Clip, settings: Settings) -> Path:
    """Pictures and suggestions for the clip's cover; what the user chose is in ``clip.cover``."""
    return clip_output_dir(clip, settings) / "cover"


def bumper_dir(clip: Clip, settings: Settings) -> Path:
    """Folder with the pictures and videos of the clip's intro and outro."""
    return clip_output_dir(clip, settings) / "bumper"


def split_dir(clip: Clip, settings: Settings) -> Path:
    """Camera pictures of the clip, found for the split screen picker."""
    return clip_output_dir(clip, settings) / "split"


def keywords_path(clip: Clip, settings: Settings) -> Path:
    """Keywords the AI suggested for the clip, until the user takes or discards them."""
    return clip_output_dir(clip, settings) / "keywords.json"


@dataclass(frozen=True)
class _MediaInfo:
    """What ffprobe says about a source file."""

    width: int
    height: int
    has_audio: bool
    duration: float | None
    hdr_transfer: str | None


class DiskSourceResolver:
    """Resolve source video files, local timestamps, ffprobe metadata, and facecam boxes from DB + disk."""

    def __init__(
        self,
        session: Session,
        settings: Settings,
        *,
        probe: Callable[[Path], dict] = _probe,
    ) -> None:
        self.session = session
        self.settings = settings
        self._probe = probe
        self._projects: dict[str, Project] = {}
        self._probe_cache: dict[Path, _MediaInfo] = {}

    def _project(self, project_id: str) -> Project:
        project = self._projects.get(project_id)
        if project is None:
            project = self.session.get(Project, project_id)
            if project is None:
                raise AppError("VALIDATION", f"Project '{project_id}' tidak ditemukan.", status=422)
            self._projects[project_id] = project
        return project

    def _source_map(self, project: Project) -> SourceMap | None:
        pdir = Path(self.settings.data_dir) / "projects" / project.id
        meta_raw = read_json(pdir / "meta.json")
        if meta_raw and meta_raw.get("ranges"):
            return SourceMap.from_meta(VideoMeta.model_validate(meta_raw), pdir)
        if project.ranges:
            files = [
                RangeFile(i, float(r[0]), float(r[1]), f"source_r{i}.mp4")
                for i, r in enumerate(project.ranges)
            ]
            return SourceMap(files, pdir)
        return None

    def _probe_media(self, path: Path) -> _MediaInfo:
        if not path.is_file():
            raise AppError("INVALID_STATE", "Video sumber sudah dihapus", status=409)
        cached = self._probe_cache.get(path)
        if cached is not None:
            return cached
        info = self._probe(path)
        streams = info.get("streams", [])
        video = next((s for s in streams if s.get("codec_type") == "video"), None)
        if video is None or not video.get("width") or not video.get("height"):
            raise AppError("INVALID_STATE", f"Berkas video tidak valid: {path.name}", status=409)
        has_audio = any(s.get("codec_type") == "audio" for s in streams)
        raw_dur = (info.get("format") or {}).get("duration")
        try:
            dur = float(raw_dur) if raw_dur is not None else None
        except (TypeError, ValueError):
            dur = None
        result = _MediaInfo(int(video["width"]), int(video["height"]), has_audio, dur, hdr_transfer_of(video))
        self._probe_cache[path] = result
        return result

    def _resolve_piece_from_map(self, smap: SourceMap, start: float, end: float) -> tuple[Path, float, float]:
        rf = smap.locate_span(start, end)
        if rf is None:
            raise AppError("VALIDATION", "Bagian video ini belum diunduh (di luar rentang project).", status=422)
        path = smap.path(rf)
        ls = max(0.0, smap.to_local(rf, start))
        le = max(ls, smap.to_local(rf, end))
        if le <= ls:
            raise AppError("VALIDATION", "Bagian video ini belum diunduh (di luar rentang project).", status=422)
        return path, ls, le

    def _validate_unranged_piece_end(
        self,
        project: Project,
        end: float,
        local_end: float,
        probed_dur: float | None,
    ) -> None:
        if probed_dur is not None:
            if local_end > probed_dur + _PROBED_DUR_TOL:
                raise AppError("VALIDATION", _ERR_PIECE_PAST_END, status=422)
            if project.duration_sec is not None and end > project.duration_sec + _EPS and end > probed_dur + 0.05:
                raise AppError("VALIDATION", _ERR_PIECE_PAST_END, status=422)
            return
        if project.duration_sec is not None and end > project.duration_sec + _EPS:
            raise AppError("VALIDATION", _ERR_PIECE_PAST_END, status=422)

    def piece(self, project_id: str, start: float, end: float) -> PieceInput:
        s = _check_finite(start, "piece.start")
        e = _check_finite(end, "piece.end")
        if s < 0 or e <= s:
            raise AppError("VALIDATION", "Rentang waktu potongan tidak valid.", status=422)
        project = self._project(project_id)
        pdir = Path(self.settings.data_dir) / "projects" / project.id
        smap = self._source_map(project)
        if smap is not None:
            path, ls, le = self._resolve_piece_from_map(smap, s, e)
        else:
            if project.duration_sec is not None and e > project.duration_sec + 1.0:
                raise AppError("VALIDATION", _ERR_PIECE_PAST_END, status=422)
            path = pdir / "source.mp4"
            ls, le = _r(s), _r(e)

        media = self._probe_media(path)
        if smap is None:
            self._validate_unranged_piece_end(project, e, le, media.duration)

        return PieceInput(path=path, start=ls, end=le, width=media.width, height=media.height,
                          has_audio=media.has_audio, hdr_transfer=media.hdr_transfer)

    def secondary(self, project_id: str, start: float) -> SecondaryInput:
        s = _check_finite(start, "secondary.start")
        if s < 0:
            raise AppError("VALIDATION", "Waktu mulai sumber kedua tidak boleh negatif.", status=422)
        project = self._project(project_id)
        if project.duration_sec is not None and s >= project.duration_sec:
            raise AppError("VALIDATION", "Waktu mulai sumber kedua melewati durasi video.", status=422)
        pdir = Path(self.settings.data_dir) / "projects" / project.id
        smap = self._source_map(project)
        if smap is not None:
            rf = smap.locate(s)
            if rf is None or smap.locate_span(s, s) is None or s >= rf.end:
                raise AppError("VALIDATION", "Sumber kedua berada di luar rentang project yang sudah diunduh.", status=422)
            path = smap.path(rf)
            ls = max(0.0, smap.to_local(rf, s))
        else:
            path = pdir / "source.mp4"
            ls = _r(s)
        media = self._probe_media(path)
        if smap is None and media.duration is not None and ls >= media.duration:
            raise AppError("VALIDATION", "Waktu mulai sumber kedua melewati durasi video.", status=422)
        return SecondaryInput(path=path, start=ls, width=media.width, height=media.height,
                              hdr_transfer=media.hdr_transfer)

    def facecam_box(self, project_id: str) -> dict | None:
        project = self._project(project_id)
        return copy.deepcopy(project.facecam_box) if project.facecam_box is not None else None


def _get_project(db: Engine | Session | SASession | None, project_id: str) -> Project | None:
    if db is None:
        return None
    if isinstance(db, SASession):
        return db.get(Project, project_id)
    if isinstance(db, Engine):
        with session_scope(db) as s:
            return s.get(Project, project_id)
    return None


def _clip_languages(clip: Clip, db: Engine | Session | SASession | None) -> CaptionLanguages:
    project = _get_project(db, clip.project_id) if clip.project_id is not None else None
    if project is None:
        return CaptionLanguages()
    return CaptionLanguages(source=project.source_language, target=project.target_language)


def _validated_split_segments(raw_segments: list, pieces: list[Piece]) -> list[dict]:
    validated: list[dict] = []
    for raw in raw_segments:
        try:
            seg = LayoutSegment.model_validate(raw)
        except ValidationError as exc:
            raise _validation_error("layout_segments", exc) from exc
        dumped = seg.model_dump()
        dumped["params"] = validate_layout_params(seg.layout, dumped.get("params", {}))
        validated.append(dumped)

    split = split_segments_at_pieces(validated, pieces)
    return [{**seg, "params": validate_layout_params(seg["layout"], seg.get("params", {}))} for seg in split]


def _resolve_logo_input(
    style: dict,
    resolver: SourceResolver,
    settings: Settings,
    db: Engine | Session | SASession | None,
) -> LogoInput | None:
    logo_cfg = style.get("logo")
    if not logo_cfg or not logo_cfg.get("enabled"):
        return None
    logo_fn = getattr(resolver, "logo", None)
    if callable(logo_fn):
        return logo_fn(style)
    logo_db = db if db is not None else get_engine(settings)
    return resolve_logo(logo_db, style, settings)


def _validated_pieces(raw_pieces: list) -> list[Piece]:
    try:
        pieces = [Piece.model_validate(p) for p in raw_pieces]
    except ValidationError as exc:
        raise _validation_error("pieces", exc) from exc
    if not pieces:
        raise AppError("VALIDATION", "Klip tidak punya potongan.", status=422)
    return pieces


def _resolve_facecam_boxes(pieces: list[Piece], resolver: SourceResolver) -> list[dict | None]:
    box_cache: dict[str, dict | None] = {}
    facecam_by_piece: list[dict | None] = []
    for piece in pieces:
        if piece.project_id not in box_cache:
            box_cache[piece.project_id] = resolver.facecam_box(piece.project_id)
        box = box_cache[piece.project_id]
        facecam_by_piece.append(copy.deepcopy(box) if box is not None else None)
    return facecam_by_piece


def _build_segment_specs(
    split_segs: list[dict],
    facecam_by_piece: list[dict | None],
    style: dict,
    resolver: SourceResolver,
) -> tuple[list[SegmentSpec], list[SecondaryInput]]:
    secondaries: list[SecondaryInput] = []
    sec_index_by_key: dict[tuple[str, float], int] = {}
    segment_specs: list[SegmentSpec] = []
    background = copy.deepcopy(style["background"])
    clip_color_filter = style.get("color_filter", {})

    for seg in split_segs:
        piece_idx = seg["piece_index"]
        sec_idx: int | None = None
        if seg["layout"] == "stack":
            sec_ref = seg["params"]["secondary"]
            key = (sec_ref["project_id"], _r(float(sec_ref["start"])))
            if key not in sec_index_by_key:
                sec_index_by_key[key] = len(secondaries)
                secondaries.append(resolver.secondary(key[0], key[1]))
            sec_idx = sec_index_by_key[key]

        seg_box = copy.deepcopy(facecam_by_piece[piece_idx]) if seg["layout"] in FACECAM_LAYOUTS else None
        segment_specs.append(
            SegmentSpec(
                start=seg["start"],
                end=seg["end"],
                piece_index=piece_idx,
                layout=seg["layout"],
                params=copy.deepcopy(seg["params"]),
                facecam_box=seg_box,
                background=copy.deepcopy(background),
                secondary_index=sec_idx,
                color=resolve_filter(seg.get("color"), clip_color_filter),
            )
        )
    return segment_specs, secondaries


def _build_video_fx(raw_effects: list | None, split_segs: list[dict], clip_dur: float) -> VideoFx | None:
    try:
        effects = validate_effects(list(raw_effects or []), clip_dur)
        transitions = effective_transitions(split_segs, effects)
    except (AppError, ValidationError, ValueError) as exc:
        raise AppError("VALIDATION", "Data efek klip tidak valid.", status=422) from exc
    if not (effects or transitions):
        return None
    return VideoFx(effects=tuple(effects), transitions=tuple(transitions))


def compose_render_spec(
    clip: Clip,
    style_base: dict,
    resolver: SourceResolver,
    settings: Settings,
    *,
    session: Session | SASession | Engine | None = None,
    ass_path: Path | None = None,
) -> RenderSpec:
    """Validate and compose a complete v2 ``RenderSpec`` (writing ``subs.ass`` atomically last)."""
    canvas = canvas_for(clip.aspect)
    style = style_for_canvas(effective_style(style_base or {}, clip.style_override), canvas)
    pieces = _validated_pieces(clip.pieces)
    clip_dur = output_duration(pieces)

    split_segs = _validated_split_segments(list(clip.layout_segments), pieces)
    facecam_by_piece = _resolve_facecam_boxes(pieces, resolver)
    check_layout_requirements(split_segs, facecam_by_piece)
    for seg in split_segs:
        if seg["layout"] in FACECAM_LAYOUTS:
            _validate_facecam_box(facecam_by_piece[seg["piece_index"]])

    piece_inputs = [resolver.piece(p.project_id, p.start, p.end) for p in pieces]
    segment_specs, secondaries = _build_segment_specs(split_segs, facecam_by_piece, style, resolver)

    sub_style = style["subtitle"]
    hook_style = style["hook"]
    db = session if session is not None else getattr(resolver, "session", None)
    languages = _clip_languages(clip, db)
    try:
        subtitles = (
            _m1_lines(clip.subtitles, sub_style["uppercase"], sub_style["language_mode"], languages)
            if sub_style["enabled"]
            else []
        )
    except ValidationError as exc:
        raise _validation_error("subtitles", exc) from exc

    hook_text = clip.hook_text if hook_style["enabled"] else ""
    hook_duration = clip_dur if hook_style["duration"] == "full" else float(hook_style["duration"])

    try:
        overlays = [Overlay.model_validate(o) for o in clip.overlays]
    except ValidationError as exc:
        raise _validation_error("overlays", exc) from exc

    ass_text = build_ass_v2(
        subtitles,
        hook_text,
        hook_duration,
        style,
        overlays,
        clip_dur,
        canvas=canvas,
        source_label_text=footage_label_text(
            clip, _get_project(db, clip.project_id) if clip.project_id else None, style["source_label"]["timing"]),
        hook_mark_ranges=title_char_ranges(
            clip.hook_text, clip.hook_marks, title_language(clip.subtitles, languages)),
    )
    png_overlays = overlay_pngs(
        overlays,
        clip.subtitles,
        style,
        session_or_engine=db,
        settings=settings,
        resolver=resolver,
        canvas=canvas,
        block_tops=keyword_block_tops(subtitles, style, canvas),
    )
    logo = _resolve_logo_input(style, resolver, settings, db)
    video_fx = _build_video_fx(clip.effects, split_segs, clip_dur)

    target_ass = ass_path or (clip_output_dir(clip, settings) / "subs.ass")
    atomic_write_text(target_ass, ass_text)

    return RenderSpec(
        pieces=piece_inputs,
        secondaries=secondaries,
        segments=segment_specs,
        ass_path=target_ass,
        fonts_dir=FONTS_DIR,
        png_overlays=png_overlays,
        logo=logo,
        video_fx=video_fx,
        canvas=canvas,
    )
