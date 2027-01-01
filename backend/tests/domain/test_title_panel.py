"""V25c: title panel row breaking, shrinking, accent rules, and picture_canvas."""
import pytest

from app.domain.canvas import CANVASES, picture_canvas
from app.domain.title_panel import TITLE_PANEL_LOOKS, edge_depth_px, title_panel_layout
from app.pipeline.caption_layout import text_width


def _panel(look_id: str, **overrides: object) -> dict:
    look = TITLE_PANEL_LOOKS[look_id]
    return {"enabled": True, "look": look_id, **look["panel"], **overrides}


def test_short_title_is_balanced_over_two_rows() -> None:
    layout = title_panel_layout("Kenapa dokter susah komunikasi?", _panel("krem-merah"), CANVASES["9:16"], "id", False)
    assert layout is not None
    assert [row.text for row in layout.rows] == ["Kenapa dokter", "susah komunikasi?"]
    assert [row.accent for row in layout.rows] == [False, True]
    assert [row.first_char for row in layout.rows] == [0, len("Kenapadokter")]
    assert (layout.size, layout.height) == (135, 414)


def test_single_row_and_mark_accent_rules() -> None:
    plain_one = title_panel_layout("Halo dunia", _panel("krem-merah"), CANVASES["9:16"], "id", False)
    assert plain_one is not None and [r.accent for r in plain_one.rows] == [False]

    band_one = title_panel_layout("Halo dunia", _panel("dua-pita"), CANVASES["9:16"], "id", False)
    assert band_one is not None and [r.accent for r in band_one.rows] == [True]

    tags_one = title_panel_layout("Halo dunia", _panel("label-tempel"), CANVASES["9:16"], "id", False)
    assert tags_one is not None and [r.accent for r in tags_one.rows] == [True]

    marked_krem = title_panel_layout("Kenapa dokter susah komunikasi?", _panel("krem-merah"), CANVASES["9:16"], "id", True)
    assert marked_krem is not None and [r.accent for r in marked_krem.rows] == [False, False]

    marked_band = title_panel_layout("Kenapa dokter susah komunikasi?", _panel("dua-pita"), CANVASES["9:16"], "id", True)
    assert marked_band is not None and [r.accent for r in marked_band.rows] == [False, True]

    marked_tags = title_panel_layout("Kenapa dokter susah komunikasi?", _panel("label-tempel"), CANVASES["9:16"], "id", True)
    assert marked_tags is not None and [r.accent for r in marked_tags.rows] == [False, True]


def test_empty_or_braces_or_disabled_returns_none() -> None:
    assert title_panel_layout("Halo", {**_panel("krem-merah"), "enabled": False}, CANVASES["9:16"], "id", False) is None
    assert title_panel_layout("", _panel("krem-merah"), CANVASES["9:16"], "id", False) is None
    assert title_panel_layout("   \n ", _panel("krem-merah"), CANVASES["9:16"], "id", False) is None
    assert title_panel_layout("{}", _panel("krem-merah"), CANVASES["9:16"], "id", False) is None


@pytest.mark.parametrize("look_id", list(TITLE_PANEL_LOOKS))
@pytest.mark.parametrize("aspect", list(CANVASES))
@pytest.mark.parametrize("title", [
    "A",
    "Kenapa dokter susah komunikasi?",
    "Cara sederhana mengatur waktu supaya kerja lebih fokus lagi",
    "Ini judul yang sangat panjang sekali untuk memastikan huruf dikecilkan dan panel tidak pernah melewati batas tiga puluh persen kanvas",
])
def test_all_looks_aspects_and_lengths_stay_inside_bounds(look_id: str, aspect: str, title: str) -> None:
    canvas = CANVASES[aspect]
    panel = _panel(look_id)
    layout = title_panel_layout(title, panel, canvas, "id", False)
    assert layout is not None
    assert 1 <= len(layout.rows) <= 3
    assert layout.height % 2 == 0
    assert layout.height <= canvas.height * 0.30
    avail_w = canvas.width - 2 * 40
    for row in layout.rows:
        assert text_width(row.text, panel["font_family"], layout.size) <= avail_w + 1e-6


def test_single_very_long_word_shrinks_without_looping() -> None:
    panel = _panel("krem-merah")
    word = "W" * 80
    layout = title_panel_layout(word, panel, CANVASES["9:16"], "id", False)
    assert layout is not None and len(layout.rows) == 1
    assert text_width(word, panel["font_family"], layout.size) <= 1000.0


def test_japanese_title_breaks_without_spaces() -> None:
    panel = _panel("krem-merah")
    layout = title_panel_layout("成功するための本当に大切な習慣について", panel, CANVASES["9:16"], "ja", False)
    assert layout is not None and 1 <= len(layout.rows) <= 3
    assert "".join(row.text for row in layout.rows) == "成功するための本当に大切な習慣について"


def test_picture_canvas_keeps_orientation_and_identity_when_zero() -> None:
    sq = CANVASES["1:1"]
    assert picture_canvas(sq, 0) is sq
    area = picture_canvas(sq, 280)
    assert (area.width, area.height, area.full, area.legacy_framing) == (1080, 800, sq, False)
    assert area.is_wide is False
    wide = CANVASES["16:9"]
    wide_area = picture_canvas(wide, 200)
    assert wide_area.is_wide is True
    assert edge_depth_px("torn", CANVASES["9:16"]) == 36
    assert edge_depth_px("slanted", CANVASES["9:16"]) == 44
    assert edge_depth_px("straight", CANVASES["9:16"]) == 0
