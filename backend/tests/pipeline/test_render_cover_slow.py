"""V22 with real ffmpeg: a whole render job whose video starts with its cover."""
import subprocess
from pathlib import Path

import cv2
import numpy as np
import pytest
from sqlmodel import Session

from app.core.config import Settings
from app.db.engine import get_engine, init_db
from app.db.tables import Clip, Job
from app.domain.cover import normalize_cover
from app.pipeline.cover_image import COVER_FRAMES, picture_size
from app.worker import queue
from app.worker.render_job import run_render_job
from tests.cover_world import FRAME, LAYOUT, add_cover_clip, change_row

pytestmark = pytest.mark.slow

BRICK = (200, 60, 40)
SECONDS = 2.0
TOLERANCE = 8
SIZE = (1080, 1920)


def _ffmpeg(*args: object) -> bytes:
    return subprocess.run(["ffmpeg", "-v", "error", "-y", *map(str, args)], check=True, capture_output=True).stdout


def _source(path: Path) -> None:
    """A moving test picture with a tone, tagged bt709 like a downloaded video."""
    _ffmpeg("-f", "lavfi", "-i", "testsrc2=s=1280x720:r=30:d=6", "-f", "lavfi", "-i", "sine=440:d=6",
            "-vf", "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,"
            "setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709:range=tv",
            "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", path)


@pytest.fixture(scope="module")
def render(tmp_path_factory):
    """Render the clip with a given cover and return the folder with the results."""
    settings = Settings(_env_file=None, data_dir=tmp_path_factory.mktemp("data"))
    engine = get_engine(settings)
    init_db(engine)
    add_cover_clip(engine, settings)
    _source(settings.data_dir / "projects" / "p1" / "source.mp4")
    assert cv2.imwrite(str(settings.data_dir / "assets" / "g1.png"), np.full((720, 1280, 3), BRICK[::-1], np.uint8))
    change_row(
        engine, pieces=[{"project_id": "p1", "start": 1.0, "end": 1.0 + SECONDS}],
        layout_segments=[{"start": 0.0, "end": SECONDS, "piece_index": 0, **LAYOUT}],
        subtitles=[{"id": 0, "start": 0.0, "end": 1.5, "text": "HALO SEMUA",
                    "words": [{"w": "HALO", "start": 0.0, "end": 0.7}, {"w": "SEMUA", "start": 0.7, "end": 1.5}]}],
        effects=[{"id": "z1", "type": "zoom", "start": 0.0, "end": 1.5, "scale": 1.5, "x": 0.3, "y": 0.5, "motion": "smooth"}],
    )

    def _render(cover: dict | None) -> Path:
        change_row(engine, status="approved", cover=cover and normalize_cover(cover))
        with Session(engine) as s:
            queue.enqueue(s, "render", "p1", "c1")
            job_id = queue.claim_next(s).id
        run_render_job(engine, job_id, settings=settings)
        with Session(engine) as s:
            clip, job = s.get(Clip, "c1"), s.get(Job, job_id)
            assert (clip.status, job.error_message) == ("rendered", None)
        folder = settings.data_dir / "projects" / "p1" / "clips" / "c1"
        return (folder / "final.mp4").rename(folder / f"{job_id}.mp4")

    return _render


def _frames(video: Path, count: int) -> np.ndarray:
    raw = _ffmpeg("-i", video, "-frames:v", count, "-vf", "scale=in_color_matrix=bt709,format=rgb24",
                  "-f", "rawvideo", "-")
    return np.frombuffer(raw, np.uint8).reshape(count, SIZE[1], SIZE[0], 3).astype(int)


def _sound(video: Path) -> bytes:
    return _ffmpeg("-i", video, "-map", "0:a", "-c", "copy", "-f", "md5", "-")


def _frame_count(video: Path) -> str:
    return subprocess.run(
        ["ffprobe", "-v", "error", "-count_frames", "-select_streams", "v:0", "-show_entries",
         "stream=nb_read_frames,duration", "-of", "csv=p=0", str(video)], check=True, capture_output=True, text=True).stdout


def test_video_starts_with_its_cover(render):
    plain = render(None)
    covered = render({"base": {**FRAME, "source_t": 2.5}, "text": "PIKIR TIGA KALI", "first_frame": True})
    cover_file = covered.with_name("cover.jpg")
    assert picture_size(cover_file) == SIZE
    cover = cv2.cvtColor(cv2.imdecode(np.fromfile(cover_file, np.uint8), cv2.IMREAD_COLOR), cv2.COLOR_BGR2RGB)
    frames, footage = _frames(covered, COVER_FRAMES + 1), _frames(plain, COVER_FRAMES + 1)
    for frame, original in zip(frames[:COVER_FRAMES], footage):
        assert np.abs(frame - cover).mean() <= TOLERANCE < np.abs(original - cover).mean()
    assert np.abs(frames[COVER_FRAMES] - footage[COVER_FRAMES]).mean() <= TOLERANCE
    assert (_frame_count(covered), _sound(covered)) == (_frame_count(plain), _sound(plain))
    assert _frame_count(covered).startswith(f"{SECONDS:.6f},{round(SECONDS * 30)}")


def test_colors_of_the_cover(render):
    video = render({"base": {"kind": "asset", "asset_id": "g1"}, "dim": 0, "first_frame": True})
    middle = _frames(video, 1)[0, SIZE[1] // 2, SIZE[0] // 2]
    assert np.abs(middle - BRICK).max() <= TOLERANCE
