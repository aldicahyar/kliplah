"""V23b: what of an intro or outro goes into the collection."""
import logging

import pytest
from pydantic import ValidationError

from app.core.errors import AppError
from app.domain.bumper import DEFAULTS
from app.domain.bumper_saved import SavedCard, read_saved, to_saved
from tests.bumper_world import card, plain, teaser, video
from tests.cover_world import FRAME

UPLOAD = {"kind": "asset", "asset_id": "g1", "x": 0.2, "focus_y": 0.7, "zoom": 1.5}
LOOK = {"color": "#112233", "accent_color": "#445566", "font_family": "Anton", "duration": 1.5, "transition": "potong",
        "show_logo": True, "sound": {"source": "builtin", "sound_id": "ding", "volume": 40}}


def test_pictures_of_the_clip_leave_an_open_place():
    saved = to_saved(card(preset="tiga_momen", pictures=[FRAME, UPLOAD, FRAME]), "intro")
    assert saved.pictures[0] is None and saved.pictures[2] is None
    assert saved.pictures[1].model_dump() == UPLOAD


def test_words_of_an_intro_stay_with_their_clip():
    saved = to_saved(card(text="Kata orang", accent_word=1, small_text="kecil", **LOOK), "intro")
    assert (saved.text, saved.accent_word, saved.small_text) == ("", None, "")
    assert (saved.sound, saved.duration, saved.transition) == (
        None, DEFAULTS["duration"]["intro"], DEFAULTS["transition"],
    )
    kept = {"preset", "color", "accent_color", "font_family", "show_logo"}
    assert saved.model_dump(include=kept) == {
        "preset": "foto_penuh",
        "color": LOOK["color"],
        "accent_color": LOOK["accent_color"],
        "font_family": LOOK["font_family"],
        "show_logo": LOOK["show_logo"],
    }


def test_read_saved_purifies_legacy_intro_card():
    raw = {
        **card(duration=1.5, transition="potong", sound={"source": "builtin", "sound_id": "ding", "volume": 40})
        .model_dump(mode="json"),
        "pictures": [None],
        "text": "",
        "accent_word": None,
        "small_text": "",
    }
    saved = read_saved(raw, "intro")
    assert isinstance(saved, SavedCard)
    assert (saved.sound, saved.duration, saved.transition) == (
        None, DEFAULTS["duration"]["intro"], DEFAULTS["transition"],
    )


@pytest.mark.parametrize("preset", ["kutipan", "kotak_pesan", "polaroid"])  # a name stays when the preset changes
def test_the_name_of_a_speaker_stays_with_its_clip(preset):
    assert to_saved(card(preset=preset, small_text="Budi"), "intro").small_text == ""


def test_words_of_an_outro_are_kept():
    saved = to_saved(plain(text="Ikuti kanal ini", accent_word=1, small_text="setiap hari", **LOOK), "outro")
    assert (saved.text, saved.accent_word, saved.small_text) == ("Ikuti kanal ini", 1, "setiap hari")
    assert saved.model_dump(include=set(LOOK)) == LOOK


def test_a_video_is_kept_whole():
    assert to_saved(video(trim_start=1.5, x=0.2), "outro") == video(trim_start=1.5, x=0.2, volume=100)


def test_a_teaser_cannot_be_kept():
    with pytest.raises(AppError) as exc:
        to_saved(teaser(), "intro")
    assert exc.value.message == "Cuplikan berisi momen klip ini, jadi tidak bisa disimpan ke koleksi."


@pytest.mark.parametrize("spec, position", [(card(), "outro"), (plain(duration=5.0), "intro")])
def test_what_does_not_fit_the_position_is_refused(spec, position):
    with pytest.raises(ValidationError):
        to_saved(spec, position)


def test_what_was_kept_can_be_read_again():
    for spec, position in ((card(), "intro"), (plain(), "outro"), (video(), "intro")):
        saved = to_saved(spec, position)
        assert read_saved(saved.model_dump(mode="json"), position) == saved
    assert isinstance(read_saved(to_saved(card(), "intro").model_dump(mode="json"), "intro"), SavedCard)


@pytest.mark.parametrize("change", [
    {"preset": "sudah_dihapus"}, {"font_family": "Hilang"}, {"pictures": []}, {"kind": "lain"}, {"preset": "part_dua"},
])
def test_what_is_no_longer_valid_is_logged(change, caplog):
    raw = {**to_saved(card(), "intro").model_dump(mode="json"), **change}
    with caplog.at_level(logging.WARNING):
        assert read_saved(raw, "intro") is None
    assert caplog.records
