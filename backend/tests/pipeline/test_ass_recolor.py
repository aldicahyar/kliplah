"""Text colour of single subtitle lines and of marked title words in the ASS output (V25a)."""
import re

import pytest

from app.core.models import CaptionAnimation, SubtitleLine, Word
from app.domain.style import IN_TYPES, OUT_TYPES, deep_merge, default_style
from app.pipeline.ass_recolor import color_marked_chars, tint_line_events, title_char_ranges
from app.pipeline.ass_v2 import build_ass_v2
from tests.pipeline.ass_helpers import dialogues, events_at, plain_text, style_fields

TOKENS = ["satu", "dua", "tiga"]
LINE_COLOR, LINE_ASS = "#FF8FB1", "&H00B18FFF"
HIGHLIGHT_ASS = "&H004DE1FF"
STYLE_ASS = "&H00FFFFFF"
BOX = {"enabled": True, "color": "#101010", "opacity": 0.8}
STATIC = {"mode": "none", "type": "pop"}
ANIMATIONS = [
    STATIC,
    *({"mode": "word", "type": kind} for kind in ("fade", "rise", "typewriter")),
    *({"mode": "active", "type": kind} for kind in ("pop", "rise", "sweep", "dim")),
]
MODES = ("line", "highlight_word", "keyword")
_BLOCK_OR_LETTER_RE = re.compile(r"\{([^}]*)\}|(\\N)|(.)")
_COLOR_OR_RESET_RE = re.compile(r"\\1?c(&H[0-9A-F]+)&|\\r")


def _line(**extra: object) -> SubtitleLine:
    words = [Word(w=w, start=i * 0.8, end=(i + 1) * 0.8) for i, w in enumerate(TOKENS)]
    values = {"id": 1, "start": 0.0, "end": 2.4, "text": " ".join(TOKENS), "words": words, "language": "id"}
    return SubtitleLine(**{**values, **extra})


def _ass(sub: dict, *lines: SubtitleLine) -> str:
    style = deep_merge(default_style(), {"subtitle": sub, "hook": {"enabled": False}})
    return build_ass_v2(list(lines), "", 0.0, style, [], 6.0)


def _letter_colors(row: list[str]) -> list[tuple[str, str]]:
    """Return every visible letter of an event with the fill colour libass gives it."""
    color, out = STYLE_ASS, []
    for tags, _, letter in _BLOCK_OR_LETTER_RE.findall(row[9]):
        for match in _COLOR_OR_RESET_RE.finditer(tags):
            color = match[1] or STYLE_ASS
        if letter.strip():
            out.append((letter, color))
    return out


def _colors(ass: str) -> set[str]:
    return {color for row in dialogues(ass, "Sub") for _, color in _letter_colors(row)}


@pytest.mark.parametrize("original", [None, "one two three"])
@pytest.mark.parametrize("box", [{"enabled": False}, BOX])
@pytest.mark.parametrize("animation", ANIMATIONS, ids=lambda a: f"{a['mode']}-{a['type']}")
@pytest.mark.parametrize("mode", MODES)
def test_line_color_replaces_only_the_ordinary_color(mode: str, animation: dict, box: dict, original: str | None):
    sub = {"mode": mode, "animation": animation, "box": box}
    line = _line(marks=[1], original=original)
    plain = [_letter_colors(row) for row in dialogues(_ass(sub, line), "Sub")]
    colored = [
        _letter_colors(row) for row in dialogues(_ass(sub, line.model_copy(update={"color": LINE_COLOR})), "Sub")
    ]
    assert any(color == STYLE_ASS for letters in plain for _, color in letters)
    assert colored == [
        [(letter, LINE_ASS if color == STYLE_ASS else color) for letter, color in letters] for letters in plain
    ]


@pytest.mark.parametrize("sub", [
    {"mode": "highlight_word"},
    {"mode": "highlight_word", "box": BOX},
    {"mode": "highlight_word", "highlight_scale": 1.4},
    {"mode": "highlight_word", "animation": {"mode": "active", "type": "sweep"}},
    {"mode": "highlight_word", "animation": {"mode": "active", "type": "dim"}},
    {"mode": "keyword"},
], ids=["static", "boxed", "larger", "sweep", "dim", "keyword"])
def test_highlighted_word_keeps_its_color(sub: dict):
    ass = _ass(sub, _line(marks=[1], color=LINE_COLOR))
    letters = [pair for row in events_at(ass, "Sub", 1.2) for pair in _letter_colors(row)]
    assert {letter for letter, color in letters if color == HIGHLIGHT_ASS} == set("dua")
    assert _colors(ass) == {LINE_ASS, HIGHLIGHT_ASS}


def test_sweep_fills_from_the_line_color():
    sweep = {"mode": "active", "type": "sweep"}
    ass = _ass({"animation": sweep}, _line(color=LINE_COLOR))
    filling = [row[9] for row in dialogues(ass, "Sub") if r"\kf" in row[9]]
    assert filling and all(rf"\2c{LINE_ASS}&\kf" in text for text in filling)
    assert STYLE_ASS not in "".join(filling)


def test_only_the_colored_line_changes():
    other = _line(id=2, start=3.0, end=5.4, words=[])
    ass = _ass({}, _line(color=LINE_COLOR), other)
    assert ass.splitlines()[-1] == _ass({}, _line(), other).splitlines()[-1]
    assert LINE_ASS in ass


@pytest.mark.parametrize("mode", MODES)
@pytest.mark.parametrize("animation", ANIMATIONS, ids=lambda a: f"{a['mode']}-{a['type']}")
def test_copies_outline_and_boxes_do_not_change(mode: str, animation: dict):
    sub = {
        "mode": mode, "animation": animation, "box": BOX, "glow": {"enabled": True},
        "shadow": {"enabled": True, "softness": 6}, "highlight_box": {"enabled": True},
    }
    line = _line(marks=[1])
    plain, colored = _ass(sub, line), _ass(sub, line.model_copy(update={"color": LINE_COLOR}))
    for style in ("SubGlow", "SubShade", "SubBox"):
        assert dialogues(plain, style) and dialogues(colored, style) == dialogues(plain, style)
    assert style_fields(colored, "Sub") == style_fields(plain, "Sub")


def test_line_animation_and_color_together():
    line = _line(color=LINE_COLOR, animation=CaptionAnimation(mode="active", type="dim"))
    assert _colors(_ass({}, line)) == {LINE_ASS}


def test_tint_covers_the_text_before_the_first_tag_and_after_a_reset():
    event = r"Dialogue: 0,0:00:00.00,0:00:01.00,Sub,,0,0,0,,satu, {\c&H004DE1FF&}dua{\r} tiga"
    [tinted] = tint_line_events([event], LINE_COLOR)
    assert tinted.endswith(rf",,{{\1c{LINE_ASS}&}}satu, {{\c&H004DE1FF&}}dua{{\r\1c{LINE_ASS}&}} tiga")
    assert plain_text(tinted.split(",", 9)) == "satu, dua tiga"


def test_tint_leaves_other_styles_alone():
    events = [r"Dialogue: 1,0:00:00.00,0:00:01.00,SubBox,,0,0,0,,{\p1}m 0 0{\p0}"]
    assert tint_line_events(events, LINE_COLOR) == events


# ---------- marked title words ----------

TITLE = "Rugi dua miliar sebulan"
TITLE_RANGES = [(4, 13)]  # "dua miliar"
MARK_COLOR, MARK_ASS = "#E11D48", "&H00481DE1"
TITLE_LOOKS = [("none", "none"), *((kind, "none") for kind in IN_TYPES if kind != "none"),
               *(("none", kind) for kind in OUT_TYPES if kind != "none"), ("typewriter", "fade")]
_ALPHA_BLOCK_RE = re.compile(r"\{[^}]*\\1a[^}]*\}")


def _title_ass(hook: dict, title: str = TITLE, ranges: list[tuple[int, int]] | None = None) -> str:
    style = deep_merge(default_style(), {"hook": {"mark_color": MARK_COLOR, **hook}})
    ranges = TITLE_RANGES if ranges is None else ranges
    return build_ass_v2([_line()], title, 3.0, style, [], 6.0, hook_mark_ranges=ranges)


def _marked_letters(ass: str) -> list[str]:
    """Return the letters in the second colour, one string per title event."""
    return ["".join(letter for letter, color in _letter_colors(row) if color == MARK_ASS)
            for row in dialogues(ass, "Hook")]


# 96 breaks after the marked words, 150 breaks between them, 300 splits "miliar" itself.
@pytest.mark.parametrize("size", [96, 150, 300])
@pytest.mark.parametrize("box", [{"enabled": False}, BOX])
@pytest.mark.parametrize("anim_in, anim_out", TITLE_LOOKS)
def test_only_the_marked_title_words_get_the_second_color(size: int, box: dict, anim_in: str, anim_out: str):
    ass = _title_ass({"size": size, "box": box, "animation": {"in": anim_in, "out": anim_out}})
    marked = _marked_letters(ass)
    assert "\\N" in dialogues(ass, "Hook")[0][9]
    assert marked and set(marked) == {"duamiliar"}
    for row in dialogues(ass, "Hook"):
        assert {color for _, color in _letter_colors(row)} == {MARK_ASS, STYLE_ASS}


@pytest.mark.parametrize("anim_in, anim_out", TITLE_LOOKS)
def test_second_color_changes_nothing_but_color_tags(anim_in: str, anim_out: str):
    hook = {"box": BOX, "glow": {"enabled": True}, "shadow": {"enabled": True, "softness": 6},
            "animation": {"in": anim_in, "out": anim_out}}
    plain, colored = _title_ass(hook, ranges=[]), _title_ass(hook)
    assert plain != colored
    assert re.sub(r"\{\\1c&H[0-9A-F]+&\}", "", colored) == plain
    for style in ("HookBox", "HookGlow", "HookShade", "Sub"):
        assert dialogues(plain, style) and dialogues(colored, style) == dialogues(plain, style)


def test_typewriter_keeps_the_timing_of_every_letter():
    hook = {"animation": {"in": "typewriter", "out": "none"}, "shadow": {"enabled": True, "softness": 0}}
    plain, colored = (dialogues(_title_ass(hook, ranges=ranges), "Hook")[0][9] for ranges in ([], TITLE_RANGES))
    assert len(_ALPHA_BLOCK_RE.findall(plain)) >= len(TITLE.replace(" ", ""))
    assert _ALPHA_BLOCK_RE.findall(colored) == _ALPHA_BLOCK_RE.findall(plain)


@pytest.mark.parametrize("hook, ranges", [
    ({"mark_color": None}, TITLE_RANGES), ({}, []), ({}, [(90, 95)]), ({"enabled": False}, TITLE_RANGES)])
def test_title_without_second_color_or_marks_stays_the_same(hook: dict, ranges: list[tuple[int, int]]):
    style = deep_merge(default_style(), {"hook": hook})
    before = build_ass_v2([_line()], TITLE, 3.0, style, [], 6.0)
    assert _title_ass(hook, ranges=ranges) == before


def test_title_returns_to_its_own_color():
    ass = _title_ass({"color": "#00FF00"})
    assert dialogues(ass, "Hook")[0][9] == (
        rf"Rugi {{\1c{MARK_ASS}&}}dua miliar\N{{\1c&H0000FF00&}}sebulan")


def test_touching_ranges_and_other_styles():
    events = [f"Dialogue: 1,0:00:00.00,0:00:01.00,{style},,0,0,0,,ab, cd" for style in ("Hook", "HookBox")]
    title, box = color_marked_chars(events, "Hook", [(0, 1), (1, 3)], MARK_COLOR, "#FFFFFF")
    assert title.endswith(rf",,{{\1c{MARK_ASS}&}}ab, {{\1c&H00FFFFFF&}}cd")
    assert box == events[1]


@pytest.mark.parametrize("title, marks, language, expected", [
    (TITLE, [1, 2], "id", "duamiliar"),
    ("harga {} oke", [2], "id", "oke"),
    ("harga {} oke", [1], "id", ""),
    ("harga {} oke", [0, 1, 2], "id", "hargaoke"),
    ("{ha}rga {o}ke \\ sip", [1, 2], "id", "oke/"),
    ("satu\r\n dua\u00a0tiga ", [2], "id", "tiga"),
    ("wow \U0001f469\u200d\U0001f4bb\ufe0f cafe\u0301 oke", [2], "id", "cafe\u0301"),
    ("wow \U0001f469\u200d\U0001f4bb\ufe0f cafe\u0301 oke", [1], "id", "\U0001f469\u200d\U0001f4bb\ufe0f"),
    ("\u6570{\u5b57}\u306e\u8a71", [2, 5], "ja", "\u5b57\u8a71"),
    ("satu dua", [1, 7], "id", "dua"),
    ("\u6570\u5b57\u306e\u8a71", [2, 3], None, ""),
    ("", [0], None, ""),
])
@pytest.mark.parametrize("anim_in", ["none", "typewriter"])
def test_marks_of_the_typed_title_find_their_letters(
    title: str, marks: list[int], language: str | None, expected: str, anim_in: str
):
    ranges = title_char_ranges(title, [{"i": i, "by": "user"} for i in marks], language)
    ass = _title_ass({"size": 200, "animation": {"in": anim_in, "out": "none"}}, title, ranges)
    assert set(_marked_letters(ass)) <= {expected}
    assert bool(_marked_letters(ass)) is bool(title)
