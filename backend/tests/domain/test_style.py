import copy
import json

import pytest

from app.core.config import REPO_DIR
from app.core.errors import AppError
from app.domain.fonts import selectable_families
from app.domain.style import (
    Style,
    deep_merge,
    default_style,
    effective_style,
    style_diff,
    validate_style_patch,
    without_idle_panel_keys,
    without_unset_keyword_keys,
)


def test_default_style_values():
    d = default_style()
    assert d["subtitle"]["size"] == 104
    assert d["subtitle"]["outline_width"] == 8
    assert d["hook"]["size"] == 96
    assert d["hook"]["duration"] == 3.0
    assert d["font_family"] == "Montserrat ExtraBold"
    assert d["subtitle"]["color"] == "#FFFFFF"
    assert d["subtitle"]["outline_color"] == "#000000"
    assert d["subtitle"]["highlight_color"] == "#FFE14D"
    assert d["subtitle"]["words_per_line"] == 4
    assert d["subtitle"]["mode"] == "line"
    assert d["subtitle"]["position"] == {"anchor": "bottom", "offset_y": 420}
    assert d["hook"]["outline_width"] == 7
    assert d["hook"]["position"] == {"anchor": "top", "offset_y": 260}
    assert d["background"] == {"type": "blur", "color": "#000000"}
    assert d["logo"] is None
    # default_style returns a fresh copy each call
    d["subtitle"]["size"] = 1
    assert default_style()["subtitle"]["size"] == 104


def test_deep_merge_nested_and_list_replace():
    base = {"a": {"b": 1, "c": 2}, "l": [1]}
    override = {"a": {"b": 5}, "l": [9]}
    assert deep_merge(base, override) == {"a": {"b": 5, "c": 2}, "l": [9]}
    # inputs are not mutated
    assert base == {"a": {"b": 1, "c": 2}, "l": [1]}


def test_deep_merge_none_overrides():
    assert deep_merge({"logo": {"enabled": True}}, {"logo": None}) == {"logo": None}


def test_diff_roundtrip():
    base = default_style()
    target = copy.deepcopy(base)
    target["subtitle"]["size"] = 80
    target["hook"]["duration"] = "full"
    diff = style_diff(base, target)
    assert diff == {"subtitle": {"size": 80}, "hook": {"duration": "full"}}
    assert deep_merge(base, diff) == target


def test_diff_identical_is_empty():
    assert style_diff(default_style(), default_style()) == {}


def test_effective_style_applies_override():
    eff = effective_style(default_style(), {"subtitle": {"size": 80}})
    assert eff["subtitle"]["size"] == 80
    assert eff["subtitle"]["outline_width"] == 8


def test_effective_style_rejects_bad_color():
    with pytest.raises(AppError) as exc:
        effective_style(default_style(), {"subtitle": {"color": "red"}})
    assert exc.value.code == "VALIDATION"


def test_effective_style_rejects_unknown_key():
    with pytest.raises(AppError) as exc:
        effective_style(default_style(), {"subtitle": {"colour": "#FFFFFF"}})
    assert exc.value.code == "VALIDATION"


@pytest.mark.parametrize("n,ok", [(0, False), (5, False), (1, True), (4, True)])
def test_words_per_line_bounds(n, ok):
    patch = {"subtitle": {"words_per_line": n}}
    if ok:
        assert validate_style_patch(patch) == patch
    else:
        with pytest.raises(AppError) as exc:
            validate_style_patch(patch)
        assert exc.value.code == "VALIDATION"


def test_shared_schema_files_match_model():
    schema = json.loads((REPO_DIR / "shared" / "style_schema.json").read_text(encoding="utf-8"))
    default = json.loads((REPO_DIR / "shared" / "style_default.json").read_text(encoding="utf-8"))
    assert schema == Style.model_json_schema()
    assert default == default_style()


def test_style_accepts_only_catalog_families():
    for family in selectable_families():
        eff = effective_style(default_style(), {"font_family": family})
        assert eff["font_family"] == family
        patch = {"font_family": family}
        assert validate_style_patch(patch) == patch

    for bad in ("Comic Sans", "Inter Bold", "Noto Sans KR", ""):
        with pytest.raises(AppError) as exc:
            effective_style(default_style(), {"font_family": bad})
        assert exc.value.code == "VALIDATION"
        with pytest.raises(AppError) as exc_patch:
            validate_style_patch({"font_family": bad})
        assert exc_patch.value.code == "VALIDATION"


def test_shared_schema_font_enum_matches_catalog():
    schema = json.loads((REPO_DIR / "shared" / "style_schema.json").read_text(encoding="utf-8"))
    default = json.loads((REPO_DIR / "shared" / "style_default.json").read_text(encoding="utf-8"))
    expected = selectable_families()
    assert schema["properties"]["font_family"]["enum"] == expected
    assert Style.model_json_schema()["properties"]["font_family"]["enum"] == expected
    assert default["font_family"] in expected


def test_caption_animation_default():
    eff = effective_style(default_style(), {})
    assert eff["subtitle"]["animation"] == {"mode": "none", "type": "pop"}
    assert eff["hook"]["animation"] == {"in": "none", "out": "none"}


def test_caption_animation_rejects_type_for_mode():
    with pytest.raises(AppError) as exc:
        effective_style(default_style(), {"subtitle": {"animation": {"mode": "active", "type": "fade"}}})
    assert exc.value.code == "VALIDATION"
    with pytest.raises(AppError) as exc_word:
        effective_style(default_style(), {"subtitle": {"animation": {"mode": "word", "type": "sweep"}}})
    assert exc_word.value.code == "VALIDATION"
    eff = effective_style(default_style(), {"subtitle": {"animation": {"mode": "active", "type": "sweep"}}})
    assert eff["subtitle"]["animation"] == {"mode": "active", "type": "sweep"}


def test_hook_animation_alias_roundtrip():
    eff = effective_style(default_style(), {"hook": {"animation": {"in": "pop", "out": "fade"}}})
    assert eff["hook"]["animation"] == {"in": "pop", "out": "fade"}
    assert validate_style_patch({"hook": {"animation": {"in": "rise", "out": "zoom"}}}) == {
        "hook": {"animation": {"in": "rise", "out": "zoom"}}
    }
    with pytest.raises(AppError) as exc:
        effective_style(default_style(), {"hook": {"animation": {"in": "spin", "out": "none"}}})
    assert exc.value.code == "VALIDATION"


def test_color_filter_default_neutral():
    eff = effective_style(default_style(), {})
    assert eff["color_filter"] == {
        "brightness": 0,
        "contrast": 0,
        "saturation": 0,
        "temperature": 0,
    }


def test_color_filter_range_rejected():
    for bad in (
        {"brightness": 101},
        {"contrast": -101},
        {"saturation": 200},
        {"temperature": -150},
        {"unknown": 10},
    ):
        with pytest.raises(AppError) as exc:
            effective_style(default_style(), {"color_filter": bad})
        assert exc.value.code == "VALIDATION"
    eff = effective_style(
        default_style(),
        {"color_filter": {"brightness": 100, "contrast": -100, "saturation": 35, "temperature": -40}},
    )
    assert eff["color_filter"] == {
        "brightness": 100,
        "contrast": -100,
        "saturation": 35,
        "temperature": -40,
    }


def test_box_style_v19_defaults_and_bounds():
    eff = effective_style(default_style(), {})
    box = eff["subtitle"]["box"]
    assert box["width"] == "text"
    assert box["filled"] is True
    assert box["outline_width"] == 4
    assert box["radius"] == 12

    old_style = effective_style(default_style(), {"subtitle": {"box": {"enabled": True}}})
    assert old_style["subtitle"]["box"]["width"] == "text"
    assert old_style["subtitle"]["box"]["filled"] is True
    assert old_style["subtitle"]["box"]["outline_width"] == 4
    assert old_style["subtitle"]["box"]["radius"] == 12

    for bad_box in (
        {"width": "wide"},
        {"outline_width": 0},
        {"outline_width": 21},
        {"radius": 201},
        {"radius": -1},
    ):
        with pytest.raises(AppError) as exc:
            effective_style(default_style(), {"subtitle": {"box": bad_box}})
        assert exc.value.code == "VALIDATION"


def test_emphasis_and_shadow_defaults():
    eff = effective_style(default_style(), {})
    sub = eff["subtitle"]
    assert sub["highlight_scale"] == 1.0
    assert sub["highlight_box"] == {
        "enabled": False, "color": "#FFD21F", "opacity": 1.0, "radius": 12, "padding": 10, "colors": [],
    }
    shadow = {"enabled": False, "color": "#000000", "opacity": 0.6, "distance": 6, "softness": 0}
    assert sub["shadow"] == shadow
    assert eff["hook"]["shadow"] == shadow

    old_style = default_style()
    for key in ("highlight_scale", "highlight_box", "shadow"):
        del old_style["subtitle"][key]
    del old_style["hook"]["shadow"]
    assert effective_style(old_style, {}) == eff


@pytest.mark.parametrize(
    "override",
    [
        {"subtitle": {"highlight_scale": 0.9}},
        {"subtitle": {"highlight_scale": 2.5}},
        {"subtitle": {"shadow": {"distance": 21}}},
        {"hook": {"shadow": {"distance": -1}}},
        {"subtitle": {"highlight_box": {"radius": 201}}},
        {"subtitle": {"highlight_box": {"filled": False}}},
    ],
)
def test_emphasis_bounds_rejected(override):
    with pytest.raises(AppError) as exc:
        effective_style(default_style(), override)
    assert exc.value.code == "VALIDATION"


def test_glow_softness_and_highlight_font_defaults():
    eff = effective_style(default_style(), {})
    glow = {"enabled": False, "color": "#00B7FF", "strength": 1.0, "size": 12}
    assert eff["subtitle"]["glow"] == glow
    assert eff["hook"]["glow"] == glow
    assert eff["subtitle"]["shadow"]["softness"] == 0
    assert eff["hook"]["shadow"]["softness"] == 0
    assert eff["subtitle"]["highlight_font"] is None

    old_style = default_style()
    old_style["subtitle"].pop("glow", None)
    old_style["subtitle"].pop("highlight_font", None)
    old_style["subtitle"]["shadow"].pop("softness", None)
    old_style["hook"].pop("glow", None)
    old_style["hook"]["shadow"].pop("softness", None)
    assert effective_style(old_style, {}) == eff


@pytest.mark.parametrize(
    "override",
    [
        {"subtitle": {"glow": {"size": 3}}},
        {"subtitle": {"glow": {"size": 25}}},
        {"hook": {"glow": {"strength": 1.1}}},
        {"subtitle": {"shadow": {"softness": 21}}},
        {"hook": {"shadow": {"softness": -1}}},
        {"subtitle": {"highlight_font": "Arial"}},
    ],
)
def test_glow_bounds_rejected(override):
    with pytest.raises(AppError) as exc:
        effective_style(default_style(), override)
    assert exc.value.code == "VALIDATION"


def test_unknown_font_message_is_indonesian_and_lists_choices():
    with pytest.raises(AppError) as caught:
        validate_style_patch({"font_family": "Zapfino"})
    message = caught.value.message
    assert message.startswith("Gaya tidak valid pada 'font_family': Huruf 'Zapfino' tidak tersedia.")
    assert all(family in message for family in selectable_families())


def test_source_label_v21b_defaults():
    label = default_style()["source_label"]
    assert label["timing"] == "full"
    assert label["start"] is None
    assert label["end"] is None
    assert label["animation"] == {"in": "none", "out": "none"}


@pytest.mark.parametrize(
    "patch",
    [
        {"timing": "start"},
        {"timing": "custom", "start": 1.5, "end": 4.5},
        {"animation": {"in": "typewriter", "out": "fade"}},
    ],
)
def test_source_label_v21b_valid_patches(patch):
    eff = effective_style(default_style(), {"source_label": patch})
    for key, value in patch.items():
        assert eff["source_label"][key] == value


@pytest.mark.parametrize(
    "patch, expected_snippet",
    [
        ({"timing": "custom"}, "Waktu mulai dan selesai"),
        ({"timing": "custom", "start": 1.5}, "Waktu mulai dan selesai"),
        ({"timing": "custom", "end": 4.5}, "Waktu mulai dan selesai"),
        ({"timing": "custom", "start": 5.0, "end": 5.0}, "Waktu selesai harus lebih besar"),
        ({"timing": "custom", "start": 6.0, "end": 4.0}, "Waktu selesai harus lebih besar"),
        ({"timing": "full", "start": 5.0, "end": 4.0}, "Waktu selesai harus lebih besar"),
        ({"animation": {"in": "spin", "out": "none"}}, "source_label.animation.in"),
        ({"animation": {"in": "none", "out": "spin"}}, "source_label.animation.out"),
    ],
)
def test_source_label_v21b_invalid_patches_rejected(patch, expected_snippet):
    with pytest.raises(AppError) as exc:
        effective_style(default_style(), {"source_label": patch})
    assert exc.value.code == "VALIDATION"
    assert expected_snippet in exc.value.message
    if "animation" not in patch:
        assert "Value error" not in exc.value.message


def test_source_label_shared_constants():
    table = json.loads((REPO_DIR / "shared" / "source_label.json").read_text(encoding="utf-8"))
    assert table["start_window_s"] == 3
    assert table["end_window_s"] == 3
    assert table["min_duration_s"] == 0.2


@pytest.mark.parametrize("bound", ["start", "end"])
@pytest.mark.parametrize("value", [float("inf"), float("nan")])
def test_source_label_window_must_be_a_real_time(bound, value):
    window = {"start": 1.0, "end": 2.0, bound: value}
    with pytest.raises(AppError) as exc:
        effective_style(default_style(), {"source_label": {"timing": "custom", **window}})
    assert exc.value.code == "VALIDATION"
    assert f"source_label.{bound}" in exc.value.message


@pytest.mark.parametrize("timing", ["full", "start", "end"])
def test_source_label_keeps_a_window_only_for_custom_timing(timing):
    label = effective_style(default_style(), {"source_label": {"timing": timing, "start": 2.0, "end": 5.0}})["source_label"]
    assert (label["timing"], label["start"], label["end"]) == (timing, None, None)


def test_keyword_settings_accepted():
    patch = {"subtitle": {"mode": "keyword", "highlight_scale": 2.4,
                          "highlight_box": {"colors": ["#FFE14D", "#E53935"]}},
             "hook": {"mark_color": "#FF7A1A"}}
    eff = effective_style(default_style(), patch)
    assert eff["subtitle"]["mode"] == "keyword"
    assert eff["subtitle"]["highlight_scale"] == 2.4
    assert eff["subtitle"]["highlight_box"]["colors"] == ["#FFE14D", "#E53935"]
    assert eff["hook"]["mark_color"] == "#FF7A1A"


def test_style_saved_before_keyword_settings_stays_valid():
    old_style = default_style()
    del old_style["subtitle"]["highlight_box"]["colors"]
    del old_style["hook"]["mark_color"]
    eff = effective_style(old_style, {})
    assert eff["subtitle"]["highlight_box"]["colors"] == []
    assert eff["hook"]["mark_color"] is None


@pytest.mark.parametrize("colors", [["#FFE14D"], ["#FFE14D"] * 7, ["#FFE14D", "red"]])
def test_box_color_list_is_empty_or_two_to_six(colors):
    with pytest.raises(AppError) as exc:
        effective_style(default_style(), {"subtitle": {"highlight_box": {"colors": colors}}})
    assert exc.value.code == "VALIDATION"


def test_cache_key_form_drops_only_the_empty_keyword_keys():
    plain = without_unset_keyword_keys(default_style())
    assert "colors" not in plain["subtitle"]["highlight_box"] and "mark_color" not in plain["hook"]
    chosen = deep_merge(default_style(), {"hook": {"mark_color": "#FF7A1A"},
                                          "subtitle": {"highlight_box": {"colors": ["#FFE14D", "#E53935"]}}})
    assert without_unset_keyword_keys(chosen) == chosen


def test_title_panel_and_name_label_defaults_and_validation():
    d = default_style()
    assert d["hook"]["font_family"] is None
    assert d["title_panel"] == {
        "enabled": False,
        "look": "krem-merah",
        "font_family": "Montserrat ExtraBold",
        "size": 135,
        "background": "#F4E9CF",
        "color": "#111111",
        "accent": "#D7261E",
    }
    assert d["name_label"] == {
        "look": "krem-merah",
        "font_family": "Rubik Bold",
        "size": 76,
        "background": "#FFFFFF",
        "color": "#111111",
        "accent": "#D7261E",
        "x": None,
        "y": None,
    }
    old_style = default_style()
    del old_style["title_panel"], old_style["name_label"], old_style["hook"]["font_family"]
    assert effective_style(old_style, {}) == d

    assert effective_style(d, {"name_label": {"background": None}})["name_label"]["background"] is None
    assert effective_style(d, {"hook": {"font_family": "Anton"}})["hook"]["font_family"] == "Anton"
    for bad in (
        {"title_panel": {"look": "tidak-ada"}},
        {"title_panel": {"size": 15}},
        {"title_panel": {"size": 401}},
        {"name_label": {"size": 15}},
        {"name_label": {"size": 201}},
        {"name_label": {"x": 1.1}},
        {"hook": {"font_family": "Comic Sans"}},
    ):
        with pytest.raises(AppError) as exc:
            effective_style(d, bad)
        assert exc.value.code == "VALIDATION"


def test_without_idle_panel_keys():
    plain = without_idle_panel_keys(default_style())
    assert "title_panel" not in plain and "name_label" not in plain and "font_family" not in plain["hook"]

    active = deep_merge(default_style(), {"title_panel": {"enabled": True}, "hook": {"font_family": "Anton"}})
    cleaned = without_idle_panel_keys(active)
    assert cleaned["title_panel"]["enabled"] is True
    assert "name_label" not in cleaned
    assert cleaned["hook"]["font_family"] == "Anton"
