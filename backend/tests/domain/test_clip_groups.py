"""Pure tests for clip group ordering and primary id lookup (V20d-1)."""
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

from app.domain.clip_groups import group_rows, order_members, primary_id

T0 = datetime(2026, 12, 28, 10, 0, tzinfo=timezone.utc)


@dataclass(frozen=True)
class FakeRow:
    id: str
    version_of: str | None
    created_at: datetime


def _row(cid: str, minute: int, version_of: str | None = None) -> FakeRow:
    return FakeRow(id=cid, version_of=version_of, created_at=T0 + timedelta(minutes=minute))


def test_primary_id_returns_self_or_target():
    primary = _row("p", 0)
    version = _row("v", 1, version_of="p")
    assert primary_id(primary) == "p"
    assert primary_id(version) == "p"


def test_order_members_puts_primary_first_then_created_at_then_id():
    v_late = _row("v3", 5, version_of="p")
    v_tie_b = _row("vb", 2, version_of="p")
    v_tie_a = _row("va", 2, version_of="p")
    primary = _row("p", 10)  # even if created later, primary always comes first
    ordered = order_members([v_late, v_tie_b, primary, v_tie_a])
    assert [r.id for r in ordered] == ["p", "va", "vb", "v3"]


def _ids(groups: list[list[FakeRow]]) -> list[list[str]]:
    return [[r.id for r in g] for g in groups]


def test_group_takes_the_primary_position():
    p = _row("p", 0)
    v = _row("v", 1, version_of="p")
    x = _row("x", 2)
    y = _row("y", 3)
    assert _ids(group_rows([v, x, p, y], newest_first=False)) == [["x"], ["p", "v"], ["y"]]


def test_without_the_primary_the_first_member_decides():
    v1 = _row("v1", 1, version_of="p")
    v2 = _row("v2", 2, version_of="p")
    x = _row("x", 3)
    assert _ids(group_rows([v2, x, v1], newest_first=False)) == [["v1", "v2"], ["x"]]


def test_newest_first_uses_the_newest_member():
    p = _row("p", 0)
    x = _row("x", 1)
    v = _row("v", 2, version_of="p")
    assert _ids(group_rows([v, x, p], newest_first=True)) == [["p", "v"], ["x"]]


def test_rows_without_versions_keep_their_order():
    rows = [_row("a", 0), _row("b", 1), _row("c", 2)]
    assert _ids(group_rows(rows, newest_first=False)) == [["a"], ["b"], ["c"]]
    assert _ids(group_rows(rows, newest_first=True)) == [["a"], ["b"], ["c"]]
