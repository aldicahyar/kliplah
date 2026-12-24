import json

import pytest

from app.core.errors import AppError
from app.domain import style_presets
from app.domain.emphasis import emphasis_active, emphasis_supported
from app.domain.fonts import selectable_families
from app.domain.style import deep_merge, default_style, effective_style
from app.domain.style_presets import PRESET_KEYS, PRESETS_PATH, apply_preset, load_presets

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
]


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


def test_eighteen_presets_in_order():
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
        "enabled": True, "color": "#FFD21F", "opacity": 1.0, "radius": 12, "padding": 10,
    }
    assert (sorot["uppercase"], sorot["words_per_line"]) == (True, 3)

    besar = _preset("kata-besar").style["subtitle"]
    assert besar["highlight_scale"] == 1.4
    assert besar["shadow"] == {"enabled": True, "color": "#000000", "opacity": 0.6, "distance": 6}
    assert (besar["words_per_line"], besar["position"]) == (2, {"anchor": "middle", "offset_y": 0})

    tegas = _preset("tegas-bayangan").style
    for region in ("subtitle", "hook"):
        assert tegas[region]["outline_width"] == 0
        assert tegas[region]["shadow"] == {"enabled": True, "color": "#000000", "opacity": 0.8, "distance": 8}


def test_emphasis_presets_use_a_supported_animation():
    emphasized = []
    for preset in load_presets():
        subtitle = preset.style["subtitle"]
        if subtitle["highlight_scale"] > 1 or subtitle["highlight_box"]["enabled"]:
            emphasized.append(preset.id)
            assert emphasis_supported(subtitle) and emphasis_active(subtitle), preset.id
    assert emphasized == ["kotak-sorot", "kata-besar"]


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
            assert set(style.get(section, {})) <= set(PRESET_KEYS[section]), entry["id"]


def test_whitelist_leaves_out_user_choices():
    assert not {"enabled", "language_mode", "speaker_emoji"} & set(PRESET_KEYS["subtitle"])
    assert not {"enabled", "duration"} & set(PRESET_KEYS["hook"])


def test_preset_keys_allow_emphasis_and_shadow():
    assert {"highlight_scale", "highlight_box", "shadow"} <= set(PRESET_KEYS["subtitle"])
    assert "shadow" in PRESET_KEYS["hook"]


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
        assert set(style[section]) == set(PRESET_KEYS[section])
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
