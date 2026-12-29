"""Pure ordering and identity helpers for clip version groups (V20d-1)."""
from collections import defaultdict
from collections.abc import Iterable, Sequence
from datetime import datetime
from typing import Protocol, TypeVar


class GroupedRow(Protocol):
    id: str
    version_of: str | None
    created_at: datetime


R = TypeVar("R", bound=GroupedRow)


def primary_id(row: GroupedRow) -> str:
    """Return the primary clip id for any member of a group."""
    return row.version_of or row.id


def order_members(rows: Iterable[R]) -> list[R]:
    """Order group members with the primary clip first, then creation time, then id."""
    return sorted(rows, key=lambda r: (0 if r.version_of is None else 1, r.created_at, r.id))


def _anchor_index(members: Sequence[R], positions: dict[str, int], *, newest_first: bool) -> int:
    if not newest_first:
        for member in members:
            if member.version_of is None:
                return positions[member.id]
    return min(positions[member.id] for member in members)


def group_rows(rows: Sequence[R], *, newest_first: bool) -> list[list[R]]:
    """Cluster already-sorted rows by group without splitting any group."""
    positions = {row.id: idx for idx, row in enumerate(rows)}
    buckets: dict[str, list[R]] = defaultdict(list)
    for row in rows:
        buckets[primary_id(row)].append(row)
    ordered_groups = sorted(
        buckets.values(),
        key=lambda members: _anchor_index(members, positions, newest_first=newest_first),
    )
    return [order_members(members) for members in ordered_groups]
