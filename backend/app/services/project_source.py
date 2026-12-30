"""Changing the source name of a project and listing the names already in use (V21)."""
from typing import TypedDict

from sqlalchemy import Engine
from sqlalchemy.orm import load_only
from sqlmodel import Session, col, select

from app.db.engine import session_scope
from app.db.tables import Clip, Project, utcnow
from app.domain.cover import video_label_text
from app.domain.source_label import SourcePlatform, clean_name, source_info, source_override
from app.services._common import domain_errors, err

SOURCE_KEYS = ("source_platform", "source_name")
MAX_LISTED_NAMES = 20


class SourceName(TypedDict):
    platform: SourcePlatform | None
    name: str
    label_text: str


def apply_source(session: Session, project: Project, patch: dict) -> None:
    """Store a corrected name and/or platform in ``session`` (not committed) and flag clips whose label changed.

    Clearing the name also clears the platform unless one is sent along: a leftover platform would credit the
    automatic name to the wrong site.
    """
    for key in SOURCE_KEYS:
        if not isinstance(patch.get(key), (str, type(None))):
            raise err("VALIDATION", f"Data '{key}' harus berupa teks atau null.")
    name_cleared = "source_name" in patch and not clean_name(patch["source_name"] or "")
    platform = patch.get("source_platform", None if name_cleared else project.source_platform)
    rendered = session.exec(select(Clip).where(Clip.project_id == project.id, Clip.status == "rendered")).all()
    old_texts = [video_label_text(clip, project) for clip in rendered]
    with domain_errors("source_name"):
        project.source_platform, project.source_name = source_override(
            platform, patch.get("source_name", project.source_name), project)
    for clip, old_text in zip(rendered, old_texts):
        if video_label_text(clip, project) != old_text:
            clip.needs_rerender = True
            clip.updated_at = utcnow()
            session.add(clip)


def list_source_names(engine: Engine) -> list[SourceName]:
    """Names in use, latest first; the same name on the same platform counts once whatever its letter case."""
    columns = load_only(
        Project.source_type, Project.channel, Project.source_platform, Project.source_name,
        Project.file_source_platform, Project.file_source_name,
    )
    names: dict[tuple[str | None, str], SourceName] = {}
    with session_scope(engine) as s:
        for project in s.exec(select(Project).options(columns).order_by(col(Project.updated_at).desc())):
            info = source_info(project)
            if info.name:
                names.setdefault((info.platform, info.name.casefold()), {
                    "platform": info.platform, "name": info.name, "label_text": info.label_text})
            if len(names) == MAX_LISTED_NAMES:
                break
    return list(names.values())
