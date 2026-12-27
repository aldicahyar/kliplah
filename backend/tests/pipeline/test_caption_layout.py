"""Tests for shared font metrics, word timing, and caption line breaking (V15a)."""
import json

import pytest

from app.core.config import REPO_DIR
from app.core.models import SubtitleLine
from app.pipeline.caption_layout import (
    active_word_layout,
    balance_break_lines,
    break_lines,
    effective_words,
    shadow_offset,
    text_width,
    widest_active_row,
)
from scripts.export_font_metrics import compute_font_metrics

CASES = json.loads((REPO_DIR / "shared" / "caption_layout_cases.json").read_text(encoding="utf-8"))
BALANCE_CASES = json.loads((REPO_DIR / "shared" / "balance_wrap_cases.json").read_text(encoding="utf-8"))["cases"]
ACTIVE_CASES = json.loads((REPO_DIR / "shared" / "active_word_layout_cases.json").read_text(encoding="utf-8"))


def test_font_metrics_up_to_date():
    saved = json.loads((REPO_DIR / "shared" / "font_metrics.json").read_text(encoding="utf-8"))
    assert saved == compute_font_metrics()


@pytest.mark.parametrize("case", CASES["layout_cases"], ids=lambda c: c["name"])
def test_layout_cases(case):
    breaks = break_lines(
        case["words"],
        case["family"],
        case["size"],
        case["max_width"],
        case["glue"],
    )
    assert breaks == case["expected_breaks"]
    widths = [
        round(
            text_width(
                case["glue"].join(case["words"][i] for i in row),
                case["family"],
                case["size"],
            ),
            2,
        )
        for row in breaks
    ]
    assert widths == pytest.approx(case["expected_widths"], abs=0.01)


@pytest.mark.parametrize("case", CASES["effective_words_cases"], ids=lambda c: c["name"])
def test_effective_words_cases(case):
    line = SubtitleLine.model_validate(case["line"])
    got = effective_words(line, case["language"])
    assert [{"text": w.text, "start": round(w.start, 4), "end": round(w.end, 4)} for w in got] == case["expected"]


@pytest.mark.parametrize("case", BALANCE_CASES, ids=lambda c: c["name"])
def test_balance_break_lines_cases(case):
    got = balance_break_lines(
        case["tokens"],
        case["family"],
        case["size"],
        case["max_width"],
        case["glue"],
    )
    assert got == case["expected_rows"]


@pytest.mark.parametrize("case", ACTIVE_CASES["layout_cases"], ids=lambda c: c["name"])
def test_active_word_layout_cases(case):
    active = tuple(case["active"]) if case["active"] is not None else None
    hl_family = case.get("highlight_family")
    got = active_word_layout(
        case["rows"], case["family"], case["size"], case["anchor"], case["offset_y"], case["glue"],
        active, case["scale"], hl_family,
    )
    assert [[w.text for w in row] for row in got] == case["rows"]
    for got_row, want_row in zip(got, case["expected"], strict=True):
        for word, want in zip(got_row, want_row, strict=True):
            assert [word.cx, word.cy, word.width, word.scale] == pytest.approx(want, abs=0.01)
    if "expected_font" in case:
        exp_font = case["expected_font"]
        for r, got_row in enumerate(got):
            for i, word in enumerate(got_row):
                if active == (r, i) and exp_font is not None:
                    assert word.font is not None
                    assert [word.font.family, word.font.size] == exp_font
                else:
                    assert word.font is None


def test_scaled_row_never_leaves_caption_width():
    case = next(c for c in ACTIVE_CASES["layout_cases"] if c["name"] == "scaled_row_overflow")
    row = case["expected"][0]
    assert 1.0 < row[case["active"][1]][3] < case["scale"]
    assert row[0][0] - row[0][2] / 2 >= 60.0
    assert row[-1][0] + row[-1][2] / 2 <= 1020.0


@pytest.mark.parametrize("case", ACTIVE_CASES["widest_row_cases"], ids=lambda c: c["name"])
def test_widest_active_row_cases(case):
    got = widest_active_row(
        case["row"], case["family"], case["size"], case["glue"], case["scale"], case.get("highlight_family"),
    )
    assert got == pytest.approx(case["expected"], abs=0.01)


@pytest.mark.parametrize("case", ACTIVE_CASES["shadow_offset_cases"], ids=lambda c: str(c["distance"]))
def test_shadow_offset_cases(case):
    assert shadow_offset(case["distance"]) == case["expected"]
