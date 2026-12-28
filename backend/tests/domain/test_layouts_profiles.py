import pytest

from app.core.errors import AppError
from app.core.models import ReframeSegment
from app.domain.layouts import LAYOUTS, LayoutSegment, from_reframe_segments, to_reframe_segments
from app.domain.profiles import load_profiles, profile_for


def test_profiles_match_spec_table():
    profiles = load_profiles()
    assert set(profiles) == {"podcast", "stream", "variety", "news", "general"}
    durations = {k: (p.min_sec, p.max_sec) for k, p in profiles.items()}
    assert durations == {"podcast": (30, 90), "stream": (15, 35), "variety": (15, 35),
                         "news": (30, 60), "general": (20, 60)}
    assert profile_for("stream").min_sec == 15 and profile_for("stream").max_sec == 35
    assert profile_for("news").max_sec == 60
    for p in profiles.values():
        assert p.key in profiles
        assert p.label and p.criteria and p.signals
        assert p.default_layouts and set(p.default_layouts) <= set(LAYOUTS)


def test_profile_for_unknown_key_is_validation_error():
    with pytest.raises(AppError) as exc:
        profile_for("cooking")
    assert exc.value.code == "VALIDATION"


def test_reframe_roundtrip():
    segs = [ReframeSegment(start=0, end=2.5, mode="track", x=0.3, zoom=1.2, user_override=True),
            ReframeSegment(start=2.5, end=5, mode="wide", x=0.5),
            ReframeSegment(start=5, end=6, mode="general", x=0.5)]
    layout = from_reframe_segments(segs)
    assert [s.layout for s in layout] == ["face_crop", "fit_blur", "fit_blur"]
    assert layout[0].params == {"x": 0.3, "zoom": 1.2}
    assert layout[0].user_override is True and layout[0].piece_index == 0
    assert (layout[1].start, layout[1].end) == (2.5, 5)

    back = to_reframe_segments(layout)
    assert back[0].mode == "track" and back[0].x == 0.3 and back[0].zoom == 1.2 and back[0].user_override
    assert back[1].mode in ("wide", "general") and back[2].mode in ("wide", "general")
    assert [(s.start, s.end) for s in back] == [(0, 2.5), (2.5, 5), (5, 6)]


def test_to_reframe_maps_all_layouts():
    segs = [
        LayoutSegment(start=0, end=2, layout="face_crop", params={"x": 0.3, "zoom": 1.2}),
        LayoutSegment(start=2, end=4, layout="gameplay_full", params={"x": 0.7, "zoom": 1.5}),
        LayoutSegment(start=4, end=6, layout="fit_blur"),
        LayoutSegment(start=6, end=8, layout="fit_solid"),
        LayoutSegment(start=8, end=10, layout="facecam_gameplay"),
        LayoutSegment(start=10, end=12, layout="facecam_full"),
        LayoutSegment(start=12, end=14, layout="stack"),
    ]
    back = to_reframe_segments(segs)
    assert [s.mode for s in back] == ["track", "track", "wide", "wide", "wide", "wide", "wide"]
    assert (back[0].x, back[0].zoom) == (0.3, 1.2)
    assert (back[1].x, back[1].zoom) == (0.7, 1.5)


def _seg(start, end, layout="face_crop"):
    return {"start": start, "end": end, "layout": layout, "params": {}, "piece_index": 0, "user_override": False}


def _tiles(segs, duration):
    return (segs[0]["start"] == 0.0 and segs[-1]["end"] == duration
            and all(a["end"] == b["start"] for a, b in zip(segs, segs[1:])))


def test_normalize_layout_segments_closes_gaps_and_edges():
    from app.domain.layouts import normalize_layout_segments

    segs = [_seg(12.0, 18.0, "fit_blur"), _seg(6.0, 10.0)]
    out = normalize_layout_segments(segs, 24.0)
    assert [(s["start"], s["end"], s["layout"]) for s in out] == [(0.0, 12.0, "face_crop"), (12.0, 24.0, "fit_blur")]
    assert segs[0]["start"] == 12.0  # input not mutated


def test_normalize_layout_segments_clamps_rounds_drops_and_overlaps():
    from app.domain.layouts import normalize_layout_segments

    segs = [_seg(-1.0, 4.00049), _seg(3.0, 8.0, "fit_blur"), _seg(8.0, 8.03), _seg(9.0, 50.0)]
    out = normalize_layout_segments(segs, 20.0)
    assert [(s["start"], s["end"]) for s in out] == [(0.0, 4.0), (4.0, 9.0), (9.0, 20.0)]
    assert _tiles(out, 20.0)


def test_normalize_layout_segments_empty_is_fit_blur():
    from app.domain.layouts import normalize_layout_segments

    assert normalize_layout_segments([], 10.0) == [_seg(0.0, 10.0, "fit_blur")]
    assert normalize_layout_segments([_seg(30.0, 40.0)], 10.0) == [_seg(0.0, 10.0, "fit_blur")]


def test_params_defaults_filled_and_ranges_enforced():
    from app.domain.layouts import FACECAM_LAYOUTS, GameplayFullParams, CropParams, validate_layout_params

    assert FACECAM_LAYOUTS == frozenset({"facecam_gameplay", "gameplay_full", "facecam_full"})
    assert GameplayFullParams is CropParams

    assert validate_layout_params("face_crop", {}) == {"x": 0.5, "zoom": 1.0}
    assert validate_layout_params("fit_blur", {}) == {"y": 0.0, "scale": 1.0}
    assert validate_layout_params("fit_solid", {}) == {"y": -0.15, "scale": 1.0, "color": None}
    assert validate_layout_params("facecam_gameplay", {}) == {"split": 0.34, "game_x": 0.5}
    assert validate_layout_params("gameplay_full", {}) == {"x": 0.5, "zoom": 1.0}
    assert validate_layout_params("facecam_full", {}) == {}
    assert validate_layout_params("stack", {"secondary": {"project_id": "p2", "start": 10}}) == {
        "top": {"x": 0.5, "zoom": 1.0},
        "bottom": {"x": 0.5, "zoom": 1.0},
        "split": 0.5,
        "secondary": {"project_id": "p2", "start": 10.0},
    }

    assert validate_layout_params("fit_solid", {"y": 0, "scale": 1.5, "color": "#1a2B3c"}) == {
        "y": 0.0,
        "scale": 1.5,
        "color": "#1a2B3c",
    }

    bad_cases = [
        ("face_crop", {"x": -0.01}, "x"),
        ("face_crop", {"x": 1.01}, "x"),
        ("face_crop", {"zoom": 0.99}, "zoom"),
        ("face_crop", {"x": True}, "x"),
        ("face_crop", {"x": "0.5"}, "x"),
        ("face_crop", {"unknown": 1}, "unknown"),
        ("fit_blur", {"y": -0.51}, "y"),
        ("fit_blur", {"y": 0.51}, "y"),
        ("fit_blur", {"scale": 0.49}, "scale"),
        ("fit_blur", {"scale": 1.51}, "scale"),
        ("fit_solid", {"color": "red"}, "color"),
        ("fit_solid", {"color": "#FFF"}, "color"),
        ("fit_solid", {"color": "#123456\n"}, "color"),
        ("fit_solid", {"color": 123456}, "color"),
        ("facecam_gameplay", {"split": 0.14}, "split"),
        ("facecam_gameplay", {"split": 0.71}, "split"),
        ("facecam_gameplay", {"game_x": -0.1}, "game_x"),
        ("facecam_gameplay", {"game_x": 1.1}, "game_x"),
        ("gameplay_full", {"x": 1.2}, "x"),
        ("gameplay_full", {"zoom": 0.5}, "zoom"),
        ("facecam_full", {"x": 0.5}, "x"),
        ("stack", {}, "secondary"),
        ("stack", {"secondary": {"project_id": "p2", "start": -0.1}}, "start"),
        ("stack", {"secondary": {"project_id": "  ", "start": 0}}, "project_id"),
        ("stack", {"split": 0.19, "secondary": {"project_id": "p2", "start": 0}}, "split"),
        ("stack", {"split": 0.81, "secondary": {"project_id": "p2", "start": 0}}, "split"),
        ("stack", {"top": {"x": 1.5}, "secondary": {"project_id": "p2", "start": 0}}, "x"),
        ("stack", {"bottom": {"zoom": 0.5}, "secondary": {"project_id": "p2", "start": 0}}, "zoom"),
    ]
    for layout, params, field in bad_cases:
        with pytest.raises(AppError) as exc:
            validate_layout_params(layout, params)
        assert exc.value.code == "VALIDATION", (layout, params)
        assert exc.value.status == 422, (layout, params)
        assert field in exc.value.message, (layout, params, exc.value.message)

    with pytest.raises(AppError) as exc:
        validate_layout_params("miring", {})
    assert exc.value.code == "VALIDATION"


def test_segments_split_at_piece_boundaries():
    from app.domain.layouts import split_segments_at_pieces
    from app.domain.timeline import Piece

    pieces = [Piece(project_id="p1", start=0.0, end=10.0), Piece(project_id="p1", start=20.0, end=26.0)]
    segs = [{"start": 0.0, "end": 16.0, "layout": "face_crop", "params": {"x": 0.4, "zoom": 1.2},
             "piece_index": 0, "user_override": True}]
    out = split_segments_at_pieces(segs, pieces)
    assert out == [
        {"start": 0.0, "end": 10.0, "layout": "face_crop", "params": {"x": 0.4, "zoom": 1.2},
         "piece_index": 0, "user_override": True},
        {"start": 10.0, "end": 16.0, "layout": "face_crop", "params": {"x": 0.4, "zoom": 1.2},
         "piece_index": 1, "user_override": True},
    ]
    assert _tiles(out, 16.0)
    out[0]["params"]["x"] = 0.9
    assert out[1]["params"]["x"] == 0.4
    assert segs[0]["params"]["x"] == 0.4


def test_short_segments_are_merged():
    from app.domain.layouts import split_segments_at_pieces
    from app.domain.timeline import Piece

    single = [Piece(project_id="p1", start=0.0, end=10.0)]
    out_single = split_segments_at_pieces(
        [_seg(0.0, 0.1, "fit_blur"), _seg(0.1, 10.0, "face_crop")],
        single,
    )
    assert out_single == [_seg(0.0, 10.0, "face_crop")]
    assert _tiles(out_single, 10.0)

    # Boundary-adjacent 0.1 s slice in piece 0 must merge into piece 0 neighbor (not cross into piece 1)
    two_pieces = [Piece(project_id="p1", start=0.0, end=10.0), Piece(project_id="p1", start=20.0, end=30.0)]
    out_boundary = split_segments_at_pieces(
        [_seg(0.0, 9.9, "face_crop"), _seg(9.9, 20.0, "fit_blur")],
        two_pieces,
    )
    assert out_boundary == [
        {**_seg(0.0, 10.0, "face_crop"), "piece_index": 0},
        {**_seg(10.0, 20.0, "fit_blur"), "piece_index": 1},
    ]
    assert _tiles(out_boundary, 20.0)

    # Exact 0.2 s segment (even with IEEE-754 10.2 - 10.0) is kept
    out_exact = split_segments_at_pieces(
        [_seg(0.0, 10.0, "face_crop"), _seg(10.0, 10.2, "fit_blur"), _seg(10.2, 20.0, "face_crop")],
        two_pieces,
    )
    assert [(s["start"], s["end"], s["piece_index"]) for s in out_exact] == [
        (0.0, 10.0, 0), (10.0, 10.2, 1), (10.2, 20.0, 1),
    ]
    assert _tiles(out_exact, 20.0)

    # Piece itself < 0.2 s falls back to adjacent segment
    tiny_piece = [
        Piece(project_id="p1", start=0.0, end=10.0),
        Piece(project_id="p1", start=20.0, end=20.1),
        Piece(project_id="p1", start=30.0, end=40.0),
    ]
    out_tiny = split_segments_at_pieces([_seg(0.0, 20.1, "fit_blur")], tiny_piece)
    assert all(round(s["end"] - s["start"], 3) >= 0.2 for s in out_tiny)
    assert _tiles(out_tiny, 20.1)


def test_facecam_layout_without_box_is_validation_error():
    from app.domain.layouts import FACECAM_LAYOUTS, check_layout_requirements

    for layout in sorted(FACECAM_LAYOUTS):
        with pytest.raises(AppError) as exc:
            check_layout_requirements(
                [{"start": 0.0, "end": 5.0, "layout": layout, "params": {}, "piece_index": 0}],
                [None],
            )
        assert exc.value.code == "VALIDATION"
        assert exc.value.message == "Kotak facecam belum diatur untuk potongan ini. Atur atau deteksi dulu."


def test_facecam_layout_allowed_when_piece_project_has_box():
    from app.domain.layouts import check_layout_requirements

    box = {"x": 0.7, "y": 0.7, "w": 0.2, "h": 0.25}
    check_layout_requirements(
        [
            {"start": 0.0, "end": 5.0, "layout": "facecam_gameplay", "params": {}, "piece_index": 0},
            {"start": 5.0, "end": 10.0, "layout": "fit_blur", "params": {}, "piece_index": 1},
        ],
        [box, None],
    )
    with pytest.raises(AppError) as exc:
        check_layout_requirements(
            [
                {"start": 0.0, "end": 5.0, "layout": "facecam_gameplay", "params": {}, "piece_index": 0},
                {"start": 5.0, "end": 10.0, "layout": "facecam_full", "params": {}, "piece_index": 1},
            ],
            [box, None],
        )
    assert exc.value.code == "VALIDATION"
    assert exc.value.message == "Kotak facecam belum diatur untuk potongan ini. Atur atau deteksi dulu."


def test_stack_without_secondary_is_validation_error():
    from app.domain.layouts import check_layout_requirements, validate_layout_params

    with pytest.raises(AppError) as exc:
        check_layout_requirements(
            [{"start": 0.0, "end": 5.0, "layout": "stack", "params": {}, "piece_index": 0}],
            [None],
        )
    assert exc.value.code == "VALIDATION"

    with pytest.raises(AppError) as exc2:
        validate_layout_params("stack", {})
    assert exc2.value.code == "VALIDATION"
    assert "secondary" in exc2.value.message


def test_segment_color_validation():
    from pydantic import ValidationError

    seg_none = LayoutSegment(start=0.0, end=5.0, layout="fit_blur", color={"mode": "none"})
    assert seg_none.model_dump()["color"] == {"mode": "none"}

    seg_custom = LayoutSegment(
        start=0.0,
        end=5.0,
        layout="fit_blur",
        color={"mode": "custom", "brightness": 5, "contrast": 0, "saturation": 10, "temperature": 40},
    )
    assert seg_custom.model_dump()["color"] == {
        "mode": "custom",
        "brightness": 5,
        "contrast": 0,
        "saturation": 10,
        "temperature": 40,
    }

    seg_default = LayoutSegment(start=0.0, end=5.0, layout="fit_blur")
    assert "color" not in seg_default.model_dump()

    for bad_color in (
        {"mode": "custom", "brightness": 5, "contrast": 0, "saturation": 10},  # missing temperature
        {"mode": "other"},
        {"mode": "none", "brightness": 0},
        {"mode": "custom", "brightness": 150, "contrast": 0, "saturation": 0, "temperature": 0},
        {"mode": "custom", "brightness": 0, "contrast": 0, "saturation": 0, "temperature": 0, "extra": 1},
    ):
        with pytest.raises(ValidationError):
            LayoutSegment(start=0.0, end=5.0, layout="fit_blur", color=bad_color)


def test_focus_y_is_absent_until_set():
    from app.domain.layouts import validate_layout_params

    assert validate_layout_params("face_crop", {}) == {"x": 0.5, "zoom": 1.0}
    assert validate_layout_params("face_crop", {"focus_y": None}) == {"x": 0.5, "zoom": 1.0}
    assert validate_layout_params("gameplay_full", {"focus_y": 0.2})["focus_y"] == 0.2
    assert validate_layout_params("face_crop", {"focus_y": 0})["focus_y"] == 0.0


@pytest.mark.parametrize("value", [-0.01, 1.01, True, "0.5"])
def test_focus_y_range(value):
    from app.domain.layouts import validate_layout_params

    with pytest.raises(AppError) as exc:
        validate_layout_params("face_crop", {"focus_y": value})
    assert exc.value.code == "VALIDATION" and "focus_y" in exc.value.message
    assert "Extra inputs" not in exc.value.message  # rejected for its value, not as an unknown field


@pytest.mark.parametrize("part", ["top", "bottom"])
def test_stack_rejects_focus_y(part):
    from app.domain.layouts import validate_layout_params

    with pytest.raises(AppError):
        validate_layout_params("stack", {"secondary": {"project_id": "p", "start": 0}, part: {"focus_y": 0.2}})


@pytest.mark.parametrize("layout, params", [
    ("face_crop", {"x": 0.31, "zoom": 1.25}),
    ("gameplay_full", {"x": 0.7, "zoom": 1.0}),
    ("stack", {"top": {"x": 0.2, "zoom": 1.5}, "bottom": {"x": 0.8, "zoom": 1.0}, "split": 0.45,
               "secondary": {"project_id": "p2", "start": 3.25}}),
])
def test_params_saved_before_focus_y_survive_a_resave_unchanged(layout, params):
    from app.domain.layouts import validate_layout_params

    saved = {"start": 0.0, "end": 5.0, "layout": layout, "params": params, "piece_index": 0, "user_override": True}
    resaved = LayoutSegment(**{**saved, "params": validate_layout_params(layout, params)}).model_dump()
    assert resaved == saved
    assert list(resaved["params"]) == list(params)
    assert LayoutSegment.model_validate_json(LayoutSegment(**saved).model_dump_json()).model_dump() == saved
