"""V25c: automatic corner stacking order (logo -> source label -> person name)."""
from app.domain.canvas import CANVASES
from app.domain.corner_places import CornerInput, CornerPlaces, corner_places, name_floor
from app.pipeline.text_box import BoxRect


def test_without_panel_and_without_names_keeps_legacy_values() -> None:
    out = corner_places(CornerInput(
        canvas=CANVASES["9:16"],
        panel_height=0,
        has_names=False,
        title_bottom=500.0,
        source_size=(240.0, 60.0),
        logo_anchor="top-left",
        logo_height=120.0,
    ))
    assert (out.logo_top, out.source, out.first_name_min_y) == (0, None, 0.0)


def test_panel_moves_logo_and_source_to_picture_area_right() -> None:
    canvas = CANVASES["9:16"]
    out = corner_places(CornerInput(
        canvas=canvas,
        panel_height=414,
        has_names=True,
        title_bottom=None,
        source_size=(240.0, 60.0),
        logo_anchor="top-right",
        logo_height=120.0,
    ))
    assert out.logo_top == 414
    assert out.source is not None
    # Right side inside safe area, below top-right logo + 16 px gap.
    assert out.source[0] == canvas.width - canvas.width * max(canvas.safe_area_pct.right, 5.0) / 100 - 240.0
    assert out.source[1] >= 414 + 48 + 120 + 16
    # Name is on the left, untouched by right logo/source.
    assert out.first_name_min_y == 414 + (canvas.height - 414) * 5.0 / 100


def test_top_left_logo_source_and_name_stack_without_overlap() -> None:
    canvas = CANVASES["9:16"]
    out = corner_places(CornerInput(
        canvas=canvas,
        panel_height=0,
        has_names=True,
        title_bottom=400.0,
        source_size=(240.0, 60.0),
        logo_anchor="top-left",
        logo_height=120.0,
    ))
    logo_bottom = 48 + 120
    assert out.source is not None
    assert out.source[1] >= logo_bottom + 16
    src_bottom = out.source[1] + 60.0
    assert out.first_name_min_y >= max(src_bottom + 16, 400.0 + 16)


def test_names_drop_below_the_source_label_only_when_one_meets_it() -> None:
    places = CornerPlaces(logo_top=414, source=(786.0, 489.0), first_name_min_y=489.0)
    short = BoxRect(x=54.0, y=489.0, w=400.0, h=130.0)
    long_label = BoxRect(x=54.0, y=489.0, w=900.0, h=130.0)
    assert name_floor(places, (240.0, 60.0), [short]) == 489.0
    # Every first label moves, so that names do not jump between parts of one clip.
    assert name_floor(places, (240.0, 60.0), [short, long_label]) == 489.0 + 60.0 + 16.0


def test_names_keep_their_place_when_the_source_label_is_not_automatic() -> None:
    places = CornerPlaces(logo_top=414, source=None, first_name_min_y=489.0)
    assert name_floor(places, None, [BoxRect(x=54.0, y=489.0, w=900.0, h=130.0)]) == 489.0
