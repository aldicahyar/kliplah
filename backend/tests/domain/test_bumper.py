"""V23: what an intro or outro may contain, whether it can be made, and where a teaser starts."""
import json
import math

import pytest
from pydantic import ValidationError

from app.core.config import REPO_DIR
from app.domain.bumper import (
    LIMITS,
    TeaserBumper,
    bumper_frames,
    bumper_state,
    normalize_bumpers,
    presets,
    read_bumpers,
    teaser_start,
    total_duration,
)
from app.domain.fonts import load_fonts

CASES = json.loads((REPO_DIR / "shared" / "bumper_cases.json").read_text(encoding="utf-8"))["teaser_start"]
FRAME = {"kind": "frame", "project_id": "p", "source_t": 12.0}
PLAIN = {"kind": "kartu", "duration": 2.0, "preset": "polos_warna", "pictures": []}
PHOTO = {**PLAIN, "preset": "foto_penuh", "pictures": [FRAME]}
END_CARD = {**PLAIN, "preset": "tonton_lengkap", "pictures": [FRAME]}
VIDEO = {"kind": "video", "duration": 2.0, "asset_id": "v1"}
TEASER = {"kind": "cuplikan", "duration": 2.0, "project_id": "p", "source_t": 12.0}
PIECES = [{"project_id": "p", "start": 10.0, "end": 20.0}]
NEEDS_PERSON = {"stiker_orang", "teks_belakang", "part_dua"}
PICTURES = {"belah_dua": 2, "tiga_momen": 3, "kumpulan_momen": 4, "polos_warna": 0}
OUTRO_ONLY = {"tonton_lengkap", "part_dua", "kumpulan_momen"}
PLAIN_CARDS = {"polos_warna", "polos_buram"}


def intro(spec: dict) -> dict:
    return normalize_bumpers({"intro": spec})["intro"]


def test_nothing_chosen_is_stored_as_nothing():
    assert normalize_bumpers(None) is None
    assert normalize_bumpers({"intro": None, "outro": None}) is None
    assert normalize_bumpers({}) is None
    assert read_bumpers(None).intro is None


def test_defaults_are_filled_in_and_stay_the_same():
    once = normalize_bumpers({"intro": PHOTO, "outro": {**VIDEO, "duration": 4.0}})
    assert once["intro"] == {
        "kind": "kartu", "duration": 2.0, "transition": "fade", "preset": "foto_penuh",
        "pictures": [{**FRAME, "x": None, "focus_y": None, "zoom": 1.0, "face": None}],
        "text": "", "small_text": "", "font_family": None, "color": None, "accent_color": None, "accent_word": None,
        "show_logo": False, "sound": None,
    }
    assert normalize_bumpers(once) == once


@pytest.mark.parametrize("position, volume", [("intro", 0), ("outro", 100)])
def test_video_sound_starts_off_before_the_clip_and_on_after_it(position, volume):
    assert normalize_bumpers({position: VIDEO})[position]["volume"] == volume
    assert normalize_bumpers({position: {**VIDEO, "volume": 40}})[position]["volume"] == 40


@pytest.mark.parametrize("bumpers", [
    {"intro": {**PLAIN, "duration": 3.1}}, {"outro": {**PLAIN, "duration": 5.1}}, {"intro": {**PLAIN, "duration": 0.9}},
    {"intro": {**PLAIN, "duration": 1.25}}, {"intro": {**PLAIN, "duration": True}},
    {"intro": {**PLAIN, "duration": math.nan}}, {"intro": {**PLAIN, "duration": math.inf}},
    {"intro": {**PLAIN, "text": "a" * 41}}, {"intro": {**PLAIN, "small_text": "a" * 51}},
    {"intro": {**PLAIN, "preset": "lain"}}, {"outro": PHOTO}, {"intro": END_CARD}, {"outro": TEASER},
    {"intro": {**PHOTO, "pictures": [FRAME, FRAME]}}, {"intro": {**PLAIN, "pictures": [FRAME]}},
    {"intro": {**PLAIN, "warna": 1}}, {"tengah": PLAIN}, {"intro": {**PLAIN, "font_family": "Arial"}},
    {"intro": {**PLAIN, "color": "merah"}}, {"intro": {**PLAIN, "accent_word": -1}},
    {"intro": {**PLAIN, "transition": "geser"}}, {"intro": {**VIDEO, "volume": 101}}, {"intro": {**VIDEO, "volume": True}},
    {"intro": {**VIDEO, "trim_start": -1}}, {"intro": {**VIDEO, "x": 1.1}}, {"intro": {**VIDEO, "asset_id": ""}},
    {"intro": {**TEASER, "source_t": math.nan}}, {"intro": {**PLAIN, "kind": "gambar"}},
    {"intro": {**PLAIN, "sound": {"source": "url", "sound_id": "a"}}},
])
def test_bad_values_are_refused(bumpers):
    with pytest.raises(ValidationError):
        normalize_bumpers(bumpers)


def test_missing_pictures_are_named():
    with pytest.raises(ValidationError, match="Preset ini butuh 3 gambar."):
        normalize_bumpers({"intro": {**PLAIN, "preset": "tiga_momen", "pictures": [FRAME]}})


def test_text_is_tidied_and_the_sound_gets_its_usual_volume():
    card = intro({**PLAIN, "text": " Halo \n semua ", "sound": {"source": "builtin", "sound_id": "whoosh"}})
    assert card["text"] == "Halo semua"
    assert card["sound"]["volume"] == 100


@pytest.mark.parametrize("font", [font.family for font in load_fonts()])
def test_every_bundled_font_can_be_used(font):
    assert intro({**PLAIN, "font_family": font})["font_family"] == font


@pytest.mark.parametrize("case", CASES, ids=[case["name"] for case in CASES])
def test_teaser_start_matches_the_shared_cases(case):
    spec = TeaserBumper.model_validate(case["spec"])
    assert teaser_start(spec, case["pieces"]) == case["start"]
    assert bumper_state(spec, case["pieces"]) == ("needs_moment" if case["start"] is None else "ok")


def test_cards_stay_usable_when_their_moment_is_trimmed_away():
    card = read_bumpers({"intro": {**PHOTO, "pictures": [{**FRAME, "source_t": 50.0}]}}).intro
    assert bumper_state(card, PIECES) == "ok"
    assert bumper_state(None, PIECES) == "none"


def test_lengths_in_frames_and_in_total():
    bumpers = read_bumpers({"intro": {**PLAIN, "duration": 2.3}, "outro": {**PLAIN, "duration": 3.0}})
    assert bumper_frames(bumpers.intro) == 69
    assert total_duration(45.3, bumpers) == pytest.approx(50.6)
    assert total_duration(45.3, read_bumpers(None)) == pytest.approx(45.3)


def test_preset_table():
    table = presets()
    assert len(table) == 17
    assert {id_ for id_, preset in table.items() if preset.needs_person} == NEEDS_PERSON
    assert {id_: preset.pictures for id_, preset in table.items() if preset.pictures != 1} == PICTURES
    assert {id_ for id_, preset in table.items() if preset.positions == ("outro",)} == OUTRO_ONLY
    assert {id_ for id_, preset in table.items() if preset.positions == ("intro", "outro")} == PLAIN_CARDS
    families = {font.family for font in load_fonts()}
    assert {font for preset in table.values() for font in (preset.font_family, preset.small_font)} <= families
    assert (table["polaroid"].font_family, table["polaroid"].small_font) == ("Lilita One", "Caveat Brush")
    assert (table["dua_warna"].font_family, table["majalah"].font_family) == ("Bebas Neue", "DM Serif Display Italic")
    assert {id_: table[id_].default_text for id_ in OUTRO_ONLY} == {
        "tonton_lengkap": "Tonton lengkapnya", "part_dua": "Part 2 besok", "kumpulan_momen": "Masih banyak lagi"}
    assert (LIMITS["text"], LIMITS["small_text"], LIMITS["fade_s"]) == (40, 50, 0.3)
