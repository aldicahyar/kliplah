"""Guard: clips without V25a marks keep the exact ASS text they had before V25a.

``fixtures/ass_before_v25a.json`` was written once from the pre-V25a code and is never regenerated. The case
lists here are spelled out on purpose: presets or animation types added later must not change this test.
"""
import json
from functools import lru_cache
from pathlib import Path

import pytest

from app.domain.canvas import DEFAULT_CANVAS, style_for_canvas
from app.domain.caption_language import CaptionLanguages
from app.domain.clip_doc import _m1_lines
from app.domain.style import deep_merge, default_style, effective_style
from app.domain.style_presets import apply_preset, load_presets
from app.pipeline.ass_v2 import build_ass_v2

FIXTURE_PATH = Path(__file__).parent.parent / "fixtures" / "ass_before_v25a.json"

PRESET_IDS = (
    "podcast-kuning", "bersih-putih", "pil-hitam", "pil-putih", "berita-tegas", "neon-hijau", "satu-kata",
    "kotak-kuning", "tengah-biru", "minimalis", "kotak-tembus", "hook-bulat", "banner-berita", "pita-bawah",
    "bingkai-garis", "kotak-sorot", "kata-besar", "tegas-bayangan", "neon-biru", "elegan", "komik", "ceria",
)
LANGUAGE_MODES = ("target", "bilingual")
ANIMATIONS = (
    ("none", "pop"),
    *(("word", kind) for kind in (
        "pop", "bounce", "fade", "rise", "drop", "slide_left", "slide_right", "zoom", "blur", "typewriter",
    )),
    *(("active", kind) for kind in ("pop", "bounce", "zoom", "rise", "wiggle", "sweep", "dim")),
)
SUBTITLE_MODES = ("line", "highlight_word")
BOX_STATES = ("plain", "box")

CLIP_DURATION_S = 9.0
LANGUAGES = CaptionLanguages(source="en", target="id")
HOOK = "Rahasia kecil yang bikin video pendek kamu ditonton sampai habis tanpa di-skip sama sekali"


def _words(text: str, start: float, step: float) -> list[dict]:
    return [
        {"w": word, "start": round(start + i * step, 2), "end": round(start + (i + 1) * step, 2)}
        for i, word in enumerate(text.split())
    ]


SUBTITLES = [
    {"id": 1, "start": 0.0, "end": 2.4, "text": "uang bukan segalanya", "words": _words(
        "uang bukan segalanya", 0.0, 0.8)},
    # Edited by hand: the stored words no longer match the text.
    {"id": 2, "start": 2.5, "end": 5.0, "text": "waktu jauh lebih mahal", "edited": True, "words": _words(
        "waktunya lebih mahal", 2.5, 0.8)},
    {"id": 3, "start": 5.2, "end": 8.6, "text": "mulai saja dari sekarang", "source": "translated",
     "text_original": "just start right now", "words": _words("just start right now", 5.2, 0.85)},
]

PRESET_CASES = tuple(f"preset/{preset_id}/{mode}" for preset_id in PRESET_IDS for mode in LANGUAGE_MODES)
SUBTITLE_CASES = tuple(
    f"subtitle/{mode}/{box}/{anim_mode}-{anim_type}"
    for mode in SUBTITLE_MODES
    for box in BOX_STATES
    for anim_mode, anim_type in ANIMATIONS
)
HOOK_CASES = tuple(f"hook/typewriter/{box}" for box in BOX_STATES)
LINE_CASES = ("line-animation/override",)
CASE_IDS = (*PRESET_CASES, *SUBTITLE_CASES, *HOOK_CASES, *LINE_CASES)


def _preset_style(preset_id: str, language_mode: str) -> dict:
    presets = {preset.id: preset for preset in load_presets()}
    full = apply_preset(default_style(), presets[preset_id].style)
    return effective_style(full, {"subtitle": {"language_mode": language_mode}})


def _subtitle_style(mode: str, box: str, animation: str) -> dict:
    anim_mode, anim_type = animation.split("-")
    sub = {"mode": mode, "animation": {"mode": anim_mode, "type": anim_type}}
    if box == "box":
        sub["box"] = {"enabled": True, "color": "#101010", "opacity": 0.8, "radius": 24}
    return effective_style(deep_merge(default_style(), {"subtitle": sub}), {})


def _hook_style(box: str) -> dict:
    hook = {"animation": {"in": "typewriter", "out": "fade"}}
    if box == "box":
        hook["box"] = {"enabled": True, "color": "#D7261E", "opacity": 1.0, "radius": 24}
    return effective_style(deep_merge(default_style(), {"hook": hook}), {})


def _case_inputs(case_id: str) -> tuple[dict, list[dict]]:
    """Return the effective style and stored subtitle lines of one case."""
    kind, *parts = case_id.split("/")
    if kind == "preset":
        return _preset_style(*parts), SUBTITLES
    if kind == "subtitle":
        return _subtitle_style(*parts), SUBTITLES
    if kind == "hook":
        return _hook_style(parts[-1]), SUBTITLES
    own = [{**SUBTITLES[0], "animation": {"mode": "active", "type": "sweep"}}, *SUBTITLES[1:]]
    return _subtitle_style("highlight_word", "plain", "word-fade"), own


def build_case(case_id: str) -> list[str]:
    """Build the ASS script of a case the way ``compose_render_spec`` does, split into lines."""
    effective, stored = _case_inputs(case_id)
    style = style_for_canvas(effective, DEFAULT_CANVAS)
    sub, hook = style["subtitle"], style["hook"]
    lines = _m1_lines(stored, sub["uppercase"], sub["language_mode"], LANGUAGES)
    hook_duration = CLIP_DURATION_S if hook["duration"] == "full" else float(hook["duration"])
    script = build_ass_v2(lines, HOOK, hook_duration, style, [], CLIP_DURATION_S, canvas=DEFAULT_CANVAS)
    return script.split("\n")


@lru_cache
def _fixture() -> dict[str, list[str]]:
    return json.loads(FIXTURE_PATH.read_text(encoding="utf-8"))


def test_fixture_covers_every_case():
    assert sorted(_fixture()) == sorted(CASE_IDS)


@pytest.mark.parametrize("case_id", CASE_IDS)
def test_ass_text_is_unchanged(case_id: str):
    assert build_case(case_id) == _fixture()[case_id]
