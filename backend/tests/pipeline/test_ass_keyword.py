"""Subtitle lines with marked words in the ASS output (V25a Task 4)."""
import re

import pytest

from app.core.models import CaptionAnimation, SubtitleLine, Word
from app.domain.canvas import DEFAULT_CANVAS
from app.domain.style import deep_merge, default_style
from app.domain.text_animation import WORD_TYPES, state_at
from app.pipeline.ass_v2 import build_ass_v2
from app.pipeline.caption_layout import line_height
from app.pipeline.keyword_layout import KeywordLook, keyword_layout, phrase_rects
from app.pipeline.text_box import pad_v_ratio
from tests.pipeline.ass_helpers import (
    dialogues,
    drawing_bounds,
    drawing_size,
    events_at,
    layer,
    plain_text,
    position,
    seconds,
)

FAMILY = "Montserrat ExtraBold"
SECOND = "Anton"
SIZE = 80
TEXT = "rugi dua miliar sebulan"
TOKENS = TEXT.split()
KEYWORD_ASS = r"\1c&H004DE1FF&"
WORD_BOX = {"enabled": True, "color": "#112233", "padding": 10}
LINE_BOX = {"enabled": True, "color": "#101010", "opacity": 0.8, "padding": 20}
WORD_FADE = {"mode": "word", "type": "fade"}


def _words(*starts: float, end: float = 3.0) -> list[Word]:
    ends = [*starts[1:], end]
    return [Word(w=w, start=s, end=e) for w, s, e in zip(TOKENS, starts, ends, strict=True)]


def _line(marks: list[int] | None = None, **extra: object) -> SubtitleLine:
    values = {"id": 1, "start": 1.0, "end": 3.0, "text": TEXT, "words": _words(1.0, 1.5, 2.0, 2.5), "language": "id"}
    return SubtitleLine(**{**values, "marks": [2] if marks is None else marks, **extra})


def _style(sub: dict) -> dict:
    keyword = {"mode": "keyword", "size": SIZE, "highlight_scale": 1.5}
    return deep_merge(default_style(), {"subtitle": {**keyword, **sub}, "hook": {"enabled": False}})


def _ass(sub: dict | None = None, *lines: SubtitleLine) -> str:
    return build_ass_v2(list(lines or [_line()]), "", 0.0, _style(sub or {}), [], 4.0)


def _look(scale: float = 1.5, second: str | None = None) -> KeywordLook:
    return KeywordLook(FAMILY, SIZE, scale, second, " ", "bottom", 420)


def _layout(marks: list[int], look: KeywordLook | None = None):
    return keyword_layout(TOKENS, marks, look or _look(), DEFAULT_CANVAS)


def _by_word(rows: list[list[str]]) -> dict[str, list[list[str]]]:
    out: dict[str, list[list[str]]] = {}
    for row in rows:
        out.setdefault(re.sub(r"\\N", "", plain_text(row)), []).append(row)
    return out


def test_still_line_has_one_event_per_word_for_the_whole_line():
    rows = dialogues(_ass(), "Sub")
    assert [plain_text(row) for row in rows] == TOKENS
    assert all((seconds(row[1]), seconds(row[2])) == (1.0, 3.0) for row in rows)
    placed = [word for row in _layout([2]) for word in row.words]
    assert [position(row) for row in rows] == [(round(word.cx), round(word.cy)) for word in placed]
    assert [KEYWORD_ASS in row[9] for row in rows] == [False, False, True, False]
    assert [r"\fscx150\fscy150" in row[9] for row in rows] == [False, False, True, False]


def test_second_font_on_marked_words_only():
    rows = _by_word(dialogues(_ass({"highlight_font": SECOND}), "Sub"))
    assert rf"\fn{SECOND}" in rows["miliar"][0][9]
    assert all(r"\fn" not in rows[word][0][9] for word in ("rugi", "dua", "sebulan"))


@pytest.mark.parametrize("animation", [{"mode": "none", "type": "pop"}, WORD_FADE])
@pytest.mark.parametrize("box", [{"enabled": False}, LINE_BOX])
def test_line_without_marks_equals_line_mode(animation: dict, box: dict):
    sub = {"animation": animation, "box": box, "highlight_box": WORD_BOX}
    assert _ass(sub, _line([])) == _ass({**sub, "mode": "line"}, _line([]))


@pytest.mark.parametrize("marks", [[], [2]])
@pytest.mark.parametrize("kind", ["pop", "sweep", "dim"])
def test_left_over_active_animation_counts_as_none(marks: list[int], kind: str):
    still = _ass({}, _line(marks))
    assert _ass({"animation": {"mode": "active", "type": kind}}, _line(marks)) == still
    assert _ass({}, _line(marks, animation=CaptionAnimation(mode="active", type=kind))) == still


def test_marks_are_ignored_outside_keyword_mode():
    for mode in ("line", "highlight_word"):
        assert _ass({"mode": mode}) == _ass({"mode": mode}, _line([]))


@pytest.mark.parametrize("kind", WORD_TYPES)
def test_word_animation_then_rest_until_the_line_ends(kind: str):
    ass = _ass({"animation": {"mode": "word", "type": kind}})
    placed = {word.text: (round(word.cx), round(word.cy)) for row in _layout([2]) for word in row.words}
    rows = _by_word(dialogues(ass, "Sub"))
    assert set(rows) == set(TOKENS)
    for word, start in zip(TOKENS, (1.0, 1.5, 2.0, 2.5), strict=True):
        times = [(seconds(row[1]), seconds(row[2])) for row in rows[word]]
        assert times[0][0] == start and times[-1][1] == 3.0
        assert all(a[1] == b[0] for a, b in zip(times, times[1:], strict=False))
        rest = rows[word][-1]
        assert position(rest) == placed[word]
        assert r"\t(" not in rest[9] and r"\move" not in rest[9]
        assert all((KEYWORD_ASS in row[9]) == (word == "miliar") for row in rows[word])
    assert r"\fscx150\fscy150" in rows["miliar"][-1][9]


@pytest.mark.parametrize("kind", WORD_TYPES)
def test_animation_starts_at_the_scale_of_the_word(kind: str):
    rows = _by_word(dialogues(_ass({"animation": {"mode": "word", "type": kind}}), "Sub"))
    percent = round(state_at("word", kind, 0.0, chars=6, gap=0.5).scale * 150)
    first = rows["miliar"][0][9]
    assert re.search(r"\\fscx(\d+)\\fscy(\d+)", first).groups() == (str(percent), str(percent))


def test_box_colors_rotate_over_the_clip():
    box = {**WORD_BOX, "colors": ["#0000FF", "#00FF00"]}
    ass = _ass({"highlight_box": box}, _line([0, 2, 3], keywords_before=3))
    colors = [re.search(r"\\1c(&H[0-9A-F]+&)", row[9])[1] for row in dialogues(ass, "SubBox")]
    # The 4th keyword of the clip takes the second colour, the 5th the first one again.
    assert colors == ["&H0000FF00&", "&H00FF0000&"]


def test_box_uses_its_single_color_without_a_list():
    ass = _ass({"highlight_box": WORD_BOX}, _line(keywords_before=3))
    assert [r"\1c&H00332211&" in row[9] for row in dialogues(ass, "SubBox")] == [True]


def test_phrase_box_covers_the_phrase_and_starts_with_its_first_word():
    ass = _ass({"highlight_box": WORD_BOX, "animation": WORD_FADE}, _line([1, 2]))
    [box] = dialogues(ass, "SubBox")
    assert (seconds(box[1]), seconds(box[2])) == (1.5, 3.0)
    rects = phrase_rects(_layout([1, 2]), (1, 3), _look(), 10)
    want = (min(r.x for r in rects), min(r.y for r in rects),
            max(r.x + r.w for r in rects), max(r.y + r.h for r in rects))
    assert drawing_bounds(box) == pytest.approx(want, abs=1.5)
    texts = _by_word(dialogues(ass, "Sub"))
    for word in TOKENS:
        assert all((r"\bord0" in row[9]) == (word in ("dua", "miliar")) for row in texts[word])
    assert layer(box) < layer(texts["miliar"][0])


def test_line_box_follows_the_keyword_rows():
    sub = {"box": LINE_BOX, "highlight_box": WORD_BOX}
    line_box, word_box = dialogues(_ass(sub), "SubBox")
    rows, pad_v = _layout([2]), 20 * pad_v_ratio()
    left, top, right, bottom = drawing_bounds(line_box)
    assert right - left == pytest.approx(max(row.width for row in rows) + 40, abs=2)
    assert top == pytest.approx(rows[0].top - pad_v, abs=2)
    assert bottom == pytest.approx(rows[-1].top + rows[-1].height + pad_v, abs=2)
    assert layer(line_box) < layer(word_box)


def test_full_width_line_box_is_one_band():
    [box] = dialogues(_ass({"box": {**LINE_BOX, "width": "full"}}), "SubBox")
    rows = _layout([2])
    assert drawing_size(box)[0] == DEFAULT_CANVAS.width
    assert drawing_size(box)[1] >= round(sum(row.height for row in rows))


def test_soft_shadow_and_glow_copy_every_word():
    sub = {"glow": {"enabled": True}, "shadow": {"enabled": True, "softness": 6}}
    ass = _ass(sub)
    for style in ("SubGlow", "SubShade"):
        assert [plain_text(row) for row in dialogues(ass, style)] == TOKENS


@pytest.mark.parametrize("box", [{"enabled": False}, LINE_BOX])
def test_original_text_sits_directly_above_the_first_row(box: dict):
    ass = _ass({"box": box}, _line(original="lost two billion"))
    [original] = [row for row in dialogues(ass, "Sub") if plain_text(row) == "lost two billion"]
    height = line_height(FAMILY, round(SIZE * 0.72))
    assert position(original)[1] == pytest.approx(_layout([2])[0].top - height / 2, abs=1)


@pytest.mark.parametrize(
    "words",
    [
        [],
        _words(1.0, 1.5, 2.0, 2.5)[:3],
        _words(100.0, 100.5, 101.0, 101.5, end=102.0),
    ],
    ids=["none", "other-count", "outside-the-line"],
)
def test_unusable_word_times_are_spread_evenly(words: list[Word]):
    rows = _by_word(dialogues(_ass({"animation": WORD_FADE}, _line(words=words)), "Sub"))
    assert [seconds(rows[word][0][1]) for word in TOKENS] == [1.0, 1.5, 2.0, 2.5]
    assert all(seconds(rows[word][-1][2]) == 3.0 for word in TOKENS)


def test_one_word_at_the_end_of_the_line_keeps_the_other_times():
    line = _line([1], text="rugi dua miliar", words=_words(1.0, 1.2, 3.0, 3.1)[:3])
    rows = _by_word(dialogues(_ass({"animation": WORD_FADE}, line), "Sub"))
    assert [seconds(rows[word][0][1]) for word in TOKENS[:3]] == [1.0, 1.2, 2.9]


@pytest.mark.parametrize("kind", WORD_TYPES)
@pytest.mark.parametrize(
    "starts", [(0.2, 0.4, 0.6, 0.8), (1.0, 1.001, 1.002, 1.003), (1.0, 1.5, 2.998, 2.999)],
    ids=["before-the-line", "below-one-step", "at-the-end"],
)
def test_no_word_is_lost(kind: str, starts: tuple[float, ...]):
    line = _line(words=_words(*starts), start=1.0)
    ass = _ass({"animation": {"mode": "word", "type": kind}, "highlight_box": WORD_BOX}, line)
    # Shortly before the line ends every word and the box are there.
    assert set(_by_word(events_at(ass, "Sub", 2.985))) == set(TOKENS)
    assert len(events_at(ass, "SubBox", 2.985)) == 1
    assert all(row[1] < row[2] for row in dialogues(ass, "Sub"))


def test_words_without_spaces_are_placed_one_by_one():
    line = _line([1], text="今日は", words=[], language="ja")
    rows = dialogues(_ass({}, line), "Sub")
    assert [plain_text(row) for row in rows] == ["今", "日", "は"]
    assert [KEYWORD_ASS in row[9] for row in rows] == [False, True, False]


def test_marks_behind_the_text_are_ignored():
    rows = dialogues(_ass({"highlight_box": WORD_BOX}, _line([9])), "Sub")
    assert [plain_text(row) for row in rows] == TOKENS
    assert all(KEYWORD_ASS not in row[9] for row in rows)


def test_braces_in_the_text_stay_out_of_the_tags():
    rows = dialogues(_ass({}, _line([0], text=r"{\b1}rugi besar", words=[])), "Sub")
    assert [plain_text(row) for row in rows] == ["/b1rugi", "besar"]


def test_keyword_without_visible_letters_draws_nothing():
    box = {**WORD_BOX, "colors": ["#0000FF", "#00FF00"]}
    empty = _line([1, 3], text="harga {} oke sip", words=[])
    ass = _ass({"highlight_box": box}, empty)
    # The empty keyword still counts, as it does in ``keywords_before`` of later lines.
    [drawn] = dialogues(ass, "SubBox")
    assert r"\1c&H0000FF00&" in drawn[9]
    assert [plain_text(row) for row in dialogues(ass, "Sub")] == ["harga", "oke", "sip"]
    # Nor does it make its screen row taller.
    alone = _ass({}, _line([1], text="harga {} oke", words=[]))
    plain_y = keyword_layout(["harga", "", "oke"], [], _look(), DEFAULT_CANVAS)[0].words[0].cy
    assert {position(row)[1] for row in dialogues(alone, "Sub")} == {round(plain_y)}
