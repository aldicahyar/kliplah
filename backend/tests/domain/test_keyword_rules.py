"""V25a: keywords picked by rules only."""
import pytest

from app.domain.keyword_rules import TextLine, is_function_word, pick_keywords, pick_title_word, word_key
from app.domain.subtitle_words import tokenize_text
from app.domain.text_marks import check_marks_fit

COMMON = {"orang": 30, "rumah": 30, "jalan": 30, "makan": 30}
CLIP_COUNT = 34


def lines_of(*texts: str, language: str | None = "id") -> list[TextLine]:
    return [TextLine(id=10 + n, text=text, language=language) for n, text in enumerate(texts)]


def picked_word(text: str, known: dict[str, int] | None = None) -> str | None:
    picks = pick_keywords(lines_of(text), known or {}, CLIP_COUNT)
    return text.split()[picks[10][0]] if picks else None


@pytest.mark.parametrize("word,key", [
    ("Miliar,", "miliar"), ("\u201cGery\u201d", "gery"), ("Rp1.000", "rp1000"), ("kata-kata", "katakata"), ("...", ""),
    ("cafe\u0301!", "cafe\u0301"),
])
def test_word_key_keeps_only_letters_and_digits(word, key):
    assert word_key(word) == key


def test_a_number_wins():
    assert picked_word("di episode 2 sebulan") == "2"
    assert picked_word("untungnya miliar, pokoknya") == "miliar,"


def test_a_rare_word_wins():
    assert picked_word("orang gery makan", COMMON) == "gery"


def test_function_words_and_short_words_are_never_picked():
    assert pick_keywords(lines_of("yang dan itu", "Yang, dan itu.", "eh ya ok", "--- ...", ""), {}, 0) == {}


def test_a_capital_counts_only_inside_a_sentence():
    known = {"budi": 5, "kucing": 5, "taman": 5}
    assert picked_word("Kucing Budi", known) == "Budi"
    # "Taman" opens a sentence, also when the full stop is in the line before or inside quotes.
    assert picked_word("orang. Budi kucing", {**known, "orang": 30}) == "kucing"
    same = {"beruang": 5, "singgah": 5, "tidur": 30}
    ended = pick_keywords(lines_of('tidur."', "Singgah beruang"), same, CLIP_COUNT)
    running = pick_keywords(lines_of("tidur", "beruang Singgah"), same, CLIP_COUNT)
    assert ended == {11: [0]}  # equal values: the first word
    assert running == {11: [1]}


def test_neighbouring_lines_are_never_picked_together():
    lines = lines_of("angka 1", "angka 2", "angka 3", "angka 4", "angka 5")
    assert pick_keywords(lines, {}, 0) == {10: [1], 12: [1]}


def test_at_most_two_of_five_lines():
    picks = pick_keywords(lines_of(*[f"angka {n}" for n in range(10)]), {}, 0)
    assert len(picks) == 4
    assert all(len(marks) == 1 for marks in picks.values())


def test_the_best_lines_win():
    lines = lines_of("orang jalan", "makan rumah", "orang makan", "harga 5 juta", "rumah jalan")
    assert 13 in pick_keywords(lines, COMMON, CLIP_COUNT)


@pytest.mark.parametrize("language", ["ja", "zh-CN", "th"])
def test_languages_without_spaces_are_skipped(language):
    assert pick_keywords(lines_of("100円のコーヒー", language=language), {}, 0) == {}
    assert pick_title_word(TextLine(0, "100円のコーヒー", language), {}, 0) == []


def test_works_without_other_clips_and_is_repeatable():
    lines = lines_of("kopi susu gula aren", "enak banget", "harganya murah")
    first = pick_keywords(lines, {}, 0)
    assert first and first == pick_keywords(lines, {}, 0)
    assert pick_keywords([], {}, 0) == {}


def test_marks_always_fit_the_text():
    lines = lines_of("  dua   miliar,\u00a0lho ", "a\tb 7", "\u2026 Halo\u3000Dunia", language=None)
    for line in lines:
        for marks in pick_keywords([line], {}, 0).values():
            assert marks[0] < len(tokenize_text(line.text, line.language))
            check_marks_fit(line.text, [{"i": i} for i in marks], line.language, "baris")


def test_title_gets_its_best_word():
    assert pick_title_word(TextLine(0, "orang makan 3 rumah", "id"), COMMON, CLIP_COUNT) == [2]
    assert pick_title_word(TextLine(0, "yang itu", "id"), {}, 0) == []
    assert pick_title_word(TextLine(0, "", None), {}, 0) == []


@pytest.mark.parametrize("text,word", [
    ("yes I think I'll stay home", "think"), ("yes I think I\u2019ll stay home", "think"),
    ("they'll buy coffee", "coffee"), ("because you'll need money", "money"),
    ("tiba-tiba dia pulang", "pulang"), ("masing-masing bayar sendiri", "bayar"), ("kita sama-sama makan", "makan"),
    ("itulah kenapa saya pulang", "pulang"), ("dia bukannya pulang", "pulang"),
])
def test_longer_forms_of_function_words_are_not_picked(text, word):
    assert picked_word(text) == word


@pytest.mark.parametrize("word", [
    "Yang", "di", "I", "I'll,", "\u2018we\u2019ll\u2019", "he'll", "she'll", "don't", "can\u2019t", "that's",
    "I'm", "you've",
    "tiba-tiba", "tibatiba", "Masing-masing", "kadang-kadang", "seolah-olah", "sama-sama", "dan/atau",
    "itulah", "inilah", "bukannya", "apakah", "siapapun", "merekalah",
])
def test_function_words(word):
    assert is_function_word(word)


@pytest.mark.parametrize("word", [
    "hell", "shell", "well", "Gery's", "kaya", "waktu", "satu", "2", "...", "", "-", "kata-kata",
    "e-commerce", "dua-tiga",
    "sekolah", "masalah", "nikah", "langkah", "tanya", "kalah", "\u2018kopi\u2019",
])
def test_other_words_are_not_function_words(word):
    assert not is_function_word(word)


# The values below sit just before and just after the count at which the weight stops winning.
def _wins(word: str, count: int, rival: str, rival_count: int) -> bool:
    """Whether ``word`` beats ``rival``; ``rival`` opens the line, so it also wins when both are equal."""
    known = {word_key(word): count, word_key(rival): rival_count}
    picks = pick_keywords(lines_of(f"{rival} {word}"), known, 2000)
    return picks == {10: [1]}


def test_one_letter_more_is_worth_a_tenth():
    assert _wins("abcdef", 1104, "ghijk", 999)  # ln(1105 / 1000) < 0.1
    assert not _wins("abcdef", 1105, "ghijk", 999)


def test_length_counts_up_to_ten_letters():
    assert _wins("abcdefghij", 1104, "klmnopqrs", 999)
    assert not _wins("abcdefghijk", 1000, "lmnopqrstu", 999)


@pytest.mark.parametrize("number", ["abc1", "lima"])
def test_a_number_is_worth_three(number):
    assert _wins(number, 1003, "gery", 49)  # ln(1004 / 50) < 3
    assert not _wins(number, 1004, "gery", 49)


def test_a_capital_is_worth_one_and_a_half():
    assert _wins("Budi", 223, "gery", 49)  # ln(224 / 50) < 1.5
    assert not _wins("Budi", 224, "gery", 49)


@pytest.mark.parametrize("word", ["youll", "theyll", "havent", "weve", "sama2", "Apa2", "masing2"])
def test_informal_spellings_of_function_words(word):
    assert is_function_word(word)


@pytest.mark.parametrize("word", ["hell", "shell", "well", "rumah2", "2", "F2", "300"])
def test_words_that_only_look_like_them(word):
    assert not is_function_word(word)
