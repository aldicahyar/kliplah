"""V23: which part of a picture fills a place on a card, with the face where the design wants it."""
import pytest

from app.domain.bumper_layout import MAX_AUTO_ZOOM, Slot, face_in_slot, shape_of, slot_crop
from app.domain.canvas import CANVASES
from app.domain.cover import AssetBase, FrameBase

W, H = 1920, 1080


def frame(cx=960, cy=400, size=200, **framing) -> FrameBase:
    face = {"x0": (cx - size * 0.4) / W, "x1": (cx + size * 0.4) / W,
            "y0": (cy - size / 2) / H, "y1": (cy + size / 2) / H}
    return FrameBase.model_validate({"kind": "frame", "project_id": "p", "source_t": 1.0, "face": face, **framing})


def plain(**framing) -> AssetBase:
    return AssetBase.model_validate({"kind": "asset", "asset_id": "a", **framing})


def test_shapes():
    assert {id_: shape_of(canvas) for id_, canvas in CANVASES.items()} == {
        "9:16": "tall", "3:4": "tall", "4:5": "tall", "1:1": "square", "4:3": "wide", "16:9": "wide",
        "21:9": "wide", "2.39:1": "wide"}


@pytest.mark.parametrize("slot", [Slot(0, 0, 540, 960), Slot(40, 80, 960, 960, face_x=0.7, face_y=0.5)])
def test_the_face_gets_the_size_and_place_of_the_design(slot):
    base = frame()
    crop = slot_crop(base, W, H, slot)
    face = face_in_slot(base, crop, W, H, slot)
    assert face.h == pytest.approx(slot.h * slot.face_h, abs=2)
    assert face.x + face.w / 2 == pytest.approx(slot.x + slot.face_x * slot.w, abs=3)
    assert face.y + face.h / 2 == pytest.approx(slot.y + slot.face_y * slot.h, abs=3)


@pytest.mark.parametrize("cx, cy", [(100, 120), (1820, 960), (100, 960)])
def test_a_face_at_the_edge_keeps_the_crop_inside_the_picture(cx, cy):
    crop = slot_crop(frame(cx, cy), W, H, Slot(0, 0, 540, 960))
    assert 0 <= crop.x <= W - crop.w and 0 <= crop.y <= H - crop.h


@pytest.mark.parametrize("base", [plain(), frame(size=2)])
def test_zoom_has_limits(base):
    crop = slot_crop(base, W, H, Slot(0, 0, 960, 540))
    assert crop.w == pytest.approx(W if base.kind == "asset" else W / MAX_AUTO_ZOOM, abs=2)


def test_a_huge_face_is_never_zoomed_out_past_the_picture():
    assert slot_crop(frame(cy=540, size=1000), W, H, Slot(0, 0, 960, 540)).h == H


def test_the_users_zoom_and_place_win():
    slot = Slot(0, 0, 540, 960)
    automatic = slot_crop(frame(), W, H, slot)
    assert slot_crop(frame(zoom=2.0), W, H, slot).h == pytest.approx(automatic.h / 2, abs=2)
    left, right = (slot_crop(frame(x=x, focus_y=x), W, H, slot) for x in (0.0, 1.0))
    assert (left.x, left.y) == (0, 0)
    assert (right.x, right.y) == (W - right.w, H - right.h)


def test_no_face_to_place():
    slot = Slot(0, 0, 540, 960)
    assert face_in_slot(plain(), slot_crop(plain(), W, H, slot), W, H, slot) is None
    away = frame(cx=1800, x=0.0)
    assert face_in_slot(away, slot_crop(away, W, H, slot), W, H, slot) is None
