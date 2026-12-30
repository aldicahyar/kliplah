"""V22: texts and a picture prompt that are suggested for a cover."""
from functools import partial

import pytest
from sqlmodel import Session

from app.core.errors import AppError
from app.db.tables import Clip
from app.providers.llm import LLMUnavailable
from app.services.cover_texts import stored_image_prompt, stored_texts, write_image_prompt, write_texts
from tests.cover_world import FakeLLM, add_cover_clip, add_words, change_row, suggested_texts

UNREACHABLE = "AI tidak bisa dihubungi. Tulis teksnya sendiri, atau coba lagi."
NOTHING_FITS = "AI belum menemukan teks yang cocok. Tulis sendiri, atau coba lagi."
NO_WORDS = "Klip ini belum punya teks untuk diolah AI. Tulis sendiri teksnya."


@pytest.fixture
def change(engine, settings):
    add_cover_clip(engine, settings)
    return partial(change_row, engine)


@pytest.fixture
def spoken(engine, change):
    add_words(engine)


@pytest.fixture
def suggest(engine, settings, spoken):
    def run(*replies):
        llm = FakeLLM(*replies)
        write_texts(engine, settings, "c1", llm=llm)
        with Session(engine) as s:
            return stored_texts(s.get(Clip, "c1"), settings), llm

    return run


def test_new_texts_come_first_and_old_ones_are_not_repeated(suggest):
    texts, llm = suggest({"main": ["Pilihan nomor 1", "Beras makin mahal!", "harga beras", "Naik 20 persen", "Pilihan nomor 2"],
                          "small": ["Podcast bisnis"]})
    assert (texts.main, texts.small, texts.note) == (
        ["Pilihan nomor 1", "Naik 20 persen", "Pilihan nomor 2"], ["Podcast bisnis"], None)
    assert "Jadi begini ceritanya dulu ya" in llm.prompts[0]
    texts, _ = suggest({"main": ["PILIHAN NOMOR 1", "Beras lagi", "Beras terus", "Beras habis"], "small": ["podcast bisnis"]})
    assert texts.main == ["Beras lagi", "Beras terus", "Beras habis", "Pilihan nomor 1", "Naik 20 persen", "Pilihan nomor 2"]
    assert texts.small == ["Podcast bisnis"]


def test_nine_main_and_six_small_texts_are_kept(suggest):
    for start in (0, 5, 10):
        texts, _ = suggest(suggested_texts(start, tuple(f"Kecil {n}" for n in range(start, start + 3))))
    assert texts.main == [f"Pilihan nomor {n}" for n in (10, 11, 12, 13, 14, 5, 6, 7, 8)]
    assert texts.small == [f"Kecil {n}" for n in (10, 11, 12, 5, 6, 7)]


def test_unreachable_ai_leaves_a_note_and_the_first_words(suggest):
    texts, _ = suggest(LLMUnavailable("mati"))
    assert (texts.main, texts.note) == (["Kenapa harga beras naik"], UNREACHABLE)
    texts, _ = suggest(suggested_texts(0))
    assert texts.note is None and texts.main[-1] == "Kenapa harga beras naik"


def test_nothing_that_fits_leaves_a_note(suggest):
    texts, llm = suggest({"main": ["Satu"], "small": ["Podcast bisnis"]}, {"main": [], "small": []})
    assert (texts.main, texts.small, texts.note) == (["Kenapa harga beras naik"], ["Podcast bisnis"], NOTHING_FITS)
    assert len(llm.prompts) == 2


def test_clip_without_words_does_not_ask_the_ai(suggest, change):
    change(subtitles=[])
    texts, llm = suggest()
    assert (texts.main, texts.note, llm.prompts) == ([], NO_WORDS, [])


def test_texts_before_anything_was_written(engine, settings, change):
    with Session(engine) as s:
        clip = s.get(Clip, "c1")
        texts = stored_texts(clip, settings)
        assert (texts.main, texts.small, texts.note) == ([], [], None)
        assert stored_image_prompt(clip, settings) is None


def test_image_prompt_follows_the_shape_of_the_clip(engine, settings, spoken, change):
    write_image_prompt(engine, settings, "c1", llm=FakeLLM({"scene": "A market stall"}))
    for aspect in ("9:16", "16:9"):
        change(aspect=aspect)
        with Session(engine) as s:
            prompt = stored_image_prompt(s.get(Clip, "c1"), settings)
        assert prompt.startswith("A market stall. Natural photo look") and prompt.endswith(f"Aspect ratio {aspect}.")


@pytest.mark.parametrize("replies", [(LLMUnavailable("mati"),), ({"scene": ""}, {"scene": ""})])
def test_image_prompt_that_fails(engine, settings, spoken, replies):
    with pytest.raises(AppError) as exc:
        write_image_prompt(engine, settings, "c1", llm=FakeLLM(*replies))
    assert exc.value.message == "Prompt gambar gagal dibuat. Coba lagi."


def test_image_prompt_of_a_clip_without_words(engine, settings, change):
    change(subtitles=[])
    with pytest.raises(AppError) as exc:
        write_image_prompt(engine, settings, "c1", llm=FakeLLM())
    assert exc.value.message == "Klip ini belum punya teks untuk diolah AI."
