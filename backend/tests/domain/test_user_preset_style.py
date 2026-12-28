import pytest

from app.core.errors import AppError
from app.domain.style import deep_merge, default_style
from app.domain.style_presets import PRESET_KEYS, preset_style_from_clip, read_preset_style

INCOMPLETE = "Gaya klip belum lengkap. Tunggu sampai klip tersimpan, lalu coba lagi."


def test_style_from_clip_keeps_only_preset_keys():
    clip = deep_merge(
        default_style(),
        {"subtitle": {"color": "#FF0000", "language_mode": "bilingual"}, "background": {"type": "solid"}},
    )
    style = preset_style_from_clip(clip)
    assert set(style) == set(PRESET_KEYS)
    assert set(style["subtitle"]) == set(PRESET_KEYS["subtitle"])
    assert set(style["hook"]) == set(PRESET_KEYS["hook"])
    assert style["subtitle"]["color"] == "#FF0000"


@pytest.mark.parametrize(
    "style",
    [
        {},
        {"font_family": "Anton"},
        {"font_family": "Anton", "subtitle": {"color": "#FF0000"}, "hook": {}},
    ],
)
def test_style_from_clip_rejects_incomplete(style):
    with pytest.raises(AppError) as exc:
        preset_style_from_clip(style)
    assert (exc.value.code, exc.value.message) == ("VALIDATION", INCOMPLETE)


@pytest.mark.parametrize("patch", [{"subtitle": {"color": "merah"}}, {"asing": 1}, {"font_family": "Zapfino"}])
def test_style_from_clip_rejects_invalid(patch):
    with pytest.raises(AppError) as exc:
        preset_style_from_clip(deep_merge(default_style(), patch))
    assert exc.value.code == "VALIDATION"


def test_read_preset_fills_fields_added_later():
    stored = preset_style_from_clip(default_style())
    del stored["subtitle"]["glow"], stored["hook"]["shadow"]["softness"]
    style, problem = read_preset_style(stored)
    assert problem is None
    assert style == preset_style_from_clip(default_style())
    assert "glow" not in stored["subtitle"]  # input is not mutated


@pytest.mark.parametrize("patch", [{"font_family": "Hilang"}, {"subtitle": {"highlight_font": "Hilang"}}])
def test_read_preset_reports_missing_font(patch):
    stored = deep_merge(preset_style_from_clip(default_style()), patch)
    assert read_preset_style(stored) == (None, "Huruf 'Hilang' tidak tersedia lagi.")


@pytest.mark.parametrize(
    "stored",
    [
        None,
        [],
        "x",
        {"asing": 1},
        {"subtitle": 3},
        {"subtitle": {"dihapus": 1}},
        {"hook": {"color": "merah"}},
    ],
)
def test_read_preset_reports_unreadable(stored):
    assert read_preset_style(stored) == (None, "Isi preset ini tidak bisa dibaca.")
