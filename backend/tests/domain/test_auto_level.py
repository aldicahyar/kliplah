"""Quiet parts of a clip and the music level that follows them (V24b)."""
import pytest

from app.domain.auto_level import auto_level_boost, auto_level_gain, quiet_parts

LOUD, LOW = -20.0, -45.0


def test_quiet_part_needs_a_full_second():
    assert quiet_parts([LOUD] * 10 + [LOW] * 9 + [LOUD] * 10, 2.9) == []
    assert quiet_parts([LOUD] * 10 + [LOW] * 10 + [LOUD] * 10, 3.0) == [(1.0, 2.0)]


def test_quiet_part_at_the_edges_reaches_the_edge():
    assert quiet_parts([LOW] * 12 + [LOUD] * 10 + [LOW] * 12, 3.43) == [(0.0, 1.2), (2.2, 3.43)]


def test_always_loud_silent_or_empty_has_no_quiet_part():
    assert quiet_parts([LOUD] * 50, 5.0) == []
    assert quiet_parts([-120.0] * 50, 5.0) == []
    assert quiet_parts([], 0.0) == []


def test_18_db_below_is_the_limit():
    assert quiet_parts([LOUD] * 50 + [LOUD - 17] * 20, 7.0) == []
    assert quiet_parts([LOUD] * 50 + [LOUD - 20] * 20, 7.0) == [(5.0, 7.0)]


def test_long_silence_does_not_lower_the_reference():
    levels = [LOUD] * 20 + [-90.0] * 200 + [LOUD - 15] * 20
    assert quiet_parts(levels, 24.0) == [(2.0, 22.0)]


def test_levels_that_end_past_the_clip_stay_inside_it():
    assert quiet_parts([LOUD] * 10 + [LOW] * 13, 2.25) == [(1.0, 2.25)]


@pytest.mark.parametrize(("quiet", "volume", "t", "gain"), [
    ([(5, 8)], 20, 4.9, 1.0), ([(5, 8)], 20, 5.25, 1.625), ([(5, 8)], 20, 5.5, 2.25), ([(5, 8)], 20, 7.7, 2.25),
    ([(5, 8)], 20, 7.85, 1.625), ([(5, 8)], 20, 8.0, 1.0), ([(0, 3)], 20, 0.0, 2.25), ([(17, 20)], 20, 19.9, 2.25),
    ([(5, 8)], 80, 6.0, 1.25), ([(5, 8)], 0, 6.0, 1.0), ([(5, 6)], 20, 5.5, 2.25), ([], 20, 6.0, 1.0)])
def test_gain(quiet, volume, t, gain):
    assert auto_level_gain(t, quiet, 20.0, auto_level_boost(volume)) == pytest.approx(gain, abs=1e-6)
