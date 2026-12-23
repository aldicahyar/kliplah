"""Tests for shared vector text box geometry (V19a)."""
import json

import pytest

from app.core.config import REPO_DIR
from app.pipeline.caption_layout import line_height
from app.pipeline.text_box import TextRow, box_contours, text_box_rects, union_bounds

BOX_CASES = json.loads((REPO_DIR / "shared" / "text_box_cases.json").read_text(encoding="utf-8"))["cases"]
LAYOUT_CASES = json.loads((REPO_DIR / "shared" / "caption_layout_cases.json").read_text(encoding="utf-8"))


@pytest.mark.parametrize("case", BOX_CASES, ids=lambda c: c["name"])
def test_text_box_cases_match_shared_fixture(case):
    rows = [TextRow(text=r["text"], size=r["size"], center_y=r["center_y"]) for r in case["rows"]]
    rects = text_box_rects(
        rows,
        case["family"],
        case["padding"],
        case["width_mode"],
        case["center_x"],
    )
    got_rects = [
        {
            "x": round(r.x, 3) + 0.0,
            "y": round(r.y, 3) + 0.0,
            "w": round(r.w, 3) + 0.0,
            "h": round(r.h, 3) + 0.0,
        }
        for r in rects
    ]
    assert got_rects == case["expected_rects"]

    contours = box_contours(rects, case["radius"], case["filled"], case["outline_width"])
    got_contours = [[list(cmd) for cmd in contour] for contour in contours]
    assert got_contours == case["expected_contours"]

    bounds = union_bounds(rects)
    assert bounds.x == pytest.approx(min(r.x for r in rects))
    assert bounds.y == pytest.approx(min(r.y for r in rects))
    assert bounds.x + bounds.w == pytest.approx(max(r.x + r.w for r in rects))
    assert bounds.y + bounds.h == pytest.approx(max(r.y + r.h for r in rects))


def test_text_box_empty_returns_empty():
    assert text_box_rects([], "Montserrat ExtraBold", 16, "text") == []
    assert text_box_rects([], "Montserrat ExtraBold", 16, "full") == []
    assert box_contours([], 12, True, 4) == []


@pytest.mark.parametrize("case", LAYOUT_CASES["line_height_cases"], ids=lambda c: c["name"])
def test_line_height_cases_match_shared_fixture(case):
    assert round(line_height(case["family"], case["size"]), 3) == case["expected"]
