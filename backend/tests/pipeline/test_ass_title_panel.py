"""V25c: ASS generation for the fixed title panel (all ten looks, marks, edges, layers)."""
import pytest

from app.domain.canvas import CANVASES
from app.domain.title_panel import TITLE_PANEL_LOOKS, edge_depth_px, title_panel_layout
from app.pipeline.ass_title_panel import backdrop_ass, title_panel_ass
from app.pipeline.subtitles import ass_color


def _panel(look_id: str, **overrides: object) -> dict:
    return {"enabled": True, "look": look_id, **TITLE_PANEL_LOOKS[look_id]["panel"], **overrides}


def _dialogues(events: list[str]) -> list[tuple[int, str, str]]:
    out = []
    for ev in events:
        parts = ev.split(",", 9)
        out.append((int(parts[0].split(": ")[1]), parts[3], parts[9]))
    return out


@pytest.mark.parametrize("look_id", list(TITLE_PANEL_LOOKS))
def test_all_ten_looks_emit_valid_layered_events(look_id: str) -> None:
    canvas = CANVASES["9:16"]
    panel = _panel(look_id)
    layout = title_panel_layout("Kenapa dokter susah komunikasi?", panel, canvas, "id", False)
    assert layout is not None
    styles, events = title_panel_ass(layout, panel, (), 10.0, canvas)
    assert any(s.startswith("Style: PanelText,") for s in styles)
    dlgs = _dialogues(events)
    bg_layers = [layer for layer, name, _ in dlgs if name == "PanelBg"]
    txt_layers = [layer for layer, name, _ in dlgs if name == "PanelText"]
    assert bg_layers and txt_layers
    assert max(bg_layers) < min(txt_layers)
    for layer, name, text in dlgs:
        if name == "PanelText":
            assert "\\an5\\pos(" in text and "\\q2" in text


def test_marked_words_and_highlight_box_follow_marks() -> None:
    canvas = CANVASES["9:16"]
    # "Kenapadoktersusahkomunikasi?" -> "dokter" is chars [6, 12)
    panel = _panel("krem-merah")
    layout = title_panel_layout("Kenapa dokter susah komunikasi?", panel, canvas, "id", True)
    assert layout is not None
    _, events = title_panel_ass(layout, panel, [(6, 12)], 10.0, canvas)
    text_evs = [text for _, name, text in _dialogues(events) if name == "PanelText"]
    assert any(ass_color("#D7261E") in t and "dokter" in t for t in text_evs)
    assert ass_color("#D7261E") not in text_evs[1]

    st_panel = _panel("stabilo")
    st_layout = title_panel_layout("Kenapa dokter susah komunikasi?", st_panel, canvas, "id", True)
    assert st_layout is not None
    _, st_events = title_panel_ass(st_layout, st_panel, [(6, 12)], 10.0, canvas)
    dlgs = _dialogues(st_events)
    hl_evs = [(layer, text) for layer, name, text in dlgs if name == "PanelHighlight"]
    txt_layers = [layer for layer, name, _ in dlgs if name == "PanelText"]
    assert len(hl_evs) == 1
    assert hl_evs[0][0] < min(txt_layers)
    assert ass_color("#FFE14A") in hl_evs[0][1]


def test_single_row_band_and_tags_use_accent_and_rotation() -> None:
    canvas = CANVASES["9:16"]
    band_panel = _panel("dua-pita")
    band_layout = title_panel_layout("Halo dunia", band_panel, canvas, "id", False)
    assert band_layout is not None
    _, band_events = title_panel_ass(band_layout, band_panel, (), 5.0, canvas)
    assert any(name == "PanelBand" and ass_color("#E5261F") in text for _, name, text in _dialogues(band_events))

    tags_panel = _panel("label-tempel")
    tags_layout = title_panel_layout("Kenapa dokter susah komunikasi?", tags_panel, canvas, "id", False)
    assert tags_layout is not None
    _, tags_events = title_panel_ass(tags_layout, tags_panel, (), 5.0, canvas)
    tag_dlgs = [(layer, text) for layer, name, text in _dialogues(tags_events) if name == "PanelTag"]
    txt_dlgs = [(layer, text) for layer, name, text in _dialogues(tags_events) if name == "PanelText"]
    assert len(tag_dlgs) == 2 and len(txt_dlgs) == 2
    assert "\\frz2" in tag_dlgs[0][1] and "\\frz2" in txt_dlgs[0][1]
    assert "\\frz-1.2" in tag_dlgs[1][1] and "\\frz-1.2" in txt_dlgs[1][1]
    assert ass_color("#FFFFFF") in tag_dlgs[0][1]
    assert ass_color("#FFD21F") in tag_dlgs[1][1]


def test_torn_and_slanted_edges_extend_below_panel_height() -> None:
    canvas = CANVASES["9:16"]
    torn_panel = _panel("kertas-sobek")
    torn_layout = title_panel_layout("Halo dunia", torn_panel, canvas, "id", False)
    assert torn_layout is not None
    _, torn_events = title_panel_ass(torn_layout, torn_panel, (), 5.0, canvas)
    bg_text = next(text for _, name, text in _dialogues(torn_events) if name == "PanelBg")
    expected_max_y = torn_layout.height + edge_depth_px("torn", canvas)
    assert f" {expected_max_y} " in bg_text or bg_text.endswith(f" {expected_max_y}{{\\p0}}")

    assert backdrop_ass(([], []), ([], []), canvas) is None
    combined = backdrop_ass((["Style: A,Anton,10,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,5,0,0,0,1"], ["Dialogue: 0,0:00:00.00,0:00:01.00,A,,0,0,0,,x"]), ([], []), canvas)
    assert combined is not None and f"PlayResY: {canvas.height}" in combined
