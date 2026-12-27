"""Tests for shared text glow config and spread math (V19c Task 2)."""
import pytest

from app.domain.text_glow import SIZE_MAX, SIZE_MIN, SOFTNESS_MAX, glow_spread


@pytest.mark.parametrize(("size", "expected"), [(4, 3), (12, 10), (24, 19)])
def test_glow_spread(size, expected):
    assert glow_spread(size) == expected


def test_glow_bounds_constants():
    assert (SIZE_MIN, SIZE_MAX, SOFTNESS_MAX) == (4, 24, 20)
