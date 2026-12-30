"""Drawn pictures and ready inputs for the card tests; there is no real person in any of them."""
import numpy as np

from app.domain.bumper import CardBumper, presets
from app.domain.canvas import CANVASES
from app.pipeline.bumper_scenes.types import CardInput

SRC_W, SRC_H = 1920, 1080
FACE = {"x0": 0.45, "x1": 0.55, "y0": 0.36, "y1": 0.60}
TEXTS = {
    "biasa": {"text": "Pikir tiga kali ya", "accent_word": 1}, "kosong": {}, "satu_kata": {"text": "W" * 40},
    "dua_teks": {"text": "Pikir tiga kali ya", "small_text": "kata dokter"},
}


def picture(seed: int = 0) -> np.ndarray:
    """A colored ramp with a light oval where the face is."""
    import cv2

    ramp = np.linspace(40, 160, SRC_W, dtype=np.uint8)
    image = np.dstack([np.tile(ramp, (SRC_H, 1)), np.full((SRC_H, SRC_W), 60 + 30 * seed, np.uint8),
                       np.tile(ramp[::-1], (SRC_H, 1))])
    cv2.ellipse(image, (SRC_W // 2, round(0.48 * SRC_H)), (96, 130), 0, 0, 360, (190, 210, 240), -1)
    return image


def body_alpha() -> np.ndarray:
    import cv2

    alpha = np.zeros((SRC_H, SRC_W), np.float32)
    cv2.ellipse(alpha, (SRC_W // 2, round(0.46 * SRC_H)), (120, 160), 0, 0, 360, 1.0, -1)
    alpha[round(0.60 * SRC_H):, SRC_W // 2 - 300 : SRC_W // 2 + 300] = 1.0
    return alpha


PICTURES = tuple(picture(i) for i in range(4))
ALPHA = body_alpha()


def card_input(preset_id: str, aspect: str = "9:16", *, face: bool = True, duration: float = 2.0, label=None,
               logo=None, **values) -> CardInput:
    preset = presets()[preset_id]
    base = {"kind": "frame", "project_id": "p", "source_t": 1.0, "face": FACE if face else None}
    spec = CardBumper.model_validate({
        "kind": "kartu", "duration": duration, "preset": preset_id, "pictures": [base] * preset.pictures, **values})
    return CardInput(canvas=CANVASES[aspect], spec=spec, preset=preset, pictures=PICTURES[: preset.pictures],
                     cutout=ALPHA if preset.needs_person else None, label=label, logo=logo, duration=duration)
