"""Copy a clip, with every edit, to another output aspect."""
import copy
import logging
import shutil
from pathlib import Path

from sqlalchemy import Engine
from sqlmodel import Session, select

from app.core.config import Settings
from app.db.engine import begin_immediate, session_scope
from app.db.tables import Clip, Project
from app.domain.canvas import canvas_for
from app.domain.clip_groups import primary_id
from app.domain.render_spec import bumper_dir, clip_thumbnail_path, cover_dir
from app.services._common import err, fetch
from app.services.clip_versions import check_aspect_free

log = logging.getLogger(__name__)

# Everything about the content. Left out: identity, output file, upload marks and running work of the source clip.
COPIED_FIELDS = (
    "project_id", "kind", "origin", "score", "llm_score", "heatmap_bonus", "signal_bonus", "category", "reason",
    "pieces", "layout_segments", "auto_layout_segments", "style_override", "style", "overlays", "effects", "audio",
    "hook_text", "hook_options", "subtitles", "captions", "generated_by_model", "materials_pieces", "edited_fields",
    "source_label_on", "source_credit_on", "cover", "bumpers",
    "hook_marks",
)

# Finished covers stay behind: they are made for one ratio.
COVER_MATERIALS = ("base_*.png", "cand_*.jpg", "frames.json", "texts.json", "image_prompt.txt")
BUMPER_MATERIALS = ("base_*.png",)

# A running analysis ends by replacing the project's unrendered clips; a copy made meanwhile would be lost.
ANALYSING_STATUSES = ("queued", "processing", "awaiting_moments")


def _next_rank(session: Session, clip: Clip) -> int:
    same_list = Clip.kind == "compilation" if clip.project_id is None else Clip.project_id == clip.project_id
    return max(session.exec(select(Clip.rank).where(same_list)).all(), default=0) + 1


def _copy_thumbnail(source: Clip, target: Clip, settings: Settings) -> None:
    """Best effort: a clip without a thumbnail still works, so a locked or missing picture is only logged."""
    source_path, target_path = clip_thumbnail_path(source, settings), clip_thumbnail_path(target, settings)
    try:
        target_path.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source_path, target_path)
    except OSError as exc:
        log.warning("Thumbnail klip %s tidak tersalin ke klip %s: %s", source.id, target.id, exc)


def _copy_files(what: str, source_dir: Path, target_dir: Path, patterns: tuple[str, ...]) -> None:
    """Best effort, like the thumbnail: what is missing can be made again while the source video exists."""
    files = [path for pattern in patterns for path in source_dir.glob(pattern)]
    try:
        if files:
            target_dir.mkdir(parents=True, exist_ok=True)
        for path in files:
            shutil.copyfile(path, target_dir / path.name)
    except OSError as exc:
        log.warning("Bahan %s di %s tidak tersalin ke %s: %s", what, source_dir, target_dir, exc)


def duplicate_clip(engine: Engine, clip_id: str, aspect: str, *, settings: Settings) -> Clip:
    """Create a new, unrendered clip with the content of ``clip_id`` on another canvas."""
    canvas = canvas_for(aspect)
    with session_scope(engine) as s:
        begin_immediate(s)
        source = fetch(s, Clip, clip_id, "Klip")
        if source.status == "rejected":
            raise err("INVALID_STATE", "Klip yang ditolak tidak bisa digandakan. Kembalikan dulu klipnya.")
        project = s.get(Project, source.project_id) if source.project_id else None
        if project is not None and project.status in ANALYSING_STATUSES:
            raise err("INVALID_STATE", "Klip belum bisa digandakan karena project ini sedang dianalisis. "
                                       "Tunggu sampai analisisnya selesai.")
        check_aspect_free(s, source, canvas.id, include_self=True)
        duplicate = Clip(
            **{name: copy.deepcopy(getattr(source, name)) for name in COPIED_FIELDS},
            aspect=canvas.id,
            version_of=primary_id(source),
            rank=_next_rank(s, source),
            status="proposed" if source.status == "proposed" else "ready",
        )
        s.add(duplicate)
    # After the commit, so a failed insert never leaves a folder behind.
    _copy_thumbnail(source, duplicate, settings)
    _copy_files("sampul", cover_dir(source, settings), cover_dir(duplicate, settings), COVER_MATERIALS)
    _copy_files("bumper", bumper_dir(source, settings), bumper_dir(duplicate, settings), BUMPER_MATERIALS)
    return duplicate
