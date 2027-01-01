"""Verify ``shared/title_panel_cases.json`` stays in sync with the Python V25c math."""
import json
from dataclasses import asdict

import pytest

from app.core.config import REPO_DIR
from app.domain.canvas import CANVASES, picture_canvas
from app.domain.corner_places import CornerInput, CornerPlaces, corner_places, name_floor
from app.domain.framing import PixelRect, area_cut
from app.domain.name_label import name_label_layout, named_spans
from app.domain.person_name import PersonName
from app.domain.title_panel import title_panel_layout
from app.pipeline.text_box import BoxRect

CASES_PATH = REPO_DIR / "shared" / "title_panel_cases.json"


def _cases() -> dict:
    return json.loads(CASES_PATH.read_text(encoding="utf-8"))


def test_rows_cases_match() -> None:
    for case in _cases()["rows"]:
        got = title_panel_layout(
            case["title"], case["panel"], CANVASES[case["aspect"]], case["language"], case["has_marks"]
        )
        assert got is not None
        exp = case["expected"]
        assert (got.size, got.height) == (exp["size"], exp["height"])
        assert got.row_step == pytest.approx(exp["row_step"], abs=1e-6)
        assert len(got.rows) == len(exp["rows"])
        for row, exp_row in zip(got.rows, exp["rows"]):
            assert (row.text, row.first_char, row.accent) == (exp_row["text"], exp_row["first_char"], exp_row["accent"])
            assert row.center_y == pytest.approx(exp_row["center_y"], abs=1e-6)


def test_cuts_cases_match() -> None:
    for case in _cases()["cuts"]:
        got = area_cut(PixelRect(**case["window"]), PixelRect(**case["bounds"]), case["out_w"], case["out_h"])
        assert asdict(got) == case["expected"]


def test_labels_cases_match() -> None:
    for case in _cases()["labels"]:
        got = name_label_layout(
            PersonName(**case["person"]), case["style"], BoxRect(**case["region"]), case["min_y"]
        )
        exp = case["expected"]
        assert (got.size, got.role_size, got.pad_h, got.pad_v) == (
            exp["size"], exp["role_size"], exp["pad_h"], exp["pad_v"]
        )
        for field in ("x", "y", "w", "h"):
            assert getattr(got.rect, field) == pytest.approx(exp["rect"][field], abs=1e-6)


def test_corners_cases_match() -> None:
    for case in _cases()["corners"]:
        src = tuple(case["source_size"]) if case["source_size"] is not None else None
        got = corner_places(CornerInput(
            canvas=CANVASES[case["aspect"]],
            panel_height=case["panel_height"],
            has_names=case["has_names"],
            title_bottom=case["title_bottom"],
            source_size=src,
            logo_anchor=case["logo_anchor"],
            logo_height=case["logo_height"],
        ))
        exp = case["expected"]
        assert got.logo_top == exp["logo_top"]
        assert got.first_name_min_y == pytest.approx(exp["first_name_min_y"], abs=1e-6)
        if exp["source"] is None:
            assert got.source is None
        else:
            assert got.source is not None
            assert list(got.source) == pytest.approx(exp["source"], abs=1e-6)


def test_name_floor_cases_match() -> None:
    for case in _cases()["name_floors"]:
        source = tuple(case["source"]) if case["source"] is not None else None
        size = tuple(case["source_size"]) if case["source_size"] is not None else None
        places = CornerPlaces(logo_top=414, source=source, first_name_min_y=case["first_name_min_y"])
        got = name_floor(places, size, [BoxRect(**label) for label in case["labels"]])
        assert got == pytest.approx(case["expected"], abs=1e-6)


def test_spans_cases_match() -> None:
    for case in _cases()["spans"]:
        canvas = CANVASES[case["aspect"]]
        area = picture_canvas(canvas, case["panel_height"])
        got = named_spans(case["segments"], canvas, area)
        assert len(got) == len(case["expected"])
        for span, exp in zip(got, case["expected"]):
            assert (span.start, span.end, span.is_first) == (exp["start"], exp["end"], exp["is_first"])
            assert span.person.model_dump() == exp["person"]
            for field in ("x", "y", "w", "h"):
                assert getattr(span.region, field) == pytest.approx(exp["region"][field], abs=1e-6)
