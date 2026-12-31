"""Tests for the caption modes that support active-word emphasis (V19b)."""
import pytest

from app.domain.emphasis import (
    KEYWORD_SCALE_MAX,
    SCALE_MAX,
    active_scale,
    emphasis_active,
    emphasis_supported,
    highlight_family,
)
from app.domain.style import deep_merge, default_style


def _sub(mode: str, anim_mode: str, anim_type: str, **extra: object) -> dict:
    patch = {"mode": mode, "animation": {"mode": anim_mode, "type": anim_type}, **extra}
    return deep_merge(default_style()["subtitle"], patch)


@pytest.mark.parametrize(
    ("mode", "anim_mode", "anim_type", "expected"),
    [
        ("highlight_word", "none", "pop", True),
        ("highlight_word", "active", "pop", True),
        ("highlight_word", "active", "wiggle", True),
        ("highlight_word", "active", "sweep", False),
        ("highlight_word", "active", "dim", False),
        ("highlight_word", "word", "pop", False),
        ("line", "none", "pop", False),
        ("line", "active", "pop", False),
    ],
)
def test_emphasis_supported_modes(mode, anim_mode, anim_type, expected):
    assert emphasis_supported(_sub(mode, anim_mode, anim_type)) is expected


def test_emphasis_active_needs_scale_or_box():
    main = "Montserrat ExtraBold"
    assert not emphasis_active(_sub("highlight_word", "none", "pop"), main)
    assert emphasis_active(_sub("highlight_word", "none", "pop", highlight_scale=1.2), main)
    assert emphasis_active(_sub("highlight_word", "none", "pop", highlight_box={"enabled": True}), main)
    assert not emphasis_active(_sub("highlight_word", "word", "pop", highlight_scale=1.2), main)


def test_highlight_family():
    main = "Montserrat ExtraBold"
    assert highlight_family({}, main) is None
    assert highlight_family({"highlight_font": None}, main) is None
    assert highlight_family({"highlight_font": ""}, main) is None
    assert highlight_family({"highlight_font": main}, main) is None
    assert highlight_family({"highlight_font": "Lilita One"}, main) == "Lilita One"


@pytest.mark.parametrize(
    ("mode", "anim_mode", "anim_type", "expected"),
    [
        ("highlight_word", "none", "pop", True),
        ("highlight_word", "active", "pop", True),
        ("highlight_word", "active", "sweep", False),
        ("highlight_word", "word", "pop", False),
        ("line", "none", "pop", False),
    ],
)
def test_emphasis_active_with_second_font_only(mode, anim_mode, anim_type, expected):
    sub = _sub(mode, anim_mode, anim_type, highlight_scale=1.0, highlight_box={"enabled": False}, highlight_font="Lilita One")
    assert emphasis_active(sub, "Montserrat ExtraBold") is expected


def test_spoken_word_never_exceeds_its_own_limit():
    assert active_scale({"highlight_scale": 2.4}) == 1.6
    assert active_scale({"highlight_scale": 1.3}) == 1.3
    assert active_scale({}) == 1.0


def test_keyword_mode_has_no_active_word_emphasis():
    sub = _sub("keyword", "none", "pop", highlight_scale=2.0, highlight_box={"enabled": True},
               highlight_font="Lilita One")
    assert not emphasis_supported(sub)
    assert not emphasis_active(sub, "Montserrat ExtraBold")


def test_keyword_scale_limit_comes_from_the_shared_table():
    assert (SCALE_MAX, KEYWORD_SCALE_MAX) == (1.6, 2.4)
