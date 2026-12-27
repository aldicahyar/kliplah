"""Tests for ASS glow and soft-shadow copy events (V19c Task 5)."""
import pytest

from app.core.models import SubtitleLine, Word
from app.domain.style import deep_merge, default_style
from app.pipeline.ass_text_copy import CopyLook, copy_event, copy_looks, copy_style_line
from app.pipeline.ass_v2 import build_ass_v2
from app.pipeline.subtitles import subtitle_dialogue_lines
from tests.pipeline.ass_helpers import dialogues, layer, seconds, style_fields

GLOW = {"enabled": True, "color": "#00B7FF", "strength": 1.0, "size": 12}
SOFT_SHADOW = {"enabled": True, "color": "#000000", "opacity": 0.7, "distance": 6, "softness": 10}
LINE = SubtitleLine(
    id=1,
    start=0.0,
    end=2.0,
    text="satu dua",
    words=[Word(w="satu", start=0.0, end=1.0), Word(w="dua", start=1.0, end=2.0)],
)


def _ass(patch: dict, lines: list[SubtitleLine] | None = None, overlays: list[dict] | None = None) -> str:
    style = deep_merge(default_style(), patch)
    return build_ass_v2(lines or [LINE], "Judul", 3.0, style, overlays or [], 3.0, language="id")


def test_copy_event_prefix_and_alpha():
    look = CopyLook(style="SubGlow", color="#00B7FF", opacity=0.5, blur=12, dx=0.0, dy=0.05, spread=10)
    ev = r"Dialogue: 2,0:00:00.00,0:00:01.00,Sub,,0,0,0,,{\an5\pos(1,2)\1a&H33&\3a&H33&}kata"
    got = copy_event(ev, look, 1)
    assert got == (
        r"Dialogue: 1,0:00:00.00,0:00:01.00,SubGlow,,0,0,0,,"
        r"{\1a&HFE&\3a&HFE&\4a&H80&\blur12\xshad0\yshad0.05}{\an5\pos(1,2)\4a&H99&}kata"
    )


def test_copy_event_transforms_inside_t():
    look = CopyLook(style="SubGlow", color="#00B7FF", opacity=0.5, blur=12, dx=0.0, dy=0.05, spread=10)
    ev = r"Dialogue: 2,0:00:00.00,0:00:01.00,Sub,,0,0,0,,{\t(0,200,\1a&H00&\3a&H00&\c&H00FF00&\blur6)}kata"
    got = copy_event(ev, look, 1)
    assert r"\t(0,200,\4a&H80&\blur13.4)" in got
    assert r"\3a" not in got.split("}", 1)[1]
    assert r"\c" not in got


def test_copy_event_drops_colours():
    look = CopyLook(style="SubGlow", color="#00B7FF", opacity=1.0, blur=8, dx=0.0, dy=0.05, spread=6)
    ev = r"Dialogue: 0,0:00:00.00,0:00:01.00,Sub,,0,0,0,,{\c&H001122&\1c&H11&\2c&H22&\3c&H33&\4c&H44&\4a&H99&\clip(0,0,10,10)}x"
    got = copy_event(ev, look, 0)
    for dropped in (r"\c&", r"\1c", r"\2c", r"\3c", r"\4c", r"\4a&H99&"):
        assert dropped not in got
    assert r"\clip(0,0,10,10)" in got


def test_copy_event_blur_and_bord():
    look = CopyLook(style="SubGlow", color="#00B7FF", opacity=1.0, blur=12, dx=0.0, dy=0.05, spread=10)
    ev = r"Dialogue: 0,0:00:00.00,0:00:01.00,Sub,,0,0,0,,{\blur6\bord0}kata"
    got = copy_event(ev, look, 0)
    assert r"\blur13.4\bord10" in got


def test_copy_style_line_sets_alpha_fe_spread_and_zero_shadow():
    look = CopyLook(style="SubGlow", color="#00B7FF", opacity=1.0, blur=12, dx=0.0, dy=0.05, spread=10)
    src = "Style: Sub,Montserrat ExtraBold,104,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,8,4,2,60,60,420,1"
    fields = copy_style_line(src, look)[len("Style: ") :].split(",")
    assert fields[0] == "SubGlow"
    assert fields[3:7] == ["&HFEFFB700", "&HFEFFB700", "&HFEFFB700", "&HFEFFB700"]
    assert fields[16] == "18"
    assert fields[17] == "0"


def test_copy_repeats_prefix_after_reset():
    look = CopyLook(style="SubGlow", color="#00B7FF", opacity=0.5, blur=12, dx=0.0, dy=0.05, spread=10)
    pre = r"\1a&HFE&\3a&HFE&\4a&H80&\blur12\xshad0\yshad0.05"
    bilingual = SubtitleLine(id=1, start=0.0, end=2.0, text="halo", original="hello", words=[])
    ev_bilingual = subtitle_dialogue_lines([bilingual], sub_size=104, highlight_color=None)[0]
    ev_highlight = subtitle_dialogue_lines([LINE], sub_size=104, highlight_color="#FFE14D")[0]
    for ev in (ev_bilingual, ev_highlight):
        got = copy_event(ev, look, 0)
        assert f"\\r{pre}" in got
        assert got.count(pre) == 1 + ev.count(r"\r")


@pytest.mark.parametrize(
    "patch",
    [
        {"subtitle": {"animation": {"mode": "none", "type": "pop"}}},
        {"subtitle": {"animation": {"mode": "word", "type": "pop"}}},
        {"subtitle": {"animation": {"mode": "word", "type": "fade"}}},
        {"subtitle": {"animation": {"mode": "word", "type": "rise"}}},
        {"subtitle": {"animation": {"mode": "word", "type": "typewriter"}}},
        {"subtitle": {"mode": "highlight_word", "animation": {"mode": "active", "type": "sweep"}}},
        {"subtitle": {"mode": "highlight_word", "animation": {"mode": "active", "type": "dim"}}},
        {"subtitle": {"mode": "highlight_word", "animation": {"mode": "active", "type": "bounce"}}},
        {"subtitle": {"mode": "highlight_word", "highlight_scale": 1.3}},
        {"hook": {"animation": {"in": "fade", "out": "fade"}}},
        {"subtitle": {"box": {"enabled": True}}, "hook": {"box": {"enabled": True}}},
    ],
)
def test_glow_copies_every_text_event(patch):
    base_ass = _ass(patch)
    glow_ass = _ass(deep_merge(patch, {"subtitle": {"glow": GLOW}, "hook": {"glow": GLOW}}))
    for origin, copy_name in (("Sub", "SubGlow"), ("Hook", "HookGlow")):
        orig_rows = dialogues(glow_ass, origin)
        copy_rows = dialogues(glow_ass, copy_name)
        assert len(copy_rows) == len(orig_rows) > 0
        assert [(seconds(r[1]), seconds(r[2])) for r in copy_rows] == [(seconds(r[1]), seconds(r[2])) for r in orig_rows]
        base_rows = dialogues(base_ass, origin)
        # When vector layers unify sub_text and sub_word onto one layer, base rows precede word rows.
        assert sorted(r[1:] for r in orig_rows) == sorted(r[1:] for r in base_rows)
    # Copy styles sit right after their origin style.
    style_names = [ln.split(",", 1)[0].removeprefix("Style: ") for ln in glow_ass.splitlines() if ln.startswith("Style: ")]
    assert style_names.index("HookGlow") == style_names.index("Hook") + 1
    assert style_names.index("SubGlow") == style_names.index("Sub") + 1


def test_soft_shadow_replaces_style_shadow():
    ass = _ass({"subtitle": {"shadow": SOFT_SHADOW}})
    sub = style_fields(ass, "Sub")
    assert sub[17] == "0"
    assert all(r"\4a" not in row[9] for row in dialogues(ass, "Sub"))
    shade_rows = dialogues(ass, "SubShade")
    assert len(shade_rows) == len(dialogues(ass, "Sub"))
    assert all(r"\xshad4\yshad4" in row[9] and r"\blur10" in row[9] for row in shade_rows)

    looks = copy_looks("Sub", {"shadow": {**SOFT_SHADOW, "distance": 0}})
    assert (looks[0].dx, looks[0].dy) == (0.0, 0.05)


def test_softness_zero_bytes_unchanged():
    hard = {"enabled": True, "color": "#000000", "opacity": 0.7, "distance": 6}
    assert _ass({"subtitle": {"shadow": {**hard, "softness": 0}}}) == _ass({"subtitle": {"shadow": hard}})


def test_layer_order_with_everything_on():
    label = {"id": "l1", "type": "label", "start": 0.0, "end": 2.0, "x": 0.5, "y": 0.5, "text": "Label"}
    ass = _ass(
        {
            "subtitle": {
                "mode": "highlight_word",
                "box": {"enabled": True},
                "highlight_box": {"enabled": True},
                "shadow": SOFT_SHADOW,
                "glow": GLOW,
            },
            "hook": {
                "box": {"enabled": True},
                "shadow": SOFT_SHADOW,
                "glow": GLOW,
            },
        },
        overlays=[label],
    )
    sub_box_layers = sorted({layer(r) for r in dialogues(ass, "SubBox")})
    assert len(sub_box_layers) == 2
    order = [
        *sub_box_layers,
        layer(dialogues(ass, "SubShade")[0]),
        layer(dialogues(ass, "SubGlow")[0]),
        layer(dialogues(ass, "Sub")[0]),
        layer(dialogues(ass, "HookBox")[0]),
        layer(dialogues(ass, "HookShade")[0]),
        layer(dialogues(ass, "HookGlow")[0]),
        layer(dialogues(ass, "Hook")[0]),
        layer(dialogues(ass, "LabelBox")[0]),
        layer(dialogues(ass, "Label")[0]),
    ]
    assert order == sorted(set(order))
    assert not any("BoxGlow" in ln or "BoxShade" in ln for ln in ass.splitlines())


def test_labels_get_no_copies():
    label = {"id": "l1", "type": "label", "start": 0.0, "end": 2.0, "x": 0.5, "y": 0.5, "text": "Label"}
    ass = _ass({"subtitle": {"glow": GLOW}, "hook": {"glow": GLOW}}, overlays=[label])
    assert not any("LabelGlow" in ln or "LabelShade" in ln for ln in ass.splitlines())
