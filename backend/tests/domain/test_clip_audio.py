"""Tests for the clip's audio document (V17a Task 2)."""
import pytest
from pydantic import ValidationError

from app.core.errors import AppError
from app.domain.clip_audio import (
    has_audio_edits,
    next_clip_audio,
    normalize_audio,
    remap_audio,
    validate_audio,
)
from app.domain.timeline import Piece, output_duration

DEFAULTS = {"voice_volume": 100, "music_volume": 20, "sfx_volume": 80, "music": None, "sfx": []}


def sfx(sfx_id: str, start: float, **fields) -> dict:
    return {"id": sfx_id, "source": "builtin", "sound_id": "pop", "start": start, "volume": 100, "auto": False,
            **fields}


def music(**fields) -> dict:
    return {"asset_id": "m1", "start": 0.0, "end": None, "offset": 3.0, "fade_in": 0.5, "fade_out": 1.5,
            "auto_level": False, **fields}


def pieces(*spans: tuple[float, float], project: str = "p") -> list[Piece]:
    return [Piece(project_id=project, start=a, end=b) for a, b in spans]


def remap(audio: dict, new: list[Piece], old: list[Piece] | None = None) -> dict:
    return remap_audio(normalize_audio(audio), old or pieces((100, 130)), new, output_duration(new))


BASE = {"sfx": [sfx("a", 0.0), sfx("b", 2.0), sfx("c", 5.4), sfx("d", 20.0)]}


@pytest.mark.parametrize(("spans", "expected"), [
    ([(105.6, 130)], [0.0, 14.4]),
    ([(96, 130)], [0.0, 6.0, 9.4, 24.0]),
    ([(100, 108)], [0.0, 2.0, 5.4]),
    ([(100, 103), (108, 130)], [0.0, 2.0, 15.0]),
])
def test_remap_sfx(spans, expected):
    out = remap(BASE, pieces(*spans))
    assert [s["start"] for s in out["sfx"]] == pytest.approx(expected)


def test_remap_sfx_at_a_cut_belongs_to_the_piece_that_starts_there():
    out = remap({"sfx": [sfx("a", 5.0)]}, pieces((100, 105), (110, 120)), pieces((100, 105), (110, 130)))
    assert out["sfx"][0]["start"] == 5.0
    assert remap({"sfx": [sfx("a", 5.0)]}, pieces((100, 105)))["sfx"] == []


def test_remap_sfx_prefers_the_same_piece_when_a_moment_is_used_twice():
    old = pieces((100, 110), (100, 110))
    out = remap({"sfx": [sfx("a", 12.0)]}, pieces((100, 109), (100, 110)), old)
    assert out["sfx"][0]["start"] == 11.0


def test_remap_does_not_mix_projects():
    assert remap({"sfx": [sfx("a", 2.0)]}, pieces((100, 130), project="lain"))["sfx"] == []


def test_remap_music_whole_clip_keeps_null_end():
    assert remap({"music": music()}, pieces((105, 120)))["music"] == music()


def test_remap_music_clamps_end():
    assert remap({"music": music(start=2.0, end=20.0)}, pieces((100, 108)))["music"] == music(start=2.0)


def test_remap_music_too_short_becomes_whole_clip():
    assert remap({"music": music(start=7.5, end=20.0)}, pieces((100, 108)))["music"] == music()


def test_remap_music_inside_the_clip_does_not_move():
    assert remap({"music": music(start=2.0, end=6.0)}, pieces((103, 130)))["music"] == music(start=2.0, end=6.0)


def test_defaults_and_has_edits():
    assert normalize_audio({}) == DEFAULTS == normalize_audio(None)
    assert not has_audio_edits({}) and not has_audio_edits(None) and not has_audio_edits({"music_volume": 5})
    assert has_audio_edits({"voice_volume": 99}) and has_audio_edits(BASE) and has_audio_edits({"music": music()})


@pytest.mark.parametrize("bad", [
    {"voice_volume": 101}, {"voice_volume": -1}, {"voice_volume": 50.5}, {"voice_volume": True}, {"x": 1}, [], "audio",
    {"music": music(fade_in=5.1)}, {"music": music(offset=-1)}, {"music": music(asset_id="")},
    {"music": music(start=float("inf"))}, {"music": music(start=True)}, {"music": music(auto_level="ya")},
    {"sfx": [sfx("a", 1), sfx("a", 2)]}, {"sfx": [sfx(str(i), 1) for i in range(61)]},
    {"sfx": [sfx("a", float("nan"))]}, {"sfx": [sfx("a", 1, source="web")]}, {"sfx": [sfx("a", 1, volume=101)]},
    {"sfx": [sfx("", 1)]}, {"sfx": "banyak"},
])
def test_validate_rejects(bad):
    with pytest.raises((AppError, ValidationError)):
        validate_audio(bad, 30.0)


def test_validate_messages():
    with pytest.raises(AppError, match="Batas 60 efek suara per klip."):
        validate_audio({"sfx": [sfx(str(i), 1) for i in range(61)]}, 30.0)
    with pytest.raises(AppError, match="Id efek suara tidak boleh ganda."):
        validate_audio({"sfx": [sfx("a", 1), sfx("a", 2)]}, 30.0)


def test_validate_clamps_and_sorts():
    out = validate_audio({"sfx": [sfx("z", 99), sfx("b", 1.23456), sfx("a", 1.235)], "music": music(end=30.0)}, 30.0)
    assert [(s["id"], s["start"]) for s in out["sfx"]] == [("a", 1.235), ("b", 1.235), ("z", 29.9)]
    assert out["music"]["end"] is None


def test_next_clip_audio_returns_the_stored_value_when_nothing_changed():
    stored: dict = {}
    spans = (pieces((100, 130)), pieces((105, 130)))
    assert next_clip_audio(stored, {}, None, 30.0) is stored
    assert next_clip_audio(stored, {}, spans, 25.0) is stored
    assert next_clip_audio(stored, {"audio": DEFAULTS}, None, 30.0) is stored
    assert next_clip_audio(stored, {"audio": {"voice_volume": 50}}, None, 30.0)["voice_volume"] == 50


@pytest.mark.parametrize("old, new, start, expected", [
    # the moment was cut from the first piece; the second piece shows it too, but the effect was never there
    ([(100, 110), (100, 105)], [(100.5, 110), (100, 105)], 0.3, None),
    # overlapping pieces swapped: the effect follows its own piece
    ([(100, 110), (105, 115)], [(105, 115), (100, 110)], 7.0, 17.0),
])
def test_remap_sfx_never_jumps_into_another_piece(old, new, start, expected):
    out = remap({"sfx": [sfx("a", start)]}, pieces(*new), pieces(*old))
    assert [item["start"] for item in out["sfx"]] == ([] if expected is None else [expected])


def test_auto_level_is_off_for_old_documents_and_survives_a_trim():
    old = {"music": {"asset_id": "lagu"}}
    assert normalize_audio(old)["music"]["auto_level"] is False
    assert remap({"music": music(start=2.0, end=20.0, auto_level=True)}, pieces((100, 108)))["music"]["auto_level"]
