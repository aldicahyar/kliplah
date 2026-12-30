import logging
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest

from app.pipeline import facecam, reframe
from app.pipeline.facecam import cluster_face_boxes, detect_facecam_box
from app.pipeline.reframe import FaceBox, FaceBoxSampler


def _samples(box: FaceBox, count: int, total: int = 30) -> list[list[FaceBox]]:
    return [[box] for _ in range(count)] + [[] for _ in range(total - count)]


def test_corner_face_in_all_samples_becomes_box_with_margin():
    # Face in bottom-right corner: x=[0.84, 0.94] (w=0.10), y=[0.78, 0.90] (h=0.12)
    # Expanded by margin=0.6 on each side: x=[0.78, 1.00], y=[0.708, 0.972]
    box = cluster_face_boxes(_samples(FaceBox(0.84, 0.78, 0.94, 0.90), 30, 30))
    assert box is not None
    assert set(box) == {"x", "y", "w", "h"}
    assert box == {"x": 0.78, "y": 0.708, "w": 0.22, "h": 0.264}
    assert box["w"] * box["h"] < 0.35
    assert box["x"] + box["w"] <= 1.0 and box["y"] + box["h"] <= 1.0


def test_static_centered_face_is_not_facecam():
    # Centered face with area < 0.35 after expansion, yet far from every frame edge
    # x=[0.44, 0.56] (w=0.12) -> [0.368, 0.632], y=[0.35, 0.55] (h=0.20) -> [0.23, 0.67]
    small_center = _samples(FaceBox(0.44, 0.35, 0.56, 0.55), 30, 30)
    assert cluster_face_boxes(small_center) is None

    # Large centered face
    large_center = _samples(FaceBox(0.35, 0.25, 0.65, 0.65), 30, 30)
    assert cluster_face_boxes(large_center) is None


def test_box_over_35_percent_rejected():
    # Touches left and top edges, so only max_area=0.35 rejects it:
    # x=[0.02, 0.32] (w=0.30) -> [0.0, 0.50] (w=0.50); y=[0.02, 0.37] (h=0.35) -> [0.0, 0.58] (h=0.58) -> area=0.29 (ok)
    # x=[0.02, 0.37] (w=0.35) -> [0.0, 0.58] (w=0.58); y=[0.02, 0.42] (h=0.40) -> [0.0, 0.66] (h=0.66) -> area=0.3828 >= 0.35
    per_frame = _samples(FaceBox(0.02, 0.02, 0.37, 0.42), 30, 30)
    assert cluster_face_boxes(per_frame) is None


def test_face_in_under_70_percent_of_samples_rejected():
    corner = FaceBox(0.84, 0.78, 0.94, 0.90)
    assert cluster_face_boxes(_samples(corner, 20, 30)) is None
    assert cluster_face_boxes(_samples(corner, 21, 30)) is not None

    # Multiple detections near the same center in one frame must only count that sample once
    duplicate_in_frame = [[corner, FaceBox(0.845, 0.785, 0.945, 0.905)] for _ in range(15)] + [[]] * 15
    assert cluster_face_boxes(duplicate_in_frame) is None


def test_two_clusters_pick_stable_corner_one():
    # Two valid edge-touching clusters: bottom-right in 29/30 samples, top-left in 22/30 samples
    stable = FaceBox(0.84, 0.78, 0.94, 0.90)
    secondary = FaceBox(0.04, 0.04, 0.14, 0.16)
    per_frame = []
    for i in range(30):
        frame_boxes = []
        if i < 29:
            frame_boxes.append(stable)
        if i < 22:
            frame_boxes.append(secondary)
        per_frame.append(frame_boxes)

    box = cluster_face_boxes(per_frame)
    assert box is not None
    assert box["x"] > 0.7 and box["y"] > 0.6


def test_cluster_empty_and_rounding_bounds():
    assert cluster_face_boxes([]) is None
    assert cluster_face_boxes([[], [], []]) is None

    # Values that could hit 1.0001 if naive rounding is used must stay <= 1.0
    edge = FaceBox(0.87654, 0.76543, 0.97654, 0.91543)
    box = cluster_face_boxes(_samples(edge, 10, 10))
    assert box is not None
    assert box["x"] + box["w"] <= 1.0
    assert box["y"] + box["h"] <= 1.0


def test_detect_samples_n_frames_evenly(monkeypatch, tmp_path):
    timestamps_ms: list[float] = []
    released = False

    class FakeCapture:
        def __init__(self, path: str):
            self.path = path

        def isOpened(self) -> bool:
            return True

        def set(self, prop: int, val: float) -> bool:
            if prop == cv2.CAP_PROP_POS_MSEC:
                timestamps_ms.append(val)
            return True

        def read(self):
            return True, np.zeros((72, 128, 3), dtype=np.uint8)

        def release(self):
            nonlocal released
            released = True

    import cv2

    monkeypatch.setattr(cv2, "VideoCapture", FakeCapture)

    class FakeSampler:
        def __init__(self):
            self.calls = 0
            self.closed = False

        def boxes(self, frame_bgr):
            self.calls += 1
            return [FaceBox(0.84, 0.78, 0.94, 0.90)]

        def close(self):
            self.closed = True

    sampler = FakeSampler()
    box = detect_facecam_box(tmp_path / "stream.mp4", 10.0, 40.0, sampler=sampler, n_frames=10)

    assert box == {"x": 0.78, "y": 0.708, "w": 0.22, "h": 0.264}
    assert sampler.calls == 10
    assert not sampler.closed  # caller-supplied sampler must stay open
    assert released
    expected_ms = [(10.0 + (i + 0.5) * 30.0 / 10) * 1000.0 for i in range(10)]
    assert timestamps_ms == pytest.approx(expected_ms)


def test_detect_handles_invalid_range_unreadable_video_and_offline_model(monkeypatch, tmp_path, caplog):
    class NeverSampler:
        def boxes(self, frame_bgr):
            raise AssertionError("should not sample")

    # Invalid range
    assert detect_facecam_box(tmp_path / "x.mp4", 10.0, 10.0, sampler=NeverSampler()) is None
    assert detect_facecam_box(tmp_path / "x.mp4", 15.0, 5.0, sampler=NeverSampler()) is None
    assert detect_facecam_box(tmp_path / "x.mp4", -1.0, 5.0, sampler=NeverSampler()) is None
    assert detect_facecam_box(tmp_path / "x.mp4", 0.0, 5.0, sampler=NeverSampler(), n_frames=0) is None

    # Unreadable video
    import cv2

    class ClosedCap:
        def __init__(self, path):
            self.released = False

        def isOpened(self):
            return False

        def release(self):
            self.released = True

    monkeypatch.setattr(cv2, "VideoCapture", ClosedCap)
    assert detect_facecam_box(tmp_path / "missing.mp4", 0.0, 10.0, sampler=NeverSampler()) is None

    # Offline / model load failure when sampler is None -> logs warning and returns None
    monkeypatch.setattr(reframe, "ensure_face_model", lambda models_dir: (_ for _ in ()).throw(OSError("offline")))
    with caplog.at_level(logging.WARNING):
        assert detect_facecam_box(tmp_path / "x.mp4", 0.0, 10.0, models_dir=tmp_path) is None
    assert any(r.levelno == logging.WARNING for r in caplog.records)


def test_detect_owns_and_closes_default_sampler(monkeypatch, tmp_path):
    import cv2

    seen = {"models_dir": None, "model_path": None, "closed": False}

    class FakeCap:
        def __init__(self, path):
            pass

        def isOpened(self):
            return True

        def set(self, prop, val):
            return True

        def read(self):
            return True, np.zeros((36, 64, 3), dtype=np.uint8)

        def release(self):
            pass

    class FakeOwnedSampler:
        def __init__(self, model_path: Path):
            seen["model_path"] = model_path

        def boxes(self, frame_bgr):
            return [FaceBox(0.84, 0.78, 0.94, 0.90)]

        def close(self):
            seen["closed"] = True

    monkeypatch.setattr(cv2, "VideoCapture", FakeCap)
    monkeypatch.setattr(reframe, "ensure_face_model", lambda d: seen.__setitem__("models_dir", d) or (d / "face_landmarker.task"))
    monkeypatch.setattr(reframe, "FaceBoxSampler", FakeOwnedSampler)

    box = detect_facecam_box(tmp_path / "v.mp4", 0.0, 5.0, n_frames=4, models_dir=tmp_path / "models")
    assert box is not None
    assert seen["models_dir"] == tmp_path / "models"
    assert seen["model_path"] == tmp_path / "models" / "face_landmarker.task"
    assert seen["closed"] is True


def test_face_box_sampler_resizes_to_1280_and_extracts_boxes(monkeypatch, tmp_path):
    import cv2
    from mediapipe.tasks.python import vision

    seen = {"sizes": [], "closed": False}
    orig_resize = cv2.resize

    def spy_resize(src, dsize, *args, **kwargs):
        seen["sizes"].append(dsize)
        return orig_resize(src, dsize, *args, **kwargs)

    class FakeLandmarker:
        def detect(self, img):
            pts = [SimpleNamespace(x=0.84, y=0.78), SimpleNamespace(x=0.94, y=0.90), SimpleNamespace(x=0.89, y=0.84)]
            return SimpleNamespace(face_landmarks=[pts])

        def close(self):
            seen["closed"] = True

    monkeypatch.setattr(cv2, "resize", spy_resize)
    monkeypatch.setattr(vision.FaceLandmarker, "create_from_options", lambda opts: FakeLandmarker())

    (tmp_path / "fake.task").write_bytes(b"model")
    sampler = FaceBoxSampler(tmp_path / "fake.task")
    boxes = sampler.boxes(np.zeros((360, 640, 3), dtype=np.uint8))
    sampler.close()

    assert seen["sizes"] == [(1280, 720)]
    assert boxes == [FaceBox(x0=0.84, y0=0.78, x1=0.94, y1=0.90)]
    assert seen["closed"] is True


def test_two_equal_count_clusters_pick_more_stable_dispersion():
    steady = [FaceBox(0.84, 0.78, 0.94, 0.90) for _ in range(25)]
    jittery = [
        FaceBox(0.04 + (0.04 if i % 2 else 0.0), 0.04, 0.14 + (0.04 if i % 2 else 0.0), 0.16)
        for i in range(25)
    ]
    per_frame = [[s, j] for s, j in zip(steady, jittery)] + [[]] * 5
    box = cluster_face_boxes(per_frame)
    assert box is not None
    assert box["x"] > 0.7 and box["y"] > 0.6


def test_face_box_sampler_clamps_landmarks_and_handles_empty_frame(monkeypatch, tmp_path):
    from mediapipe.tasks.python import vision

    class FakeLandmarker:
        def detect(self, img):
            pts = [SimpleNamespace(x=-0.03, y=0.75), SimpleNamespace(x=0.12, y=1.04)]
            return SimpleNamespace(face_landmarks=[pts])

        def close(self):
            pass

    monkeypatch.setattr(vision.FaceLandmarker, "create_from_options", lambda opts: FakeLandmarker())
    (tmp_path / "fake.task").write_bytes(b"model")
    sampler = FaceBoxSampler(tmp_path / "fake.task")
    try:
        assert sampler.boxes(None) == []
        assert sampler.boxes(np.zeros((0, 0, 3), dtype=np.uint8)) == []
        assert sampler.boxes(np.zeros((360, 640, 3), dtype=np.uint8)) == [FaceBox(0.0, 0.75, 0.12, 1.0)]
    finally:
        sampler.close()


def test_detect_respects_facecam_module_monkeypatch(monkeypatch, tmp_path, caplog):
    monkeypatch.setattr(facecam, "ensure_face_model", lambda d: (_ for _ in ()).throw(OSError("offline")))
    with caplog.at_level(logging.WARNING):
        assert detect_facecam_box(tmp_path / "x.mp4", 0.0, 5.0, models_dir=tmp_path) is None
    assert any(r.levelno == logging.WARNING for r in caplog.records)

