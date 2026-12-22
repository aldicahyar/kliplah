"""Tests for the shared audio mix formulas (V17a Task 1)."""
import json

import pytest

from app.core.config import REPO_DIR
from app.domain.audio_mix import db_to_gain, music_state, sfx_gain, voice_gain_db
from scripts.export_audio_mix_cases import build_cases

CASES_PATH = REPO_DIR / "shared" / "audio_mix_cases.json"
MUSIC = dict(start=2.0, end=14.0, offset=7.25, fade_in=0.5, fade_out=1.5, song_duration=10.0)


@pytest.mark.parametrize(("lufs", "db"), [(-20.0, 6.0), (-10.0, -4.0), (-40.0, 18.0), (0.0, -12.0), (None, 0.0)])
def test_voice_gain_db(lufs, db):
    assert voice_gain_db(lufs) == pytest.approx(db)


@pytest.mark.parametrize(("t", "song_t", "gain"), [
    (2.0, 7.25, 0.0), (2.25, 7.5, 0.5), (4.5, 9.75, 1.0), (4.75, 7.25, 1.0), (13.25, 7.5, 0.5)])
def test_music_state(t, song_t, gain):
    assert music_state(t, **MUSIC) == pytest.approx((song_t, gain), abs=1e-6)


def test_music_state_outside():
    assert music_state(1.999, **MUSIC) is None
    assert music_state(14.0, **MUSIC) is None


def test_fade_longer_than_music():
    state = music_state(1.0, start=0.0, end=2.0, offset=0.0, fade_in=5.0, fade_out=5.0, song_duration=9.0)
    assert state is not None
    assert state[1] == pytest.approx(0.25)


def test_zero_fades_are_full_volume_at_both_ends():
    flat = {**MUSIC, "fade_in": 0.0, "fade_out": 0.0}
    assert music_state(2.0, **flat) == pytest.approx((7.25, 1.0))
    assert music_state(13.999, **flat)[1] == 1.0


def test_sfx_gain_and_db_to_gain():
    assert sfx_gain(80, 50) == pytest.approx(0.4)
    assert db_to_gain(6.0) == pytest.approx(1.995262, abs=1e-6)


def test_fixture_is_current():
    assert json.loads(CASES_PATH.read_text(encoding="utf-8")) == build_cases()


def test_fixture_covers_the_edges():
    cases = build_cases()
    assert len(cases["voice"]) >= 5
    assert len(cases["music"]) >= 24
    assert len(cases["sfx"]) >= 6
    assert any(c["expected"] is None for c in cases["music"])
