"""V22: which AI suggestions are good enough for a cover, and what replaces them."""
import json

import pytest

from app.pipeline.cover_texts import (
    MAIN_RULES,
    SMALL_RULES,
    CoverTexts,
    fallback_text,
    image_prompt,
    pick_texts,
    text_key,
    write_cover_texts,
    write_scene,
)
from app.providers.llm import LLMUnavailable


class FakeLLM:
    """Answers with ``replies`` in order; an exception is raised instead."""

    def __init__(self, *replies):
        self.replies = list(replies)
        self.prompts: list[str] = []

    def complete_json(self, prompt, schema):
        self.prompts.append(prompt)
        reply = self.replies.pop(0)
        if isinstance(reply, Exception):
            raise reply
        return reply if isinstance(reply, str) else json.dumps(reply)


def _main(*texts, forbidden=(), language="id", limit=9) -> list[str]:
    return pick_texts(list(texts), MAIN_RULES, {text_key(t) for t in forbidden}, language, limit)


def _small(*texts) -> list[str]:
    return pick_texts(list(texts), SMALL_RULES, set(), "id", 9)


def test_key_ignores_case_and_punctuation():
    assert text_key("  Gaji 10 Juta,\nHabis! ") == text_key("gaji 10 juta habis") == "gaji 10 juta habis"


@pytest.mark.parametrize("text", [
    "Gaji 10 juta habis", "Dua kata", "Modal nol rupiah!", "Kenapa Jum'at sepi?", "Untung 50% sehari",
])
def test_good_main_texts(text):
    assert _main(text) == [text]


@pytest.mark.parametrize("text", [
    "Satu", "Ini lima kata yang panjang", "Superkalifragilistik ekspialidosus sekali yaa", "", "   ",
    "Gaji habis 🔥", '"Gaji habis"', "“Gaji habis”", "‘Gaji’ habis", "'Gaji habis'", "Gaji #habis", "Gaji habis!!", "Gaji! Habis!",
])
def test_rejected_main_texts(text):
    assert _main(text) == []


def test_not_strings_and_not_a_list():
    assert _main(None, 5, ["Gaji habis"], {"a": 1}, "Gaji habis") == ["Gaji habis"]
    assert pick_texts("Gaji habis", MAIN_RULES, set(), "id", 9) == []
    assert pick_texts(None, MAIN_RULES, set(), "id", 9) == []


def test_small_texts_have_their_own_limits():
    assert _small("Satu", "Satu dua tiga empat lima enam") == ["Satu", "Satu dua tiga empat lima enam"]
    assert _small("Satu dua tiga empat lima enam tujuh", "x" * 51) == []


def test_repeats_and_known_texts_are_left_out():
    assert _main("Gaji habis", "GAJI HABIS!", "Modal nol") == ["Gaji habis", "Modal nol"]
    assert _main("gaji, habis", "Modal nol", forbidden=["Gaji Habis!"]) == ["Modal nol"]
    assert _main("Gaji satu", "Gaji dua", "Gaji tiga", limit=2) == ["Gaji satu", "Gaji dua"]


def test_tidied_and_censored():
    assert _main("  Gaji\n habis. ") == ["Gaji habis"]
    assert _main("Dasar bangsat kau") == ["Dasar b****** kau"]


def test_languages_without_spaces_count_characters():
    assert _main("三回考えろ", language="ja") == ["三回考えろ"]
    assert _main("三回", "三回考えてから話しましょうね", language="ja") == []


def _reply(*main, small=("Podcast bisnis",)) -> dict:
    return {"main": list(main), "small": list(small)}


def _write(llm, forbidden=()) -> CoverTexts:
    return write_cover_texts("Isi klip", "Hook klip", ["Judul"], {text_key(t) for t in forbidden}, "id", llm)


def test_three_good_texts_need_one_call():
    llm = FakeLLM(_reply("Gaji satu", "Gaji dua", "Gaji tiga"))
    assert _write(llm) == CoverTexts(("Gaji satu", "Gaji dua", "Gaji tiga"), ("Podcast bisnis",))
    (prompt,) = llm.prompts
    assert '"Isi klip"' in prompt and "Hook klip" in prompt and "Judul" in prompt and "{{" not in prompt


def test_too_few_good_texts_are_asked_for_once_more():
    llm = FakeLLM(_reply("Gaji satu", "Gaji dua", "Salah"), _reply("Gaji dua", "Gaji empat", small=("Podcast bisnis", "Ep 12")),
                  _reply("Tidak dipakai"))
    assert _write(llm) == CoverTexts(("Gaji satu", "Gaji dua", "Gaji empat"), ("Podcast bisnis", "Ep 12"))
    assert len(llm.prompts) == 2


def test_answers_that_are_not_json():
    llm = FakeLLM("maaf", "tidak bisa", _reply("Tidak dipakai"))
    assert _write(llm) == CoverTexts((), ()) and len(llm.prompts) == 2


def test_unreachable_ai():
    with pytest.raises(LLMUnavailable):
        _write(FakeLLM(LLMUnavailable("mati")))
    # What the first call gave is kept when only the second one fails.
    assert _write(FakeLLM(_reply("Gaji satu"), LLMUnavailable("mati"))).main == ("Gaji satu",)


@pytest.mark.parametrize("hook, clip_text, expected", [
    ("Kenapa harga beras naik terus", "Jadi begini ceritanya dulu", "Kenapa harga beras naik"),
    ("Harga beras naik terus", "Jadi begini ceritanya dulu waktu itu", "Jadi begini ceritanya dulu"),
    ("", "Jadi begini", "Jadi begini"),
    ("Harga beras naik terus", "Harga", None),
    ("", "", None),
])
def test_first_words_as_a_last_resort(hook, clip_text, expected):
    assert fallback_text(hook, clip_text, {text_key(hook)}, "id") == expected


def test_last_resort_in_a_language_without_spaces():
    assert fallback_text("", "三回考えてから話しましょうね", set(), "ja") == "三回考えてから話しましょ"


SUFFIX = (" Natural photo look, realistic light. No text, letters, logos or watermarks. "
          "No people, faces or recognizable persons. Aspect ratio 9:16.")


@pytest.mark.parametrize("scene", ["A quiet studio", " A quiet\nstudio. "])
def test_fixed_rules_end_every_image_prompt(scene):
    assert image_prompt(scene, "9:16") == "A quiet studio." + SUFFIX


def test_scene_from_the_ai():
    assert write_scene("Isi klip", FakeLLM("maaf", {"scene": " A desk with coins "})) == "A desk with coins"
    assert write_scene("Isi klip", FakeLLM({"scene": ""}, {"scene": 5})) is None
    assert write_scene("Isi klip", FakeLLM({"adegan": "x"}, "maaf")) is None
