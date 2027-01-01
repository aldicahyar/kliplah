"""V25c: name label geometry, clamping, split regions, and contiguous span merging."""
from app.domain.canvas import CANVASES, picture_canvas
from app.domain.name_label import name_label_layout, named_spans
from app.domain.person_name import PersonName
from app.domain.style import default_style
from app.pipeline.text_box import BoxRect


def _label_style(**overrides: object) -> dict:
    return {**default_style()["name_label"], **overrides}


def test_label_stays_inside_its_region_and_shrinks_long_name() -> None:
    region = BoxRect(0.0, 414.0, 1080.0, 1506.0)
    layout = name_label_layout(PersonName(name="Budi Santoso", role="Dokter anak"), _label_style(), region, 0.0)
    assert layout.size == 76 and layout.role_size == 55
    assert layout.rect.x >= region.x and layout.rect.x + layout.rect.w <= region.x + region.w
    assert layout.rect.y >= region.y and layout.rect.y + layout.rect.h <= region.y + region.h

    long_layout = name_label_layout(PersonName(name="M" * 40, role="R" * 60), _label_style(), region, 0.0)
    assert long_layout.size < 76
    assert long_layout.rect.x + long_layout.rect.w <= region.x + region.w + 1e-6

    edge_layout = name_label_layout(PersonName(name="Budi"), _label_style(x=0.99, y=0.99), region, 0.0)
    assert edge_layout.rect.x + edge_layout.rect.w <= region.x + region.w + 1e-6
    assert edge_layout.rect.y + edge_layout.rect.h <= region.y + region.h + 1e-6


def test_relative_drag_position_matches_across_split_regions() -> None:
    top_r = BoxRect(0.0, 400.0, 1080.0, 760.0)
    bot_r = BoxRect(0.0, 1160.0, 1080.0, 760.0)
    st = _label_style(x=0.25, y=0.5)
    l1 = name_label_layout(PersonName(name="Budi"), st, top_r, 0.0)
    l2 = name_label_layout(PersonName(name="Rina"), st, bot_r, 0.0)
    assert (l1.rect.x - top_r.x) == (l2.rect.x - bot_r.x)
    assert (l1.rect.y - top_r.y) == (l2.rect.y - bot_r.y)


def test_named_spans_merges_consecutive_equal_names_and_handles_split() -> None:
    canvas = CANVASES["9:16"]
    area = picture_canvas(canvas, 400)
    segs = [
        {"start": 0.0, "end": 3.0, "layout": "face_crop", "person": {"name": "Budi", "role": "Host"}},
        {"start": 3.0, "end": 6.0, "layout": "fit_blur", "person": {"name": "Budi", "role": "Host"}},
        {
            "start": 6.0,
            "end": 10.0,
            "layout": "people_split",
            "params": {
                "people": [
                    {"x": 0.25, "y": 0.5, "zoom": 1.5, "name": "Budi", "role": "Host"},
                    {"x": 0.75, "y": 0.5, "zoom": 1.5, "name": "Rina"},
                ]
            },
        },
    ]
    spans = named_spans(segs, canvas, area)
    assert len(spans) == 3
    assert (spans[0].start, spans[0].end, spans[0].person.name, spans[0].is_first) == (0.0, 6.0, "Budi", True)
    assert (spans[0].region.y, spans[0].region.h) == (400.0, 1520.0)
    assert (spans[1].start, spans[1].end, spans[1].person.name, spans[1].is_first) == (6.0, 10.0, "Budi", True)
    assert (spans[2].start, spans[2].end, spans[2].person.name, spans[2].is_first) == (6.0, 10.0, "Rina", False)
    assert spans[1].region.y == 400.0 and spans[2].region.y == 1160.0


def test_wide_split_marks_all_top_parts_as_first() -> None:
    canvas = CANVASES["16:9"]
    segs = [
        {
            "start": 0.0,
            "end": 4.0,
            "layout": "people_split",
            "params": {
                "people": [
                    {"x": 0.25, "y": 0.5, "zoom": 1.5, "name": "Budi"},
                    {"x": 0.75, "y": 0.5, "zoom": 1.5, "name": "Rina"},
                ]
            },
        }
    ]
    spans = named_spans(segs, canvas, canvas)
    assert [s.is_first for s in spans] == [True, True]
    assert spans[0].region.x == 0.0 and spans[1].region.x == 960.0
