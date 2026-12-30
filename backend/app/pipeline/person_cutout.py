"""Cut the main person out of a picture, for the cards that place somebody in front of a drawn background (V23)."""
from pathlib import Path

import cv2
import numpy as np

from app.core.errors import AppError
from app.domain.cover import CoverFace
from app.pipeline.model_files import ModelUnavailable, ensure_model

MODEL_FILE = "selfie_segmenter.tflite"
MODEL_URL = ("https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/latest/"
             "selfie_segmenter.tflite")
MODEL_SHA256 = "191ac9529ae506ee0beefa6b2c945a172dab9d07d1e802a290a4e4038226658b"

CROP_FACES = 4.0  # side of the square around the face, in face heights: the model is made for close portraits
CROP_ABOVE_FACES = 1.1  # of it above the face, for hair and hats
MIN_PERSON_SHARE = 0.02  # of the examined part; less is noise
_EDGE_RADIUS_DIVISOR, _MIN_EDGE_RADIUS, _EDGE_EPS = 110, 4, 1e-4
_ALPHA_FLOOR, _ALPHA_RANGE = 0.3, 0.5  # confidence below the floor is background
_JOIN_PX = 9  # keeps loose hair next to the chosen person
_STICKER_EDGE = 0.16  # alpha from which a pixel belongs to the sticker
_STICKER_PAD_PX = 2


class NoPersonFound(AppError):
    def __init__(self) -> None:
        super().__init__("VALIDATION", "Tidak ada orang yang terlihat di gambar ini. Pilih gambar lain.", status=422)


def _segment(crop: np.ndarray, models_dir: Path) -> np.ndarray:
    """Confidence per pixel, in the model's own size, that it shows a person."""
    try:
        model = ensure_model(models_dir / MODEL_FILE, MODEL_URL, MODEL_SHA256)
    except ModelUnavailable as exc:
        raise AppError(
            "INVALID_STATE", "Model pemotong orang belum terunduh. Sambungkan internet sekali, atau pilih preset lain.",
            status=503) from exc
    import mediapipe as mp
    from mediapipe.tasks.python import BaseOptions, vision

    options = vision.ImageSegmenterOptions(
        # MediaPipe itself cannot open a path with letters such as é.
        base_options=BaseOptions(model_asset_buffer=model.read_bytes()),
        output_confidence_masks=True, output_category_mask=False)
    image = mp.Image(image_format=mp.ImageFormat.SRGB, data=cv2.cvtColor(crop, cv2.COLOR_BGR2RGB))
    with vision.ImageSegmenter.create_from_options(options) as segmenter:
        return np.squeeze(segmenter.segment(image).confidence_masks[0].numpy_view()).astype(np.float32)


def _portrait(face: CoverFace | None, width: int, height: int) -> tuple[slice, slice]:
    """Rows and columns of the square around the face; the whole picture without one."""
    if face is None:
        return slice(0, height), slice(0, width)
    face_h = (face.y1 - face.y0) * height
    size_w, size_h = min(width, round(CROP_FACES * face_h)), min(height, round(CROP_FACES * face_h))
    left = round(min(max(0.0, (face.x0 + face.x1) / 2 * width - size_w / 2), width - size_w))
    top = round(min(max(0.0, face.y0 * height - CROP_ABOVE_FACES * face_h), height - size_h))
    return slice(top, top + size_h), slice(left, left + size_w)


def _follow_edges(mask: np.ndarray, picture: np.ndarray) -> np.ndarray:
    """Guided filter: the coarse mask takes over the real outline from the picture."""
    guide = cv2.cvtColor(picture, cv2.COLOR_BGR2GRAY).astype(np.float32) / 255
    radius = max(_MIN_EDGE_RADIUS, picture.shape[0] // _EDGE_RADIUS_DIVISOR)

    def mean(values: np.ndarray) -> np.ndarray:
        return cv2.boxFilter(values, -1, (2 * radius + 1, 2 * radius + 1))

    mean_guide, mean_mask = mean(guide), mean(mask)
    slope = (mean(guide * mask) - mean_guide * mean_mask) / (mean(guide * guide) - mean_guide**2 + _EDGE_EPS)
    smooth = mean(slope) * guide + mean(mean_mask - slope * mean_guide)
    return np.clip((smooth - _ALPHA_FLOOR) / _ALPHA_RANGE, 0, 1)


def _main_person(alpha: np.ndarray, face_area: tuple[slice, slice] | None) -> np.ndarray:
    """``alpha`` without other people: the part under the chosen face, else the largest part."""
    count, labels, stats, _centres = cv2.connectedComponentsWithStats((alpha > 0.5).astype(np.uint8))
    if count < 2:
        raise NoPersonFound
    sizes = np.zeros(count, np.int64)
    if face_area is not None:
        sizes = np.bincount(labels[face_area].ravel(), minlength=count)
        sizes[0] = 0
    if sizes.max() == 0:
        sizes = stats[:, cv2.CC_STAT_AREA].copy()
        sizes[0] = 0
    chosen = int(np.argmax(sizes))
    if stats[chosen, cv2.CC_STAT_AREA] < MIN_PERSON_SHARE * alpha.size:
        raise NoPersonFound
    near = cv2.dilate((labels == chosen).astype(np.uint8), np.ones((_JOIN_PX, _JOIN_PX), np.uint8))
    return alpha * near


def person_alpha(picture: np.ndarray, face: CoverFace | None, models_dir: Path) -> np.ndarray:
    """How much every pixel belongs to the main person, 0 to 1. Raises ``NoPersonFound`` when nobody is there."""
    height, width = picture.shape[:2]
    rows, columns = _portrait(face, width, height)
    crop = np.ascontiguousarray(picture[rows, columns])
    mask = cv2.resize(_segment(crop, models_dir), (crop.shape[1], crop.shape[0]), interpolation=cv2.INTER_CUBIC)
    face_area = None
    if face is not None:
        face_area = (
            slice(max(0, round(face.y0 * height) - rows.start), max(1, round(face.y1 * height) - rows.start)),
            slice(max(0, round(face.x0 * width) - columns.start), max(1, round(face.x1 * width) - columns.start)))
    alpha = np.zeros((height, width), np.float32)
    alpha[rows, columns] = _main_person(_follow_edges(mask, crop), face_area)
    return alpha


def sticker(picture: np.ndarray, alpha: np.ndarray, outline_px: int) -> np.ndarray:
    """The person alone as BGRA, with a white edge of ``outline_px`` like a printed sticker."""
    ys, xs = np.nonzero(alpha > _STICKER_EDGE)
    if len(ys) == 0:
        raise NoPersonFound
    area = slice(int(ys.min()), int(ys.max()) + 1), slice(int(xs.min()), int(xs.max()) + 1)
    pad = outline_px + _STICKER_PAD_PX if outline_px else 0
    person = cv2.copyMakeBorder(picture[area], pad, pad, pad, pad, cv2.BORDER_REPLICATE)
    inside = cv2.copyMakeBorder(alpha[area], pad, pad, pad, pad, cv2.BORDER_CONSTANT, value=0)
    if outline_px == 0:
        return np.dstack([person, np.round(inside * 255).astype(np.uint8)])
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * outline_px + 1, 2 * outline_px + 1))
    edge = np.maximum(cv2.GaussianBlur(cv2.dilate(inside, kernel), (0, 0), 1), inside)
    colors = person * inside[..., None] + 255 * (1 - inside[..., None])
    return np.round(np.dstack([colors, edge * 255])).astype(np.uint8)
