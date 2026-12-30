"""Find moments that make a good cover: a large, sharp face with open eyes that looks at the camera."""
import logging
import math
import subprocess
import tempfile
import threading
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING

from app.domain.cover import END_GUARD_S, CoverFace
from app.pipeline.reframe import _create_landmarker, ensure_face_model
from app.pipeline.subtitles import fmt_num

if TYPE_CHECKING:
    import numpy as np

log = logging.getLogger(__name__)

SAMPLE_WIDTH = 640
MIN_INTERVAL_S = 0.5
MAX_SAMPLES = 120
READ_TIMEOUT_S = 60  # for one picture; normally a second or less
FRAMES_PER_SEARCH = 4
MIN_GAP_S = 1.5
GAPS_PER_CLIP = 12

SIZE_WEIGHT, SHARPNESS_WEIGHT, EYES_WEIGHT, FRONT_WEIGHT, EXPRESSION_WEIGHT = 0.30, 0.25, 0.25, 0.15, 0.15
OTHER_FACE_PENALTY = 0.15
FACE_BONUS = 1.0  # larger than all penalties together, so any face beats none
NO_FACE_WEIGHT = 0.2
IDEAL_FACE_SHARE = 0.35  # of the cover's width
CLOSED_BLINK, TURNED_YAW, STRONG_EXPRESSION = 0.5, 0.25, 0.5
JAW_RANGE = (0.1, 0.5)  # talking or laughing; wider is a yawn or a shout
SAME_FACE_DISTANCE = 0.15

_NOSE_TIP = 1  # MediaPipe landmark
_FACE_PX = 96
_EPS = 1e-6


@dataclass(frozen=True)
class SampleFace:
    """``yaw`` is how far the nose is from the middle of the face, in face widths; the rest are blendshapes."""

    box: CoverFace
    sharpness: float
    blink: float
    yaw: float
    smile: float
    brow: float
    jaw: float


@dataclass(frozen=True)
class FrameSample:
    project_id: str
    source_t: float
    output_t: float
    sharpness: float
    faces: tuple[SampleFace, ...]


FaceFinder = Callable[["np.ndarray"], tuple[SampleFace, ...]]


def sample_interval(duration: float) -> float:
    return max(MIN_INTERVAL_S, duration / MAX_SAMPLES)


def sample_offsets(lengths: list[float]) -> list[list[float]]:
    """Seconds into each piece to look at: one grid over the whole clip, so many short pieces stay cheap."""
    interval = sample_interval(sum(lengths))
    offsets, start = [], 0.0
    for length in lengths:
        last = max(0.0, length - END_GUARD_S)
        first_step = math.ceil((start - _EPS) / interval)
        last_step = math.floor((start + last + _EPS) / interval)
        offsets.append([step * interval - start for step in range(first_step, last_step + 1)])
        start += length
    return offsets


def _width(face: CoverFace) -> float:
    return face.x1 - face.x0


def _centre(face: CoverFace) -> float:
    return (face.x0 + face.x1) / 2


def main_face(sample: FrameSample) -> SampleFace | None:
    return max(sample.faces, key=lambda face: _width(face.box), default=None)


def _faces_in_crop(sample: FrameSample, main: SampleFace, crop_share: float) -> int:
    """Other faces that stay visible when the crop is centred on ``main``."""
    half = min(1.0, crop_share) / 2
    middle = min(max(_centre(main.box), half), 1 - half)
    return sum(1 for face in sample.faces if face is not main and abs(_centre(face.box) - middle) <= half)


def _face_score(sample: FrameSample, main: SampleFace, crop_share: float, sharpest: float) -> float:
    jaw = main.jaw if JAW_RANGE[0] < main.jaw < JAW_RANGE[1] else 0.0
    return (
        FACE_BONUS
        + SIZE_WEIGHT * min(1.0, _width(main.box) / crop_share / IDEAL_FACE_SHARE)
        + SHARPNESS_WEIGHT * main.sharpness / sharpest
        + EYES_WEIGHT * max(0.0, 1 - main.blink / CLOSED_BLINK)
        + FRONT_WEIGHT * max(0.0, 1 - main.yaw / TURNED_YAW)
        + EXPRESSION_WEIGHT * min(1.0, max(main.smile, main.brow, jaw) / STRONG_EXPRESSION)
        - OTHER_FACE_PENALTY * _faces_in_crop(sample, main, crop_share)
    )


def score_samples(samples: list[FrameSample], crop_share: float) -> list[float]:
    """Higher is better. ``crop_share`` is the width of the cover's crop, as a share of the source width."""
    mains = [main_face(sample) for sample in samples]
    sharpest_face = max((main.sharpness for main in mains if main is not None), default=0.0) or 1.0
    sharpest_frame = max((sample.sharpness for sample in samples), default=0.0) or 1.0
    return [
        NO_FACE_WEIGHT * sample.sharpness / sharpest_frame if main is None
        else _face_score(sample, main, crop_share, sharpest_face)
        for sample, main in zip(samples, mains, strict=True)
    ]


def moment_gap(duration: float) -> float:
    """Seconds between two candidates, so they do not look the same."""
    return max(MIN_GAP_S, duration / GAPS_PER_CLIP)


def pick_frames(samples: list[FrameSample], scores: list[float], duration: float, avoid: list[float]) -> list[int]:
    """Indices of the best moments. Moments near ``avoid`` are used only when there are too few others."""
    gap = moment_gap(duration) - _EPS
    best_first = sorted(range(len(samples)), key=lambda i: scores[i], reverse=True)
    chosen: list[int] = []
    for taken in (avoid, []):
        for i in best_first:
            near = [*taken, *(samples[j].output_t for j in chosen)]
            if len(chosen) < FRAMES_PER_SEARCH and all(abs(samples[i].output_t - t) >= gap for t in near):
                chosen.append(i)
    return chosen


def refine_face(found: list[CoverFace], scored: CoverFace | None, usual_x: float | None) -> CoverFace | None:
    """The main face on the final picture, which is sharper than the sample and may show other faces."""
    if not found:
        return scored
    if scored is not None:
        nearest = min(found, key=lambda face: abs(_centre(face) - _centre(scored)))
        if abs(_centre(nearest) - _centre(scored)) <= SAME_FACE_DISTANCE:
            return nearest
    if usual_x is not None:
        return min(found, key=lambda face: abs(_centre(face) - usual_x))
    return max(found, key=_width)


def sharpness(picture: "np.ndarray") -> float:
    import cv2

    return float(cv2.Laplacian(cv2.cvtColor(picture, cv2.COLOR_BGR2GRAY), cv2.CV_64F).var())


def _read_picture(process: subprocess.Popen[bytes], length: int) -> bytes:
    """The next ``length`` bytes. ffmpeg is stopped when it gives nothing for too long, so the caller never hangs."""
    watchdog = threading.Timer(READ_TIMEOUT_S, process.kill)
    watchdog.start()
    try:
        return process.stdout.read(length)
    finally:
        watchdog.cancel()


def read_frames(
    video: Path, start: float, interval: float, count: int, size: tuple[int, int]
) -> Iterator["np.ndarray"]:
    """``count`` BGR pictures, one every ``interval`` seconds from ``start``, one at a time.

    ``size`` is the video's size. A video that ends early, or cannot be read, gives fewer pictures.
    """
    import numpy as np

    height = max(2, round(SAMPLE_WIDTH * size[1] / size[0]))
    # ``round=up`` keeps the last frame up to each step; the default would take one from half a step later.
    command = [
        "ffmpeg", "-v", "error", "-ss", fmt_num(start), "-i", str(video), "-map", "0:v:0", "-frames:v", str(count),
        "-vf", f"fps=fps=1/{interval:.6f}:start_time=0:round=up,scale={SAMPLE_WIDTH}:{height}:flags=area",
        "-f", "rawvideo", "-pix_fmt", "bgr24", "-",
    ]
    length = SAMPLE_WIDTH * height * 3
    with tempfile.TemporaryFile() as errors:
        process = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=errors)
        try:
            while len(data := _read_picture(process, length)) == length:
                yield np.frombuffer(data, np.uint8).reshape(height, SAMPLE_WIDTH, 3)
            if process.wait() != 0:
                errors.seek(0)
                log.warning("Sampel dari %s berhenti: %s", video.name, errors.read().decode("utf-8", "replace")[-500:])
        finally:
            process.stdout.close()
            process.kill()  # does nothing when ffmpeg has already ended
            process.wait()


def _clamped_box(points: list) -> CoverFace | None:
    xs = [min(1.0, max(0.0, point.x)) for point in points]
    ys = [min(1.0, max(0.0, point.y)) for point in points]
    if max(xs) <= min(xs) or max(ys) <= min(ys):
        return None
    return CoverFace(x0=round(min(xs), 4), y0=round(min(ys), 4), x1=round(max(xs), 4), y1=round(max(ys), 4))


def _read_face(picture: "np.ndarray", points: list, shapes: dict[str, float]) -> SampleFace | None:
    import cv2

    box = _clamped_box(points)
    if box is None:
        return None
    height, width = picture.shape[:2]
    crop = picture[int(box.y0 * height):math.ceil(box.y1 * height), int(box.x0 * width):math.ceil(box.x1 * width)]

    def both(name: str) -> float:
        return (shapes.get(f"{name}Left", 0.0) + shapes.get(f"{name}Right", 0.0)) / 2

    return SampleFace(
        box=box,
        sharpness=sharpness(cv2.resize(crop, (_FACE_PX, _FACE_PX), interpolation=cv2.INTER_AREA)),
        blink=both("eyeBlink"),
        yaw=abs(points[_NOSE_TIP].x - _centre(box)) / _width(box),
        smile=both("mouthSmile"),
        brow=shapes.get("browInnerUp", 0.0),
        jaw=shapes.get("jawOpen", 0.0),
    )


def _no_faces(_picture: "np.ndarray") -> tuple[SampleFace, ...]:
    return ()


@contextmanager
def face_finder(models_dir: Path) -> Iterator[FaceFinder]:
    """A function that finds the faces on a BGR picture; it finds none when the face model is unavailable."""
    import cv2

    try:
        mediapipe, landmarker = _create_landmarker(ensure_face_model(models_dir))
    except Exception:  # offline first run or a corrupt model: sharp frames are still useful
        log.warning("Model wajah tidak bisa dipakai; frame sampul dipilih tanpa wajah", exc_info=True)
        yield _no_faces
        return

    def find(picture: "np.ndarray") -> tuple[SampleFace, ...]:
        rgb = cv2.cvtColor(picture, cv2.COLOR_BGR2RGB)
        result = landmarker.detect(mediapipe.Image(image_format=mediapipe.ImageFormat.SRGB, data=rgb))
        shapes = [{shape.category_name: shape.score for shape in face} for face in result.face_blendshapes or []]
        read = (
            _read_face(picture, points, shapes[i] if i < len(shapes) else {})
            for i, points in enumerate(result.face_landmarks) if points
        )
        return tuple(face for face in read if face is not None)

    try:
        yield find
    finally:
        landmarker.close()
