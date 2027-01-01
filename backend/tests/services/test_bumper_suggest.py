"""V23: complete cards made from the clip's own moments and words."""
import contextlib
import shutil

import pytest
from sqlmodel import Session

from app.core.errors import AppError
from app.db.tables import Clip
from app.domain.cover import FrameBase, cover_moment, normalize_cover
from app.domain.render_spec import bumper_dir, cover_dir
from app.pipeline.person_cutout import NoPersonFound
from app.services import bumper as bumper_svc
from app.services import bumper_suggest
from app.services.bumper_suggest import preset_sample, shorten, suggest_card
from app.services.cover_materials import Candidate, candidate_picture, write_candidates
from tests.bumper_world import card, install, install_moments, plain, read_clip
from tests.cover_world import FRAME, change_row, write_picture

LINES = [{"start": 0.0, "end": 3.0, "text": "Saya tidak pernah bilang begitu", "words": [], "source": "transcript"}]


@pytest.fixture
def moments(monkeypatch, engine, settings):
    install(monkeypatch, engine, settings)
    change_row(engine, cover=None, hook_text="Kenapa harga beras naik terus padahal panennya bagus", subtitles=LINES)
    return install_moments(monkeypatch)


@pytest.fixture
def suggest(engine, settings, moments):
    def run(preset, position="intro", current=None, *, in_clip_only=False):
        return suggest_card(engine, settings, "c1", position, preset, current, in_clip_only=in_clip_only)

    return run


@pytest.fixture
def add_candidates(engine, settings, moments):
    def add(*times):
        folder = cover_dir(read_clip(engine), settings)
        folder.mkdir(parents=True, exist_ok=True)
        found = [Candidate(f"{i:016x}", FrameBase.model_validate({**FRAME, "source_t": t}), (1920, 1080))
                 for i, t in enumerate(times)]
        write_candidates(folder, found)
        for candidate in found:
            write_picture(candidate_picture(folder, candidate.id), (480, 270))

    return add


def times(spec) -> list[float]:
    return [base.source_t for base in spec.pictures]


@pytest.mark.parametrize("text, expected", [
    ("pendek saja", "pendek saja"), ("satu dua, tiga", "satu dua"), ("Pneumonoultra", "Pneumonoult"), ("", ""),
])
def test_texts_are_cut_between_words(text, expected):
    assert shorten(text, 11 if text != "satu dua, tiga" else 10) == expected


def test_candidates_of_the_cover_are_used_first(suggest, add_candidates, moments):
    add_candidates(17.0, 12.0)
    assert times(suggest("belah_dua")) == [17.0, 12.0] and moments.reads == []


def test_cropped_candidates_are_skipped_by_bumper_suggest(engine, settings, suggest, moments):
    folder = cover_dir(read_clip(engine), settings)
    folder.mkdir(parents=True, exist_ok=True)
    cropped = Candidate(
        "aaaaaaaaaaaaaaaa",
        FrameBase.model_validate({**FRAME, "source_t": 17.0, "crop": {"x0": 0.2, "y0": 0.0, "x1": 0.8, "y1": 1.0}}),
        (1920, 1080),
    )
    uncropped = Candidate("bbbbbbbbbbbbbbbb", FrameBase.model_validate({**FRAME, "source_t": 12.0}), (1920, 1080))
    write_candidates(folder, [cropped, uncropped])
    for candidate in (cropped, uncropped):
        write_picture(candidate_picture(folder, candidate.id), (480, 270))
    found = times(suggest("belah_dua"))
    assert found[0] == 12.0 and 17.0 not in found and len(moments.reads) == 8


def test_missing_pictures_come_from_moments_with_a_face(suggest, add_candidates, moments):
    add_candidates(12.0)
    # 15 s of clip: moments every 1.875 s, from 0.9375 s on; the second piece starts at 40 s in the source.
    moments.faces = {16.562: 0.5, 42.188: 0.5}
    found = times(suggest("tiga_momen"))
    assert found[0] == 12.0 and sorted(found[1:]) == [16.562, 42.188], moments.reads
    assert len(moments.reads) == 8


def test_moments_are_looked_at_once(suggest, moments):
    suggest("foto_penuh")
    suggest("tiga_momen")
    assert len(moments.reads) == 8


def test_a_short_clip_still_gives_different_moments(suggest, engine):
    change_row(engine, pieces=[{"project_id": "p1", "start": 10.0, "end": 12.0}])
    assert len(set(times(suggest("kumpulan_momen", "outro")))) == 4


def test_pictures_keep_their_distance(suggest):
    found = sorted(t if t < 30 else t - 20 for t in times(suggest("kumpulan_momen", "outro")))
    assert min(b - a for a, b in zip(found, found[1:])) >= 1.5


def test_where_the_text_comes_from(suggest, engine):
    assert suggest("foto_penuh").text == "Kenapa harga beras naik terus padahal"
    assert suggest("part_dua", "outro").text == "Part 2 besok"
    change_row(engine, cover=normalize_cover({"base": FRAME, "text": "Pikir tiga kali"}))
    assert suggest("foto_penuh").text == "Pikir tiga kali"
    change_row(engine, cover=None, hook_text="")
    assert suggest("foto_penuh").text == ""


def test_card_cover_text_not_used_as_cover_text_seed(suggest, engine):
    subtitle = "Kutipan subtitle"
    change_row(
        engine,
        hook_text="Hook asli",
        subtitles=[{"start": 0.0, "end": 3.0, "text": subtitle, "words": [], "source": "transcript"}],
        cover=normalize_cover({"kind": "kartu", "preset": "kutipan", "pictures": [FRAME], "text": subtitle}),
    )
    assert suggest("foto_penuh").text == "Hook asli"
    current = card(preset="kutipan", pictures=[FRAME], text=subtitle)
    assert suggest("foto_penuh", current=current).text == "Hook asli"


def test_classic_cover_text_still_seeds_suggestions(suggest, engine):
    change_row(engine, hook_text="Hook asli", cover=normalize_cover({"base": FRAME, "text": "Judul klasik"}))
    assert suggest("foto_penuh").text == "Judul klasik"


def test_in_clip_only_replaces_only_trimmed_pictures_and_keeps_look(suggest, add_candidates, engine):
    add_candidates(17.0)
    outside = FrameBase.model_validate({**FRAME, "source_t": 30.0})
    current = card(preset="belah_dua", pictures=[FRAME, outside.model_dump()], color="#123456")
    new = suggest("belah_dua", current=current, in_clip_only=True)
    pieces = read_clip(engine).pieces
    assert new.pictures[0] == current.pictures[0]
    assert new.color == "#123456"
    assert isinstance(new.pictures[1], FrameBase) and cover_moment(new.pictures[1], pieces) is not None
    assert new.pictures[1] != outside


def test_default_keeps_out_of_clip_picture_for_bumper(suggest):
    outside = FrameBase.model_validate({**FRAME, "source_t": 30.0})
    current = card(preset="belah_dua", pictures=[FRAME, outside.model_dump()], color="#123456")
    new = suggest("belah_dua", current=current)
    assert new.pictures == current.pictures


def test_quotes_are_what_was_said_at_that_moment(suggest, add_candidates):
    add_candidates(12.0)
    assert suggest("kutipan").text == suggest("kotak_pesan").text == "Saya tidak pernah bilang begitu"
    add_candidates(18.0)
    assert suggest("kutipan").text == ""


def test_the_users_choices_stay(suggest):
    current = card(text="Kata saya sendiri", accent_word=2, color="#112233", duration=1.5, transition="potong",
                   small_text="kecil", font_family="Anton")
    new = suggest("belah_dua", current=current)
    assert (new.text, new.accent_word, new.color, new.duration, new.transition, new.small_text) == (
        "Kata saya sendiri", 2, "#112233", 1.5, "potong", "kecil")
    assert new.pictures[0] == current.pictures[0] and len(new.pictures) == 2 and new.font_family is None


def test_a_suggested_hook_does_not_become_a_quote(suggest, add_candidates):
    add_candidates(12.0)
    first = suggest("foto_penuh").model_copy(update={"accent_word": 5})
    quote = suggest("kutipan", current=first)
    assert quote.text == "Saya tidak pernah bilang begitu" and quote.accent_word is None


def test_an_accent_past_the_last_word_is_dropped(suggest):
    assert suggest("foto_penuh", current=plain(text="Dua kata", accent_word=3)).accent_word is None


def test_pictures_are_tried_until_one_shows_a_person(suggest, add_candidates, monkeypatch):
    add_candidates(17.0, 12.0)
    tried = []

    def alpha(picture, *_args):
        tried.append(1)
        if len(tried) < 2:
            raise NoPersonFound
        return picture[..., 0].astype("float32") + 1

    monkeypatch.setattr(bumper_svc, "person_alpha", alpha)
    assert times(suggest("stiker_orang")) == [12.0]


def test_a_clip_deleted_meanwhile_leaves_no_folder(suggest, engine, settings, monkeypatch):
    folder = bumper_dir(read_clip(engine), settings)
    planned = bumper_suggest._planned_moments

    def delete_first(*args):
        with Session(engine) as session:
            session.delete(session.get(Clip, "c1"))
            session.commit()
        shutil.rmtree(folder.parent, ignore_errors=True)
        return planned(*args)

    monkeypatch.setattr(bumper_suggest, "_planned_moments", delete_first)
    with contextlib.suppress(AppError):
        suggest("foto_penuh")
    assert not folder.parent.exists()


def test_nobody_anywhere(suggest, monkeypatch):
    def nobody(*_args):
        raise NoPersonFound

    monkeypatch.setattr(bumper_svc, "person_alpha", nobody)
    with pytest.raises(NoPersonFound):
        suggest("stiker_orang")


def test_a_preset_for_the_other_position(suggest):
    with pytest.raises(AppError):
        suggest("part_dua", "intro")


def test_the_example_is_made_once_and_always_has_words(engine, settings, moments):
    change_row(engine, hook_text="")
    first = preset_sample(engine, settings, "c1", "stiker_orang")
    assert first.is_file() and preset_sample(engine, settings, "c1", "stiker_orang") == first
