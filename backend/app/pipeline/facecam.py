"""Static facecam box detection from sampled video frames."""
import logging
import math
from dataclasses import dataclass, field
from pathlib import Path

from app.core.config import get_settings
from app.pipeline import reframe
from app.pipeline.reframe import FaceBox, FaceBoxSampler, ensure_face_model

log = logging.getLogger(__name__)

CLUSTER_RADIUS = 0.08
_ORIG_ENSURE_FACE_MODEL = ensure_face_model
_ORIG_FACE_BOX_SAMPLER = FaceBoxSampler


@dataclass
class _FaceCluster:
    sum_cx: float = 0.0
    sum_cy: float = 0.0
    centers: list[tuple[float, float]] = field(default_factory=list)
    frame_indices: set[int] = field(default_factory=set)
    x0: float = 1.0
    y0: float = 1.0
    x1: float = 0.0
    y1: float = 0.0

    @property
    def centroid(self) -> tuple[float, float]:
        n = len(self.centers)
        return self.sum_cx / n, self.sum_cy / n

    def add(self, frame_idx: int, box: FaceBox, cx: float, cy: float) -> None:
        self.sum_cx += cx
        self.sum_cy += cy
        self.centers.append((cx, cy))
        self.frame_indices.add(frame_idx)
        self.x0 = min(self.x0, box.x0)
        self.y0 = min(self.y0, box.y0)
        self.x1 = max(self.x1, box.x1)
        self.y1 = max(self.y1, box.y1)

    def dispersion(self) -> float:
        mx, my = self.centroid
        return sum((cx - mx) ** 2 + (cy - my) ** 2 for cx, cy in self.centers) / len(self.centers)


def _clamp_box(box: FaceBox) -> FaceBox | None:
    if not (math.isfinite(box.x0) and math.isfinite(box.y0) and math.isfinite(box.x1) and math.isfinite(box.y1)):
        return None
    x0 = max(0.0, min(1.0, box.x0))
    y0 = max(0.0, min(1.0, box.y0))
    x1 = max(0.0, min(1.0, box.x1))
    y1 = max(0.0, min(1.0, box.y1))
    if x1 <= x0 or y1 <= y0:
        return None
    return FaceBox(x0=x0, y0=y0, x1=x1, y1=y1)


def cluster_face_boxes(
    per_frame: list[list[FaceBox]],
    *,
    min_ratio: float = 0.7,
    max_area: float = 0.35,
    margin: float = 0.6,
    edge_tol: float = 0.04,
) -> dict | None:
    """Cluster face detections across sampled frames into one normalized facecam box or ``None``."""
    total_samples = len(per_frame)
    if total_samples == 0 or max_area <= 0.0:
        return None

    clusters: list[_FaceCluster] = []
    for frame_idx, boxes in enumerate(per_frame):
        for raw_box in boxes:
            box = _clamp_box(raw_box)
            if box is None:
                continue
            cx = (box.x0 + box.x1) / 2.0
            cy = (box.y0 + box.y1) / 2.0
            best_cluster: _FaceCluster | None = None
            best_dist = CLUSTER_RADIUS + 1e-9
            for cl in clusters:
                mx, my = cl.centroid
                dist = math.hypot(cx - mx, cy - my)
                if dist <= best_dist:
                    best_dist = dist
                    best_cluster = cl
            if best_cluster is None:
                best_cluster = _FaceCluster()
                clusters.append(best_cluster)
            best_cluster.add(frame_idx, box, cx, cy)

    best_score: tuple[int, float, float, tuple[float, float, float, float]] | None = None
    best_box: dict[str, float] | None = None

    for cl in clusters:
        count = len(cl.frame_indices)
        if count == 0 or (count / total_samples) < min_ratio - 1e-12:
            continue

        fw = cl.x1 - cl.x0
        fh = cl.y1 - cl.y0
        bx0 = max(0.0, cl.x0 - margin * fw)
        by0 = max(0.0, cl.y0 - margin * fh)
        bx1 = min(1.0, cl.x1 + margin * fw)
        by1 = min(1.0, cl.y1 + margin * fh)
        raw_area = (bx1 - bx0) * (by1 - by0)
        if raw_area <= 0.0 or raw_area >= max_area:
            continue

        x = round(bx0, 4) + 0.0
        y = round(by0, 4) + 0.0
        w = round(min(bx1 - bx0, 1.0 - x), 4) + 0.0
        h = round(min(by1 - by0, 1.0 - y), 4) + 0.0
        while x + w > 1.0:
            w = round(w - 0.0001, 4) + 0.0
        while y + h > 1.0:
            h = round(h - 0.0001, 4) + 0.0
        if w <= 0.0 or h <= 0.0:
            continue

        area = w * h
        if area >= max_area:
            continue

        touches_edge = (
            x <= edge_tol + 1e-9
            or y <= edge_tol + 1e-9
            or (x + w) >= 1.0 - edge_tol - 1e-9
            or (y + h) >= 1.0 - edge_tol - 1e-9
        )
        if not touches_edge:
            continue

        score = (-count, cl.dispersion(), area, (x, y, w, h))
        if best_score is None or score < best_score:
            best_score = score
            best_box = {"x": x, "y": y, "w": w, "h": h}

    return best_box


def detect_facecam_box(
    video: Path,
    start: float,
    end: float,
    sampler=None,
    *,
    n_frames: int = 30,
    models_dir: Path | None = None,
) -> dict | None:
    """Sample ``n_frames`` evenly across local ``[start, end]`` and return detected facecam box or ``None``."""
    if n_frames <= 0 or not (math.isfinite(start) and math.isfinite(end)) or start < 0.0 or end <= start:
        return None

    owned_sampler = None
    if sampler is None:
        ensure_fn = ensure_face_model if ensure_face_model is not _ORIG_ENSURE_FACE_MODEL else reframe.ensure_face_model
        sampler_cls = FaceBoxSampler if FaceBoxSampler is not _ORIG_FACE_BOX_SAMPLER else reframe.FaceBoxSampler
        try:
            resolved_models = models_dir if models_dir is not None else Path(get_settings().data_dir) / "models"
            owned_sampler = sampler_cls(ensure_fn(resolved_models))
            sampler = owned_sampler
        except Exception as exc:
            log.warning("Deteksi kotak facecam dilewati; model wajah tidak tersedia (%s).", exc)
            return None

    try:
        import cv2

        cap = cv2.VideoCapture(str(video))
        try:
            if hasattr(cap, "isOpened") and not cap.isOpened():
                return None
            per_frame: list[list[FaceBox]] = []
            span = end - start
            for i in range(n_frames):
                t = start + (i + 0.5) * span / n_frames
                cap.set(cv2.CAP_PROP_POS_MSEC, t * 1000.0)
                ok, frame = cap.read()
                per_frame.append(sampler.boxes(frame) if ok and frame is not None else [])
        finally:
            cap.release()
    finally:
        if owned_sampler is not None:
            owned_sampler.close()

    return cluster_face_boxes(per_frame)
