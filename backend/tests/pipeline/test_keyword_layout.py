"""Placement of marked words (V25a): line breaks, scale, shared baseline, and phrase boxes."""
import json
import math

import pytest

from app.core.config import REPO_DIR
from app.domain.canvas import Canvas, canvas_for
from app.domain.text_marks import keyword_phrases
from app.pipeline.caption_layout import (
    WordFont,
    balance_break_lines,
    baseline_offset,
    line_height,
    row_center_ys,
    text_width,
)
from app.pipeline.keyword_layout import (
    KeywordLook,
    KeywordRow,
    keyword_layout,
    phrase_rects,
)
from app.pipeline.text_box import pad_v_ratio

CASES_PATH = REPO_DIR / "shared" / "keyword_layout_cases.json"
CASES = json.loads(CASES_PATH.read_text(encoding="utf-8"))["cases"] if CASES_PATH.is_file() else []
MAIN = "Montserrat ExtraBold"
SECOND = "DM Serif Display Italic"
PORTRAIT = canvas_for("9:16")
LONG_LINE = "ini kalimat panjang supaya subtitel terpenggal menjadi tiga baris layar".split()


def make_look(**changes: object) -> KeywordLook:
    values = {
        "family": MAIN, "size": 88, "scale": 2.0, "highlight_family": None,
        "glue": " ", "anchor": "bottom", "offset_y": 420, **changes,
    }
    return KeywordLook(**values)


def texts(rows: list[KeywordRow]) -> list[list[str]]:
    return [[word.text for word in row.words] for row in rows]


def word_baseline(row: KeywordRow, index: int, look: KeywordLook) -> float:
    word = row.words[index]
    font = word.font or WordFont(look.family, look.size)
    return word.cy + baseline_offset(font.family, font.size * word.scale)


@pytest.mark.parametrize("anchor", ["top", "middle", "bottom"])
@pytest.mark.parametrize("family", [MAIN, "Poppins Black", "Bangers"])
@pytest.mark.parametrize("aspect", ["9:16", "16:9"])
def test_without_marks_the_layout_is_the_existing_one(anchor: str, family: str, aspect: str):
    look, canvas = make_look(anchor=anchor, family=family, offset_y=130), canvas_for(aspect)
    tokens = LONG_LINE * 2
    rows = keyword_layout(tokens, [], look, canvas)
    expected = balance_break_lines(tokens, family, look.size, canvas.caption_max_width, " ")
    assert len(rows) >= 2
    assert texts(rows) == expected
    centers = row_center_ys(len(rows), family, look.size, anchor, look.offset_y, canvas)
    for row, center in zip(rows, centers, strict=True):
        assert [word.cy for word in row.words] == pytest.approx([center] * len(row.words), abs=0.01)
        assert row.width == pytest.approx(
            text_width(" ".join(word.text for word in row.words), family, look.size), abs=0.01
        )


@pytest.mark.parametrize("size", range(40, 161, 3))
def test_without_marks_equal_widths_break_like_the_existing_rule(size: int):
    # Same letters in another order: both rows are equally wide, so float noise must not decide.
    tokens = ["abc", "de", "cab", "ed", "bca", "de", "abc", "ed", "cba", "de", "bac", "ed"]
    rows = keyword_layout(tokens, [], make_look(size=size), PORTRAIT)
    assert texts(rows) == balance_break_lines(tokens, MAIN, size, PORTRAIT.caption_max_width, " ")


def test_no_tokens_give_no_rows():
    assert keyword_layout([], [0], make_look(), PORTRAIT) == []


def test_plain_word_wider_than_the_canvas_keeps_its_size():
    rows = keyword_layout(["a", "W" * 30, "b"], [], make_look(), PORTRAIT)
    assert texts(rows) == [["a"], ["W" * 30], ["b"]]
    assert rows[1].words[0].scale == 1.0
    assert rows[1].width > PORTRAIT.caption_max_width


@pytest.mark.parametrize("highlight_family", [None, SECOND])
def test_long_keyword_shrinks_to_the_caption_width(highlight_family: str | None):
    look = make_look(size=120, scale=2.4, highlight_family=highlight_family)
    row = keyword_layout(["transformasi"], [0], look, PORTRAIT)[0]
    word = row.words[0]
    assert 1.0 < word.scale < 2.4
    assert round(word.scale * 100) / 100 == word.scale
    assert word.width <= PORTRAIT.caption_max_width + 1e-6
    assert word.width + word.width / word.scale / 100 > PORTRAIT.caption_max_width


def test_scale_never_drops_below_a_tenth():
    word = keyword_layout(["W" * 400], [0], make_look(), PORTRAIT)[0].words[0]
    assert word.scale == pytest.approx(0.1)


def test_tall_word_does_not_reach_the_row_above():
    look = make_look()
    rows = keyword_layout("kata biasa lalu ada rahasia besar".split(), [4], look, PORTRAIT)
    assert len(rows) >= 2
    marked = next(r for r, row in enumerate(rows) if any(word.scale == 2.0 for word in row.words))
    assert marked > 0
    for above, below in zip(rows, rows[1:], strict=False):
        assert above.top + above.height <= below.top + 0.01
    assert rows[marked].height > line_height(MAIN, look.size) * 1.5
    assert rows[-1].top + rows[-1].height == pytest.approx(PORTRAIT.height - look.offset_y)


@pytest.mark.parametrize("highlight_family", [None, SECOND, "Anton"])
def test_words_of_a_row_share_the_baseline(highlight_family: str | None):
    look = make_look(highlight_family=highlight_family, scale=1.5, size=64)
    row = keyword_layout("ini rahasia kita".split(), [1], look, PORTRAIT)[0]
    assert [word.scale for word in row.words] == [1.0, 1.5, 1.0]
    baselines = [word_baseline(row, i, look) for i in range(3)]
    assert baselines == pytest.approx([row.baseline] * 3, abs=0.01)


def test_gap_between_words_uses_the_smaller_scale():
    look = make_look(size=40, scale=2.0)
    words = keyword_layout("a b c".split(), [0, 1], look, PORTRAIT)[0].words
    gaps = [b.cx - b.width / 2 - a.cx - a.width / 2 for a, b in zip(words, words[1:], strict=False)]
    space = text_width(" ", MAIN, 40)
    assert gaps == pytest.approx([2 * space, space], abs=0.01)


def test_letter_missing_from_the_second_font_uses_the_main_font():
    look = make_look(size=40, highlight_family=SECOND)
    words = keyword_layout(["kunci", "한국"], [0, 1], look, PORTRAIT)[0].words
    assert words[0].font is not None
    assert words[0].font.family == SECOND
    assert words[1].font is None


def test_phrases_join_neighbouring_marks():
    assert keyword_phrases([]) == []
    assert keyword_phrases([4, 0, 1, 6, 5]) == [(0, 2), (4, 7)]


def test_phrase_box_spans_its_words():
    look = make_look(size=40, scale=1.5)
    rows = keyword_layout("ini dua kata saja".split(), [1, 2], look, PORTRAIT)
    [box] = phrase_rects(rows, (1, 3), look, 20)
    first, last = rows[0].words[1], rows[0].words[2]
    assert box.x == pytest.approx(first.cx - first.width / 2 - 20)
    assert box.x + box.w == pytest.approx(last.cx + last.width / 2 + 20)
    assert box.y + box.h / 2 == pytest.approx(rows[0].baseline - baseline_offset(MAIN, 60))
    assert box.h == pytest.approx(line_height(MAIN, 60) + 2 * math.floor(20 * pad_v_ratio() + 0.5))


def test_phrase_broken_over_two_rows_gets_two_boxes():
    look = make_look()
    tokens = "transformasi digital".split()
    rows = keyword_layout(tokens, [0, 1], look, PORTRAIT)
    assert texts(rows) == [["transformasi"], ["digital"]]
    assert [row.first for row in rows] == [0, 1]
    boxes = phrase_rects(rows, (0, 2), look, 20)
    assert [box.w for box in boxes] == pytest.approx([row.width + 40 for row in rows])


def test_box_of_a_broken_phrase_follows_the_words_on_its_own_row():
    look = make_look(scale=2.4)
    tokens = "ini soal pertanggungjawaban uang".split()
    rows = keyword_layout(tokens, [2, 3], look, PORTRAIT)
    parts = [(row, row.words[-1] if row.first == 0 else row.words[0]) for row in rows if row.first + len(row.words) > 2]
    boxes = phrase_rects(rows, (2, 4), look, 20)
    assert len({word.scale for _, word in parts}) == 2
    pad_v = math.floor(20 * pad_v_ratio() + 0.5)
    for box, (row, word) in zip(boxes, parts, strict=True):
        size = look.size * word.scale
        assert box.h == pytest.approx(line_height(MAIN, size) + 2 * pad_v)
        assert box.y + box.h / 2 == pytest.approx(row.baseline - baseline_offset(MAIN, size))
        assert box.y >= row.top - pad_v - 0.01
        assert box.y + box.h <= row.top + row.height + pad_v + 0.01


def _case_canvas(case: dict) -> Canvas:
    canvas = canvas_for(case["aspect"])
    assert case["canvas"] == {"width": canvas.width, "height": canvas.height}
    return canvas


def test_shared_cases_exist():
    assert CASES, "shared/keyword_layout_cases.json belum dibuat"


@pytest.mark.parametrize("case", CASES, ids=lambda c: c["name"])
def test_shared_cases(case: dict):
    look = KeywordLook(**case["look"])
    rows = keyword_layout(case["tokens"], case["marks"], look, _case_canvas(case))
    expected = case["expected"]
    for row, want in zip(rows, expected["rows"], strict=True):
        assert row.first == want["first"]
        for key in ("top", "height", "baseline", "width"):
            assert getattr(row, key) == pytest.approx(want[key], abs=0.01)
        for word, want_word in zip(row.words, want["words"], strict=True):
            font = None if word.font is None else {"family": word.font.family, "size": word.font.size}
            assert (word.text, font) == (want_word["text"], want_word["font"])
            for key in ("cx", "cy", "width", "scale"):
                assert getattr(word, key) == pytest.approx(want_word[key], abs=0.01)
    phrases = keyword_phrases(case["marks"])
    for phrase, want in zip(phrases, expected["phrase_rects"], strict=True):
        assert list(phrase) == want["phrase"]
        rects = phrase_rects(rows, phrase, look, case["padding"])
        for rect, want_rect in zip(rects, want["rects"], strict=True):
            assert [rect.x, rect.y, rect.w, rect.h] == pytest.approx(
                [want_rect[key] for key in ("x", "y", "w", "h")], abs=0.01
            )
