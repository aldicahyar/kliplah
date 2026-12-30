import pytest

from app.core.errors import AppError
from app.domain.source_label_presets import (
    SOURCE_LABEL_LOOK_KEYS,
    SourceLabelPreset,
    complete_preset,
    load_source_label_presets,
)
from app.domain.style import default_style, effective_style
from app.domain.style_presets import PRESET_KEYS, apply_preset, load_presets

MONTSERRAT = "Montserrat ExtraBold"


def test_defaults_fill_old_and_partial_styles():
    old = {key: value for key, value in default_style().items() if key != "source_label"}
    label = effective_style(old, {"source_label": {"box": {"color": "#FF0000"}}})["source_label"]
    assert (label["font_family"], label["size"], label["x"], label["y"], label["timing"]) == (
        MONTSERRAT, 40, None, None, "full")
    box = label["box"]
    assert (box["enabled"], box["color"], box["opacity"], box["padding"], box["radius"]) == (True, "#FF0000", 0.55, 18, 12)
    assert (label["shadow"]["enabled"], label["shadow"]["distance"]) == (False, 2)


@pytest.mark.parametrize("patch", [{"x": 1.2}, {"y": -0.1}, {"size": 10}, {"size": 201}, {"timing": "tengah"}])
def test_bad_values_are_refused(patch):
    with pytest.raises(AppError):
        effective_style(default_style(), {"source_label": patch})


@pytest.mark.parametrize("index, preset_id, font, color, opacity, box", [
    (0, "kotak-hitam", MONTSERRAT, "#FFFFFF", 1.0, ("#000000", 0.55, 12)),
    (1, "pil-putih", "Rubik Bold", "#111111", 1.0, ("#FFFFFF", 1.0, 60)),
    (2, "pil-hitam", "Rubik Bold", "#FFFFFF", 1.0, ("#000000", 1.0, 60)),
    (3, "kotak-merah", MONTSERRAT, "#FFFFFF", 1.0, ("#D7261E", 1.0, 8)),
    (4, "kotak-kuning", MONTSERRAT, "#1C1D14", 1.0, ("#FFD21F", 1.0, 12)),
    (5, "garis-tepi", "Poppins Black", "#FFFFFF", 1.0, ("#FFFFFF", 1.0, 60)),
    (6, "polos", MONTSERRAT, "#FFFFFF", 0.85, None),
    (7, "elegan", "DM Serif Display Italic", "#FFFFFF", 1.0, ("#000000", 0.35, 60)),
])
def test_preset_values(index, preset_id, font, color, opacity, box):
    presets = load_source_label_presets()
    assert len(presets) == 8
    preset, look = presets[index], presets[index].look
    assert (preset.id, look["font_family"], look["color"], look["opacity"]) == (preset_id, font, color, opacity)
    assert tuple(look) == SOURCE_LABEL_LOOK_KEYS
    assert look["box"]["enabled"] is (box is not None)
    if box:
        assert (look["box"]["color"], look["box"]["opacity"], look["box"]["radius"]) == box
    effective_style(default_style(), {"source_label": look})


def test_first_preset_is_the_default_look():
    default = default_style()["source_label"]
    assert load_source_label_presets()[0].look == {key: default[key] for key in SOURCE_LABEL_LOOK_KEYS}


def test_outline_and_plain_details():
    looks = {preset.id: preset.look for preset in load_source_label_presets()}
    assert (looks["garis-tepi"]["box"]["filled"], looks["garis-tepi"]["box"]["outline_width"]) == (False, 3)
    shadow = looks["polos"]["shadow"]
    assert (shadow["enabled"], shadow["color"], shadow["opacity"], shadow["distance"]) == (True, "#000000", 0.6, 2)


@pytest.mark.parametrize("key, value", [("size", 50), ("x", 0.5), ("timing", "end")])
def test_preset_cannot_set_the_users_choices(key, value):
    with pytest.raises(AppError) as exc:
        complete_preset(SourceLabelPreset(id="a", name="A", description="", look={key: value}))
    assert f"'{key}' tidak boleh diatur preset" in exc.value.message


def test_style_presets_leave_the_label_alone():
    style = effective_style(default_style(), {"source_label": {"color": "#123456", "x": 0.25}})
    assert "source_label" not in PRESET_KEYS
    for preset in load_presets():
        assert apply_preset(style, preset.style)["source_label"] == style["source_label"]
