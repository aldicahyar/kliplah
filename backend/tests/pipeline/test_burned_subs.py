"""V2 P-17: detect subtitles burned into the source (text in the lower third of the frame)."""
import cv2
import numpy as np
import pytest

from app.pipeline.burned_subs import detect_burned_subtitles, suggested_offset_y


def _frame(text: str | None, y: int = 610, seed: int = 0) -> np.ndarray:
    rng = np.random.default_rng(seed)
    img = rng.integers(70, 150, size=(720, 1280, 3), dtype=np.uint8)  # textured, mid-grey scene
    cv2.rectangle(img, (300, 150), (700, 450), (40, 90, 160), -1)  # something in the middle of the shot
    if text:
        font = cv2.FONT_HERSHEY_SIMPLEX
        for dx in (-3, 0, 3):  # dark outline drawn as shifted copies, then white text: like a subtitle
            for dy in (-3, 0, 3):
                cv2.putText(img, text, (260 + dx, y + dy), font, 1.8, (0, 0, 0), 3, cv2.LINE_8)
        cv2.putText(img, text, (260, y), font, 1.8, (255, 255, 255), 3, cv2.LINE_8)
    return img


def test_frames_with_outlined_text_at_the_bottom_are_detected():
    frames = [_frame("WHY IS THE RICE CAKE SO BIG" if i % 4 else None, seed=i) for i in range(12)]
    res = detect_burned_subtitles(frames)
    assert res["detected"] is True
    assert res["frames_with_text"] >= 8 and res["frames_checked"] == 12
    assert 0.70 <= res["band_top"] < 0.86  # text top at roughly 0.80 of the frame height


def test_clean_frames_are_not_detected():
    res = detect_burned_subtitles([_frame(None, seed=i) for i in range(12)])
    assert res["detected"] is False and res["frames_with_text"] == 0


def test_text_in_the_middle_only_is_not_a_subtitle():
    res = detect_burned_subtitles([_frame("TITLE CARD", y=330, seed=i) for i in range(12)])
    assert res["detected"] is False


def test_empty_input_is_not_detected():
    assert detect_burned_subtitles([])["detected"] is False


@pytest.mark.parametrize("band_top,expected", [(0.78, 462), (0.9, 420)])
def test_suggested_offset_clears_the_burned_band(band_top, expected):
    # a face_crop clip fills the 1920 px height with the source; the offset is measured from the bottom
    assert suggested_offset_y(band_top, current=420) == expected
