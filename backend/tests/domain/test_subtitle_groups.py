import json

import pytest

from app.core.config import REPO_DIR
from app.domain.subtitle_groups import (
    group_lines,
    join_group,
    keep_edited_flags,
    mark_split_groups,
    same_joined_lines,
)

CASES = json.loads((REPO_DIR / "shared" / "subtitle_group_cases.json").read_text(encoding="utf-8"))


def _line(line_id: int, start: float, end: float, text: str, **extra) -> dict:
    return {"id": line_id, "start": start, "end": end, "text": text, "edited": False, **extra}


WHOLE = _line(1, 0.0, 2.0, "a b")
PARTS = [_line(1, 0.0, 1.0, "a", split_group=5), _line(2, 1.0, 2.0, "b", split_group=5)]


@pytest.mark.parametrize("case", CASES, ids=lambda case: case["name"])
def test_shared_cases(case):
    groups = group_lines(case["lines"])
    joined = [{"ids": [line["id"] for line in group], **join_group(group)} for group in groups]
    keys = ("ids", "start", "end", "text", "text_original", "edited")
    assert [{key: line[key] for key in keys} for line in joined] == case["joined"]


@pytest.mark.parametrize("was_edited", [False, True])
def test_parts_and_rejoined_line_keep_the_old_edited_flag(was_edited):
    old = [{**WHOLE, "edited": was_edited}]
    parts = keep_edited_flags([{**part, "edited": True} for part in PARTS], old)
    assert [part["edited"] for part in parts] == [was_edited, was_edited]
    assert keep_edited_flags([{**WHOLE, "edited": True}], parts)[0]["edited"] is was_edited


def test_changed_text_stays_edited():
    changed = [{**PARTS[0], "text": "A", "edited": True}, PARTS[1]]
    assert keep_edited_flags(changed, [WHOLE])[0]["edited"] is True


def test_same_joined_lines_ignores_only_the_splitting():
    assert same_joined_lines(PARTS, [WHOLE])
    assert not same_joined_lines([{**part, "split_group": None} for part in PARTS], [WHOLE])
    assert not same_joined_lines([{**WHOLE, "end": 1.9}], [WHOLE])


def test_marks_and_colors_are_not_an_edit_of_the_text():
    """Coloring one part of a preset split takes it out of the join, but its text is still the old text."""
    looks = [{**PARTS[0], "color": "#FF7AC6", "edited": True}, {**PARTS[1], "marks": [{"i": 0, "by": "user"}]}]
    assert len(group_lines(looks)) == 2
    assert same_joined_lines(looks, PARTS) and same_joined_lines(looks, [WHOLE])
    assert [line["edited"] for line in keep_edited_flags(looks, PARTS)] == [False, False]
    assert keep_edited_flags(looks, PARTS)[0]["color"] == "#FF7AC6"


def test_mark_split_groups_marks_only_parts_of_one_longer_line():
    lines = [_line(1, 0.0, 0.4, "a"), _line(2, 0.6, 1.0, "b"), _line(3, 1.0, 2.0, "c"), _line(4, 2.5, 3.5, "d e")]
    longer = [_line(1, 0.0, 1.0, "a b"), _line(2, 1.0, 2.0, "c"), _line(3, 2.5, 3.0, "d"), _line(4, 3.0, 3.5, "e")]
    marked = mark_split_groups(lines, longer, first_group=7)
    assert [line.get("split_group") for line in marked] == [7, 7, None, None]
