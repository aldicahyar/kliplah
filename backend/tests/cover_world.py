"""Shared pieces for the cover tests: stand-ins for ffmpeg, video and AI, and a clip of two pieces with a cover."""
import json
import subprocess
from contextlib import contextmanager
from pathlib import Path

import cv2
import numpy as np
from sqlalchemy import Engine
from sqlmodel import Session

from app.core.config import Settings
from app.db.tables import Asset, Clip, Project
from app.domain.cover import CoverFace, normalize_cover
from app.domain.style import default_style
from app.pipeline import cover_image
from app.pipeline.cover_frames import SampleFace
from app.services import cover as cover_svc
from app.services import cover_materials

SOURCE_SIZE = (1920, 1080)
LAYOUT = {"layout": "fit_blur", "params": {}, "user_override": False}
FRAME = {"kind": "frame", "project_id": "p1", "source_t": 12.0}


def write_picture(path: Path, size: tuple[int, int] = SOURCE_SIZE) -> None:
    cv2.imencode(path.suffix, np.zeros((size[1], size[0], 3), np.uint8))[1].tofile(path)


class FakeFfmpeg:
    """Writes a black picture for every command; ``empty`` seek times give nothing back, like ffmpeg past the end."""

    def __init__(self) -> None:
        self.commands: list[list[str]] = []
        self.empty: set[str] = set()

    def run(self, command, **_options):
        self.commands.append(command)
        if "-ss" not in command or command[command.index("-ss") + 1] not in self.empty:
            write_picture(Path(command[-1]))
        return subprocess.CompletedProcess(command, 0, "", "")

    @property
    def seeks(self) -> list[tuple[str, str]]:
        return [(Path(c[c.index("-i") + 1]).name, c[c.index("-ss") + 1]) for c in self.commands if "-ss" in c]


def install_ffmpeg(monkeypatch) -> FakeFfmpeg:
    fake = FakeFfmpeg()
    monkeypatch.setattr(cover_image.subprocess, "run", fake.run)
    monkeypatch.setattr(cover_svc, "_probe", probe)
    return fake


def probe(_path: Path) -> dict:
    return {"streams": [{"codec_type": "video", "width": 1920, "height": 1080}], "format": {"duration": "60.0"}}


def add_cover_clip(engine: Engine, settings: Settings) -> None:
    """One project with a source file, a clip of two pieces (10-20 s and 40-45 s), a logo and an uploaded picture."""
    assets = settings.data_dir / "assets"
    folder = settings.data_dir / "projects" / "p1"
    for path in (assets, folder):
        path.mkdir(parents=True, exist_ok=True)
    write_picture(assets / "logo1.png", (400, 100))
    write_picture(assets / "g1.png", (800, 800))
    (folder / "source.mp4").write_bytes(b"video")
    with Session(engine) as s:
        s.add(Project(id="p1", status="ready", channel="Budi", duration_sec=60.0, style=default_style()))
        s.add(Asset(id="logo1", type="logo", path="assets/logo1.png"))
        s.add(Asset(id="g1", type="image", path="assets/g1.png"))
        s.commit()
        s.add(Clip(
            id="c1", project_id="p1", origin="ai", rank=1, score=80, status="ready",
            pieces=[{"project_id": "p1", "start": 10.0, "end": 20.0}, {"project_id": "p1", "start": 40.0, "end": 45.0}],
            layout_segments=[{"start": 0.0, "end": 10.0, "piece_index": 0, **LAYOUT},
                             {"start": 10.0, "end": 15.0, "piece_index": 1, **LAYOUT}],
            cover=normalize_cover({"base": FRAME, "text": "PIKIR TIGA KALI"}),
        ))
        s.commit()


def change_row(engine: Engine, model: type = Clip, **values) -> None:
    """Change columns of the clip or the project."""
    with Session(engine) as s:
        row = s.get(model, "c1" if model is Clip else "p1")
        for name, value in values.items():
            setattr(row, name, value)
        s.add(row)
        s.commit()


class FakeVideo:
    """Sampled pictures with faces at chosen source times, and faces on the pictures taken afterwards."""

    def __init__(self) -> None:
        self.reads: list[tuple[str, float, int]] = []
        self.faces: dict[float, float] = {}  # source time -> how good the smile is
        self.final_faces: tuple[float, ...] = ()  # centres
        self.on_read = lambda: None
        self._now = 0.0

    def read_frames(self, video, start, interval, count, _size):
        self.reads.append((video.name, start, count))
        with video.open("rb"):  # Windows does not delete it meanwhile, just as with ffmpeg
            self.on_read()
            for i in range(count):
                self._now = round(start + i * interval, 3)
                yield np.zeros((360, 640, 3), np.uint8)

    @contextmanager
    def face_finder(self, _models_dir):
        yield self.find

    def find(self, picture) -> tuple[SampleFace, ...]:
        if picture.shape[1] > 640:
            return tuple(sample_face(centre) for centre in self.final_faces)
        smile = self.faces.get(self._now)
        return () if smile is None else (sample_face(0.4, smile),)


def sample_face(centre: float, smile: float = 0.0) -> SampleFace:
    box = CoverFace(x0=round(centre - 0.05, 4), y0=0.2, x1=round(centre + 0.05, 4), y1=0.4)
    return SampleFace(box, sharpness=1.0, blink=0.0, yaw=0.0, smile=smile, brow=0.0, jaw=0.0)


def install_video(monkeypatch, engine, settings) -> FakeVideo:
    video = FakeVideo()
    monkeypatch.setattr(cover_materials, "read_frames", video.read_frames)
    monkeypatch.setattr(cover_materials, "face_finder", video.face_finder)
    monkeypatch.setattr(cover_materials, "_probe", probe)
    add_cover_clip(engine, settings)
    return video


class FakeLLM:
    def __init__(self, *replies):
        self.replies, self.prompts = list(replies), []

    def complete_json(self, prompt, _schema):
        self.prompts.append(prompt)
        reply = self.replies.pop(0)
        if isinstance(reply, Exception):
            raise reply
        return json.dumps(reply)


def suggested_texts(start: int, small: tuple[str, ...] = ()) -> dict:
    return {"main": [f"Pilihan nomor {n}" for n in range(start, start + 5)], "small": list(small)}


def add_words(engine: Engine) -> None:
    """Give the clip subtitles, a hook and a caption title."""
    change_row(
        engine,
        subtitles=[{"start": 0.0, "end": 2.0, "text": "Jadi begini", "words": [], "source": "transcript"},
                   {"start": 2.0, "end": 4.0, "text": "ceritanya dulu ya", "words": [], "source": "transcript"}],
        hook_text="Kenapa harga beras naik terus", hook_options=["Beras makin mahal"],
        captions={"tiktok": {"title": "Harga beras", "caption": "", "hashtags": []}})
