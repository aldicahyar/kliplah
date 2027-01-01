"""Camera pictures: parts of a video without a camera change, and which of them show the same camera (V25b)."""
import logging
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING

from app.pipeline.reframe import detect_scenes

if TYPE_CHECKING:
    import numpy as np

log = logging.getLogger(__name__)

SAME_CAMERA_MIN = 0.7  # recognised 86% of the same-camera pairs and no wrong pair in three real clips
_SIGN_SIZE = (64, 36)
_PLAIN_BELOW = 1e-6


@dataclass(frozen=True)
class Shot:
    """Seconds of the video file."""

    start: float
    end: float


def find_shots(video: Path, start: float, end: float) -> list[Shot]:
    """Camera pictures between ``start`` and ``end``, without holes: the detector may skip a few frames."""
    changes = [start + scene_start for scene_start, _ in detect_scenes(video, start, end)[1:]]
    edges = [start, *changes, end]
    return [Shot(a, b) for a, b in zip(edges, edges[1:], strict=False)]


def middle_frame(video: Path, shot: Shot) -> "np.ndarray | None":
    import cv2

    capture = cv2.VideoCapture(str(video))
    try:
        capture.set(cv2.CAP_PROP_POS_MSEC, (shot.start + shot.end) / 2 * 1000)
        ok, picture = capture.read()
    finally:
        capture.release()  # Windows cannot delete a file that is still open
    if not ok:
        log.warning("Gambar di detik %.2f dari %s tidak terbaca", (shot.start + shot.end) / 2, video.name)
        return None
    return picture


def picture_sign(picture: "np.ndarray") -> "np.ndarray":
    """Small colour copy without its average colour, so the light may change but not the composition."""
    import cv2
    import numpy as np

    small = cv2.resize(picture, _SIGN_SIZE, interpolation=cv2.INTER_AREA)
    lab = cv2.cvtColor(small, cv2.COLOR_BGR2LAB).astype(np.float32)
    return (lab - lab.mean(axis=(0, 1))).ravel()


def likeness(a: "np.ndarray", b: "np.ndarray") -> float:
    """Correlation of two signs, 1 for the same picture; a plain picture is like nothing."""
    import numpy as np

    size = float(np.linalg.norm(a) * np.linalg.norm(b))
    return float(np.dot(a, b)) / size if size > _PLAIN_BELOW else 0.0


def similar_shots(signs: "list[np.ndarray | None]") -> list[list[int]]:
    """For every picture the others from the same camera, most alike first; unreadable pictures have none."""
    neighbours = []
    for i, sign in enumerate(signs):
        scores = {
            j: likeness(sign, other) for j, other in enumerate(signs)
            if j != i and sign is not None and other is not None
        }
        alike = [j for j, score in scores.items() if score >= SAME_CAMERA_MIN]
        neighbours.append(sorted(alike, key=lambda j, scores=scores: -scores[j]))
    return neighbours
