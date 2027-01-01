"""Still pictures that intro and outro cards are built from (V23). Pictures are BGR, or BGRA when transparent."""
import math
from collections.abc import Callable
from pathlib import Path

import cv2
import numpy as np

from app.domain.cover import CONTAIN_BG_BRIGHTNESS
from app.domain.framing import PixelRect
from app.pipeline.text_box import BoxRect

RING_FACES = 0.85  # radius of the ring around a face, in face heights
_SMOOTH = 4  # shapes are drawn this many times larger and scaled down, which gives soft edges
_BACKDROP_SHRINK, _BACKDROP_BLUR = 8, 5
_GRAIN = 1.0  # standard deviation; hides the bands of a dark blur
_GRADIENT_CURVE = 1.2
_RAYS = 16
_RAY_SHADE = 0.88
_DUOTONE_CUTOFF_PCT, _DUOTONE_GAIN = 1, 1.25
_SPOT_DIM = 0.5
_ARROW_HEAD, _ARROW_HALF_ANGLE, _ARROW_WIDTH = 4.5, 0.5, 1.6  # in ring widths, radians, ring widths
_PAPER = (240, 248, 251)
_PAPER_SIDE, _PAPER_BOTTOM = 0.062, 0.24  # white edges, in picture widths and heights
_SHADOW_BLUR, _SHADOW_ALPHA = 0.02, 0.6
_PNG_FAST = [cv2.IMWRITE_PNG_COMPRESSION, 1]


def bgr(color: str) -> tuple[int, int, int]:
    """``#RRGGBB`` in OpenCV's order."""
    red, green, blue = (int(color[i : i + 2], 16) for i in (1, 3, 5))
    return blue, green, red


def cut(picture: np.ndarray, crop: PixelRect, size: tuple[int, int]) -> np.ndarray:
    part = picture[crop.y : crop.y + crop.h, crop.x : crop.x + crop.w]
    smaller = size[0] < crop.w
    return cv2.resize(part, size, interpolation=cv2.INTER_AREA if smaller else cv2.INTER_CUBIC)


def duotone(picture: np.ndarray, dark: str, middle: str, light: str) -> np.ndarray:
    """The picture in three colors by brightness."""
    grey = cv2.cvtColor(picture, cv2.COLOR_BGR2GRAY).astype(np.float32)
    low, high = np.percentile(grey, [_DUOTONE_CUTOFF_PCT, 100 - _DUOTONE_CUTOFF_PCT])
    level = np.clip((grey - low) / max(1.0, high - low) * _DUOTONE_GAIN, 0, 1)
    colors = np.float32([bgr(dark), bgr(middle), bgr(light)])
    channels = [np.interp(level, (0, 0.5, 1), colors[:, i]) for i in range(3)]
    return np.round(np.dstack(channels)).astype(np.uint8)


def blurred_backdrop(picture: np.ndarray, size: tuple[int, int], brightness: float) -> np.ndarray:
    """The picture as a soft dark background. The grain is part of the still: new grain in every frame would make
    the video large and slow."""
    width, height = size
    source_h, source_w = picture.shape[:2]
    scale = max(width / source_w, height / source_h)
    crop_w, crop_h = min(source_w, round(width / scale)), min(source_h, round(height / scale))
    crop = PixelRect(crop_w, crop_h, (source_w - crop_w) // 2, (source_h - crop_h) // 2)
    small = cut(picture, crop, (max(1, width // _BACKDROP_SHRINK), max(1, height // _BACKDROP_SHRINK)))
    soft = cv2.GaussianBlur(small.astype(np.float32), (0, 0), _BACKDROP_BLUR)
    large = cv2.resize(soft, size, interpolation=cv2.INTER_CUBIC) * brightness
    grain = np.random.default_rng(0).normal(0, _GRAIN, (height, width, 1)).astype(np.float32)
    return np.clip(np.round(large + grain), 0, 255).astype(np.uint8)


def contain_with_blur(picture: np.ndarray, crop: PixelRect, target_size: tuple[int, int]) -> np.ndarray:
    """Place the cropped foreground centered without distortion over a blurred dark copy of itself."""
    target_w, target_h = target_size
    foreground = picture[crop.y : crop.y + crop.h, crop.x : crop.x + crop.w]
    fg_h, fg_w = foreground.shape[:2]
    scale = min(target_w / fg_w, target_h / fg_h)
    fit_w = max(1, min(target_w, round(fg_w * scale)))
    fit_h = max(1, min(target_h, round(fg_h * scale)))
    resized = cv2.resize(
        foreground, (fit_w, fit_h), interpolation=cv2.INTER_AREA if scale < 1 else cv2.INTER_CUBIC
    )
    canvas = blurred_backdrop(foreground, target_size, CONTAIN_BG_BRIGHTNESS)
    offset_x, offset_y = (target_w - fit_w) // 2, (target_h - fit_h) // 2
    canvas[offset_y : offset_y + fit_h, offset_x : offset_x + fit_w] = resized
    return canvas


def ring_circle(face: BoxRect) -> tuple[float, float, float]:
    """Centre and radius of the ring around ``face``."""
    return face.x + face.w / 2, face.y + face.h / 2, max(face.w, face.h) * RING_FACES


def _shape_mask(size: tuple[int, int], draw: Callable[[np.ndarray, int], object]) -> np.ndarray:
    """A 0..1 mask of what ``draw(canvas, factor)`` paints white."""
    canvas = np.zeros((size[1] * _SMOOTH, size[0] * _SMOOTH), np.uint8)
    draw(canvas, _SMOOTH)
    return cv2.resize(canvas, size, interpolation=cv2.INTER_AREA).astype(np.float32) / 255


def _point(x: float, y: float, factor: int) -> tuple[int, int]:
    return round(x * factor), round(y * factor)


def spotlight(picture: np.ndarray, face: BoxRect, ring_px: int) -> np.ndarray:
    """Color inside the ring around the face, dark grey outside."""
    x, y, radius = ring_circle(face)
    height, width = picture.shape[:2]

    def draw(canvas: np.ndarray, factor: int) -> None:
        cv2.circle(canvas, _point(x, y, factor), round((radius + ring_px / 2) * factor), 255, -1)

    inside = _shape_mask((width, height), draw)[..., None]
    grey = cv2.cvtColor(picture, cv2.COLOR_BGR2GRAY)[..., None].astype(np.float32) * _SPOT_DIM
    return np.round(picture * inside + grey * (1 - inside)).astype(np.uint8)


def ring_and_arrow(
    size: tuple[int, int], face: BoxRect, start: tuple[float, float], color: str, ring_px: int
) -> np.ndarray:
    """A ring around the face and an arrow from ``start`` that points at it."""
    x, y, radius = ring_circle(face)
    angle = math.atan2(y - start[1], x - start[0])
    gap = radius + ring_px * 2
    tip = x - gap * math.cos(angle), y - gap * math.sin(angle)
    head = _ARROW_HEAD * ring_px
    corners = [(tip[0] - head * math.cos(angle + turn), tip[1] - head * math.sin(angle + turn))
               for turn in (-_ARROW_HALF_ANGLE, _ARROW_HALF_ANGLE)]
    shaft_end = tip[0] - head / 2 * math.cos(angle), tip[1] - head / 2 * math.sin(angle)

    def draw(canvas: np.ndarray, factor: int) -> None:
        cv2.circle(canvas, _point(x, y, factor), round(radius * factor), 255, ring_px * factor)
        if math.hypot(tip[0] - start[0], tip[1] - start[1]) <= head or math.hypot(x - start[0], y - start[1]) <= gap:
            return  # no room for an arrow between its start and the ring
        cv2.line(canvas, _point(*start, factor), _point(*shaft_end, factor), 255,
                 round(_ARROW_WIDTH * ring_px * factor))
        cv2.fillPoly(canvas, [np.int32([_point(*corner, factor) for corner in (tip, *corners)])], 255)

    return _colored(_shape_mask(size, draw), color)


def drawn_shape(size: tuple[int, int], points: list[tuple[float, float]], color: str) -> np.ndarray:
    """A polygon on a transparent picture."""
    return _colored(_shape_mask(size, lambda canvas, factor: cv2.fillPoly(
        canvas, [np.int32([_point(*point, factor) for point in points])], 255)), color)


def cut_shape(picture: np.ndarray, points: list[tuple[float, float]]) -> np.ndarray:
    """The part of the picture inside a polygon."""
    size = picture.shape[1], picture.shape[0]
    return np.dstack([picture, drawn_shape(size, points, "#000000")[..., 3]])


def discs(size: tuple[int, int], centre: tuple[float, float], rings: list[tuple[float, str]], background: str) -> np.ndarray:
    """Circles around ``centre``, given as (radius, color) from the outside in."""
    picture = np.full((size[1], size[0], 3), bgr(background), np.float32)
    for radius, color in rings:
        mask = _shape_mask(size, lambda canvas, factor, r=radius: cv2.circle(
            canvas, _point(*centre, factor), round(r * factor), 255, -1))[..., None]
        picture = picture * (1 - mask) + np.float32(bgr(color)) * mask
    return np.round(picture).astype(np.uint8)


def mixed(color: str, other: str, share: float) -> str:
    """``color`` with ``share`` of ``other`` in it, as ``#RRGGBB``."""
    blend = [round(a * (1 - share) + b * share) for a, b in zip(bgr(color), bgr(other), strict=True)]
    return "#{2:02X}{1:02X}{0:02X}".format(*blend)


def play_button(diameter: int, color: str) -> np.ndarray:
    size, half = (diameter, diameter), diameter / 2
    disc = _colored(_shape_mask(size, lambda canvas, factor: cv2.circle(
        canvas, _point(half, half, factor), round((half - 1) * factor), 255, -1)), color)
    triangle = drawn_shape(size, [(half * 0.7, half * 0.55), (half * 0.7, half * 1.45), (half * 1.5, half)], "#FFFFFF")
    share = triangle[..., 3:] / 255
    disc[..., :3] = np.round(disc[..., :3] * (1 - share) + triangle[..., :3] * share)
    return disc


def frame_line(size: tuple[int, int], margin: int, thickness: int, color: str) -> np.ndarray:
    line = np.zeros((size[1], size[0], 4), np.uint8)
    line[..., :3] = bgr(color)
    cv2.rectangle(line, (margin, margin), (size[0] - margin, size[1] - margin), (*bgr(color), 255), thickness)
    return line


def bubble(size: tuple[int, int], radius: int, tail: tuple[float, float], color: str) -> np.ndarray:
    """A speech bubble; ``tail`` is where it points: a share of the width, and its height in pixels."""
    width, height = size
    root, drop = tail[0] * width, tail[1]

    def draw(canvas: np.ndarray, factor: int) -> None:
        _fill_rounded(canvas, (width, height), radius, factor)
        points = [(root - drop / 2, height - radius), (root + drop / 2, height - radius), (root + drop / 3, height + drop)]
        cv2.fillPoly(canvas, [np.int32([_point(*point, factor) for point in points])], 255)

    return _colored(_shape_mask((width, height + math.ceil(drop)), draw), color)


def _colored(mask: np.ndarray, color: str) -> np.ndarray:
    flat = np.full((*mask.shape, 3), bgr(color), np.uint8)
    return np.dstack([flat, np.round(mask * 255).astype(np.uint8)])


def turned(picture: np.ndarray, angle: float) -> np.ndarray:
    """A BGRA picture turned by ``angle`` degrees (clockwise when negative) on a canvas that holds all of it."""
    height, width = picture.shape[:2]
    matrix = cv2.getRotationMatrix2D((width / 2, height / 2), angle, 1)
    cos, sin = abs(matrix[0, 0]), abs(matrix[0, 1])
    size = math.ceil(width * cos + height * sin), math.ceil(width * sin + height * cos)
    matrix[:, 2] += (size[0] - width) / 2, (size[1] - height) / 2
    return cv2.warpAffine(picture, matrix, size, flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_CONSTANT)


def with_shadow(picture: np.ndarray) -> np.ndarray:
    """A BGRA picture on a slightly larger transparent canvas, above its own soft shadow."""
    blur = max(2.0, _SHADOW_BLUR * picture.shape[1])
    pad = math.ceil(blur * 3)
    padded = cv2.copyMakeBorder(picture, pad, pad, pad, pad, cv2.BORDER_CONSTANT, value=(0, 0, 0, 0))
    alpha = padded[..., 3].astype(np.float32) / 255
    shadow = np.roll(cv2.GaussianBlur(alpha, (0, 0), blur), round(blur / 2), axis=0) * _SHADOW_ALPHA
    total = alpha + shadow * (1 - alpha)
    share = np.divide(alpha, total, out=np.zeros_like(total), where=total > 0)
    return np.round(np.dstack([padded[..., :3] * share[..., None], total * 255])).astype(np.uint8)


def polaroid(picture: np.ndarray, angle: float) -> np.ndarray:
    """The picture as a printed photo with room to write below it."""
    height, width = picture.shape[:2]
    side, bottom = round(width * _PAPER_SIDE), round(height * _PAPER_BOTTOM)
    card = cv2.copyMakeBorder(picture, side, bottom, side, side, cv2.BORDER_CONSTANT, value=_PAPER)
    solid = np.dstack([card, np.full(card.shape[:2], 255, np.uint8)])
    return turned(with_shadow(solid), angle)


def sunburst(size: tuple[int, int], centre: tuple[float, float], color: str) -> np.ndarray:
    """Rays in two shades of ``color``."""
    width, height = size
    xs, ys = np.meshgrid(np.arange(width), np.arange(height))
    ray = np.floor((np.arctan2(ys - centre[1], xs - centre[0]) + math.pi) / (math.pi / _RAYS)).astype(int) % 2
    shades = np.array([bgr(color), [round(channel * _RAY_SHADE) for channel in bgr(color)]], np.uint8)
    return shades[ray]


def gradient(size: tuple[int, int], top: float, bottom: float, color: str, strength: float = 1.0) -> np.ndarray:
    """Transparent down to the share ``top`` of the height, then darker until ``bottom``."""
    width, height = size
    rows = np.clip((np.arange(height) / (height - 1) - top) / (bottom - top), 0, 1) ** _GRADIENT_CURVE * strength
    return _colored(np.repeat(rows[:, None], width, axis=1), color)


def _fill_rounded(canvas: np.ndarray, size: tuple[int, int], radius: int, factor: int) -> None:
    r, right, bottom = radius * factor, size[0] * factor - 1, size[1] * factor - 1
    cv2.rectangle(canvas, (r, 0), (right - r, bottom), 255, -1)
    cv2.rectangle(canvas, (0, r), (right, bottom - r), 255, -1)
    for corner in ((r, r), (right - r, r), (r, bottom - r), (right - r, bottom - r)):
        cv2.circle(canvas, corner, r, 255, -1)


def rounded(picture: np.ndarray, radius: int) -> np.ndarray:
    size = picture.shape[1], picture.shape[0]
    mask = _shape_mask(size, lambda canvas, factor: _fill_rounded(canvas, size, radius, factor))
    return np.dstack([picture, np.round(mask * 255).astype(np.uint8)])


def write_png(path: Path, picture: np.ndarray) -> None:
    """``cv2.imwrite`` cannot open folders with letters such as Japanese ones."""
    _done, data = cv2.imencode(".png", picture, _PNG_FAST)
    data.tofile(path)
