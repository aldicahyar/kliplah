"""Tests for the caption modes that support active-word emphasis (V19b)."""
import pytest

from app.domain.emphasis import emphasis_active, emphasis_supported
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
    assert not emphasis_active(_sub("highlight_word", "none", "pop"))
    assert emphasis_active(_sub("highlight_word", "none", "pop", highlight_scale=1.2))
    assert emphasis_active(_sub("highlight_word", "none", "pop", highlight_box={"enabled": True}))
    assert not emphasis_active(_sub("highlight_word", "word", "pop", highlight_scale=1.2))
