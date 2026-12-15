"""Tests for shared text animation table and evaluator (V15a)."""
import json

import pytest

from app.core.config import REPO_DIR
from app.domain.text_animation import (
    ACTIVE_TYPES,
    IN_TYPES,
    OUT_TYPES,
    WORD_TYPES,
    fit_in_out,
    state_at,
)

CASES_DATA = json.loads((REPO_DIR / "shared" / "text_animation_cases.json").read_text(encoding="utf-8"))


def test_type_lists():
    assert WORD_TYPES == (
        "pop",
        "bounce",
        "fade",
        "rise",
        "drop",
        "slide_left",
        "slide_right",
        "zoom",
        "blur",
        "typewriter",
    )
    assert ACTIVE_TYPES == (
        "pop",
        "bounce",
        "zoom",
        "rise",
        "wiggle",
        "sweep",
        "dim",
    )
    assert IN_TYPES == (
        "none",
        "fade",
        "pop",
        "bounce",
        "rise",
        "drop",
        "slide_left",
        "slide_right",
        "zoom",
        "typewriter",
    )
    assert OUT_TYPES == (
        "none",
        "fade",
        "drop",
        "slide_left",
        "slide_right",
        "zoom",
    )


@pytest.mark.parametrize("case", CASES_DATA["cases"], ids=lambda c: c["name"])
def test_cases_match_fixture(case):
    st = state_at(
        case["kind"],
        case["type"],
        case["t"],
        chars=case["chars"],
        gap=case["gap"],
    )
    exp = case["expected"]
    assert st.scale == pytest.approx(exp["scale"], abs=1e-4)
    assert st.dx == pytest.approx(exp["dx"], abs=1e-4)
    assert st.dy == pytest.approx(exp["dy"], abs=1e-4)
    assert st.rotate == pytest.approx(exp["rotate"], abs=1e-4)
    assert st.opacity == pytest.approx(exp["opacity"], abs=1e-4)
    assert st.blur == pytest.approx(exp["blur"], abs=1e-4)
    assert st.chars == exp["chars"]
    if exp["sweep"] is None:
        assert st.sweep is None
    else:
        assert st.sweep == pytest.approx(exp["sweep"], abs=1e-4)


@pytest.mark.parametrize("case", CASES_DATA["fit_in_out"], ids=lambda c: c["name"])
def test_fit_in_out_fixture(case):
    d_in, d_out = fit_in_out(case["shown"], case["in_type"], case["out_type"], case["in_chars"])
    assert d_in == pytest.approx(case["expected"][0], abs=1e-4)
    assert d_out == pytest.approx(case["expected"][1], abs=1e-4)
    assert d_in + d_out <= case["shown"] + 1e-6
