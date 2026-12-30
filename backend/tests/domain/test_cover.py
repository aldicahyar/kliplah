"""V22: what a clip's cover may contain, which moment it shows and where its picture is cut."""
import json
import math
from types import SimpleNamespace

import pytest
from pydantic import ValidationError

from app.core.config import REPO_DIR
from app.core.errors import AppError
from app.domain.canvas import CANVASES
from app.domain.cover import (
    AssetBase,
    CoverFace,
    CoverMoment,
    FrameBase,
    changes_cover_in_video,
    cover_crop,
    cover_in_video,
    cover_moment,
    cover_position,
    cover_state,
    normalize_cover,
    output_moment,
    video_label_text,
)

TABLE = json.loads((REPO_DIR / "shared" / "cover.json").read_text(encoding="utf-8"))
CASES = json.loads((REPO_DIR / "shared" / "cover_cases.json").read_text(encoding="utf-8"))["cases"]
FRAME = {"kind": "frame", "project_id": "p", "source_t": 12.0}
PIECES = [{"project_id": "p", "start": 10.0, "end": 20.0}, {"project_id": "p", "start": 40.0, "end": 45.0}]
PORTRAIT, WIDE = CANVASES["9:16"], CANVASES["16:9"]


def frame(source_t: float, **values) -> FrameBase:
    return FrameBase(**{**FRAME, "source_t": source_t, **values})


def face_at(x: float, y: float) -> CoverFace:
    return CoverFace(x0=x - 0.05, y0=y - 0.1, x1=x + 0.05, y1=y + 0.1)


def test_defaults_come_from_the_shared_table():
    cover = normalize_cover({"base": FRAME})
    assert {k: v for k, v in cover.items() if k != "base"} == TABLE["defaults"]
    assert cover["base"] == {**FRAME, "x": None, "focus_y": None, "zoom": 1.0, "face": None}
    assert normalize_cover(cover) == cover
    assert normalize_cover(None) is None


@pytest.mark.parametrize("patch", [
    {"text": "a" * 41}, {"small_text": "a" * 51}, {"dim": 61}, {"dim": -1}, {"dim": True}, {"layout": "tengah"},
    {"font_family": "Bangers"}, {"accent_color": "merah"}, {"accent_word": -1}, {"warna": 1}, {"text": None},
])
def test_bad_values_are_refused(patch):
    with pytest.raises(ValidationError):
        normalize_cover({"base": FRAME, **patch})


@pytest.mark.parametrize("patch", [
    {"zoom": 3.1}, {"zoom": 0.9}, {"zoom": True}, {"x": 1.1}, {"x": -0.1}, {"focus_y": math.inf}, {"source_t": -1},
    {"source_t": math.nan}, {"source_t": math.inf}, {"source_t": True}, {"project_id": ""}, {"kind": "video"}, {"warna": 1},
    {"face": {"x0": 0.5, "y0": 0.1, "x1": 0.5, "y1": 0.4}}, {"face": {"x0": 0.1, "y0": 0.1, "x1": 1.2, "y1": 0.4}},
])
def test_bad_base_is_refused(patch):
    with pytest.raises(ValidationError):
        normalize_cover({"base": {**FRAME, **patch}})


def test_cover_needs_a_base():
    with pytest.raises(ValidationError):
        normalize_cover({"text": "HALO"})


def test_spaces_and_line_breaks_are_tidied():
    cover = normalize_cover({"base": FRAME, "text": " PIKIR \n TIGA  KALI ", "small_text": "a" + " " * 60 + "b"})
    assert (cover["text"], cover["small_text"]) == ("PIKIR TIGA KALI", "a b")


@pytest.mark.parametrize("case", CASES, ids=[case["name"] for case in CASES])
def test_state_matches_the_shared_cases(case):
    assert cover_state(case["cover"], case["pieces"]) == case["state"]


def test_moment_near_the_end_moves_inside():
    assert cover_moment(frame(20.0), PIECES) == CoverMoment(0, 19.9, 9.9)
    assert cover_moment(frame(41.0), PIECES) == CoverMoment(1, 41.0, 11.0)
    assert cover_moment(frame(30.0), PIECES) is None
    assert cover_moment(frame(10.03), [{"project_id": "p", "start": 10.0, "end": 10.05}]) == CoverMoment(0, 10.0, 0.0)


def test_moment_on_a_cut_belongs_to_the_piece_that_starts_there():
    pieces = [{"project_id": "p", "start": 10.0, "end": 20.0}, {"project_id": "p", "start": 20.0, "end": 30.0}]
    assert cover_moment(frame(20.0), pieces) == CoverMoment(1, 20.0, 10.0)


def test_output_moment():
    assert output_moment(0.0, PIECES) == ("p", 10.0)
    assert output_moment(10.5, PIECES) == ("p", 40.5)
    assert output_moment(99.0, PIECES) == ("p", 45.0)
    with pytest.raises(AppError):
        output_moment(0.0, [])


@pytest.mark.parametrize("canvas, size, face, zoom, expected", [
    (PORTRAIT, (1920, 1080), (0.7, 0.4), 1.0, (0.7927, 0.5)),  # as high as the source: no room to move up or down
    (PORTRAIT, (1920, 1080), (0.7, 0.4), 2.0, (0.7376, 0.38)),
    (WIDE, (1080, 1920), (0.5, 0.3), 1.0, (0.5, 0.2444)),
    (PORTRAIT, (1920, 1080), (0.95, 0.4), 1.0, (1.0, 0.5)),  # a face at the edge stops at the edge of the picture
])
def test_automatic_position_puts_the_face_in_the_middle(canvas, size, face, zoom, expected):
    assert cover_position(frame(12.0, face=face_at(*face), zoom=zoom), *size, canvas) == expected


def test_automatic_position_follows_the_ratio():
    base = frame(12.0, face=face_at(0.5, 0.3))
    for canvas in (PORTRAIT, WIDE):
        rect = cover_crop(base, 1080, 1920, canvas)
        assert rect.y <= 0.2 * 1920 and rect.y + rect.h >= 0.4 * 1920


@pytest.mark.parametrize("position, left, top", [(0.0, 0, 0), (1.0, 1920 - 304, 1080 - 540)])
def test_position_reaches_both_edges(position, left, top):
    rect = cover_crop(frame(12.0, x=position, focus_y=position, zoom=2.0), 1920, 1080, PORTRAIT)
    assert (rect.w, rect.h, rect.x, rect.y) == (304, 540, left, top)


def test_one_axis_can_be_set_alone():
    base = frame(12.0, x=0.1, zoom=2.0, face=face_at(0.7, 0.4))
    assert cover_position(base, 1920, 1080, PORTRAIT) == (0.1, 0.38)


def test_no_face_is_centred():
    assert cover_position(frame(12.0), 1920, 1080, PORTRAIT) == (0.5, 0.5)
    assert cover_position(AssetBase(kind="asset", asset_id="a"), 1920, 1080, PORTRAIT) == (0.5, 0.5)


def _cover(**values) -> dict:
    return normalize_cover({"base": FRAME, **values})


def test_only_covers_in_the_video_change_it():
    off, on = _cover(), _cover(first_frame=True)
    assert (cover_in_video(None), cover_in_video(off), cover_in_video(on)) == (False, False, True)
    assert not changes_cover_in_video(None, off)
    assert not changes_cover_in_video(off, _cover(dim=40))
    assert not changes_cover_in_video(on, _cover(first_frame=True))
    assert changes_cover_in_video(on, None)
    assert changes_cover_in_video(off, on)
    assert changes_cover_in_video(on, _cover(first_frame=True, dim=40))


@pytest.mark.parametrize("on_video, cover, expected", [
    (True, None, "YT: Budi"),
    (False, _cover(first_frame=True, show_source_label=True), "YT: Budi"),
    (False, _cover(first_frame=True), ""),
    (False, _cover(show_source_label=True), ""),
    (False, None, ""),
])
def test_label_seen_in_the_video(on_video, cover, expected):
    project = SimpleNamespace(source_type="youtube", channel="Budi", source_platform=None, source_name=None,
                              file_source_platform=None, file_source_name=None)
    clip = SimpleNamespace(source_label_on=on_video, source_credit_on=False, cover=cover)
    assert video_label_text(clip, project) == expected
    assert video_label_text(clip, None) == ""
