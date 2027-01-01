"""V25b: parameters of the split screen layout."""
import json

import pytest

from app.core.config import REPO_DIR
from app.core.errors import AppError
from app.domain.cover import layout_crop_rect
from app.domain.canvas import CANVASES
from app.domain.layouts import LayoutSegment, split_segments_at_pieces, to_reframe_segments, validate_layout_params
from app.domain.timeline import Piece

LEFT = {"x": 0.25, "y": 0.4, "zoom": 1.5}
RIGHT = {"x": 0.75, "y": 0.4, "zoom": 2.0}


def test_two_people_are_kept_in_order_and_zoom_defaults_to_one():
    out = validate_layout_params("people_split", {"people": [RIGHT, {"x": 0.1, "y": 0.2}]})
    assert out == {"people": [RIGHT, {"x": 0.1, "y": 0.2, "zoom": 1.0}]}


@pytest.mark.parametrize("params", [
    {},
    {"people": [LEFT]},
    {"people": [LEFT, RIGHT, LEFT, RIGHT]},
    {"people": [LEFT, {**RIGHT, "zoom": 0.9}]},
    {"people": [LEFT, {**RIGHT, "zoom": 6.1}]},
    {"people": [LEFT, {**RIGHT, "x": 1.1}]},
    {"people": [LEFT, {**RIGHT, "y": -0.1}]},
    {"people": [LEFT, {**RIGHT, "x": float("nan")}]},
    {"people": [LEFT, {**RIGHT, "zoom": float("inf")}]},
    {"people": [LEFT, {**RIGHT, "x": True}]},
    {"people": [LEFT, {"x": 0.5}]},
    {"people": [LEFT, {**RIGHT, "focus_y": 0.5}]},
    {"people": [LEFT, RIGHT], "split": 0.5},
])
def test_bad_people_are_refused(params):
    with pytest.raises(AppError) as caught:
        validate_layout_params("people_split", params)
    assert caught.value.status == 422


def test_limits_come_from_the_shared_table():
    table = json.loads((REPO_DIR / "shared" / "people_split.json").read_text(encoding="utf-8"))
    assert table == {"min_people": 2, "max_people": 3, "zoom": [1, 6]}


def test_split_maps_to_the_wide_legacy_mode():
    segment = LayoutSegment(start=0, end=2, layout="people_split", params={"people": [LEFT, RIGHT]})
    assert [s.mode for s in to_reframe_segments([segment])] == ["wide"]


def test_split_has_no_single_crop_rectangle():
    segment = {"layout": "people_split", "params": {"people": [LEFT, RIGHT]}}
    assert layout_crop_rect(segment, 1920, 1080, CANVASES["9:16"]) is None


def test_cutting_at_a_piece_boundary_copies_every_person():
    segments = [{"start": 0.0, "end": 10.0, "layout": "people_split", "params": {"people": [LEFT, RIGHT]}}]
    pieces = [Piece(project_id="a", start=0, end=4), Piece(project_id="a", start=20, end=26)]
    first, second = split_segments_at_pieces(segments, pieces)
    assert (first["end"], second["start"], second["piece_index"]) == (4.0, 4.0, 1)
    assert first["params"] == second["params"] == {"people": [LEFT, RIGHT]}
    assert first["params"]["people"] is not second["params"]["people"]
