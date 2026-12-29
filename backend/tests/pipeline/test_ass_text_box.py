"""Tests for ASS vector text box rendering (V19a Tasks 4 & 5)."""
import json
import re

import pytest

from app.core.config import REPO_DIR
from app.core.models import SubtitleLine, Word
from app.domain.clip_doc import Overlay
from app.domain.style import deep_merge, default_style
from app.pipeline.ass_v2 import build_ass_v2
from app.pipeline.caption_layout import CAPTION_MAX_WIDTH, balance_break_lines, line_height, text_width


def _style_fields(ass_text: str, name: str) -> list[str]:
    prefix = f"Style: {name},"
    matches = [line for line in ass_text.splitlines() if line.startswith(prefix)]
    assert len(matches) == 1, f"Expected 1 Style line for {name}, got {len(matches)}: {matches}"
    return matches[0][len("Style: ") :].split(",")


def _dialogues(ass_text: str, style_name: str | None = None) -> list[str]:
    out = [line for line in ass_text.splitlines() if line.startswith("Dialogue: ")]
    if style_name is None:
        return out
    return [line for line in out if line.split(",", 9)[3] == style_name]


def _layer(dialogue: str) -> int:
    return int(dialogue.split(",", 1)[0].split(":", 1)[1].strip())


def _times(dialogue: str) -> tuple[str, str]:
    parts = dialogue.split(",", 9)
    return parts[1], parts[2]


def _payload(dialogue: str) -> str:
    return dialogue.split(",", 9)[9]


def test_subtitle_box_is_one_drawing_event_per_line():
    lines = [
        SubtitleLine(id=1, start=0.5, end=2.0, text="halo semua", words=[]),
        SubtitleLine(id=2, start=2.2, end=3.5, text="apa kabar", words=[]),
    ]
    style = deep_merge(
        default_style(),
        {
            "subtitle": {
                "box": {"enabled": True, "color": "#112233", "opacity": 0.55, "padding": 16, "radius": 12},
            },
            "hook": {"enabled": False},
        },
    )
    ass = build_ass_v2(lines, "", 0.0, style, [], 5.0, language="id")
    sub_fields = _style_fields(ass, "Sub")
    assert sub_fields[15] == "1"

    box_evs = _dialogues(ass, "SubBox")
    sub_evs = _dialogues(ass, "Sub")
    assert len(box_evs) == 2
    assert len(sub_evs) == 2
    for b_ev, s_ev in zip(box_evs, sub_evs):
        assert _times(b_ev) == _times(s_ev)
        assert _layer(b_ev) < _layer(s_ev)
        assert r"\p1}" in _payload(b_ev)
        assert " b " in _payload(b_ev)
        assert r"\3a" not in _payload(s_ev)
        assert r"\4a" not in _payload(s_ev)


def test_highlight_word_static_box_spans_whole_line():
    line = SubtitleLine(
        id=1,
        start=0.5,
        end=2.0,
        text="satu dua tiga",
        words=[
            Word(w="satu", start=0.5, end=1.0),
            Word(w="dua", start=1.0, end=1.5),
            Word(w="tiga", start=1.5, end=2.0),
        ],
    )
    style = deep_merge(
        default_style(),
        {
            "subtitle": {
                "mode": "highlight_word",
                "box": {"enabled": True, "color": "#000000", "opacity": 0.6, "radius": 12},
            },
            "hook": {"enabled": False},
        },
    )
    ass = build_ass_v2([line], "", 0.0, style, [], 5.0, language="id")
    box_evs = _dialogues(ass, "SubBox")
    sub_evs = _dialogues(ass, "Sub")
    assert len(box_evs) == 1
    assert len(sub_evs) == 3
    assert _times(box_evs[0]) == ("0:00:00.50", "0:00:02.00")


def test_animated_word_box_single_event_under_words():
    line = SubtitleLine(
        id=1,
        start=0.5,
        end=2.0,
        text="halo semua kabar",
        words=[
            Word(w="halo", start=0.5, end=1.0),
            Word(w="semua", start=1.0, end=1.5),
            Word(w="kabar", start=1.5, end=2.0),
        ],
    )
    style = deep_merge(
        default_style(),
        {
            "subtitle": {
                "animation": {"mode": "word", "type": "rise"},
                "box": {"enabled": True, "color": "#000000", "opacity": 0.55, "radius": 16},
            },
            "hook": {"enabled": False},
        },
    )
    ass = build_ass_v2([line], "", 0.0, style, [], 5.0, language="id")
    box_evs = _dialogues(ass, "SubBox")
    sub_evs = _dialogues(ass, "Sub")
    assert len(box_evs) == 1
    assert _times(box_evs[0]) == ("0:00:00.50", "0:00:02.00")
    assert all(_layer(box_evs[0]) < _layer(ev) for ev in sub_evs)
    assert all(r"\3a" not in _payload(ev) and r"\4a" not in _payload(ev) for ev in sub_evs)


def test_wrapped_boxed_line_has_explicit_rows():
    tokens = ["satu", "dua", "tiga", "empat", "lima", "enam"]
    expected_rows = balance_break_lines(tokens, "Montserrat ExtraBold", 104, CAPTION_MAX_WIDTH, " ")
    assert len(expected_rows) == 2
    expected_text = r"\N".join(" ".join(row) for row in expected_rows)

    line = SubtitleLine(id=1, start=0.5, end=3.0, text=" ".join(tokens), words=[])
    style = deep_merge(
        default_style(),
        {
            "subtitle": {
                "size": 104,
                "box": {"enabled": True, "color": "#000000", "opacity": 0.6, "radius": 12},
            },
            "hook": {"enabled": False},
        },
    )
    ass = build_ass_v2([line], "", 0.0, style, [], 5.0, language="id")
    sub_evs = _dialogues(ass, "Sub")
    box_evs = _dialogues(ass, "SubBox")
    assert len(sub_evs) == 1
    assert len(box_evs) == 1
    assert expected_text in _payload(sub_evs[0])
    assert r"\an5\pos(540," in _payload(sub_evs[0])
    drawing = re.search(r"\\p1\}(.+)\{\\p0\}$", _payload(box_evs[0]))
    assert drawing is not None
    assert len(re.findall(r"\bm\b", drawing.group(1))) == 2


def test_bilingual_box_includes_original_row():
    line = SubtitleLine(
        id=1,
        start=0.5,
        end=2.5,
        text="halo semua",
        words=[],
        original="hello everyone",
    )
    style = deep_merge(
        default_style(),
        {
            "subtitle": {
                "size": 104,
                "box": {"enabled": True, "color": "#000000", "opacity": 0.6, "radius": 12},
            },
            "hook": {"enabled": False},
        },
    )
    ass = build_ass_v2([line], "", 0.0, style, [], 5.0, language="id")
    box_evs = _dialogues(ass, "SubBox")
    assert len(box_evs) == 1
    drawing = re.search(r"\\p1\}(.+)\{\\p0\}$", _payload(box_evs[0]))
    assert drawing is not None
    assert len(re.findall(r"\bm\b", drawing.group(1))) == 2
    sub_evs = _dialogues(ass, "Sub")
    assert any("hello everyone" in _payload(ev) and r"\fs75" in _payload(ev) for ev in sub_evs)
    assert any("halo semua" in _payload(ev) for ev in sub_evs)


def test_box_full_width_subtitle():
    line = SubtitleLine(id=1, start=0.5, end=2.5, text="pendek", words=[])
    style = deep_merge(
        default_style(),
        {
            "subtitle": {
                "box": {"enabled": True, "color": "#000000", "opacity": 0.7, "width": "full", "radius": 0},
            },
            "hook": {"enabled": False},
        },
    )
    ass = build_ass_v2([line], "", 0.0, style, [], 5.0, language="id")
    box_evs = _dialogues(ass, "SubBox")
    assert len(box_evs) == 1
    drawing = re.search(r"\\p1\}(.+)\{\\p0\}$", _payload(box_evs[0]))
    assert drawing is not None
    xs = [int(v) for v in re.findall(r"-?\d+", drawing.group(1))[0::2]]
    assert min(xs) == 0
    assert max(xs) == 1080


def test_box_outline_only_ring():
    line = SubtitleLine(id=1, start=0.5, end=2.5, text="bingkai", words=[])
    style = deep_merge(
        default_style(),
        {
            "subtitle": {
                "outline_color": "#000000",
                "outline_width": 6,
                "box": {
                    "enabled": True,
                    "color": "#FFD21F",
                    "opacity": 1.0,
                    "filled": False,
                    "outline_width": 6,
                    "radius": 60,
                },
            },
            "hook": {"enabled": False},
        },
    )
    ass = build_ass_v2([line], "", 0.0, style, [], 5.0, language="id")
    sub_fields = _style_fields(ass, "Sub")
    assert sub_fields[15] == "1"
    assert sub_fields[16] == "6"
    box_evs = _dialogues(ass, "SubBox")
    assert len(box_evs) == 1
    drawing = re.search(r"\\p1\}(.+)\{\\p0\}$", _payload(box_evs[0]))
    assert drawing is not None
    assert len(re.findall(r"\bm\b", drawing.group(1))) == 2


def test_filled_box_hides_text_outline():
    style = deep_merge(
        default_style(),
        {
            "subtitle": {
                "outline_width": 8,
                "box": {"enabled": True, "filled": True, "color": "#000000", "opacity": 0.6},
            },
            "hook": {"enabled": False},
        },
    )
    ass = build_ass_v2([], "", 0.0, style, [], 5.0, language="id")
    sub_fields = _style_fields(ass, "Sub")
    assert sub_fields[15] == "1"
    assert sub_fields[16] == "0"


def test_no_box_output_unchanged():
    snaps = json.loads(
        (REPO_DIR / "backend" / "tests" / "pipeline" / "snapshots" / "v15a_no_anim_ass.json").read_text(encoding="utf-8")
    )
    line = SubtitleLine(
        id=1,
        start=0.5,
        end=2.0,
        text="halo semua apa kabar",
        words=[
            Word(w="halo", start=0.5, end=0.8),
            Word(w="semua", start=0.8, end=1.2),
            Word(w="apa", start=1.2, end=1.5),
            Word(w="kabar", start=1.5, end=2.0),
        ],
    )
    got = build_ass_v2([line], "Hook", 3.0, default_style(), [], 10.0, language="id")
    assert got == snaps["default_line"]
    assert "SubBox" not in got
    assert "HookBox" not in got
    assert "LabelBox" not in got


def test_hook_box_static():
    style = deep_merge(
        default_style(),
        {
            "hook": {
                "size": 96,
                "box": {"enabled": True, "color": "#FFD21F", "opacity": 1.0, "padding": 16, "radius": 24},
            }
        },
    )
    ass = build_ass_v2([], "Hook Baris Satu Dan Dua Lebih Panjang", 3.0, style, [], 6.0, language="id")
    hook_boxes = _dialogues(ass, "HookBox")
    hooks = _dialogues(ass, "Hook")
    assert len(hook_boxes) == 1
    assert len(hooks) == 1
    assert _times(hook_boxes[0]) == ("0:00:00.00", "0:00:03.00")
    assert _times(hooks[0]) == ("0:00:00.00", "0:00:03.00")
    assert _layer(hook_boxes[0]) < _layer(hooks[0])
    assert r"\an5\pos(540," in _payload(hooks[0])
    drawing = re.search(r"\\p1\}(.+)\{\\p0\}$", _payload(hook_boxes[0]))
    assert drawing is not None
    expected_rows = _payload(hooks[0]).split("}", 1)[1].count(r"\N") + 1
    assert expected_rows >= 2
    assert len(re.findall(r"\bm\b", drawing.group(1))) == expected_rows


def test_hook_box_follows_in_out_animation():
    style = deep_merge(
        default_style(),
        {
            "hook": {
                "box": {"enabled": True, "color": "#D7261E", "opacity": 0.8, "radius": 16},
                "animation": {"in": "slide_left", "out": "fade"},
            }
        },
    )
    ass = build_ass_v2([], "Judul Hook", 3.0, style, [], 6.0, language="id")
    hook_boxes = _dialogues(ass, "HookBox")
    hooks = _dialogues(ass, "Hook")
    assert len(hook_boxes) == len(hooks)
    assert len(hook_boxes) >= 2
    move_re = re.compile(r"\\move\([^)]+\)")
    t_re = re.compile(r"\\t\(\d+,\d+,")
    for b_ev, h_ev in zip(hook_boxes, hooks):
        assert _times(b_ev) == _times(h_ev)
        assert _layer(b_ev) < _layer(h_ev)
        assert move_re.findall(_payload(b_ev)) == move_re.findall(_payload(h_ev))
        assert t_re.findall(_payload(b_ev)) == t_re.findall(_payload(h_ev))
        assert r"\3a" not in _payload(h_ev)
        assert r"\4a" not in _payload(h_ev)


def test_hook_box_typewriter_full_from_start():
    style = deep_merge(
        default_style(),
        {
            "hook": {
                "box": {"enabled": True, "color": "#000000", "opacity": 0.7, "radius": 12},
                "animation": {"in": "typewriter", "out": "none"},
            }
        },
    )
    ass = build_ass_v2([], "Ketik ini", 3.0, style, [], 6.0, language="id")
    hook_boxes = _dialogues(ass, "HookBox")
    assert len(hook_boxes) == 1
    assert _times(hook_boxes[0]) == ("0:00:00.00", "0:00:03.00")
    assert r"\t(" not in _payload(hook_boxes[0])
    assert r"\1a&H4D&" in _payload(hook_boxes[0])


def test_hook_box_full_width_banner():
    style = deep_merge(
        default_style(),
        {
            "hook": {
                "box": {"enabled": True, "color": "#D7261E", "opacity": 1.0, "width": "full", "radius": 0},
            }
        },
    )
    ass = build_ass_v2([], "BREAKING", 3.0, style, [], 6.0, language="id")
    hook_boxes = _dialogues(ass, "HookBox")
    assert len(hook_boxes) == 1
    drawing = re.search(r"\\p1\}(.+)\{\\p0\}$", _payload(hook_boxes[0]))
    assert drawing is not None
    xs = [int(v) for v in re.findall(r"-?\d+", drawing.group(1))[0::2]]
    assert min(xs) == 0
    assert max(xs) == 1080


def test_label_box_rotates_with_text():
    ov = Overlay(
        id="lbl1",
        type="label",
        start=1.0,
        end=4.0,
        x=0.3,
        y=0.4,
        rotation=30.0,
        text="Label Putar",
        style={"box": {"enabled": True, "color": "#FFD21F", "opacity": 0.9, "radius": 20}},
    )
    ass = build_ass_v2([], "", 0.0, default_style(), [ov], 6.0, language="id")
    label_boxes = _dialogues(ass, "LabelBox")
    labels = _dialogues(ass, "Label")
    assert len(label_boxes) == 1
    assert len(labels) == 1
    assert _layer(label_boxes[0]) < _layer(labels[0])
    assert r"\frz30" in _payload(label_boxes[0])
    assert r"\frz30" in _payload(labels[0])
    assert re.search(r"\\pos\(\d+,\d+\)", _payload(label_boxes[0])).group(0) == re.search(
        r"\\pos\(\d+,\d+\)", _payload(labels[0])
    ).group(0)


def test_label_without_box_key_draws_default_box():
    ov = Overlay(
        id="lbl_def",
        type="label",
        start=0.5,
        end=2.5,
        x=0.5,
        y=0.5,
        rotation=0.0,
        text="Bawaan",
        style={},
    )
    ass = build_ass_v2([], "", 0.0, default_style(), [ov], 5.0, language="id")
    label_style = _style_fields(ass, "Label")
    assert label_style[15] == "1"
    label_boxes = _dialogues(ass, "LabelBox")
    assert len(label_boxes) == 1
    payload = _payload(label_boxes[0])
    assert r"\1c&H00000000&" in payload
    assert r"\1a&H66&" in payload
    assert " b " not in payload


def test_label_box_disabled_draws_nothing():
    ov = Overlay(
        id="lbl_off",
        type="label",
        start=0.5,
        end=2.5,
        x=0.5,
        y=0.5,
        rotation=0.0,
        text="Tanpa kotak",
        style={"box": {"enabled": False}},
    )
    ass = build_ass_v2([], "", 0.0, default_style(), [ov], 5.0, language="id")
    assert _dialogues(ass, "LabelBox") == []
    assert "Style: LabelBox," not in ass
    assert len(_dialogues(ass, "Label")) == 1


def _alpha_tags(ass_text: str, style_name: str) -> list[list[str]]:
    """Outline/shadow alpha overrides of every text event, in event order."""
    return [re.findall(r"\\[34]a&H[0-9A-F]{2}&", _payload(ev)) for ev in _dialogues(ass_text, style_name)]


def _ring_style(box_enabled: bool, region: str, animation: dict, *, filled: bool = False) -> dict:
    other = "hook" if region == "subtitle" else "subtitle"
    return deep_merge(
        default_style(),
        {
            region: {
                "box": {"enabled": box_enabled, "color": "#FFFFFF", "opacity": 1.0, "filled": filled},
                "animation": animation,
            },
            other: {"enabled": False},
        },
    )


def _two_word_line() -> SubtitleLine:
    return SubtitleLine(
        id=1,
        start=0.5,
        end=2.0,
        text="halo semua",
        words=[Word(w="halo", start=0.5, end=1.2), Word(w="semua", start=1.2, end=2.0)],
    )


@pytest.mark.parametrize("anim_type", ["fade", "rise"])
def test_outline_ring_word_animation_fades_text_outline(anim_type: str):
    animation = {"mode": "word", "type": anim_type}

    def tags(box_enabled: bool, filled: bool = False) -> list[list[str]]:
        style = _ring_style(box_enabled, "subtitle", animation, filled=filled)
        ass = build_ass_v2([_two_word_line()], "", 0.0, style, [], 3.0, language="id")
        return sorted(_alpha_tags(ass, "Sub"))

    unboxed = tags(box_enabled=False)
    assert any("\\3a&HFF&" in ev for ev in unboxed)
    assert tags(box_enabled=True) == unboxed
    # A filled box hides the outline, so its text events must not bring it back.
    assert not any(tags(box_enabled=True, filled=True))


def test_outline_ring_hook_fades_text_outline():
    animation = {"in": "fade", "out": "fade"}

    def tags(box_enabled: bool, filled: bool = False) -> list[list[str]]:
        style = _ring_style(box_enabled, "hook", animation, filled=filled)
        return _alpha_tags(build_ass_v2([], "Judul", 3.0, style, [], 5.0, language="id"), "Hook")

    unboxed = tags(box_enabled=False)
    assert any("\\3a&HFF&" in ev for ev in unboxed)
    assert tags(box_enabled=True) == unboxed
    assert not any(tags(box_enabled=True, filled=True))


def test_unboxed_animated_words_stay_above_base_with_label_box():
    style = deep_merge(
        default_style(),
        {"subtitle": {"animation": {"mode": "active", "type": "pop"}}, "hook": {"enabled": False}},
    )
    label = Overlay(id="l1", type="label", start=0.0, end=3.0, x=0.5, y=0.25, text="Judul", style={})
    ass = build_ass_v2([_two_word_line()], "", 0.0, style, [label], 3.0, language="id")
    # Animated words carry an explicit scale; libass draws later events of one layer on top.
    order = [(_layer(ev), i, "\\fscx" in _payload(ev)) for i, ev in enumerate(_dialogues(ass, "Sub"))]
    words = [(layer, i) for layer, i, is_word in order if is_word]
    base = [(layer, i) for layer, i, is_word in order if not is_word]
    assert words and base
    assert min(words) > max(base)


@pytest.mark.parametrize("mode", ["none", "word", "active"])
@pytest.mark.parametrize("width", ["text", "full"])
def test_long_bilingual_original_wraps_inside_canvas(mode, width):
    original = "this is a rather long original sentence that would never fit on a single row"
    line = SubtitleLine(id=1, start=0.0, end=2.0, text="satu dua", words=[], original=original)
    style = deep_merge(
        default_style(),
        {
            "subtitle": {
                "size": 104,
                "animation": {"mode": mode, "type": "pop"},
                "box": {"enabled": True, "color": "#000000", "opacity": 0.6, "width": width, "padding": 20},
            },
            "hook": {"enabled": False},
        },
    )
    ass = build_ass_v2([line], "", 0.0, style, [], 5.0, language="id")

    rows = [_payload(ev) for ev in _dialogues(ass, "Sub") if r"\fs75" in _payload(ev)]
    texts = [re.sub(r"\{[^}]*\}", "", row) for row in rows]
    assert len(rows) > 1
    assert " ".join(texts) == original
    family = style["font_family"]
    assert all(text_width(text, family, 75) <= CAPTION_MAX_WIDTH for text in texts)

    ys = [int(re.search(r"\\pos\(540,(\d+)\)", row).group(1)) for row in rows]
    row_height = line_height(family, 75)
    assert [b - a for a, b in zip(ys, ys[1:])] == pytest.approx([row_height] * (len(ys) - 1), abs=1)
    main_top = 1920 - style["subtitle"]["position"]["offset_y"] - line_height(family, 104)
    assert ys[-1] == pytest.approx(main_top - row_height / 2, abs=1)

    drawing = re.search(r"\\p1\}(.+)\{\\p0\}$", _payload(_dialogues(ass, "SubBox")[0])).group(1)
    xs = [int(v) for v in re.findall(r"-?\d+", drawing)[0::2]]
    assert max(xs) - min(xs) <= 1080


TYPE_THEN_FADE = {"in": "typewriter", "out": "fade"}
TYPED_TEXT = "Tulisan yang cukup panjang untuk diketik"


def _assert_box_fades_with_its_text(ass: str, box_style: str, text_style: str) -> None:
    box_out, text_out = _dialogues(ass, box_style)[-1], _dialogues(ass, text_style)[-1]
    assert r"\t(" in _payload(box_out)
    assert _times(box_out) == _times(text_out)


def test_short_typed_hook_fades_together_with_its_box():
    box = {"enabled": True, "color": "#000000", "opacity": 0.7, "radius": 12}
    style = deep_merge(default_style(), {"hook": {"box": box, "animation": TYPE_THEN_FADE}})
    ass = build_ass_v2([], TYPED_TEXT, 1.0, style, [], 6.0, language="id")
    _assert_box_fades_with_its_text(ass, "HookBox", "Hook")


def test_short_typed_label_fades_together_with_its_box():
    box = {"enabled": True, "color": "#000000", "opacity": 0.6, "padding": 16, "radius": 12}
    label = Overlay(id="lbl_short", type="label", start=1.0, end=2.0, x=0.5, y=0.5, text=TYPED_TEXT,
                    style={"box": box, "animation": TYPE_THEN_FADE})
    ass = build_ass_v2([], "", 0.0, default_style(), [label], 6.0, language="id")
    _assert_box_fades_with_its_text(ass, "LabelBox", "Label")
