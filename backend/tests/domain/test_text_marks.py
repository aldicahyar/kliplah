"""Word marks of a subtitle line or a title (V25a): shape, order, and the empty forms that are not stored."""
import json

import pytest
from pydantic import ValidationError

from app.core.config import REPO_DIR
from app.core.errors import AppError
from app.domain.caption_language import CaptionLanguages
from app.domain.clip_doc import SubtitleLineV2
from app.domain.text_marks import (
    TextMark,
    carry_line_looks,
    carry_marks,
    check_marks_fit,
    checked_marks,
    mark_char_ranges,
    remark_for_language,
)

CASES = json.loads((REPO_DIR / "shared" / "text_mark_cases.json").read_text(encoding="utf-8"))
ID = CaptionLanguages("id", "id")
PINK, BLUE = "#FF7AC6", "#7AC6FF"

LINE = {"id": 1, "start": 0, "end": 1, "text": "a b c"}


def test_line_without_marks_dumps_as_before():
    dumped = SubtitleLineV2.model_validate({**LINE, "marks": [], "color": None}).model_dump()
    assert "marks" not in dumped and "color" not in dumped


def test_marks_and_color_are_kept_when_set():
    dumped = SubtitleLineV2.model_validate({**LINE, "marks": [{"i": 1}], "color": "#FF7A1A"}).model_dump()
    assert dumped["marks"] == [{"i": 1, "by": "auto"}]
    assert dumped["color"] == "#FF7A1A"


def test_marks_are_sorted_and_unique():
    line = {**LINE, "marks": [{"i": 2}, {"i": 0, "by": "user"}]}
    assert [m["i"] for m in SubtitleLineV2.model_validate(line).model_dump()["marks"]] == [0, 2]
    with pytest.raises(ValidationError, match="dua kali"):
        SubtitleLineV2.model_validate({**line, "marks": [{"i": 1}, {"i": 1, "by": "user"}]})


@pytest.mark.parametrize("mark", [{"i": -1}, {"i": 1.0}, {"i": "1"}, {"i": True}, {"i": 0, "by": "ai"},
                                  {"i": 0, "x": 1}, {}])
def test_bad_mark_is_rejected(mark):
    with pytest.raises(ValidationError):
        TextMark.model_validate(mark)


def test_bad_line_color_is_rejected():
    with pytest.raises(ValidationError):
        SubtitleLineV2.model_validate({**LINE, "color": "red"})


def test_checked_marks_does_not_touch_the_input():
    marks = [TextMark(i=3), TextMark(i=1)]
    assert [m.i for m in checked_marks(marks)] == [1, 3]
    assert [m.i for m in marks] == [3, 1]


@pytest.mark.parametrize("case", CASES["carry"], ids=lambda case: case["name"])
def test_carry_marks_shared_cases(case):
    marks = [dict(mark) for mark in case["marks"]]
    assert carry_marks(case["old"], case["new"], marks, case["language"]) == case["expected"]
    assert marks == case["marks"]


@pytest.mark.parametrize("case", CASES["ranges"], ids=lambda case: case["name"])
def test_mark_char_ranges_shared_cases(case):
    ranges = mark_char_ranges(case["text"], case["marks"], case["language"])
    assert [list(r) for r in ranges] == case["expected"]


def test_marks_must_point_at_a_word():
    check_marks_fit("dua kata", [{"i": 1, "by": "user"}], "id", "judul")
    check_marks_fit("東京都", [{"i": 2, "by": "user"}], "ja", "judul")
    with pytest.raises(AppError) as exc:
        check_marks_fit("dua kata", [{"i": 0, "by": "auto"}, {"i": 2, "by": "auto"}], "id", "baris 4")
    assert (exc.value.code, exc.value.message) == (
        "VALIDATION", "Tanda kata kunci di baris 4 menunjuk kata yang tidak ada.")


def test_marks_follow_the_letters_when_the_language_changes():
    user = {"by": "user"}
    assert remark_for_language("dua miliar", [{"i": 4, **user}], "ja", "id") == [{"i": 1, **user}]
    assert remark_for_language("ab cd", [{"i": 1, **user}], "id", "ja") == [{"i": 2, **user}, {"i": 3, **user}]
    mixed = [{"i": 0, "by": "auto"}, {"i": 1, "by": "user"}]
    assert remark_for_language("ab cd", mixed, "ja", "id") == [{"i": 0, "by": "user"}]
    assert remark_for_language("ab cd", mixed, "id", "en") == mixed


def test_stored_marks_behind_the_text_are_skipped():
    """The language of a project can change after a mark was saved."""
    far = [{"i": 1, "by": "user"}, {"i": 9, "by": "user"}]
    assert mark_char_ranges("dua kata", [1, 9], "id") == [(3, 7)]
    assert remark_for_language("dua kata", far, "id", "ja") == [{"i": i, "by": "user"} for i in range(3, 7)]
    assert remark_for_language("dua kata", far, "id", "id") == far[:1]
    assert carry_marks("dua kata", "tiga kata", far, "id") == far[:1]
    assert carry_marks("dua kata", "ada dua kata", far, "id") == [{"i": 2, "by": "user"}]


def _line(start: float, end: float, text: str, **extra) -> dict:
    return {"id": 1, "start": start, "end": end, "text": text, "words": [], **extra}


def _marked(lines: list[dict]) -> list[list[int]]:
    return [[mark["i"] for mark in line.get("marks", [])] for line in lines]


def _user(*positions: int) -> list[dict]:
    return [{"i": i, "by": "user"} for i in positions]


def test_looks_follow_words_to_another_split():
    old = [_line(0, 3, "rugi dua miliar", marks=_user(1, 2)), _line(3, 4, "rupiah", marks=[{"i": 0, "by": "auto"}])]
    new = [_line(0, 2, "rugi dua"), _line(2, 4, "miliar rupiah")]
    carried = carry_line_looks(old, new, ID)
    assert [line.get("marks") for line in carried] == [_user(1), [{"i": 0, "by": "user"}, {"i": 1, "by": "auto"}]]
    assert _marked(new) == [[], []]


def test_an_uneven_split_keeps_the_mark_although_the_spread_times_miss_each_other():
    old = [_line(0, 4, "internasional di sana juga", marks=_user(1))]
    new = [_line(0, 3, "internasional"), _line(3, 4, "di sana juga")]
    assert _marked(carry_line_looks(old, new, ID)) == [[], [0]]


def test_a_changed_word_loses_its_mark_even_when_a_twin_stands_nearby():
    old = [_line(0, 5, "dua miliar untuk dua anak", marks=_user(0, 1))]
    new = [_line(0, 5, "tiga miliar untuk dua anak")]
    assert _marked(carry_line_looks(old, new, ID)) == [[1]]


def test_twin_words_take_the_mark_with_the_most_shared_time():
    old = [_line(0, 4, "naik lagi terus naik", marks=_user(3))]
    new = [_line(0, 2, "naik lagi"), _line(2, 4, "terus naik")]
    assert _marked(carry_line_looks(old, new, ID)) == [[], [1]]


def test_the_same_words_cut_elsewhere_keep_every_mark_on_its_own_twin():
    """Lines of very uneven words: the evenly spread times point at the wrong twin."""
    old = [_line(0, 4, "ya ya ya ya", marks=_user(1, 3))]
    new = [_line(0, 3, "ya"), _line(3, 4, "Ya, ya ya")]
    assert _marked(carry_line_looks(old, new, ID)) == [[], [0, 2]]


def test_twins_in_an_unchanged_sentence_keep_their_marks_when_another_sentence_changes():
    twins = _line(0, 4, "ya ya ya ya", marks=_user(1, 3))
    cut = [_line(0, 3, "ya"), _line(3, 4, "ya ya ya")]
    after = carry_line_looks([twins, _line(4, 6, "harga naik")], [*cut, _line(4, 6, "harga turun")], ID)
    assert _marked(after) == [[], [0, 2], []]
    later = [{**line, "start": line["start"] + 2, "end": line["end"] + 2} for line in (twins, *cut)]
    after = carry_line_looks([_line(0, 2, "harga naik"), later[0]], [_line(0, 2, "harga turun"), *later[1:]], ID)
    assert _marked(after) == [[], [], [0, 2]]


@pytest.mark.parametrize("start, mark, expected", [(0.0, 0, [0]), (0.0, 1, []), (1.0, 0, []), (1.0, 1, [0])])
def test_time_tells_which_of_two_twins_was_removed(start, mark, expected):
    """The remaining "ya" fits the front as well as the back of the old text."""
    def words(*spans):
        return [{"w": "x", "start": a, "end": b} for a, b in spans]

    old = [_line(0, 3, "ya ya mahal", words=words((0, 1), (1, 2), (2, 3)), marks=_user(mark, 2))]
    new = [_line(0, 3, "ya mahal", words=words((start, start + 1), (2, 3)))]
    assert _marked(carry_line_looks(old, new, ID)) == [[*expected, 1]]


def test_the_same_word_at_another_time_is_not_marked():
    old = [_line(0, 1, "naik", marks=_user(0)), _line(5, 6, "turun")]
    new = [_line(0, 1, "jatuh"), _line(5, 6, "naik")]
    assert _marked(carry_line_looks(old, new, ID)) == [[], []]


@pytest.mark.parametrize("old, new", [
    ([_line(0, 4, "dua miliar untuk anak", marks=_user(0))], [_line(0, 4, "tiga miliar untuk dua anak")]),
    ([_line(0, 2, "naik lagi", marks=_user(0)), _line(2, 4, "terus saja")],
     [_line(0, 1.9, "turun lagi"), _line(1.9, 4, "terus saja naik")]),
    ([_line(0, 4, "naik turun terus begitu", marks=_user(0))], [_line(0, 4, "harga emas akan naik")]),
])
def test_a_mark_does_not_jump_to_the_same_word_spoken_later(old, new):
    assert not any(_marked(carry_line_looks(old, new, ID)))


def test_a_word_moved_by_a_longer_translation_keeps_its_mark_beside_its_neighbour():
    old = [_line(0, 4, "harga naik dua miliar", marks=_user(2))]
    new = [_line(0, 4, "jadi memang harga rumah naik dua miliar")]
    assert _marked(carry_line_looks(old, new, ID)) == [[5]]


def test_exact_word_times_are_used_when_they_match_the_text():
    words = [{"w": "ya", "start": 0.0, "end": 0.2}, {"w": "ya", "start": 0.2, "end": 4.0}]
    old = [_line(0, 4, "ya ya", words=words, marks=_user(1))]
    new = [_line(0, 0.2, "ya"), _line(0.2, 4, "ya")]
    assert _marked(carry_line_looks(old, new, ID)) == [[], [0]]


def test_each_line_is_split_in_its_own_language():
    languages = CaptionLanguages("ja", "id")
    old = [_line(0, 3, "東京都", source="whisper", marks=_user(1))]
    assert _marked(carry_line_looks(old, [_line(0, 3, "東京都", source="whisper")], languages)) == [[1]]
    assert _marked(carry_line_looks(old, [_line(0, 3, "ibu kota", source="translated")], languages)) == [[]]


def test_color_goes_to_the_line_with_the_most_shared_time():
    old = [_line(0, 3, "a b c", color=PINK), _line(3, 4, "d")]
    new = [_line(0, 2, "a b"), _line(2, 4, "c d")]
    assert [line.get("color") for line in carry_line_looks(old, new, ID)] == [PINK, None]


@pytest.mark.parametrize("old, new, expected", [
    ([(0, 4, PINK)], [(0, 2), (2, 4)], [PINK, PINK]),
    ([(0, 3, PINK), (3, 6, PINK)], [(0, 2), (2, 4), (4, 6)], [PINK, PINK, PINK]),
    ([(0, 2, PINK), (2, 4, BLUE), (4, 6, None)], [(0, 3.99), (3.99, 6)], [PINK, None]),
    ([(0, 1, PINK), (1, 4, None)], [(0, 4)], [PINK]),
    ([(0, 1, PINK), (1, 4, None)], [(0.6, 4)], [None]),
    ([(0, 2, PINK)], [(0, 1.999), (1.999, 5)], [PINK, None]),
    ([(0, 1, PINK), (5, 6, None)], [(0, 0.95), (0.95, 3), (3, 6)], [PINK, None, None]),
])
def test_every_new_line_takes_the_color_it_shares_the_most_time_with(old, new, expected):
    old_lines = [_line(start, end, "a", color=color) for start, end, color in old]
    carried = carry_line_looks(old_lines, [_line(start, end, "a") for start, end in new], ID)
    assert [line.get("color") for line in carried] == expected


def test_two_colors_on_one_new_line_are_both_kept_when_there_is_room():
    old = [_line(0, 2, "a", color=PINK), _line(2, 3, "b", color=BLUE)]
    new = [_line(0, 2.4, "a b"), _line(2.4, 5, "c")]
    assert [line.get("color") for line in carry_line_looks(old, new, ID)] == [PINK, BLUE]
    same = [old[0], {**old[1], "color": PINK}]
    assert [line.get("color") for line in carry_line_looks(same, new, ID)] == [PINK, PINK]


def test_without_looks_nothing_changes():
    new = [_line(0, 2, "a b")]
    assert carry_line_looks([_line(0, 2, "a b")], new, ID) == new
