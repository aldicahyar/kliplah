"""V23: the still pictures cards are built from; pure arrays in, arrays out."""
import cv2
import numpy as np
import pytest

from app.domain.framing import PixelRect
from app.pipeline import bumper_art as art
from app.pipeline.text_box import BoxRect

FACE = BoxRect(80, 60, 40, 50)


@pytest.fixture
def photo() -> np.ndarray:
    ramp = np.linspace(0, 255, 200, dtype=np.uint8)
    return np.dstack([np.tile(ramp, (160, 1)), np.full((160, 200), 80, np.uint8), np.tile(ramp[::-1], (160, 1))])


def test_cut(photo):
    piece = art.cut(photo, PixelRect(50, 40, 100, 20), (100, 80))
    assert piece.shape == (80, 100, 3)
    assert abs(int(piece[40, 50, 0]) - int(photo[40, 125, 0])) <= 3


def test_duotone_runs_from_dark_to_light(photo):
    grey = np.dstack([photo[..., 0]] * 3)
    toned = art.duotone(grey, "#180A4A", "#EC1C6E", "#FFE2BE")
    assert np.abs(toned[80, 0].astype(int) - (0x4A, 0x0A, 0x18)).max() <= 6
    assert np.abs(toned[80, -1].astype(int) - (0xBE, 0xE2, 0xFF)).max() <= 6


def test_blurred_backdrop_is_dark_smooth_and_has_grain(photo):
    back = art.blurred_backdrop(photo, (540, 960), 0.45)
    assert back.shape == (960, 540, 3) and back.dtype == np.uint8
    assert back.mean() == pytest.approx(photo.mean() * 0.45, abs=6)
    flat = art.blurred_backdrop(np.full((90, 160, 3), 100, np.uint8), (540, 960), 0.5)
    assert 0.3 < flat.std() < 3  # without grain a dark blur shows bands
    assert np.array_equal(back, art.blurred_backdrop(photo, (540, 960), 0.45))


def test_spotlight_keeps_color_only_around_the_face(photo):
    lit = art.spotlight(photo, FACE, 4)
    assert np.array_equal(lit[85, 100], photo[85, 100])
    corner = lit[5, 5].astype(int)
    assert np.ptp(corner) <= 1 and corner.mean() < photo[5, 5].mean()


def test_ring_and_arrow_are_transparent_drawings():
    drawn = art.ring_and_arrow((200, 160), FACE, (10, 10), "#FF2D2D", 4)
    assert drawn.shape == (160, 200, 4)
    assert drawn[85, 100, 3] == 0 and drawn[159, 199, 3] == 0
    solid = drawn[drawn[..., 3] == 255][:, :3]
    assert len(solid) > 100 and np.abs(solid.astype(int) - (0x2D, 0x2D, 0xFF)).max() <= 2


def test_polaroid_is_a_turned_white_card_with_a_shadow(photo):
    card = art.polaroid(photo, -5)
    assert card.shape[2] == 4 and card.shape[0] > photo.shape[0] and card.shape[1] > photo.shape[1]
    assert card[0, 0, 3] == 0
    assert (card[..., :3][card[..., 3] == 255] > 235).all(axis=1).mean() > 0.1


def test_sunburst_and_gradient():
    burst = art.sunburst((200, 160), (100, 90), "#FFC91F")
    assert burst.shape == (160, 200, 3) and len(np.unique(burst.reshape(-1, 3), axis=0)) >= 2
    shade = art.gradient((20, 100), 0.4, 0.9, "#000000", 0.8)
    assert shade.shape == (100, 20, 4)
    assert (shade[10, 0, 3], shade[99, 0, 3]) == (0, 204) and shade[50, 0, 3] < shade[80, 0, 3]


def test_rounded_corners_are_transparent(photo):
    card = art.rounded(photo, 20)
    assert (card[0, 0, 3], card[80, 100, 3], card[0, 100, 3]) == (0, 255, 255)


def test_written_png_can_be_read_from_any_folder(photo, tmp_path):
    path = tmp_path / "日本 é.png"
    art.write_png(path, art.rounded(photo, 20))
    back = cv2.imdecode(np.fromfile(path, np.uint8), cv2.IMREAD_UNCHANGED)
    assert np.array_equal(back, art.rounded(photo, 20))


@pytest.mark.parametrize("crop, target_size, fit_rect", [
    (PixelRect(400, 200, 100, 50), (200, 400), (0, 150, 200, 100)),  # 2:1 into 1:2 -> top/bottom bars
    (PixelRect(200, 400, 50, 100), (400, 200), (150, 0, 100, 200)),  # 1:2 into 2:1 -> left/right bars
])
def test_contain_with_blur_keeps_aspect_centered_and_uses_crop_backdrop(crop, target_size, fit_rect):
    # Outside the crop is bright red; inside is solid blue-green so any backdrop leak is obvious.
    source = np.full((600, 600, 3), (0, 0, 255), np.uint8)
    fg_color = np.array([180, 120, 40], np.uint8)
    source[crop.y : crop.y + crop.h, crop.x : crop.x + crop.w] = fg_color
    result = art.contain_with_blur(source, crop, target_size)

    assert result.shape == (target_size[1], target_size[0], 3)
    assert result.dtype == np.uint8
    fx, fy, fw, fh = fit_rect
    fg_area = result[fy : fy + fh, fx : fx + fw]
    assert np.array_equal(fg_area, np.broadcast_to(fg_color, fg_area.shape))
    # Bar pixels must come from the darkened fg crop, not from the red exterior.
    bar_pixel = result[2, 2] if fy > 0 else result[target_size[1] // 2, 2]
    assert bar_pixel[2] < 40
    expected_bar = fg_color.astype(np.float32) * art.CONTAIN_BG_BRIGHTNESS
    assert np.abs(bar_pixel.astype(np.float32) - expected_bar).max() <= 8
