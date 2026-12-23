import json

import pytest

from app.core.errors import AppError
from app.domain import style_presets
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


def test_ten_presets_in_order():
    assert [p.id for p in load_presets()] == PRESET_IDS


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
        assert set(style[section]["box"]) == {"enabled", "color", "opacity", "padding", "radius"}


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
def test_boxes_are_opaque(region):
    """libass draws one box per word and line; where translucent ones overlap, bands show in the render."""
    for preset in load_presets():
        box = preset.style[region]["box"]
        assert not box["enabled"] or box["opacity"] == 1.0, preset.id
