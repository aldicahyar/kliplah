"""Tests for the hard text shadow in ASS output (V19b Task 3)."""
import copy
import re

import pytest

from app.core.models import SubtitleLine, Word
from app.domain.style import deep_merge, default_style
from app.pipeline.ass_shadow import ass_alpha, typewriter_body
from app.pipeline.ass_v2 import build_ass_v2
from app.pipeline.caption_layout import shadow_offset
from tests.pipeline.ass_helpers import dialogues, style_fields

SHADOW = {"enabled": True, "color": "#102030", "opacity": 0.6, "distance": 8}
SHADOW_ALPHA = "&H66&"
LINE = SubtitleLine(
    id=1, start=0.0, end=2.0, text="satu dua",
    words=[Word(w="satu", start=0.0, end=1.0), Word(w="dua", start=1.0, end=2.0)],
)


def _ass(patch: dict) -> str:
    return build_ass_v2([LINE], "Judul", 3.0, deep_merge(default_style(), patch), [], 5.0, language="id")


def test_shadow_sets_style_back_colour_and_depth():
    ass = _ass({"subtitle": {"shadow": SHADOW}, "hook": {"shadow": {**SHADOW, "opacity": 1.0, "distance": 20}}})
    sub, hook = style_fields(ass, "Sub"), style_fields(ass, "Hook")
    assert (sub[6], sub[17]) == ("&H66302010", str(shadow_offset(8)))
    assert (hook[6], hook[17]) == ("&H00302010", str(shadow_offset(20)))


@pytest.mark.parametrize(
    "patch",
    [
        {},
        {"hook": {"animation": {"in": "fade", "out": "drop"}}},
        {"subtitle": {"mode": "highlight_word", "animation": {"mode": "active", "type": "dim"}}},
        {"subtitle": {"box": {"enabled": True}, "animation": {"mode": "word", "type": "typewriter"}}},
    ],
)
def test_shadow_disabled_bytes_unchanged(patch):
    style = deep_merge(default_style(), patch)
    old = copy.deepcopy(style)
    for key in ("highlight_scale", "highlight_box", "shadow"):
        del old["subtitle"][key]
    del old["hook"]["shadow"]
    new_ass = build_ass_v2([LINE], "Judul", 3.0, style, [], 5.0, language="id")
    assert new_ass == build_ass_v2([LINE], "Judul", 3.0, old, [], 5.0, language="id")
    assert (style_fields(new_ass, "Sub")[6], style_fields(new_ass, "Sub")[17]) == ("&H00000000", "0")


@pytest.mark.parametrize("box", [{}, {"box": {"enabled": True}}, {"box": {"enabled": True, "filled": False}}])
def test_shadow_alpha_follows_fade(box):
    ass = _ass({"hook": {"shadow": SHADOW, "animation": {"in": "fade", "out": "fade"}, **box}})
    alphas = [re.findall(r"\\4a(&H[0-9A-F]{2}&)", row[9]) for row in dialogues(ass, "Hook")]
    assert alphas[0] == ["&HFF&", SHADOW_ALPHA]
    assert alphas[-1] == [SHADOW_ALPHA, "&HFF&"]


def test_shadow_alpha_follows_moving_hook():
    ass = _ass({"hook": {"shadow": SHADOW, "animation": {"in": "rise", "out": "none"}}})
    alphas = [a for row in dialogues(ass, "Hook") for a in re.findall(r"\\4a(&H[0-9A-F]{2}&)", row[9])]
    assert alphas[0] == "&HFF&"
    assert alphas[-1] == SHADOW_ALPHA


@pytest.mark.parametrize("anim_type", ["fade", "pop", "rise"])
def test_word_shadow_alpha_follows_animation(anim_type):
    ass = _ass({"subtitle": {"shadow": SHADOW, "animation": {"mode": "word", "type": anim_type}}})
    word_rows = [row for row in dialogues(ass, "Sub") if r"\1a" in row[9]]
    assert re.findall(r"\\4a(&H[0-9A-F]{2}&)", word_rows[0][9])[0] == "&HFF&"
    # A word shown again next to a hidden one must get its own shadow back, not a solid one.
    assert not re.search(r"\\alpha&H00&(?!\\4a&H66&)", ass)


def test_dimmed_words_dim_their_shadow():
    ass = _ass(
        {"subtitle": {"mode": "highlight_word", "shadow": SHADOW, "animation": {"mode": "active", "type": "dim"}}}
    )
    # 0.6 shadow opacity times 0.45 word opacity.
    assert r"\alpha&H8C&\4a&HBA&" in ass
    assert not re.search(r"\\alpha&H00&(?!\\4a&H66&)", ass)


@pytest.mark.parametrize("region", ["hook", "subtitle"])
def test_typewriter_reveals_shadow_with_each_letter(region):
    animation = {"in": "typewriter"} if region == "hook" else {"mode": "word", "type": "typewriter"}
    ass = _ass({region: {"shadow": SHADOW, "animation": animation}})
    row = next(r for r in dialogues(ass, "Hook" if region == "hook" else "Sub") if r"\t(" in r[9])
    assert row[9].count(r"\1a&HFF&\4a&HFF&\t(") == row[9].count(r"\1a&HFF&")
    assert row[9].count(rf"\1a&H00&\4a{SHADOW_ALPHA})") == row[9].count(r"\t(")


def test_shadow_not_on_box_events():
    ass = _ass(
        {
            "subtitle": {"shadow": SHADOW, "box": {"enabled": True}},
            "hook": {"shadow": SHADOW, "box": {"enabled": True}, "animation": {"in": "fade", "out": "fade"}},
        }
    )
    for name in ("SubBox", "HookBox"):
        assert (style_fields(ass, name)[6], style_fields(ass, name)[17]) == ("&H00000000", "0")
        assert all(r"\4a" not in row[9] for row in dialogues(ass, name))


def test_typewriter_body_default_fill_opacity_unchanged():
    body = typewriter_body("Halo", 400, None)
    assert body.count(r"\1a&H00&") == 4
    assert r"\4a" not in body


def test_typewriter_body_respects_base_fill_and_shadow_opacity():
    body = typewriter_body("Halo", 400, 0.6, base_fill_opacity=0.85)
    fill_alpha = ass_alpha(0.85)
    shadow_alpha = ass_alpha(0.6)
    assert body.count(rf"\1a{fill_alpha}\4a{shadow_alpha})") == 4
    assert body.count(r"\1a&HFF&\4a&HFF&\t(") == 4
