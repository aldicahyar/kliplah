"""V25c: ASS generation for person name labels (layers, sanitization, shadow, frame timing)."""
from app.domain.canvas import CANVASES, picture_canvas
from app.domain.name_label import named_spans
from app.domain.style import default_style
from app.domain.title_panel import TITLE_PANEL_LOOKS
from app.pipeline.ass_name_label import name_labels_ass


def _label_style(look_id: str) -> dict:
    look = TITLE_PANEL_LOOKS[look_id]["name_label"]
    return {**default_style()["name_label"], "look": look_id, "background": look["background"], "color": look["color"], "accent": look["accent"]}


def test_consecutive_same_names_produce_single_text_event() -> None:
    canvas = CANVASES["9:16"]
    segs = [
        {"start": 0.0, "end": 2.0, "layout": "face_crop", "person": {"name": "Budi", "role": "Host"}},
        {"start": 2.0, "end": 4.0, "layout": "fit_blur", "person": {"name": "Budi", "role": "Host"}},
    ]
    spans = named_spans(segs, canvas, canvas)
    _, events = name_labels_ass(spans, _label_style("krem-merah"), 0.0, canvas)
    name_evs = [ev for ev in events if ev.split(",", 9)[3] == "NameLabelText"]
    role_evs = [ev for ev in events if ev.split(",", 9)[3] == "NameLabelRole"]
    assert len(name_evs) == 1 and len(role_evs) == 1
    assert ",0:00:00.00,0:00:04.00," in name_evs[0]


def test_ass_control_characters_in_name_are_sanitized() -> None:
    canvas = CANVASES["9:16"]
    segs = [{"start": 0.0, "end": 2.0, "layout": "fit_blur", "person": {"name": "{\\b1}A\\NB", "role": "{x}\\Ny"}}]
    spans = named_spans(segs, canvas, canvas)
    _, events = name_labels_ass(spans, _label_style("krem-merah"), 0.0, canvas)
    name_text = next(ev.split(",", 9)[9] for ev in events if ev.split(",", 9)[3] == "NameLabelText")
    assert "\\b1" not in name_text
    assert "\\N" not in name_text
    assert "/b1A/NB" in name_text


def test_no_background_look_uses_shadow_and_left_bar() -> None:
    canvas = CANVASES["9:16"]
    area = picture_canvas(canvas, 400)
    segs = [{"start": 1.0, "end": 3.0, "layout": "fit_blur", "person": {"name": "Rina"}}]
    spans = named_spans(segs, canvas, area)
    styles, events = name_labels_ass(spans, _label_style("hitam-oranye"), 450.0, canvas)
    assert not any(ev.split(",", 9)[3] == "NameLabelBox" for ev in events)
    assert any(ev.split(",", 9)[3] == "NameLabelBar" for ev in events)
    text_style = next(s for s in styles if s.startswith("Style: NameLabelText,"))
    cols = text_style[len("Style: ") :].split(",")
    # Shadow column (index 17) must be > 0 for transparent background.
    assert int(cols[17]) > 0


def test_tilted_label_rotates_box_and_text_together() -> None:
    canvas = CANVASES["9:16"]
    segs = [{"start": 0.0, "end": 2.0, "layout": "fit_blur", "person": {"name": "Rina", "role": "Tamu"}}]
    spans = named_spans(segs, canvas, canvas)
    _, events = name_labels_ass(spans, _label_style("kuning-komik"), 0.0, canvas)
    assert all("\\frz2" in ev for ev in events)
    # 1/30 frame floor check at 1/30 s = 0.0333 -> 0:00:00.03 (not rounded up to 0.04).
    segs2 = [{"start": 0.0, "end": 2.0 / 30.0, "layout": "fit_blur", "person": {"name": "Rina"}}]
    _, evs2 = name_labels_ass(named_spans(segs2, canvas, canvas), _label_style("kuning-komik"), 0.0, canvas)
    assert ",0:00:00.00,0:00:00.06," in evs2[0]
