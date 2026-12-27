"""Tests for the scaled active word and its highlight box in ASS output (V19b Tasks 4 & 5)."""
import re

import pytest

from app.core.models import CaptionAnimation, SubtitleLine, Word
from app.domain.style import deep_merge, default_style
from app.pipeline.ass_v2 import build_ass_v2
from app.pipeline.caption_layout import active_word_layout, line_height, text_width, widest_active_row
from tests.pipeline.ass_helpers import dialogues, events_at, layer, plain_text, position, seconds

FAMILY = "Montserrat ExtraBold"
SIZE = 104
ROWS = [["satu", "dua", "tiga"]]
HIGHLIGHT_BOX = {"enabled": True, "color": "#FFD21F", "padding": 10, "radius": 12}


def _line(**extra: object) -> SubtitleLine:
    # "dua" ends at 1.2 and "tiga" only starts at 1.5: a pause without any active word.
    words = [
        Word(w="satu", start=0.5, end=0.8),
        Word(w="dua", start=0.8, end=1.2),
        Word(w="tiga", start=1.5, end=2.0),
    ]
    return SubtitleLine(id=1, start=0.5, end=2.0, text="satu dua tiga", words=words, **extra)


def _ass(sub: dict, line: SubtitleLine | None = None, language: str = "id") -> str:
    style = deep_merge(default_style(), {"subtitle": {"mode": "highlight_word", **sub}, "hook": {"enabled": False}})
    return build_ass_v2([line or _line()], "", 0.0, style, [], 3.0, language=language)


def _layout(active: tuple[int, int] | None, scale: float):
    return active_word_layout(ROWS, FAMILY, SIZE, "bottom", 420, " ", active, scale)[0]


def test_active_word_scaled_and_neighbours_shifted():
    events = {plain_text(row): row for row in events_at(_ass({"highlight_scale": 1.4}), "Sub", 1.0)}
    assert set(events) == {"satu", "dua", "tiga"}
    assert r"\fscx140\fscy140" in events["dua"][9]
    assert r"\1c&H004DE1FF&" in events["dua"][9]
    for placed in _layout((0, 1), 1.4):
        assert position(events[placed.text]) == (round(placed.cx), round(placed.cy))
        assert (r"\fscx" in events[placed.text][9]) == (placed.text == "dua")


@pytest.mark.parametrize("sub", [{"highlight_scale": 1.4}, {"highlight_box": HIGHLIGHT_BOX}])
def test_gap_between_words_has_no_active_emphasis(sub):
    ass = _ass(sub)
    gap = events_at(ass, "Sub", 1.35)
    assert [plain_text(row) for row in gap] == ["satu dua tiga"]
    assert r"\fscx" not in gap[0][9] and r"\1c" not in gap[0][9]
    assert events_at(ass, "SubBox", 1.35) == []


@pytest.mark.parametrize(
    "sub",
    [
        {"animation": {"mode": "word", "type": "pop"}},
        {"animation": {"mode": "active", "type": "sweep"}},
        {"animation": {"mode": "active", "type": "dim"}},
        {"mode": "line"},
    ],
)
def test_unsupported_mode_ignores_emphasis(sub):
    assert _ass({**sub, "highlight_scale": 1.4, "highlight_box": HIGHLIGHT_BOX}) == _ass(sub)


def test_line_animation_decides_support():
    sweep = _line(animation=CaptionAnimation(mode="active", type="sweep"))
    assert _ass({"highlight_scale": 1.4}, sweep) == _ass({}, sweep)


def test_active_anim_scale_multiplied():
    ass = _ass({"highlight_scale": 1.4, "animation": {"mode": "active", "type": "pop"}})
    start = events_at(ass, "Sub", 0.81)
    popping = next(row[9] for row in start if plain_text(row) == "dua")
    assert popping.count(r"\fscx140\fscy140") == 2
    assert r"\fscx165\fscy165" in popping
    settled = next(row[9] for row in events_at(ass, "Sub", 1.15) if plain_text(row) == "dua")
    assert r"\fscx140\fscy140" in settled and r"\t(" not in settled


def test_moving_active_anim_keeps_scale():
    ass = _ass({"highlight_scale": 1.4, "animation": {"mode": "active", "type": "rise"}})
    moving = [row[9] for row in dialogues(ass, "Sub") if r"\move" in row[9]]
    assert moving and all(r"\fscx140\fscy140" in text for text in moving)


@pytest.mark.parametrize("animation", [{"mode": "none", "type": "pop"}, {"mode": "active", "type": "pop"}])
def test_scale_one_without_box_bytes_unchanged(animation):
    explicit = _ass({"animation": animation, "highlight_scale": 1.0, "highlight_box": {"enabled": False}})
    assert explicit == _ass({"animation": animation})
    assert r"\fscx140" not in explicit


def test_overflowing_row_uses_lowered_scale():
    line = SubtitleLine(id=1, start=0.0, end=2.0, text="ini kalimat panjang sekali", words=[])
    events = events_at(_ass({"highlight_scale": 1.6}, line), "Sub", 0.75)
    active = next(row[9] for row in events if plain_text(row) == "kalimat")
    assert r"\fscx117\fscy117" in active


def test_edited_line_without_word_times_gets_emphasis():
    line = SubtitleLine(id=1, start=0.0, end=2.0, text="satu dua", words=[], edited=True)
    active = [plain_text(r) for r in events_at(_ass({"highlight_scale": 1.4}, line), "Sub", 1.5) if r"\fscx" in r[9]]
    assert active == ["dua"]


def test_events_cover_line_without_overlap():
    ass = _ass({"highlight_scale": 1.4, "animation": {"mode": "active", "type": "bounce"}})
    for step in range(50, 200, 5):
        shown = " ".join(plain_text(row) for row in events_at(ass, "Sub", step / 100))
        assert sorted(shown.split()) == ["dua", "satu", "tiga"], step


def test_highlight_box_per_active_word_interval():
    ass = _ass({"highlight_scale": 1.4, "highlight_box": HIGHLIGHT_BOX})
    boxes = dialogues(ass, "SubBox")
    assert [(seconds(row[1]), seconds(row[2])) for row in boxes] == [(0.5, 0.8), (0.8, 1.2), (1.5, 2.0)]
    placed = _layout((0, 1), 1.4)[1]
    assert position(boxes[1]) == (round(placed.cx), round(placed.cy))
    xs = [int(n) for n in re.findall(r"[mlb ](\d+) \d+", boxes[1][9].split(r"\p1}")[1])]
    assert max(xs) == pytest.approx(text_width("dua", FAMILY, SIZE) * 1.4 + 20, abs=1)
    ys = [int(n) for n in re.findall(r"\d+ (\d+)", boxes[1][9].split(r"\p1}")[1])]
    assert max(ys) == pytest.approx(line_height(FAMILY, SIZE) * 1.4 + 20, abs=1)


def test_highlight_box_layer_between_line_box_and_text():
    ass = _ass({"highlight_box": HIGHLIGHT_BOX, "box": {"enabled": True, "color": "#000000"}})
    boxes = events_at(ass, "SubBox", 1.0)
    line_box = next(row for row in boxes if r"\1c&H00000000&" in row[9])
    word_box = next(row for row in boxes if r"\1c&H001FD2FF&" in row[9])
    assert (seconds(line_box[1]), seconds(line_box[2])) == (0.5, 2.0)
    text_layers = {layer(row) for row in events_at(ass, "Sub", 1.0)}
    assert layer(line_box) < layer(word_box) < min(text_layers)


def test_highlight_box_without_line_box():
    ass = _ass({"highlight_box": HIGHLIGHT_BOX})
    boxes = events_at(ass, "SubBox", 1.0)
    assert len(boxes) == 1
    assert layer(boxes[0]) < min(layer(row) for row in events_at(ass, "Sub", 1.0))


def test_line_box_fits_widest_scaled_row():
    ass = _ass({"highlight_scale": 1.4, "box": {"enabled": True, "padding": 16}})
    drawing = dialogues(ass, "SubBox")[0][9].split(r"\p1}")[1]
    xs = [int(n) for n in re.findall(r"[mlb ](\d+) \d+", drawing)]
    assert max(xs) == pytest.approx(widest_active_row(ROWS[0], FAMILY, SIZE, " ", 1.4) + 32, abs=1)


def test_hook_and_label_stay_above_highlight_box():
    style = deep_merge(
        default_style(),
        {
            "subtitle": {"mode": "highlight_word", "highlight_box": HIGHLIGHT_BOX, "box": {"enabled": True}},
            "hook": {"box": {"enabled": True}},
        },
    )
    label = {"id": "l1", "type": "label", "start": 0.0, "end": 3.0, "x": 0.5, "y": 0.5, "text": "Label"}
    ass = build_ass_v2([_line()], "Judul", 3.0, style, [label], 3.0, language="id")
    order = [max(layer(row) for row in dialogues(ass, name)) for name in ("SubBox", "Sub", "HookBox", "Hook", "LabelBox", "Label")]
    assert order == sorted(set(order))


def test_bilingual_original_stays_above_rows():
    line = SubtitleLine(id=1, start=0.0, end=2.0, text="satu dua", words=[], original="one two")
    ass = _ass({"highlight_scale": 1.4}, line)
    originals = [row for row in dialogues(ass, "Sub") if plain_text(row) == "one two"]
    assert [(seconds(row[1]), seconds(row[2])) for row in originals] == [(0.0, 2.0)]
    others = [position(row)[1] for row in dialogues(ass, "Sub") if plain_text(row) != "one two"]
    assert position(originals[0])[1] < min(others)


@pytest.mark.parametrize("width", ["text", "full"])
def test_long_bilingual_original_wraps_upwards(width):
    original = "this is a rather long original sentence here"
    line = SubtitleLine(id=1, start=0.0, end=2.0, text="satu dua", words=[], original=original)
    ass = _ass({"highlight_scale": 1.2, "box": {"enabled": True, "width": width, "padding": 0}}, line)
    rows = [row for row in dialogues(ass, "Sub") if r"\fs75" in row[9]]
    assert len(rows) == 2
    assert " ".join(plain_text(row) for row in rows) == original
    assert all(text_width(plain_text(row), FAMILY, 75) <= 960 for row in rows)
    ys = [position(row)[1] for row in rows]
    main_top = 1920 - 420 - line_height(FAMILY, SIZE)
    assert ys[1] == pytest.approx(main_top - 75 / 2, abs=1)
    assert ys[0] == pytest.approx(ys[1] - 75, abs=1)
    box_center = position(dialogues(ass, "SubBox")[0])[1]
    assert box_center == pytest.approx((1920 - 420 + main_top - 150) / 2, abs=1)


@pytest.mark.parametrize("animation", [{"mode": "none", "type": "pop"}, {"mode": "active", "type": "rise"}])
def test_word_on_highlight_box_has_no_outline(animation):
    boxed = events_at(_ass({"highlight_box": HIGHLIGHT_BOX, "animation": animation}), "Sub", 0.85)
    assert {plain_text(row) for row in boxed if r"\bord0" in row[9]} == {"dua"}
    scaled = events_at(_ass({"highlight_scale": 1.4, "animation": animation}), "Sub", 0.85)
    assert all(r"\bord0" not in row[9] for row in scaled)


def test_second_font_tags_on_active_word_only():
    ass = _ass({"highlight_font": "Lilita One"})
    events = {plain_text(row): row for row in events_at(ass, "Sub", 1.0)}
    assert set(events) == {"satu", "dua", "tiga"}
    assert r"\fnLilita One\fs76\b0" in events["dua"][9]
    placed = active_word_layout(ROWS, FAMILY, SIZE, "bottom", 420, " ", (0, 1), 1.0, "Lilita One")[0]
    for word in placed:
        assert position(events[word.text]) == (round(word.cx), round(word.cy))
        assert (r"\fn" in events[word.text][9]) == (word.text == "dua")


def test_second_font_bold_flag_normalizes_to_one():
    from app.pipeline.ass_emphasis import word_font_tags
    from app.pipeline.caption_layout import WordFont

    assert word_font_tags(None) == ""
    assert word_font_tags(WordFont("Lilita One", 76)) == r"\fnLilita One\fs76\b0"
    assert word_font_tags(WordFont("Rubik Bold", 80)) == r"\fnRubik\fs80\b1"


def test_second_font_tags_in_animation_and_rest():
    ass = _ass({"highlight_font": "Lilita One", "animation": {"mode": "active", "type": "pop"}})
    anim_row = next(row[9] for row in events_at(ass, "Sub", 0.81) if plain_text(row) == "dua")
    rest_row = next(row[9] for row in events_at(ass, "Sub", 1.15) if plain_text(row) == "dua")
    assert r"\fnLilita One\fs76\b0" in anim_row
    assert r"\fnLilita One\fs76\b0" in rest_row


def test_second_font_without_scale_or_box_uses_emphasis_path():
    ass = _ass({"highlight_font": "Bangers", "highlight_scale": 1.0, "highlight_box": {"enabled": False}})
    events = events_at(ass, "Sub", 1.0)
    assert len(events) == 3
    active = next(row[9] for row in events if plain_text(row) == "dua")
    assert r"\fnBangers\fs111\b0" in active


def test_highlight_box_keeps_main_font_height():
    plain_ass = _ass({"highlight_box": HIGHLIGHT_BOX})
    sec_ass = _ass({"highlight_font": "Bangers", "highlight_box": HIGHLIGHT_BOX})
    plain_box = events_at(plain_ass, "SubBox", 1.0)[0]
    sec_box = events_at(sec_ass, "SubBox", 1.0)[0]
    assert position(sec_box)[1] == position(plain_box)[1]
    placed = active_word_layout(ROWS, FAMILY, SIZE, "bottom", 420, " ", (0, 1), 1.0, "Bangers")[0][1]
    assert position(sec_box)[0] == round(placed.cx)

    def extents(box_row):
        drawing = box_row[9].split(r"\p1}")[1]
        xs = [int(n) for n in re.findall(r"[mlb ](\d+) \d+", drawing)]
        ys = [int(n) for n in re.findall(r"\d+ (\d+)", drawing)]
        return max(xs), max(ys)

    _, plain_h = extents(plain_box)
    sec_w, sec_h = extents(sec_box)
    assert sec_h == plain_h
    assert sec_w == pytest.approx(placed.width + 20, abs=1)


def test_line_box_fits_second_font():
    row = ["INI", "KALIMAT", "PANJANG"]
    line = SubtitleLine(id=1, start=0.0, end=2.0, text=" ".join(row), words=[])
    style = deep_merge(
        default_style(),
        {
            "font_family": "Bebas Neue",
            "subtitle": {
                "mode": "highlight_word",
                "size": 140,
                "highlight_font": "Archivo Black",
                "box": {"enabled": True, "padding": 16},
            },
            "hook": {"enabled": False},
        },
    )
    ass = build_ass_v2([line], "", 0.0, style, [], 3.0, language="id")
    drawing = dialogues(ass, "SubBox")[0][9].split(r"\p1}")[1]
    xs = [int(n) for n in re.findall(r"[mlb ](\d+) \d+", drawing)]
    want = widest_active_row(row, "Bebas Neue", 140, " ", 1.0, "Archivo Black") + 32
    assert max(xs) == pytest.approx(want, abs=1)


def test_same_family_bytes_unchanged():
    assert _ass({"highlight_font": FAMILY}) == _ass({})
