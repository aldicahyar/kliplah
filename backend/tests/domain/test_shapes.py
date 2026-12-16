import json
from pathlib import Path

import pytest

from app.domain.shapes import (
    HOLLOW_KINDS,
    SHAPE_DEFAULTS,
    SHAPE_KINDS,
    ass_drawing,
    shape_contours,
)
from app.pipeline.ass_v2 import _arrow_polygon

REPO_ROOT = Path(__file__).resolve().parents[3]
SHAPES_TABLE = json.loads((REPO_ROOT / "shared" / "shapes.json").read_text(encoding="utf-8"))
_SHAPE_CASE_DATA = json.loads((REPO_ROOT / "shared" / "shape_cases.json").read_text(encoding="utf-8"))
SHAPE_CASES = _SHAPE_CASE_DATA["cases"]
LEGACY_ARROW_CASES = _SHAPE_CASE_DATA["legacy_arrows"]


def _signed_area(contour: list[tuple]) -> float:
    pts = [(cmd[1], cmd[2]) for cmd in contour if cmd[0] in ("m", "l")]
    if len(pts) < 3:
        return 0.0
    area = 0.0
    for (x0, y0), (x1, y1) in zip(pts, pts[1:] + [pts[0]]):
        area += x0 * y1 - x1 * y0
    return area


def test_defaults_match_shared_table():
    assert set(SHAPE_KINDS) == {"rect", "ellipse", "line", "arrow", "check", "cross", "star"}
    assert set(HOLLOW_KINDS) == {"rect", "ellipse"}
    assert SHAPE_DEFAULTS == SHAPES_TABLE["defaults"]


@pytest.mark.parametrize("case", SHAPE_CASES, ids=lambda c: c["name"])
def test_contours_match_fixture(case: dict):
    actual = shape_contours(
        case["kind"],
        case["w"],
        case["h"],
        hollow=case["hollow"],
        outline_width=case["outline_width"],
    )
    expected = [[tuple(cmd) for cmd in c] for c in case["contours"]]
    assert actual == expected


def test_fixture_has_all_expected_cases():
    assert len(SHAPE_CASES) == len(SHAPE_KINDS) * 3 + len(HOLLOW_KINDS) * 2 * 3


def test_rect_hollow_has_reversed_inner():
    contours = shape_contours("rect", 400, 260, hollow=True, outline_width=10)
    assert len(contours) == 2
    outer, inner = contours
    assert _signed_area(outer) > 0
    assert _signed_area(inner) < 0
    xs = [cmd[1] for cmd in inner]
    ys = [cmd[2] for cmd in inner]
    assert min(xs) == 10 and max(xs) == 390
    assert min(ys) == 10 and max(ys) == 250


def test_ellipse_uses_four_beziers():
    contours = shape_contours("ellipse", 320, 320, hollow=False, outline_width=0)
    assert len(contours) == 1
    c = contours[0]
    assert c[0][0] == "m"
    beziers = [cmd for cmd in c if cmd[0] == "b"]
    assert len(beziers) == 4

    hollow = shape_contours("ellipse", 320, 320, hollow=True, outline_width=10)
    assert len(hollow) == 2
    assert len([cmd for cmd in hollow[1] if cmd[0] == "b"]) == 4


def test_contours_inside_box():
    for kind in SHAPE_KINDS:
        for w, h in ((400, 260), (100, 300), (500, 40)):
            for hollow in (False, True) if kind in HOLLOW_KINDS else (False,):
                ow = 10 if hollow else 0
                for contour in shape_contours(kind, w, h, hollow=hollow, outline_width=ow):
                    for cmd in contour:
                        op, *nums = cmd
                        assert all(isinstance(n, int) for n in nums)
                        for idx in range(0, len(nums), 2):
                            assert 0 <= nums[idx] <= w
                            assert 0 <= nums[idx + 1] <= h


@pytest.mark.parametrize("kind", ["line", "arrow", "check", "cross", "star"])
def test_hollow_rejected_for_non_box_kinds(kind: str):
    with pytest.raises(ValueError):
        shape_contours(kind, 200, 200, hollow=True, outline_width=6)


def test_ass_drawing_format():
    rect_drawing = ass_drawing(shape_contours("rect", 100, 50, hollow=False, outline_width=0))
    assert rect_drawing == "m 0 0 l 100 0 100 50 0 50"


def test_legacy_arrow_cases_match_arrow_polygon():
    assert len(LEGACY_ARROW_CASES) > 0
    for item in LEGACY_ARROW_CASES:
        assert item["ass"] == _arrow_polygon(item["height"])

    ellipse_drawing = ass_drawing(shape_contours("ellipse", 100, 100, hollow=False, outline_width=0))
    assert ellipse_drawing.startswith("m 50 0 b ")
    tokens = ellipse_drawing.split()
    assert tokens.count("m") == 1
    assert tokens.count("b") == 1
    # 1 m (2 coords) + 4 b (24 coords) = 2 + 24 + 2 cmd tokens = 28 tokens
    assert len(tokens) == 28
