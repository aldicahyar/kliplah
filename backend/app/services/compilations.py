"""Compilation service: create, list, and helpers for the multi-video stitch clip.

A compilation is a ``Clip`` with ``kind="compilation"``, ``project_id=None``, and
pieces that may come from several ready projects.  Its output directory is
``DATA_DIR/compilations/<clip_id>/``.
"""
import copy
import logging
from pathlib import Path

from sqlalchemy import Engine
from sqlmodel import Session, select

from app.core.config import Settings, get_settings
from app.core.errors import AppError
from app.db.engine import session_scope
from app.db.tables import Clip, Project, StyleTemplate
from app.domain.compilations import validate_pieces
from app.domain.ranges import RangeFile, SourceMap
from app.domain.render_spec import DiskSourceResolver
from app.domain.style import default_style, effective_style
from app.domain.timeline import Piece, output_duration
from app.pipeline.subtitle_lines import clip_subtitle_lines, resolve_subtitle_source
from app.services._common import err, fetch
from app.worker.prepare import make_thumbnail
from app.worker.process import transcript_dir

logger = logging.getLogger(__name__)

_EPS = 0.0005
_PLATFORMS = ("tiktok", "reels", "shorts")
def _default_captions() -> dict:
    return {k: {"title": "", "caption": "", "hashtags": []} for k in _PLATFORMS}


def _piece_lines_for(
    t: "Transcript",
    piece: Piece,
    offset: float,
    max_words: int,
    *,
    tr: "Translation | None" = None,
    source: str = "whisper",
) -> list[dict]:
    lines = clip_subtitle_lines(t, tr, piece.start, piece.end, max_words=max_words, source=source)
    for line in lines:
        for item in (line, *line["words"]):
            item["start"] = round(item["start"] + offset, 3) + 0.0
            item["end"] = round(item["end"] + offset, 3) + 0.0
    return lines


def _load_transcript(session: Session, settings: Settings, project: Project):
    """Return (Transcript, Translation|None, source_str) or None."""
    from app.core.fs import read_json
    from app.core.models import Transcript
    tdir = transcript_dir(settings, project)
    raw = read_json(tdir / "transcript.json")
    if raw is None:
        return None
    t = Transcript.model_validate(raw)
    tr = None
    try:
        from app.domain.translation import load_translation
        from app.services.translation import needs_translation
        if needs_translation(t.language, project.target_language):
            tr = load_translation(tdir, project.target_language, t.language)
    except Exception:
        pass
    source = resolve_subtitle_source(project.transcript_source)
    return t, tr, source


def _build_initial_layout_segments(pieces: list[Piece]) -> list[dict]:
    """One `fit_blur` segment per piece, covering [0, end-start] in piece-local time."""
    result = []
    offset = 0.0
    for i, p in enumerate(pieces):
        dur = round(p.end - p.start, 3) + 0.0
        result.append({
            "start": round(offset, 3) + 0.0,
            "end": round(offset + dur, 3) + 0.0,
            "layout": "fit_blur",
            "params": {"y": 0.0, "scale": 1.0},
            "piece_index": i,
            "user_override": False,
        })
        offset += dur
    return result


def _check_piece_valid(project: Project, piece: Piece, settings: Settings) -> None:
    """Validate that the piece time range is within the downloaded project data."""
    if project.duration_sec is not None and piece.end > project.duration_sec + _EPS:
        raise AppError(
            "VALIDATION",
            f"Akhir potongan ({piece.end} s) melewati durasi project '{project.id}' ({project.duration_sec} s).",
            status=422,
        )
    pdir = Path(settings.data_dir) / "projects" / project.id
    from app.core.fs import read_json
    from app.core.models import VideoMeta
    meta_raw = read_json(pdir / "meta.json")
    smap: SourceMap | None = None
    if meta_raw and meta_raw.get("ranges"):
        try:
            smap = SourceMap.from_meta(VideoMeta.model_validate(meta_raw), pdir)
        except Exception:
            smap = None
    elif project.ranges:
        files = [RangeFile(i, float(r[0]), float(r[1]), f"source_r{i}.mp4")
                 for i, r in enumerate(project.ranges)]
        smap = SourceMap(files, pdir)
    if smap is not None and smap.locate_span(piece.start, piece.end) is None:
        raise AppError(
            "VALIDATION",
            "Bagian video ini belum diunduh (di luar rentang project).",
            status=422,
        )


def _get_or_error_style(session: Session, style_template_id: str | None) -> dict:
    if style_template_id is None:
        return default_style()
    tpl = session.get(StyleTemplate, style_template_id)
    if tpl is None:
        raise AppError("NOT_FOUND", f"Template '{style_template_id}' tidak ditemukan.", status=404)
    return copy.deepcopy(tpl.style)


def create_compilation(
    engine: Engine,
    pieces: list[dict],
    *,
    style_template_id: str | None = None,
    settings: Settings | None = None,
) -> Clip:
    """Create a new ``compilation`` Clip from a validated list of piece dicts.

    - Each piece project must be ``status="ready"``.
    - Each piece must be within the project's downloaded range.
    - ``kind="compilation"``, ``project_id=None``.
    - Style is a full deep copy of the template (default style if None).
    - Thumbnail is extracted from the first piece (+1 s).
    """
    settings = settings or get_settings()
    validated = validate_pieces(pieces)

    with session_scope(engine) as session:
        # Validate projects & pieces
        projects: dict[str, Project] = {}
        for piece in validated:
            if piece.project_id not in projects:
                proj = session.get(Project, piece.project_id)
                if proj is None:
                    raise AppError("VALIDATION", f"Project '{piece.project_id}' tidak ditemukan.", status=422)
                if proj.status != "ready":
                    raise AppError(
                        "VALIDATION",
                        f"Project '{piece.project_id}' belum siap (status: '{proj.status}').",
                        status=422,
                    )
                projects[piece.project_id] = proj
            _check_piece_valid(projects[piece.project_id], piece, settings)

        style = _get_or_error_style(session, style_template_id)

        # Build clip document
        total_dur = output_duration(validated)
        layout_segments = _build_initial_layout_segments(validated)
        max_words: int = effective_style(style, {})["subtitle"]["words_per_line"]

        # Build subtitles: each piece contributes lines from its project transcript, offset by output position
        subtitles: list[dict] = []
        offset = 0.0
        for piece in validated:
            proj = projects[piece.project_id]
            loaded = _load_transcript(session, settings, proj)
            if loaded is not None:
                t, tr, source = loaded
                lines = _piece_lines_for(t, piece, offset, max_words, tr=tr, source=source)
                subtitles.extend(lines)
            offset += piece.end - piece.start
        # Renumber subtitles
        subtitles.sort(key=lambda s: (s["start"], s["end"]))
        for i, s in enumerate(subtitles):
            s["id"] = i

        # Rank: max rank among compilations + 1
        existing_ranks = list(session.exec(
            select(Clip.rank).where(Clip.kind == "compilation")
        ).all())
        rank = max(existing_ranks, default=0) + 1

        clip = Clip(
            project_id=None,
            kind="compilation",
            origin="manual",
            rank=rank,
            score=0,
            llm_score=None,
            pieces=[p.model_dump() for p in validated],
            layout_segments=layout_segments,
            subtitles=subtitles,
            overlays=[],
            style=style,
            style_override={},
            hook_text="",
            hook_options=[],
            captions=_default_captions(),
            status="proposed",
        )
        session.add(clip)
        session.flush()  # get clip.id

        # Thumbnail from first piece source (+1 s)
        first_piece = validated[0]
        first_proj = projects[first_piece.project_id]
        pdir = Path(settings.data_dir) / "projects" / first_proj.id
        thumb_out = Path(settings.data_dir) / "compilations" / clip.id / "thumb.jpg"
        try:
            smap = DiskSourceResolver(session, settings)._source_map(first_proj)
            if smap is not None:
                thumb_orig = first_piece.start + 1.0
                rf = smap.locate(thumb_orig)
                if rf is None or thumb_orig >= rf.end:
                    thumb_orig = first_piece.start
                    rf = smap.locate(thumb_orig) or smap.locate_span(first_piece.start, first_piece.end)
                if rf is not None:
                    src = smap.path(rf)
                    thumb_t = max(0.0, smap.to_local(rf, thumb_orig))
                    make_thumbnail(src, thumb_t, thumb_out)
                else:
                    logger.warning("Gagal membuat thumbnail kompilasi %s: rentang sumber tidak ditemukan", clip.id)
            else:
                src = pdir / "source.mp4"
                thumb_t = first_piece.start + 1.0
                if first_proj.duration_sec is not None and thumb_t >= first_proj.duration_sec:
                    thumb_t = first_piece.start
                make_thumbnail(src, thumb_t, thumb_out)
        except Exception as exc:
            logger.warning("Gagal membuat thumbnail kompilasi %s: %s", clip.id, exc)

        return clip


def list_compilations(engine: Engine) -> list[Clip]:
    """Return all compilations (``kind="compilation"``), ordered by rank then created_at."""
    with session_scope(engine) as session:
        return list(
            session.exec(
                select(Clip)
                .where(Clip.kind == "compilation")
                .order_by(Clip.rank, Clip.created_at)
            ).all()
        )


def sources_in_use(engine: Engine) -> set[str]:
    """Return project_ids referenced by compilations that are NOT yet ``rendered``.

    Used by auto-cleanup (W4) to avoid deleting projects still needed by pending compilations.
    """
    with session_scope(engine) as session:
        comps = list(
            session.exec(
                select(Clip)
                .where(Clip.kind == "compilation", Clip.status != "rendered")
            ).all()
        )
    result: set[str] = set()
    for comp in comps:
        for piece in comp.pieces:
            pid = piece.get("project_id")
            if pid:
                result.add(pid)
    return result
