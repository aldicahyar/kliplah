"""Faces of people far from the camera, which the detector only sees when it looks at parts of the picture (V25b)."""
import math
from typing import TYPE_CHECKING

from app.domain.cover import CoverFace
from app.pipeline.cover_frames import FaceFinder

if TYPE_CHECKING:
    import numpy as np

MAX_PEOPLE_FOUND = 12
_TILES_ACROSS = 3
_SAME_FACE_OVERLAP = 0.4  # of the smaller box
_MIN_FACE_HEIGHT = 0.03  # of the picture
_FACE_SHAPE = (0.5, 1.6)  # width / height in pixels; shoes, arms and chairs fall outside
_NEARLY = 0.1  # of a step: rounding of the tile size must not add another row


def _tile_starts(total: int, side: int) -> list[int]:
    """Tiles overlap by half or a little more, so that the last one ends exactly at the edge."""
    spare = total - side
    steps = max(0, math.ceil(spare / (side / 2) - _NEARLY))
    return [round(spare * step / steps) for step in range(steps + 1)] if steps else [0]


def _faces_in_tiles(picture: "np.ndarray", find_faces: FaceFinder) -> list[CoverFace]:
    height, width = picture.shape[:2]
    side = max(1, min(round(width / _TILES_ACROSS), height))
    found = []
    for top in _tile_starts(height, side):
        for left in _tile_starts(width, side):
            for face in find_faces(picture[top:top + side, left:left + side]):
                box = face.box
                found.append(CoverFace(
                    x0=(left + box.x0 * side) / width, y0=(top + box.y0 * side) / height,
                    x1=(left + box.x1 * side) / width, y1=(top + box.y1 * side) / height))
    return found


def _looks_like_a_face(box: CoverFace, picture_ratio: float) -> bool:
    height = box.y1 - box.y0
    shape = (box.x1 - box.x0) * picture_ratio / height
    return height >= _MIN_FACE_HEIGHT and _FACE_SHAPE[0] <= shape <= _FACE_SHAPE[1]


def _area(box: CoverFace) -> float:
    return (box.x1 - box.x0) * (box.y1 - box.y0)


def _same_face(a: CoverFace, b: CoverFace) -> bool:
    width = min(a.x1, b.x1) - max(a.x0, b.x0)
    height = min(a.y1, b.y1) - max(a.y0, b.y0)
    return width > 0 and height > 0 and width * height >= _SAME_FACE_OVERLAP * min(_area(a), _area(b))


def find_people(picture: "np.ndarray", find_faces: FaceFinder) -> list[CoverFace]:
    """Faces from left to right. These are only hints: some people are missed and some finds are wrong."""
    height, width = picture.shape[:2]
    found = [face.box for face in find_faces(picture)] + _faces_in_tiles(picture, find_faces)
    kept: list[CoverFace] = []
    # Largest first: a face cut off at the edge of a tile is smaller than the whole one.
    for box in sorted(found, key=_area, reverse=True):
        if _looks_like_a_face(box, width / height) and not any(_same_face(box, other) for other in kept):
            kept.append(box)
    return sorted(kept[:MAX_PEOPLE_FOUND], key=lambda box: box.x0 + box.x1)
