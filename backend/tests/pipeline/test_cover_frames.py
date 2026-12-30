"""V22: which moments of a clip make good cover candidates."""
import threading
from dataclasses import replace
from pathlib import Path

import pytest

from app.domain.cover import CoverFace
from app.pipeline import cover_frames
from app.pipeline.cover_frames import (
    FrameSample,
    SampleFace,
    moment_gap,
    pick_frames,
    read_frames,
    refine_face,
    sample_interval,
    sample_offsets,
    score_samples,
)

CROP_SHARE = 0.316  # 9:16 out of 16:9


def _face(centre: float = 0.5, width: float = 0.12, **values) -> SampleFace:
    box = CoverFace(x0=centre - width / 2, y0=0.2, x1=centre + width / 2, y1=0.5)
    return SampleFace(**{"box": box, "sharpness": 100.0, "blink": 0.0, "yaw": 0.0, "smile": 0.5, "brow": 0.0,
                         "jaw": 0.0, **values})


def _sample(t: float, *faces: SampleFace, sharpness: float = 50.0) -> FrameSample:
    return FrameSample("p1", 10.0 + t, t, sharpness, faces)


def _score(*faces: SampleFace, crop_share: float = CROP_SHARE) -> float:
    """Score next to a perfect frame, which sets the sharpest value of the clip."""
    return score_samples([_sample(0, *faces), _sample(1, _face())], crop_share)[0]


def test_perfect_face_gets_every_weight():
    assert _score(_face()) == pytest.approx(1 + 0.30 + 0.25 + 0.25 + 0.15 + 0.15)


@pytest.mark.parametrize("change, lost", [
    ({"blink": 0.25}, 0.25 / 2),
    ({"blink": 0.9}, 0.25),
    ({"yaw": 0.125}, 0.15 / 2),
    ({"yaw": 0.4}, 0.15),
    ({"sharpness": 40.0}, 0.25 * 0.6),
    ({"smile": 0.1}, 0.15 * 0.8),
    ({"width": CROP_SHARE * 0.35 / 2}, 0.30 / 2),
])
def test_what_makes_a_face_worse(change, lost):
    assert _score(_face()) - _score(_face(**change)) == pytest.approx(lost)


@pytest.mark.parametrize("jaw, counts", [(0.05, False), (0.1, False), (0.3, True), (0.5, False), (0.8, False)])
def test_a_half_open_mouth_is_an_expression_and_a_wide_one_is_not(jaw, counts):
    assert _score(_face(smile=0.0, jaw=jaw)) - _score(_face(smile=0.0)) == pytest.approx(
        0.15 * jaw / 0.5 if counts else 0)


def test_other_faces_only_count_inside_the_crop():
    alone = _score(_face())
    assert alone - _score(_face(), _face(0.6, 0.05)) == pytest.approx(0.15)
    assert alone - _score(_face(), _face(0.6, 0.05), _face(0.4, 0.05)) == pytest.approx(0.30)
    assert _score(_face(), _face(0.8, 0.05)) == pytest.approx(alone)
    # A face at the edge cannot be centred, so the crop reaches further to its other side.
    at_edge = _face(0.06)
    assert _score(at_edge) - _score(at_edge, _face(0.3, 0.05)) == pytest.approx(0.15)
    assert _score(_face(), _face(0.8, 0.05), crop_share=1.0) == pytest.approx(_score(_face(), crop_share=1.0) - 0.15)


def test_the_largest_face_is_the_one_scored():
    small_and_awake, large_and_blinking = _face(0.9, 0.05), _face(0.3, blink=1.0)
    assert _score(small_and_awake, large_and_blinking) == pytest.approx(_score(large_and_blinking))


def test_any_face_beats_no_face():
    poor = _face(width=0.02, sharpness=0.0, blink=1.0, yaw=1.0, smile=0.0)
    crowd = tuple(_face(0.5 + i / 100, 0.01) for i in range(3))
    faced, blurred, sharp = score_samples(
        [_sample(0, poor, *crowd), _sample(1, sharpness=10), _sample(2, sharpness=50)], CROP_SHARE)
    assert faced > sharp == pytest.approx(0.2) and blurred == pytest.approx(0.04)


def test_black_frames_do_not_divide_by_zero():
    assert score_samples([_sample(0, sharpness=0.0), _sample(1, _face(sharpness=0.0), sharpness=0.0)], 1.0)[0] == 0
    assert score_samples([], 1.0) == []


@pytest.mark.parametrize("duration, interval", [(2, 0.5), (60, 0.5), (167, 167 / 120)])
def test_interval_and_number_of_samples(duration, interval):
    assert sample_interval(duration) == pytest.approx(interval)
    (offsets,) = sample_offsets([duration])
    assert offsets[0] == 0 and offsets[-1] <= duration - 0.1
    assert len(offsets) <= 120
    assert offsets == pytest.approx([i * interval for i in range(len(offsets))])


def test_pieces_share_one_grid():
    assert sample_offsets([1.2, 0.2, 1.0]) == [
        pytest.approx([0, 0.5, 1.0]), [], pytest.approx([0.1, 0.6])]
    assert sum(len(offsets) for offsets in sample_offsets([0.7] * 200)) <= 120


def _picked(times_and_scores: list[tuple[float, float]], duration: float, avoid: tuple[float, ...] = ()) -> list[float]:
    samples = [_sample(t) for t, _ in times_and_scores]
    chosen = pick_frames(samples, [score for _, score in times_and_scores], duration, list(avoid))
    return [samples[i].output_t for i in chosen]


def test_best_moments_first_and_apart():
    moments = [(0.0, 1.0), (1.0, 1.9), (2.0, 1.8), (2.5, 1.7), (6.0, 1.2), (9.0, 1.1), (12.0, 1.0), (15.0, 0.9)]
    assert moment_gap(15.5) == 1.5 and moment_gap(60) == 5
    assert _picked(moments, 15.5) == [1.0, 2.5, 6.0, 9.0]


def test_long_clips_keep_moments_further_apart():
    assert _picked([(0.0, 1.9), (4.0, 1.8), (5.0, 1.7), (30.0, 1.0)], 60) == [0.0, 5.0, 30.0]


def test_moments_that_are_already_there_are_avoided_until_there_is_nothing_else():
    moments = [(0.0, 1.9), (3.0, 1.8), (6.0, 1.7), (9.0, 1.6), (12.0, 1.5)]
    assert _picked(moments, 13, avoid=(0.0, 3.4)) == [6.0, 9.0, 12.0, 0.0]


def test_very_short_clips_give_what_they_have():
    assert _picked([(0.0, 1.0), (0.5, 1.1), (1.0, 1.0), (1.5, 1.0)], 2) == [0.5]
    assert _picked([(0.0, 1.2), (0.5, 1.1), (1.0, 1.0), (1.5, 1.0)], 2) == [0.0, 1.5]
    assert _picked([], 0.3) == []


def test_face_on_the_final_frame():
    near, far, scored = _face(0.42).box, _face(0.8, 0.3).box, _face(0.4).box
    assert refine_face([far, near], scored, None) == near
    assert refine_face([far], scored, 0.4) == far  # nothing where the sample had one: closest to the usual place
    assert refine_face([far, near], None, 0.45) == near
    assert refine_face([near, far], None, None) == far  # no idea where to look: the largest
    assert refine_face([], scored, 0.8) == scored
    assert refine_face([], None, 0.4) is None


def test_samples_do_not_have_to_be_in_order():
    samples = [_sample(9, _face(blink=0.4)), _sample(0, _face())]
    scores = score_samples(samples, CROP_SHARE)
    assert pick_frames(samples, scores, 10, []) == [1, 0]
    assert pick_frames([replace(s, faces=()) for s in samples], [0.1, 0.2], 10, []) == [1, 0]

class HangingFfmpeg:
    """An ffmpeg that gives nothing and never ends by itself."""

    def __init__(self, *_args, **_options) -> None:
        self.stdout = self
        self._killed = threading.Event()

    def read(self, _length: int) -> bytes:
        assert self._killed.wait(timeout=10), "never stopped"
        return b""

    def wait(self) -> int:
        return 1

    def kill(self) -> None:
        self._killed.set()

    def close(self) -> None:
        """Nothing to close."""


def test_ffmpeg_that_hangs_is_stopped(monkeypatch, caplog):
    """Searches take turns, so one that never ends would block all later ones."""
    monkeypatch.setattr(cover_frames.subprocess, "Popen", HangingFfmpeg)
    monkeypatch.setattr(cover_frames, "READ_TIMEOUT_S", 0)
    assert list(read_frames(Path("v.mp4"), 0.0, 0.5, 4, (320, 180))) == []
    assert "v.mp4" in caplog.text
