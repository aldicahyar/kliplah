import json

import pytest

from app.core.errors import AppError
from app.domain import style_presets
from app.domain.emphasis import emphasis_active, emphasis_supported
from app.domain.fonts import selectable_families
from app.domain.style import deep_merge, default_style, effective_style
from app.domain.style_presets import (
    OPTIONAL_PRESET_KEYS,
    PRESET_KEYS,
    PRESETS_PATH,
    apply_preset,
    load_presets,
    preset_style_from_clip,
    read_preset_style,
)

PRESET_IDS = [
    "podcast-kuning",
    "bersih-putih",
    "pil-hitam",
    "pil-putih",
    "berita-tegas",
    "neon-hijau",
    "satu-kata",
    "kotak-kuning",
    "tengah-biru",
    "minimalis",
    "kotak-tembus",
    "hook-bulat",
    "banner-berita",
    "pita-bawah",
    "bingkai-garis",
    "kotak-sorot",
    "kata-besar",
    "tegas-bayangan",
    "neon-biru",
    "elegan",
    "komik",
    "ceria",
    "kunci-kuning",
    "kunci-miring",
    "kunci-sempit",
    "kunci-tebal",
    "klip-siaran",
]
KEYWORD_PRESET_IDS = ["kunci-kuning", "kunci-miring", "kunci-sempit", "kunci-tebal"]


def _preset(preset_id: str) -> style_presets.StylePreset:
    return next(p for p in load_presets() if p.id == preset_id)


@pytest.fixture
def presets_file(tmp_path, monkeypatch):
    """Point the loader at a temporary file; the cache is cleared on both sides."""
    path = tmp_path / "style_presets.json"
    monkeypatch.setattr(style_presets, "PRESETS_PATH", path)
    style_presets._load.cache_clear()
    yield path
    style_presets._load.cache_clear()


def test_presets_in_order():
    assert [p.id for p in load_presets()] == PRESET_IDS


def test_v19a_preset_box_values():
    for pid in ("pil-hitam", "pil-putih"):
        preset = _preset(pid)
        assert preset.style["subtitle"]["box"]["radius"] == 60
        assert preset.style["hook"]["box"]["radius"] == 60

    tembus = _preset("kotak-tembus")
    assert tembus.style["subtitle"]["box"]["opacity"] == 0.55
    assert tembus.style["subtitle"]["box"]["radius"] == 16

    hook_bulat = _preset("hook-bulat")
    assert hook_bulat.style["hook"]["box"]["radius"] == 24
    assert hook_bulat.style["subtitle"]["box"]["radius"] == 60

    banner = _preset("banner-berita")
    assert banner.style["hook"]["box"]["width"] == "full"
    assert banner.style["hook"]["box"]["radius"] == 0

    pita = _preset("pita-bawah")
    assert pita.style["subtitle"]["box"]["width"] == "full"
    assert pita.style["subtitle"]["box"]["opacity"] == 0.7
    assert pita.style["subtitle"]["box"]["radius"] == 0

    bingkai = _preset("bingkai-garis")
    assert bingkai.style["subtitle"]["box"]["filled"] is False
    assert bingkai.style["subtitle"]["box"]["outline_width"] == 6


def test_v19b_preset_values():
    sorot = _preset("kotak-sorot").style["subtitle"]
    assert sorot["highlight_color"] == "#1C1D14"
    assert sorot["highlight_box"] == {
        "enabled": True, "color": "#FFD21F", "opacity": 1.0, "radius": 12, "padding": 10, "colors": [],
    }
    assert (sorot["uppercase"], sorot["words_per_line"]) == (True, 3)

    besar = _preset("kata-besar").style["subtitle"]
    assert besar["highlight_scale"] == 1.4
    assert besar["shadow"] == {"enabled": True, "color": "#000000", "opacity": 0.6, "distance": 6, "softness": 0}
    assert (besar["words_per_line"], besar["position"]) == (2, {"anchor": "middle", "offset_y": 0})

    tegas = _preset("tegas-bayangan").style
    for region in ("subtitle", "hook"):
        assert tegas[region]["outline_width"] == 0
        assert tegas[region]["shadow"] == {"enabled": True, "color": "#000000", "opacity": 0.8, "distance": 8, "softness": 0}


def test_v19c_preset_values():
    neon_hijau = _preset("neon-hijau").style
    green_glow = {"enabled": True, "color": "#5BD600", "strength": 1.0, "size": 12}
    assert neon_hijau["subtitle"]["glow"] == green_glow
    assert neon_hijau["hook"]["glow"] == green_glow
    assert neon_hijau["font_family"] == "Archivo Black"
    assert neon_hijau["subtitle"]["highlight_color"] == "#B6FF3B"

    blue_glow = {"enabled": True, "color": "#00B7FF", "strength": 1.0, "size": 12}
    biru = _preset("neon-biru").style
    assert biru["font_family"] == "Montserrat ExtraBold"
    assert biru["subtitle"]["mode"] == "line"
    assert biru["subtitle"]["outline_width"] == 0
    assert biru["subtitle"]["words_per_line"] == 3
    assert biru["subtitle"]["glow"] == blue_glow
    assert biru["subtitle"]["animation"] == {"mode": "word", "type": "fade"}
    assert biru["hook"]["glow"] == blue_glow
    assert biru["hook"]["outline_width"] == 0
    assert biru["hook"]["animation"] == {"in": "zoom", "out": "fade"}

    soft_shadow = {"enabled": True, "color": "#000000", "opacity": 0.7, "distance": 6, "softness": 10}
    elegan = _preset("elegan").style
    assert elegan["font_family"] == "Poppins Black"
    assert elegan["subtitle"]["size"] == 96
    assert elegan["subtitle"]["highlight_color"] == "#FFE9C2"
    assert elegan["subtitle"]["highlight_font"] == "DM Serif Display Italic"
    assert elegan["subtitle"]["highlight_scale"] == 1.3
    assert elegan["subtitle"]["outline_width"] == 0
    assert elegan["subtitle"]["words_per_line"] == 3
    assert elegan["subtitle"]["shadow"] == soft_shadow
    assert elegan["subtitle"]["animation"]["mode"] == "none"
    assert elegan["hook"]["shadow"] == soft_shadow
    assert elegan["hook"]["outline_width"] == 0
    assert elegan["hook"]["animation"] == {"in": "fade", "out": "fade"}

    komik = _preset("komik").style
    assert komik["font_family"] == "Bangers"
    assert komik["subtitle"]["size"] == 130
    assert komik["subtitle"]["uppercase"] is True
    assert komik["subtitle"]["highlight_color"] == "#FFE14D"
    assert komik["subtitle"]["highlight_scale"] == 1.2
    assert komik["subtitle"]["outline_width"] == 10
    assert komik["subtitle"]["words_per_line"] == 3
    assert komik["subtitle"]["animation"] == {"mode": "active", "type": "bounce"}
    assert (komik["hook"]["color"], komik["hook"]["size"], komik["hook"]["outline_width"]) == ("#FFE14D", 120, 9)
    assert komik["hook"]["animation"] == {"in": "pop", "out": "fade"}

    ceria = _preset("ceria").style
    assert ceria["font_family"] == "Lilita One"
    assert ceria["subtitle"]["size"] == 92
    assert ceria["subtitle"]["highlight_color"] == "#FF9ED2"
    assert ceria["subtitle"]["highlight_font"] == "Caveat Brush"
    assert ceria["subtitle"]["highlight_scale"] == 1.15
    assert ceria["subtitle"]["outline_width"] == 8
    assert ceria["subtitle"]["words_per_line"] == 3
    assert ceria["subtitle"]["animation"] == {"mode": "active", "type": "pop"}
    assert (ceria["hook"]["color"], ceria["hook"]["outline_width"]) == ("#FF9ED2", 7)
    assert ceria["hook"]["animation"] == {"in": "pop", "out": "fade"}


def test_emphasis_presets_use_a_supported_animation():
    emphasized = []
    for preset in load_presets():
        subtitle = preset.style["subtitle"]
        if subtitle["mode"] == "keyword":  # marked words may be combined with every animation
            continue
        if (
            subtitle["highlight_scale"] > 1
            or subtitle["highlight_box"]["enabled"]
            or subtitle["highlight_font"] is not None
        ):
            emphasized.append(preset.id)
            assert emphasis_supported(subtitle) and emphasis_active(subtitle, preset.style["font_family"]), preset.id
    assert emphasized == ["kotak-sorot", "kata-besar", "elegan", "komik", "ceria"]


def test_switching_away_clears_emphasis_and_shadow():
    style = apply_preset(default_style(), _preset("kata-besar").style)
    style = apply_preset(style, _preset("bersih-putih").style)
    assert style["subtitle"]["highlight_scale"] == 1
    assert style["subtitle"]["shadow"]["enabled"] is False


def test_ids_unique_and_names_nonempty():
    presets = load_presets()
    assert len({p.id for p in presets}) == len(presets)
    assert all(p.name.strip() and p.description.strip() for p in presets)


def test_raw_presets_only_whitelisted_keys():
    for entry in json.loads(PRESETS_PATH.read_text(encoding="utf-8")):
        style = entry["style"]
        assert set(style) <= {"font_family", "subtitle", "hook"}, entry["id"]
        for section in ("subtitle", "hook"):
            allowed = {*PRESET_KEYS[section], *OPTIONAL_PRESET_KEYS.get(section, ())}
            assert set(style.get(section, {})) <= allowed, entry["id"]


def test_whitelist_leaves_out_user_choices():
    assert not {"enabled", "language_mode", "speaker_emoji"} & set(PRESET_KEYS["subtitle"])
    assert not {"enabled", "duration"} & set(PRESET_KEYS["hook"])


def test_preset_keys_allow_emphasis_and_shadow():
    assert {"highlight_scale", "highlight_box", "shadow"} <= set(PRESET_KEYS["subtitle"])
    assert "shadow" in PRESET_KEYS["hook"]


def test_preset_keys_allow_glow_and_highlight_font():
    assert {"highlight_font", "glow"} <= set(PRESET_KEYS["subtitle"])
    assert "glow" in PRESET_KEYS["hook"]


@pytest.mark.parametrize("preset_id", PRESET_IDS)
def test_every_preset_valid_on_default_style(preset_id):
    preset = _preset(preset_id)
    merged = effective_style(deep_merge(default_style(), preset.style), {})
    assert merged["font_family"] == preset.style["font_family"]
    assert preset.style["font_family"] in selectable_families()


@pytest.mark.parametrize("preset_id", PRESET_IDS)
def test_resolved_style_covers_whole_whitelist(preset_id):
    style = _preset(preset_id).style
    assert set(style) == set(PRESET_KEYS)
    for section in ("subtitle", "hook"):
        optional = set(OPTIONAL_PRESET_KEYS.get(section, ())) if preset_id == "kunci-kuning" else set()
        assert set(style[section]) == {*PRESET_KEYS[section], *optional}
        assert set(style[section]["box"]) == {
            "enabled",
            "color",
            "opacity",
            "padding",
            "radius",
            "width",
            "filled",
            "outline_width",
        }


def test_switching_boxed_to_plain_clears_box():
    style = apply_preset(default_style(), _preset("pil-hitam").style)
    assert style["subtitle"]["box"]["enabled"] is True
    style = apply_preset(style, _preset("bersih-putih").style)
    assert style["subtitle"]["box"]["enabled"] is False
    assert style["hook"]["box"]["enabled"] is False
    assert style["subtitle"]["animation"] == {"mode": "word", "type": "fade"}


@pytest.mark.parametrize("preset_id", PRESET_IDS)
def test_apply_preset_keeps_non_look_fields(preset_id):
    base = default_style()
    base["subtitle"].update(enabled=False, language_mode="bilingual", speaker_emoji=True)
    base["hook"].update(enabled=False, duration="full")
    base["logo"] = {"enabled": True, "asset_id": "a1", "anchor": "top-left", "size": 160, "opacity": 0.9}
    base["background"] = {"type": "solid", "color": "#112233"}
    base["color_filter"]["brightness"] = 20

    result = apply_preset(base, _preset(preset_id).style)

    for key in ("enabled", "language_mode", "speaker_emoji"):
        assert result["subtitle"][key] == base["subtitle"][key]
    for key in ("enabled", "duration"):
        assert result["hook"][key] == base["hook"][key]
    for key in ("logo", "background", "color_filter"):
        assert result[key] == base[key]


def test_load_presets_returns_copies():
    load_presets()[0].style["subtitle"]["size"] = 1
    assert load_presets()[0].style["subtitle"]["size"] != 1


@pytest.mark.parametrize(
    "style",
    [
        {"logo": None},
        {"subtitle": {"language_mode": "original"}},
        {"subtitle": {"size": 0}},
        {"subtitle": {"animation": {"mode": "active", "type": "blur"}}},
        {"subtitle": "besar"},
    ],
)
def test_invalid_preset_file_raises(presets_file, style):
    entry = {"id": "rusak", "name": "Rusak", "description": "Uji.", "style": style}
    presets_file.write_text(json.dumps([entry]), encoding="utf-8")
    with pytest.raises(AppError) as exc:
        load_presets()
    assert exc.value.code == "VALIDATION"
    assert "rusak" in exc.value.message


def test_duplicate_preset_id_raises(presets_file):
    entry = {"id": "kembar", "name": "Kembar", "description": "Uji.", "style": {}}
    presets_file.write_text(json.dumps([entry, entry]), encoding="utf-8")
    with pytest.raises(AppError, match="kembar"):
        load_presets()


@pytest.mark.parametrize("region", ["subtitle", "hook"])
def test_boxes_are_opaque_except_translucent_v19a_presets(region):
    """V19a vector boxes draw all rows in one event, so translucent presets render without seams."""
    translucent_allowed = {"kotak-tembus", "pita-bawah"}
    for preset in load_presets():
        box = preset.style[region]["box"]
        if preset.id in translucent_allowed:
            continue
        assert not box["enabled"] or box["opacity"] == 1.0, preset.id


def test_keyword_presets():
    yellow, italic, narrow, bold = (_preset(preset_id).style for preset_id in KEYWORD_PRESET_IDS)
    for style in (yellow, italic, narrow, bold):
        assert style["subtitle"]["mode"] == "keyword"
    assert (yellow["font_family"], yellow["subtitle"]["highlight_font"]) == ("Montserrat ExtraBold", None)
    assert (yellow["subtitle"]["highlight_color"], yellow["subtitle"]["highlight_scale"]) == ("#FFE14D", 1.25)
    assert yellow["subtitle"]["animation"] == {"mode": "word", "type": "fade"}
    assert (yellow["hook"]["color"], yellow["hook"]["mark_color"]) == ("#000000", "#E53935")
    assert (yellow["hook"]["box"]["enabled"], yellow["hook"]["box"]["color"]) == (True, "#FFFFFF")
    assert (italic["subtitle"]["highlight_font"], italic["subtitle"]["highlight_scale"]) == ("DM Serif Display Italic", 2.0)
    assert (italic["subtitle"]["highlight_color"], italic["hook"]["mark_color"]) == ("#FFE14D", "#FFE14D")
    assert italic["subtitle"]["shadow"]["enabled"] is True
    assert (narrow["subtitle"]["highlight_font"], narrow["subtitle"]["highlight_scale"]) == ("Anton", 2.0)
    assert (narrow["subtitle"]["highlight_color"], narrow["hook"]["mark_color"]) == ("#FF7A1A", "#FF7A1A")
    for style in (italic, narrow):
        assert style["subtitle"]["animation"] == {"mode": "word", "type": "blur"}
    assert (bold["font_family"], bold["subtitle"]["highlight_font"]) == ("Rubik Bold", "Archivo Black")
    assert (bold["subtitle"]["highlight_color"], bold["subtitle"]["highlight_scale"]) == ("#FFFFFF", 1.5)
    assert (bold["subtitle"]["animation"]["mode"], bold["hook"]["mark_color"]) == ("none", None)


def test_broadcast_preset_has_no_keywords_and_a_title_that_matches():
    style = _preset("klip-siaran").style
    subtitle, hook = style["subtitle"], style["hook"]
    assert (style["font_family"], subtitle["mode"], subtitle["size"]) == ("Anton", "line", 120)
    assert (subtitle["uppercase"], subtitle["words_per_line"], subtitle["position"]["anchor"]) == (True, 3, "middle")
    assert subtitle["animation"]["mode"] == "none"
    for key in ("color", "outline_color", "outline_width"):
        assert hook[key] == subtitle[key]
    assert hook["mark_color"] is None


def test_only_the_yellow_preset_sets_how_long_the_title_stays():
    assert {p.id: p.style["hook"]["duration"] for p in load_presets() if "duration" in p.style["hook"]} == {
        "kunci-kuning": "full"
    }


def test_no_preset_changes_the_box_color_per_keyword():
    assert all(p.style["subtitle"]["highlight_box"]["colors"] == [] for p in load_presets())


@pytest.mark.parametrize("preset_id", PRESET_IDS[:22])
def test_an_older_preset_keeps_the_title_length_and_clears_the_keyword_look(preset_id):
    base = apply_preset(default_style(), _preset("kunci-kuning").style)
    base["subtitle"]["highlight_box"]["colors"] = ["#FF0000", "#00FF00"]

    result = apply_preset(base, _preset(preset_id).style)

    assert result["hook"]["duration"] == "full"
    assert result["hook"]["mark_color"] is None
    assert result["subtitle"]["highlight_box"]["colors"] == []


def test_own_preset_from_before_keywords_can_still_be_read():
    stored = preset_style_from_clip(default_style())
    del stored["hook"]["mark_color"]
    del stored["subtitle"]["highlight_box"]["colors"]

    style, problem = read_preset_style(stored)

    assert problem is None
    assert style["hook"]["mark_color"] is None
    assert style["subtitle"]["highlight_box"]["colors"] == []


def test_own_preset_keeps_the_keyword_mode_but_not_the_title_length():
    clip_style = apply_preset(default_style(), _preset("kunci-kuning").style)

    style = preset_style_from_clip(clip_style)

    assert (style["subtitle"]["mode"], style["subtitle"]["highlight_scale"]) == ("keyword", 1.25)
    assert style["hook"]["mark_color"] == "#E53935"
    assert "duration" not in style["hook"]


def test_preset_from_a_clip_without_panel_leaves_the_panel_alone():
    preset = preset_style_from_clip(default_style())
    assert "title_panel" not in preset and "name_label" not in preset
    assert "font_family" in PRESET_KEYS["hook"]
    assert preset["hook"]["font_family"] is None


def test_preset_from_a_clip_with_panel_keeps_panel_and_label_look_without_position():
    clip_style = deep_merge(
        default_style(),
        {
            "title_panel": {"enabled": True, "look": "koran", "color": "#222222"},
            "name_label": {"look": "koran", "color": "#F3F0E8", "x": 0.4, "y": 0.3},
            "hook": {"font_family": "Anton"},
        },
    )
    preset = preset_style_from_clip(clip_style)
    assert preset["title_panel"]["enabled"] is True and preset["title_panel"]["look"] == "koran"
    assert preset["name_label"]["look"] == "koran"
    assert "x" not in preset["name_label"] and "y" not in preset["name_label"]
    assert preset["hook"]["font_family"] == "Anton"

    read, problem = read_preset_style(preset)
    assert problem is None and read == preset

    with_xy = deep_merge(preset, {"name_label": {"x": 0.2}})
    assert read_preset_style(with_xy)[0] is None


@pytest.mark.parametrize("bad_key", ["title_panel", "name_label"])
def test_builtin_preset_cannot_set_panel_or_name_label(presets_file, bad_key):
    entry = {"id": "rusak", "name": "Rusak", "description": "Uji.", "style": {bad_key: {"look": "koran"}}}
    presets_file.write_text(json.dumps([entry]), encoding="utf-8")
    with pytest.raises(AppError) as exc:
        load_presets()
    assert exc.value.code == "VALIDATION"


@pytest.mark.parametrize("patch", [
    {"hook": {"font_family": "Hilang"}},
    {"title_panel": {"enabled": True, "font_family": "Hilang"}},
    {"name_label": {"font_family": "Hilang"}},
])
def test_read_preset_reports_missing_v25c_fonts(patch):
    base = deep_merge(default_style(), {"title_panel": {"enabled": True}})
    stored = deep_merge(preset_style_from_clip(base), patch)
    assert read_preset_style(stored) == (None, "Huruf 'Hilang' tidak tersedia lagi.")
