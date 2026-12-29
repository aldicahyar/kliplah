"""Clip version group queries and server-side aspect/reject invariants (V20d-1)."""
import math
from collections import defaultdict
from collections.abc import Sequence
from datetime import datetime
from typing import NamedTuple, TypedDict, TypeVar

from sqlalchemy import ColumnElement, Engine, exists, or_
from sqlalchemy.orm import aliased
from sqlmodel import Session, col, select

from app.db.engine import session_scope
from app.db.tables import Clip
from app.domain.clip_groups import group_rows, order_members, primary_id
from app.services._common import err

T = TypeVar("T")


class GroupMember(TypedDict):
    id: str
    aspect: str
    status: str


class ClipGroup(TypedDict):
    primary_id: str
    members: list[GroupMember]


class _MemberRow(NamedTuple):
    id: str
    version_of: str | None
    created_at: datetime
    aspect: str
    status: str


def groups_for(session: Session, clips: Sequence[Clip]) -> dict[str, ClipGroup]:
    """Load group summaries for every clip in ``clips`` using a single SELECT."""
    if not clips:
        return {}
    root_ids = {primary_id(c) for c in clips}
    raw_rows = session.exec(
        select(Clip.id, Clip.version_of, Clip.created_at, Clip.aspect, Clip.status).where(
            or_(col(Clip.id).in_(root_ids), col(Clip.version_of).in_(root_ids))
        )
    ).all()
    buckets: dict[str, list[_MemberRow]] = defaultdict(list)
    for row in raw_rows:
        member = _MemberRow(*row)
        buckets[primary_id(member)].append(member)

    by_root: dict[str, ClipGroup] = {}
    for root_id, members in buckets.items():
        ordered = order_members(members)
        by_root[root_id] = {
            "primary_id": root_id,
            "members": [{"id": m.id, "aspect": m.aspect, "status": m.status} for m in ordered],
        }
    return {c.id: by_root[primary_id(c)] for c in clips if primary_id(c) in by_root}


def check_aspect_free(session: Session, clip: Clip, aspect: str, *, include_self: bool) -> None:
    """Reject ``aspect`` if another member (or ``clip`` itself when ``include_self``) already uses it."""
    root_id = primary_id(clip)
    query = select(Clip.id).where(
        or_(Clip.id == root_id, Clip.version_of == root_id),
        Clip.aspect == aspect,
    )
    if not include_self:
        query = query.where(Clip.id != clip.id)
    if session.exec(query).first() is not None:
        raise err("INVALID_STATE", f"Versi {aspect} sudah ada. Buka versi itu atau pilih rasio lain.")


def check_rejectable(session: Session, clip: Clip) -> None:
    """Refuse rejecting a version or a primary clip that still has versions."""
    if clip.version_of is not None:
        raise err("INVALID_STATE", "Versi tidak bisa ditolak. Pakai Hapus.")
    aspects = session.exec(
        select(Clip.aspect)
        .where(Clip.version_of == clip.id)
        .order_by(Clip.created_at, Clip.id)
    ).all()
    if aspects:
        raise err("INVALID_STATE", f"Klip ini masih punya versi {', '.join(aspects)}. Hapus versinya dulu.")


def in_version_group() -> ColumnElement[bool]:
    """SQL predicate matching clips that are versions or primary clips with versions."""
    other = aliased(Clip)
    return or_(col(Clip.version_of).is_not(None), exists(select(1).where(other.version_of == Clip.id)))


def read_groups(engine: Engine, clips: Sequence[Clip]) -> dict[str, ClipGroup]:
    """Open a read session and load group summaries for ``clips`` in one query."""
    if not clips:
        return {}
    with session_scope(engine) as s:
        return groups_for(s, clips)


def paginate_clip_rows(
    rows: Sequence[tuple[Clip, T]],
    *,
    sort: str,
    page: int,
    page_size: int,
    grouped: bool,
) -> tuple[list[tuple[Clip, T]], int]:
    """Slice ``rows`` into one page and compute ``total_pages`` (by group when ``grouped`` is true)."""
    start_idx = (page - 1) * page_size
    if not grouped:
        total_pages = math.ceil(len(rows) / page_size) if rows else 0
        return list(rows[start_idx:start_idx + page_size]), total_pages
    by_id = {item[0].id: item for item in rows}
    groups = group_rows([item[0] for item in rows], newest_first=(sort == "created_desc"))
    total_pages = math.ceil(len(groups) / page_size) if groups else 0
    page_rows = [by_id[clip.id] for group in groups[start_idx:start_idx + page_size] for clip in group]
    return page_rows, total_pages


def promote_survivors(session: Session, removed_ids: set[str]) -> None:
    """Promote the oldest surviving version of each removed primary clip to primary in one query."""
    if not removed_ids:
        return
    survivors = session.exec(
        select(Clip)
        .where(
            col(Clip.version_of).in_(removed_ids),
            col(Clip.id).not_in(removed_ids),
        )
        .order_by(Clip.created_at, Clip.id)
    ).all()
    by_removed_primary: dict[str, list[Clip]] = defaultdict(list)
    for clip in survivors:
        if clip.version_of is not None:
            by_removed_primary[clip.version_of].append(clip)
    for members in by_removed_primary.values():
        new_primary = members[0]
        new_primary.version_of = None
        session.add(new_primary)
        for sibling in members[1:]:
            sibling.version_of = new_primary.id
            session.add(sibling)
