"""V25b: small faces in a wide picture, found in overlapping tiles."""
import numpy as np
import pytest

from app.domain.cover import CoverFace
from app.pipeline.cover_frames import SampleFace
from app.pipeline.people_finder import MAX_PEOPLE_FOUND, find_people

HEIGHT, WIDTH = 720, 1280


def sample(box: tuple[float, float, float, float]) -> SampleFace:
    x0, y0, x1, y1 = box
    return SampleFace(CoverFace(x0=x0, y0=y0, x1=x1, y1=y1), 1.0, 0.0, 0.0, 0.0, 0.0, 0.0)


class Picture:
    """A picture whose pixels hold their own position, so the fake detector knows which tile it was given."""

    def __init__(self, *faces: tuple[int, int, int, int], seen_whole: bool = False):
        rows, columns = np.mgrid[0:HEIGHT, 0:WIDTH]
        self.pixels = np.stack([columns, rows, rows], axis=-1).astype(np.int32)
        self.faces, self.seen_whole = faces, seen_whole
        self.sizes: list[tuple[int, int]] = []

    def find(self, tile: np.ndarray) -> tuple[SampleFace, ...]:
        """Faces at least half inside the tile, cut off at its edges; the whole picture hides small ones."""
        height, width = tile.shape[:2]
        self.sizes.append((width, height))
        if width == WIDTH and not self.seen_whole:
            return ()
        left, top = int(tile[0, 0, 0]), int(tile[0, 0, 1])
        found = []
        for x, y, w, h in self.faces:
            x0, x1 = max(x, left), min(x + w, left + width)
            y0, y1 = max(y, top), min(y + h, top + height)
            if x1 - x0 >= w / 2 and y1 - y0 >= h / 2:
                found.append(sample(((x0 - left) / width, (y0 - top) / height, (x1 - left) / width, (y1 - top) / height)))
        return tuple(found)


def boxes_px(found: list[CoverFace]) -> list[tuple[int, int, int, int]]:
    return [(round(f.x0 * WIDTH), round(f.y0 * HEIGHT), round((f.x1 - f.x0) * WIDTH), round((f.y1 - f.y0) * HEIGHT))
            for f in found]


def test_the_whole_picture_and_sixteen_looks_in_total():
    picture = Picture()
    assert find_people(picture.pixels, picture.find) == []
    assert picture.sizes[0] == (WIDTH, HEIGHT) and len(picture.sizes) == 16
    assert set(picture.sizes[1:]) == {(427, 427)}


@pytest.mark.parametrize("face", [(400, 200, 50, 60), (0, 0, 50, 60), (1230, 660, 50, 60), (610, 330, 50, 60)])
def test_a_face_on_the_edge_of_tiles_appears_once_and_whole(face):
    picture = Picture(face, seen_whole=True)
    assert boxes_px(find_people(picture.pixels, picture.find)) == [face]


def test_people_are_listed_from_left_to_right():
    picture = Picture((900, 200, 50, 60), (100, 300, 60, 70), (500, 100, 40, 50))
    assert [box[0] for box in boxes_px(find_people(picture.pixels, picture.find))] == [100, 500, 900]


def test_tiny_and_oddly_shaped_finds_are_dropped():
    # 3% of 720 is 21.6 px; a shoe is much wider than tall, an arm much taller than wide.
    picture = Picture((100, 100, 20, 20), (300, 300, 120, 60), (600, 300, 40, 100), (900, 300, 50, 60))
    assert boxes_px(find_people(picture.pixels, picture.find)) == [(900, 300, 50, 60)]


def test_no_more_than_twelve():
    faces = [(20 + 90 * (i % 14), 100 + 200 * (i // 14), 40, 50) for i in range(20)]
    assert len(find_people(Picture(*faces).pixels, Picture(*faces).find)) == MAX_PEOPLE_FOUND == 12


def test_a_detector_that_finds_nothing_gives_nothing():
    assert find_people(np.zeros((HEIGHT, WIDTH, 3), np.uint8), lambda _tile: ()) == []
