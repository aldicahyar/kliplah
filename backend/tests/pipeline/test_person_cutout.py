"""V23: cutting the main person out of a picture. The model is replaced by drawn masks."""
import hashlib

import httpx
import numpy as np
import pytest

from app.core.errors import AppError
from app.domain.cover import CoverFace
from app.pipeline import model_files, person_cutout
from app.pipeline.person_cutout import NoPersonFound, person_alpha, sticker

H, W = 400, 600


def face(x0, y0, x1, y1) -> CoverFace:
    return CoverFace(x0=x0 / W, y0=y0 / H, x1=x1 / W, y1=y1 / H)


@pytest.fixture
def model(monkeypatch):
    """``people`` are (x0, y0, x1, y1) boxes that the model recognizes as persons."""
    world = {"people": [], "seen": []}

    def segment(crop, _models_dir):
        world["seen"].append(crop.shape[:2])
        marked = crop[..., 0] == 200  # blue marks the people, wherever the crop is
        return marked.astype(np.float32)

    monkeypatch.setattr(person_cutout, "_segment", segment)
    return world


def picture(*people) -> np.ndarray:
    image = np.full((H, W, 3), 90, np.uint8)
    for x0, y0, x1, y1 in people:
        image[y0:y1, x0:x1] = (200, 60, 30)
    return image


def centre(alpha) -> tuple[float, float]:
    ys, xs = np.nonzero(alpha > 0.5)
    return float(xs.mean()), float(ys.mean())


def test_only_the_person_with_the_chosen_face(model, tmp_path):
    image = picture((60, 100, 160, 400), (260, 60, 560, 400))
    alpha = person_alpha(image, face(85, 110, 135, 200), tmp_path)
    assert alpha.shape == (H, W) and alpha.dtype == np.float32
    assert centre(alpha)[0] == pytest.approx(110, abs=5)
    assert alpha[:, 260:].max() == 0
    assert 0 <= alpha.min() and alpha.max() == pytest.approx(1.0, abs=0.01)


def test_without_a_face_the_largest_person(model, tmp_path):
    assert centre(person_alpha(picture((60, 100, 160, 300), (260, 60, 560, 400)), None, tmp_path))[0] == (
        pytest.approx(410, abs=5))
    assert model["seen"] == [(H, W)]


@pytest.mark.parametrize("box", [(0, 0, 60, 80), (540, 320, 600, 400)])
def test_a_face_in_a_corner(model, tmp_path, box):
    x0, y0, x1, y1 = box
    alpha = person_alpha(picture((max(0, x0 - 40), y0, min(W, x1 + 40), H)), face(*box), tmp_path)
    assert alpha.shape == (H, W) and alpha[(y0 + y1) // 2, (x0 + x1) // 2] > 0.9


@pytest.mark.parametrize("people", [(), ((10, 10, 30, 30),)])
def test_nobody_in_the_picture(model, tmp_path, people):
    with pytest.raises(NoPersonFound) as exc:
        person_alpha(picture(*people), None, tmp_path)
    assert (exc.value.status, exc.value.message) == (
        422, "Tidak ada orang yang terlihat di gambar ini. Pilih gambar lain.")


def test_a_sticker_has_a_white_edge_around_the_person():
    alpha = np.zeros((H, W), np.float32)
    alpha[100:300, 200:400] = 1.0
    cut = sticker(picture((200, 100, 400, 300)), alpha, 10)
    assert cut.shape == (200 + 2 * 12, 200 + 2 * 12, 4)
    middle = cut.shape[0] // 2
    assert tuple(cut[middle, middle]) == (200, 60, 30, 255)
    assert tuple(cut[middle, 5]) == (255, 255, 255, 255)
    assert cut[0, 0, 3] == 0
    assert sticker(picture((200, 100, 400, 300)), alpha, 0).shape == (200, 200, 4)


class _Stream:
    def __init__(self, body: bytes):
        self.body = body

    def __enter__(self):
        return self

    def __exit__(self, *_exc):
        return False

    def raise_for_status(self):
        """The fake server always answers 200."""

    def iter_bytes(self):
        yield self.body


@pytest.fixture
def server(monkeypatch):
    calls = []

    def answer(body):
        def stream(_method, url, **_options):
            calls.append(url)
            if body is None:
                raise httpx.ConnectError("tidak ada internet")
            return _Stream(body)

        monkeypatch.setattr(httpx, "stream", stream)
        return calls

    return answer


def test_a_model_is_downloaded_once(server, tmp_path):
    calls, path = server(b"model"), tmp_path / "models" / "a.tflite"
    for _ in range(2):
        assert model_files.ensure_model(path, "https://x/a", hashlib.sha256(b"model").hexdigest()) == path
    assert path.read_bytes() == b"model" and calls == ["https://x/a"]


def test_a_damaged_download_is_not_kept(server, tmp_path):
    server(b"rusak")
    with pytest.raises(model_files.ModelUnavailable):
        model_files.ensure_model(tmp_path / "a.tflite", "https://x/a", "0" * 64)
    assert list(tmp_path.iterdir()) == []


def test_without_internet_the_user_is_told_what_to_do(server, tmp_path):
    server(None)
    with pytest.raises(AppError) as exc:
        person_alpha(picture((60, 100, 160, 400)), None, tmp_path)
    assert (exc.value.status, exc.value.message) == (
        503, "Model pemotong orang belum terunduh. Sambungkan internet sekali, atau pilih preset lain.")


def test_downloads_at_the_same_time_do_not_disturb_each_other(monkeypatch, tmp_path):
    """Another request finishes the same model while this one is still receiving it."""
    path = tmp_path / "models" / "m.tflite"

    class Slow:
        def __enter__(self):
            return self

        def __exit__(self, *_exc):
            return None

        def raise_for_status(self):
            return None

        def iter_bytes(self):
            yield b"mo"
            if not path.exists():
                path.write_bytes(b"model")
            yield b"del"

    monkeypatch.setattr(httpx, "stream", lambda *_a, **_k: Slow())
    monkeypatch.setattr(model_files.os, "replace", lambda *_a: (_ for _ in ()).throw(PermissionError("in use")))
    assert model_files.ensure_model(path, "https://example.test/m").read_bytes() == b"model"
    assert [file.name for file in path.parent.iterdir()] == ["m.tflite"]


def test_a_full_disk_is_an_unavailable_model(monkeypatch, tmp_path):
    def refuse(*_args, **_kwargs):
        raise OSError("no space left")

    monkeypatch.setattr(httpx, "stream", refuse)
    with pytest.raises(model_files.ModelUnavailable):
        model_files.ensure_model(tmp_path / "m.tflite", "https://example.test/m")


def test_every_download_has_its_own_partial_file(monkeypatch, tmp_path):
    names = set()
    real = model_files._partial_path
    monkeypatch.setattr(httpx, "stream", lambda *_a, **_k: (_ for _ in ()).throw(httpx.ConnectError("offline")))
    monkeypatch.setattr(model_files, "_partial_path", lambda path: names.add(found := real(path)) or found)
    for _ in range(2):
        with pytest.raises(model_files.ModelUnavailable):
            model_files.ensure_model(tmp_path / "m.tflite", "https://example.test/m")
    assert len(names) == 2
