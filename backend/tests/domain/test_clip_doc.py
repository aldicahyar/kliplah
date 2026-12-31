import logging

import pytest

from app.core.errors import AppError
from app.core.models import SubtitleLine, Word
from app.db.tables import Clip
from app.domain.clip_doc import Overlay, SubtitleLineV2, WordV2, _m1_line, _m1_lines, subtitles_from_m1, to_clip_plan
from app.domain.style import deep_merge, default_style
from app.domain.timeline import Piece, output_duration
from app.pipeline.subtitles import build_ass, load_presets

M1_LINES = [
    SubtitleLine(id=1, start=0.2, end=1.4, text="halo semua apa kabar",
                 words=[Word(w="halo", start=0.2, end=0.5), Word(w="semua", start=0.5, end=0.8),
                        Word(w="apa", start=0.8, end=1.0), Word(w="kabar", start=1.0, end=1.4)]),
    SubtitleLine(id=2, start=1.6, end=2.4, text="baik sekali", edited=True,
                 words=[Word(w="baik", start=1.6, end=1.9, approx=True), Word(w="sekali", start=1.9, end=2.4, approx=True)]),
]

# Style that mimics the M1 caption presets (shared/caption_presets.json).
M1_LIKE = {"subtitle": {"size": 72, "outline_width": 6, "position": {"anchor": "bottom", "offset_y": 420}},
           "hook": {"size": 84, "outline_width": 7, "duration": 3.0, "position": {"anchor": "top", "offset_y": 260}}}


def make_clip(**kw) -> Clip:
    base = dict(id="c1", project_id="p1", origin="ai", rank=1, score=77, llm_score=8, category="hot_take",
                reason="opini tajam", pieces=[{"project_id": "p1", "start": 10.0, "end": 40.0}],
                layout_segments=[{"start": 0, "end": 12, "layout": "face_crop", "params": {"x": 0.4, "zoom": 1.0}},
                                 {"start": 12, "end": 30, "layout": "fit_blur"}],
                hook_text="Ini rahasianya", subtitles=subtitles_from_m1(M1_LINES),
                captions={"tiktok": {"title": "T", "caption": "cap tt", "hashtags": ["#a"]},
                          "reels": {"title": "R", "caption": "cap r", "hashtags": ["#b"]},
                          "shorts": {"title": "S", "caption": "cap s", "hashtags": ["#c"]}})
    base.update(kw)
    return Clip(**base)


def test_subtitles_from_m1_shape():
    subs = subtitles_from_m1(M1_LINES)
    assert subs[0]["id"] == 1 and subs[0]["source"] == "whisper" and subs[0]["edited"] is False
    assert subs[0]["text_original"] is None and subs[0]["speaker_emoji"] is None
    assert subs[0]["words"][1] == {"w": "semua", "start": 0.5, "end": 0.8, "prob": None, "approx": False}
    assert subs[1]["edited"] is True
    # round-trips through the v2 model
    assert SubtitleLineV2.model_validate(subs[0]).words[0].w == "halo"


def test_subtitles_from_m1_copies_prob_and_approx():
    line = SubtitleLine(
        id=1, start=0.2, end=1.0, text="aku pergi",
        words=[Word(w="aku", start=0.2, end=0.5, prob=0.35, approx=False),
               Word(w="pergi", start=0.5, end=1.0, prob=None, approx=True)],
    )
    subs = subtitles_from_m1([line])
    assert subs[0]["words"][0]["prob"] == 0.35 and subs[0]["words"][0]["approx"] is False
    assert subs[0]["words"][1]["prob"] is None and subs[0]["words"][1]["approx"] is True


def test_overlay_model():
    o = Overlay(id="o1", type="label", start=1.0, end=2.0, x=0.5, y=0.3, text="Wah")
    assert o.rotation == 0 and o.emoji is None and o.style == {}
    with pytest.raises(ValueError):
        Overlay(id="o2", type="bintang", start=0, end=1, x=0, y=0)


def test_to_clip_plan_basic_fields():
    plan, presets = to_clip_plan(make_clip(), default_style())
    c = plan.candidate
    assert (plan.id, plan.rank) == ("c1", 1)
    assert (c.start, c.end, c.llm_score, c.category, c.reason, c.hook, c.score) == \
        (10.0, 40.0, 8, "hot_take", "opini tajam", "Ini rahasianya", 77)
    assert plan.materials.hook == "Ini rahasianya"
    assert plan.materials.reels.caption == "cap r" and plan.materials.shorts.hashtags == ["#c"]
    assert [s.mode for s in plan.reframe_segments] == ["track", "wide"]
    assert plan.reframe_segments[0].x == 0.4
    assert plan.layout == "face_crop"
    assert plan.hook_duration_sec == 3.0
    assert plan.caption_preset == "klasik"
    assert presets["presets"]["klasik"]["highlight"] is None
    assert presets["presets"]["klasik"]["size"] == 104
    assert presets["font"] == {"family": "Montserrat ExtraBold", "file": "Montserrat-ExtraBold.ttf"}
    assert [l.text for l in plan.subtitles] == ["halo semua apa kabar", "baik sekali"]
    assert plan.subtitles[1].edited is True


def test_to_clip_plan_uses_effective_style():
    clip = make_clip(style_override={"subtitle": {"size": 80, "mode": "highlight_word"}})
    plan, presets = to_clip_plan(clip, default_style())
    name = plan.caption_preset
    assert name == "sorot_kata"
    assert presets["presets"][name]["size"] == 80
    assert presets["presets"][name]["highlight"] == "#FFE14D"


def test_to_clip_plan_disabled_subtitle_and_full_hook():
    clip = make_clip(style_override={"subtitle": {"enabled": False}, "hook": {"duration": "full"}})
    plan, _ = to_clip_plan(clip, default_style())
    assert plan.subtitles == []
    assert plan.hook_duration_sec == output_duration([Piece(**p) for p in clip.pieces]) == 30.0


def test_to_clip_plan_disabled_hook_empties_hook_text():
    plan, presets = to_clip_plan(make_clip(style_override={"hook": {"enabled": False}}), default_style())
    assert plan.materials.hook == "" and plan.candidate.hook == ""
    ass = build_ass(plan.subtitles, plan.materials.hook or plan.candidate.hook, plan.hook_duration_sec,
                    plan.caption_preset, presets)
    assert ",Hook,," not in ass


def test_to_clip_plan_uppercase():
    plan, _ = to_clip_plan(make_clip(style_override={"subtitle": {"uppercase": True}}), default_style())
    assert plan.subtitles[0].text == "HALO SEMUA APA KABAR"
    assert plan.subtitles[0].words[0].w == "HALO"


def test_to_clip_plan_rejects_multi_piece():
    clip = make_clip(pieces=[{"project_id": "p1", "start": 0, "end": 5}, {"project_id": "p1", "start": 9, "end": 12}])
    with pytest.raises(AppError) as exc:
        to_clip_plan(clip, default_style())
    assert exc.value.code == "VALIDATION" and "S4" in exc.value.message


def test_to_clip_plan_maps_s4_layout_and_rejects_bad_font():
    plan, _ = to_clip_plan(make_clip(layout_segments=[{"start": 0, "end": 30, "layout": "stack"}]), default_style())
    assert [s.mode for s in plan.reframe_segments] == ["wide"]
    with pytest.raises(AppError) as exc:
        to_clip_plan(make_clip(style_override={"font_family": "Inter Bold"}), default_style())
    assert exc.value.code == "VALIDATION" and "font_family" in exc.value.message


def test_to_clip_plan_uses_catalog_font_file():
    _, presets = to_clip_plan(make_clip(style_override={"font_family": "Rubik Bold"}), default_style())
    assert presets["font"] == {"family": "Rubik Bold", "file": "Rubik-Bold.ttf"}


def test_to_clip_plan_logs_no_ignored_field_warnings_in_s4(caplog):
    override = {"subtitle": {"box": {"enabled": True}, "position": {"anchor": "middle"}},
                "background": {"type": "solid"}}
    with caplog.at_level(logging.WARNING, logger="app.domain.clip_doc"):
        to_clip_plan(make_clip(style_override=override), default_style())
    assert caplog.records == []


def test_to_clip_plan_no_warning_for_default_style(caplog):
    with caplog.at_level(logging.WARNING, logger="app.domain.clip_doc"):
        to_clip_plan(make_clip(), default_style())
    assert caplog.records == []


@pytest.mark.parametrize("mode,m1_preset", [("line", "klasik"), ("highlight_word", "sorot_kata")])
def test_render_adapter_matches_m1_ass(mode, m1_preset):
    project_style = deep_merge(default_style(), M1_LIKE)
    clip = make_clip(style_override={"subtitle": {"mode": mode}})
    plan, presets = to_clip_plan(clip, project_style)
    adapter_ass = build_ass(plan.subtitles, plan.materials.hook, plan.hook_duration_sec, plan.caption_preset, presets)
    m1_ass = build_ass(M1_LINES, "Ini rahasianya", 3.0, m1_preset, load_presets())
    assert adapter_ass == m1_ass


def _translated_subtitles() -> list[dict]:
    return [
        {
            "id": 1,
            "start": 0.2,
            "end": 1.4,
            "text": "halo semua",
            "edited": False,
            "source": "translated",
            "text_original": "hello everyone",
            "speaker_emoji": None,
            "words": [
                {"w": "halo", "start": 0.2, "end": 0.8, "prob": None, "approx": True},
                {"w": "semua", "start": 0.8, "end": 1.4, "prob": None, "approx": True},
            ],
        },
        {
            "id": 2,
            "start": 1.6,
            "end": 2.4,
            "text": "tanpa terjemahan",
            "edited": False,
            "source": "whisper",
            "text_original": None,
            "speaker_emoji": None,
            "words": [
                {"w": "tanpa", "start": 1.6, "end": 2.0, "prob": 0.9, "approx": False},
                {"w": "terjemahan", "start": 2.0, "end": 2.4, "prob": 0.88, "approx": False},
            ],
        },
    ]


@pytest.mark.parametrize("mode,m1_preset", [("line", "klasik"), ("highlight_word", "sorot_kata")])
def test_target_mode_ass_matches_m1(mode, m1_preset):
    project_style = deep_merge(default_style(), M1_LIKE)
    clip = make_clip(style_override={"subtitle": {"mode": mode, "language_mode": "target"}})
    plan, presets = to_clip_plan(clip, project_style)
    adapter_ass = build_ass(plan.subtitles, plan.materials.hook, plan.hook_duration_sec, plan.caption_preset, presets)
    m1_ass = build_ass(M1_LINES, "Ini rahasianya", 3.0, m1_preset, load_presets())
    assert adapter_ass == m1_ass


def test_bilingual_mode_puts_original_above_translation():
    clip = make_clip(
        subtitles=_translated_subtitles(),
        style_override={"subtitle": {"language_mode": "bilingual", "mode": "highlight_word"}},
    )
    plan, presets = to_clip_plan(clip, default_style())
    assert plan.subtitles[0].text == "halo semua"
    assert plan.subtitles[0].original == "hello everyone"
    assert plan.subtitles[0].words == []
    assert plan.subtitles[1].text == "tanpa terjemahan"
    assert plan.subtitles[1].original is None
    assert plan.subtitles[1].words == []

    ass = build_ass(plan.subtitles, plan.materials.hook, plan.hook_duration_sec, plan.caption_preset, presets)
    subs = [l for l in ass.splitlines() if l.startswith("Dialogue") and ",Sub," in l]
    assert len(subs) == 2
    assert r"{\fs75}hello everyone{\r}\Nhalo semua" in subs[0]
    assert subs[0].index("hello everyone") < subs[0].index(r"\N") < subs[0].index("halo semua")
    assert subs[1].endswith(",tanpa terjemahan")

    clip_upper = make_clip(
        subtitles=_translated_subtitles(),
        style_override={"subtitle": {"language_mode": "bilingual", "uppercase": True}},
    )
    plan_upper, presets_upper = to_clip_plan(clip_upper, default_style())
    assert plan_upper.subtitles[0].text == "HALO SEMUA"
    assert plan_upper.subtitles[0].original == "HELLO EVERYONE"
    ass_upper = build_ass(
        plan_upper.subtitles,
        plan_upper.materials.hook,
        plan_upper.hook_duration_sec,
        plan_upper.caption_preset,
        presets_upper,
    )
    assert r"{\fs75}HELLO EVERYONE{\r}\NHALO SEMUA" in ass_upper


def test_original_mode_uses_text_original_with_fallback_to_text():
    subs_data = _translated_subtitles() + [
        {
            "id": 3,
            "start": 2.6,
            "end": 3.2,
            "text": "teks kosong",
            "edited": False,
            "source": "translated",
            "text_original": "   ",
            "speaker_emoji": None,
            "words": [{"w": "teks", "start": 2.6, "end": 2.9, "approx": True},
                      {"w": "kosong", "start": 2.9, "end": 3.2, "approx": True}],
        }
    ]
    clip = make_clip(
        subtitles=subs_data,
        style_override={"subtitle": {"language_mode": "original", "mode": "highlight_word"}},
    )
    plan, _ = to_clip_plan(clip, default_style())
    assert [l.text for l in plan.subtitles] == ["hello everyone", "tanpa terjemahan", "teks kosong"]
    assert all(l.original is None for l in plan.subtitles)
    assert all(l.words == [] for l in plan.subtitles)

    clip_upper = make_clip(
        subtitles=subs_data,
        style_override={"subtitle": {"language_mode": "original", "uppercase": True}},
    )
    plan_upper, _ = to_clip_plan(clip_upper, default_style())
    assert [l.text for l in plan_upper.subtitles] == ["HELLO EVERYONE", "TANPA TERJEMAHAN", "TEKS KOSONG"]


def test_highlight_mode_falls_back_to_whole_line_for_approx_words():
    clip = make_clip(
        subtitles=_translated_subtitles(),
        style_override={"subtitle": {"mode": "highlight_word", "language_mode": "target"}},
    )
    plan, presets = to_clip_plan(clip, default_style())
    assert plan.subtitles[0].words == []
    assert [w.w for w in plan.subtitles[1].words] == ["tanpa", "terjemahan"]

    ass = build_ass(plan.subtitles, plan.materials.hook, plan.hook_duration_sec, plan.caption_preset, presets)
    subs = [l for l in ass.splitlines() if l.startswith("Dialogue") and ",Sub," in l]
    assert len(subs) == 3  # 1 whole line for approx line + 2 per-word highlights for non-approx line
    assert subs[0].endswith(",halo semua")
    assert r"{\c&H004DE1FF&}" not in subs[0]
    assert r"{\c&H004DE1FF&}tanpa{\r} terjemahan" in subs[1]
    assert r"tanpa {\c&H004DE1FF&}terjemahan{\r}" in subs[2]


@pytest.mark.parametrize("lang_mode", ["bilingual", "original"])
def test_language_mode_no_longer_warned_as_ignored(caplog, lang_mode):
    with caplog.at_level(logging.WARNING, logger="app.domain.clip_doc"):
        to_clip_plan(make_clip(style_override={"subtitle": {"language_mode": lang_mode}}), default_style())
    assert caplog.records == []


def test_highlight_mode_falls_back_for_translated_source_even_when_words_not_approx():
    line = SubtitleLineV2(
        id=1,
        start=0.2,
        end=1.4,
        text="halo semua",
        source="translated",
        text_original="hello everyone",
        words=[
            WordV2(w="halo", start=0.2, end=0.8, approx=False),
            WordV2(w="semua", start=0.8, end=1.4, approx=False),
        ],
    )
    m1 = _m1_line(line, uppercase=False, language_mode="target")
    assert m1.words == []


def test_m1_line_edited_with_synced_words_not_marked_edited():
    line = SubtitleLineV2(
        id=1,
        start=0.2,
        end=1.4,
        text="halo dunia",
        edited=True,
        words=[
            WordV2(w="halo", start=0.2, end=0.8, approx=False),
            WordV2(w="dunia", start=0.8, end=1.4, approx=False),
        ],
    )
    m1 = _m1_line(line, uppercase=False, language_mode="target")
    assert m1.edited is False


def test_m1_line_edited_with_stale_words_stays_edited():
    line = SubtitleLineV2(
        id=1,
        start=0.2,
        end=1.4,
        text="halo dunia baru",
        edited=True,
        words=[
            WordV2(w="halo", start=0.2, end=0.8, approx=False),
            WordV2(w="dunia", start=0.8, end=1.4, approx=False),
        ],
    )
    m1 = _m1_line(line, uppercase=False, language_mode="target")
    assert m1.edited is True


def test_m1_line_carries_animation():
    line = SubtitleLineV2(
        id=1,
        start=0.2,
        end=1.4,
        text="halo dunia",
        animation={"mode": "active", "type": "zoom"},
    )
    m1 = _m1_line(line, uppercase=False, language_mode="target")
    assert m1.animation is not None
    assert m1.animation.mode == "active"
    assert m1.animation.type == "zoom"


def _translated(line_id: int, start: float, marks: list[int]) -> dict:
    return {
        "id": line_id, "start": start, "end": start + 1.0, "text": "rugi dua miliar sebulan", "source": "translated",
        "text_original": "lost two billion", "color": "#FF8FB1", "marks": [{"i": i, "by": "user"} for i in marks],
    }


def test_m1_line_carries_marks_with_the_text_they_belong_to():
    line = SubtitleLineV2.model_validate(_translated(1, 0.0, [1, 3]))
    shown = {mode: _m1_line(line, True, mode) for mode in ("target", "bilingual", "original")}
    assert {mode: m1.marks for mode, m1 in shown.items()} == {"target": [1, 3], "bilingual": [1, 3], "original": []}
    assert all(m1.color == "#FF8FB1" for m1 in shown.values())
    # Without an original text, "original" shows ``text`` itself, marks included.
    own = line.model_copy(update={"text_original": None, "source": "whisper"})
    assert _m1_line(own, False, "original").marks == [1, 3]


def test_m1_line_drops_marks_behind_the_text():
    assert _m1_line(SubtitleLineV2.model_validate(_translated(1, 0.0, [1, 4])), False, "target").marks == [1]


def test_m1_lines_count_the_keywords_before_each_line_in_time_order():
    # Two phrases, none, one phrase, one phrase; the first stored line plays last.
    stored = [_translated(4, 6.0, [0]), _translated(1, 0.0, [0, 1, 3]), _translated(2, 2.0, []),
              _translated(3, 4.0, [2])]
    assert {line.id: line.keywords_before for line in _m1_lines(stored, False)} == {1: 0, 2: 2, 3: 2, 4: 3}
    assert [line.id for line in _m1_lines(stored, False)] == [4, 1, 2, 3]
    assert {line.keywords_before for line in _m1_lines(stored, False, "original")} == {0}


def test_label_animation_invalid_rejected_in_model():
    ok = Overlay(
        id="o1",
        type="label",
        start=0.0,
        end=2.0,
        x=0.5,
        y=0.5,
        text="Hai",
        style={"animation": {"in": "pop", "out": "fade"}},
    )
    assert ok.style["animation"] == {"in": "pop", "out": "fade"}
    with pytest.raises(ValueError):
        Overlay(
            id="o2",
            type="label",
            start=0.0,
            end=2.0,
            x=0.5,
            y=0.5,
            text="Hai",
            style={"animation": {"in": "spin", "out": "none"}},
        )


def _valid_shape_style(**overrides):
    base = {
        "shape": "rect",
        "w": 400,
        "h": 260,
        "fill": None,
        "outline_color": "#FF3B3B",
        "outline_width": 10,
        "opacity": 1.0,
        "animation": None,
    }
    base.update(overrides)
    return base


def test_shape_overlay_valid_and_ranges():
    ok = Overlay(
        id="sh1",
        type="shape",
        start=0.0,
        end=3.0,
        x=0.5,
        y=0.5,
        style=_valid_shape_style(animation={"in": "pop", "out": "fade"}),
    )
    assert ok.style["shape"] == "rect"
    assert ok.style["fill"] is None
    assert "source" not in ok.model_dump()

    line_ok = Overlay(
        id="sh_line",
        type="shape",
        start=0.0,
        end=3.0,
        x=0.5,
        y=0.5,
        style=_valid_shape_style(shape="line", w=400, h=2, fill="#FF3B3B", outline_color="#FFFFFF", outline_width=0),
    )
    assert line_ok.style["h"] == 2

    bad_styles = [
        _valid_shape_style(w=7),
        _valid_shape_style(w=2581),
        _valid_shape_style(h=7),
        _valid_shape_style(h=1921),
        _valid_shape_style(shape="line", h=81, fill="#FF3B3B", outline_width=0),
        _valid_shape_style(shape="line", h=1, fill="#FF3B3B", outline_width=0),
        _valid_shape_style(outline_width=41),
        _valid_shape_style(opacity=1.1),
        _valid_shape_style(outline_color="FF3B3B"),
        _valid_shape_style(fill="red"),
        _valid_shape_style(shape="star", fill=None, outline_width=6),
        _valid_shape_style(shape="rect", fill=None, outline_width=1),
        _valid_shape_style(animation={"in": "typewriter", "out": "none"}),
        _valid_shape_style(shape="triangle"),
        _valid_shape_style(extra_field=123),
    ]
    for bad_style in bad_styles:
        with pytest.raises(ValueError):
            Overlay(id="sh_bad", type="shape", start=0.0, end=1.0, x=0.5, y=0.5, style=bad_style)


def test_shape_width_reaches_the_widest_canvas():
    def shape(**size):
        return Overlay(id="sh_wide", type="shape", start=0.0, end=1.0, x=0.5, y=0.5, style=_valid_shape_style(**size))

    assert shape(w=2580).style["w"] == 2580
    for size in ({"w": 2581}, {"h": 1921}):
        with pytest.raises(ValueError):
            shape(**size)


def test_sticker_source_rules():
    ok_emoji = Overlay(
        id="st1",
        type="sticker",
        start=0.0,
        end=3.0,
        x=0.5,
        y=0.5,
        source={"kind": "emoji", "emoji": "🔥"},
        style={"size": 160, "opacity": 0.8, "animation": {"in": "pop", "out": "none"}},
    )
    dumped = ok_emoji.model_dump()
    assert dumped["source"] == {"kind": "emoji", "emoji": "🔥"}

    ok_asset = Overlay(
        id="st2",
        type="sticker",
        start=0.0,
        end=3.0,
        x=0.5,
        y=0.5,
        source={"kind": "asset", "asset_id": "abc123", "aspect": 1.5},
        style={"size": 480, "opacity": 1.0, "animation": None},
    )
    assert ok_asset.model_dump()["source"] == {"kind": "asset", "asset_id": "abc123", "aspect": 1.5}

    # Unknown emoji
    with pytest.raises(ValueError):
        Overlay(
            id="bad1",
            type="sticker",
            start=0.0,
            end=1.0,
            x=0.5,
            y=0.5,
            source={"kind": "emoji", "emoji": "🦄"},
            style={"size": 160, "opacity": 1.0},
        )
    # Asset without aspect
    with pytest.raises(ValueError):
        Overlay(
            id="bad2",
            type="sticker",
            start=0.0,
            end=1.0,
            x=0.5,
            y=0.5,
            source={"kind": "asset", "asset_id": "abc"},
            style={"size": 160, "opacity": 1.0},
        )
    # Sticker without source
    with pytest.raises(ValueError):
        Overlay(id="bad3", type="sticker", start=0.0, end=1.0, x=0.5, y=0.5, style={"size": 160})
    # Source on label
    with pytest.raises(ValueError):
        Overlay(
            id="bad4",
            type="label",
            start=0.0,
            end=1.0,
            x=0.5,
            y=0.5,
            text="Hai",
            source={"kind": "emoji", "emoji": "🔥"},
        )
    # Bad sticker size / typewriter
    with pytest.raises(ValueError):
        Overlay(
            id="bad5",
            type="sticker",
            start=0.0,
            end=1.0,
            x=0.5,
            y=0.5,
            source={"kind": "emoji", "emoji": "🔥"},
            style={"size": 23, "opacity": 1.0},
        )
    with pytest.raises(ValueError):
        Overlay(
            id="bad6",
            type="sticker",
            start=0.0,
            end=1.0,
            x=0.5,
            y=0.5,
            source={"kind": "emoji", "emoji": "🔥"},
            style={"size": 160, "opacity": 1.0, "animation": {"in": "typewriter", "out": "none"}},
        )


def test_legacy_overlay_dump_omits_source_key():
    for ov_data in (
        {"id": "l1", "type": "label", "start": 0.0, "end": 2.0, "x": 0.5, "y": 0.3, "rotation": 0.0, "text": "Hai", "emoji": None, "style": {}},
        {"id": "a1", "type": "arrow", "start": 0.0, "end": 2.0, "x": 0.4, "y": 0.4, "rotation": -15.0, "text": None, "emoji": None, "style": {"size": 160}},
        {"id": "e1", "type": "emoji", "start": 0.0, "end": 2.0, "x": 0.6, "y": 0.5, "rotation": 25.0, "text": None, "emoji": "🔥", "style": {"size": 180}},
    ):
        dumped = Overlay.model_validate(ov_data).model_dump()
        assert "source" not in dumped
        assert dumped == ov_data


def test_render_line_starts_without_keyword_fields():
    line = SubtitleLine(id=1, start=0.0, end=1.0, text="a", words=[])
    assert (line.marks, line.color, line.keywords_before) == ([], None, 0)


def test_keyword_mode_uses_the_line_preset_of_the_old_renderer():
    plan, presets = to_clip_plan(make_clip(style_override={"subtitle": {"mode": "keyword"}}), default_style())
    assert plan.caption_preset == "klasik"
    assert presets["presets"]["klasik"]["highlight"] is None
