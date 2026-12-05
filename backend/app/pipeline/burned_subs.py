"""Detect subtitles burned into the source video (V2 P-17).

A burned subtitle is bright text with a dark outline in the lower part of the frame. Per sampled frame the
share of "bright pixels next to dark pixels" in the bottom band is compared with a band in the middle of
the shot; text that sits in the bottom band of many frames counts as burned subtitles. This is a cheap
heuristic (no OCR): it is used only to offer moving Kliplah's subtitles up, never to change anything alone.
"""
from pathlib import Path

import numpy as np

BOTTOM_BAND = (0.66, 0.97)
MIDDLE_BAND = (0.30, 0.60)
BRIGHT_MIN = 200
DARK_MAX = 60
TEXT_MIN_SHARE = 0.003   # text pixels in the bottom band
TEXT_RATIO = 3.0         # ...and this many times more than in the middle of the shot
FRAMES_SHARE = 0.4       # burned subtitles show in at least this share of the sampled frames
OUTPUT_H = 1920
OFFSET_MARGIN = 40


def _text_mask(frame_bgr: np.ndarray) -> np.ndarray:
    """Bright pixels that have a dark pixel within a few pixels: outlined text."""
    import cv2

    bright = (frame_bgr.min(axis=2) >= BRIGHT_MIN).astype(np.uint8)
    dark = (frame_bgr.max(axis=2) <= DARK_MAX).astype(np.uint8)
    near_dark = cv2.dilate(dark, np.ones((7, 7), np.uint8))
    return (bright & near_dark).astype(bool)


def _band(mask: np.ndarray, band: tuple[float, float]) -> np.ndarray:
    h = mask.shape[0]
    return mask[int(band[0] * h): int(band[1] * h)]


def detect_burned_subtitles(frames: list[np.ndarray]) -> dict:
    """`detected`, `band_top`/`band_bottom` (0..1 of the frame height) and frame counts."""
    rows: list[np.ndarray] = []
    hits = 0
    checked = 0
    for f in frames:
        if f is None or getattr(f, "size", 0) == 0:
            continue
        checked += 1
        mask = _text_mask(f)
        bottom, middle = _band(mask, BOTTOM_BAND), _band(mask, MIDDLE_BAND)
        b_share, m_share = float(bottom.mean()), float(middle.mean())
        if b_share >= TEXT_MIN_SHARE and b_share >= TEXT_RATIO * max(m_share, 1e-6):
            hits += 1
            rows.append(mask.mean(axis=1))
    detected = checked > 0 and hits >= FRAMES_SHARE * checked
    band_top = band_bottom = None
    if detected:
        profile = np.mean(np.stack([r for r in rows if r.shape == rows[0].shape]), axis=0)
        h = profile.shape[0]
        lo = int(BOTTOM_BAND[0] * h)
        sub = profile[lo:]
        on = np.nonzero(sub >= 0.25 * float(sub.max()))[0]
        band_top = round((lo + int(on[0])) / h, 3)
        band_bottom = round((lo + int(on[-1]) + 1) / h, 3)
    return {"detected": bool(detected), "band_top": band_top, "band_bottom": band_bottom,
            "frames_checked": checked, "frames_with_text": hits}


def suggested_offset_y(band_top: float, current: int) -> int:
    """Bottom offset (px of 1920) that puts Kliplah's subtitles above the burned band in a face crop."""
    return max(int(current), int(round((1.0 - band_top) * OUTPUT_H)) + OFFSET_MARGIN)


def sample_frames(video: Path, n: int = 16, start_frac: float = 0.05, end_frac: float = 0.95) -> list[np.ndarray]:
    """`n` frames spread over the video (skipping the very start and end, where titles live)."""
    import cv2

    cap = cv2.VideoCapture(str(video))
    try:
        count = int(cap.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
        if count <= 0:
            return []
        out = []
        for i in range(n):
            pos = int(count * (start_frac + (end_frac - start_frac) * (i + 0.5) / n))
            cap.set(cv2.CAP_PROP_POS_FRAMES, pos)
            ok, frame = cap.read()
            if ok:
                out.append(frame)
        return out
    finally:
        cap.release()
