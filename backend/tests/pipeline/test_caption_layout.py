"""Tests for shared font metrics, word timing, and caption line breaking (V15a)."""
import json

import pytest

from app.core.config import REPO_DIR
from app.core.models import SubtitleLine
from app.pipeline.caption_layout import balance_break_lines, break_lines, effective_words, text_width
from scripts.export_font_metrics import compute_font_metrics

CASES = json.loads((REPO_DIR / "shared" / "caption_layout_cases.json").read_text(encoding="utf-8"))
BALANCE_CASES = json.loads((REPO_DIR / "shared" / "balance_wrap_cases.json").read_text(encoding="utf-8"))["cases"]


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
