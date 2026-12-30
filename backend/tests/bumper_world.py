"""Shared pieces for the tests of the bumper services: the clip of the cover tests, without real ffmpeg or models."""
import subprocess
from pathlib import Path

import numpy as np
from sqlmodel import Session

from app.core.config import Settings
from app.db.tables import Asset, Clip
from app.domain.bumper import CardBumper, TeaserBumper, VideoBumper
from app.services import bumper as bumper_svc
from app.services import bumper_suggest
from tests.cover_world import FRAME, FakeFfmpeg, FakeVideo, add_cover_clip, install_ffmpeg, probe

CARD = {"kind": "kartu", "duration": 2.0, "preset": "foto_penuh", "pictures": [FRAME], "text": "Halo dok"}
PLAIN = {"kind": "kartu", "duration": 1.0, "preset": "polos_warna", "pictures": [], "text": "Halo"}
VIDEO = {"kind": "video", "duration": 2.0, "asset_id": "v1"}
TEASER = {"kind": "cuplikan", "duration": 2.0, "project_id": "p1", "source_t": 12.0}


def card(**values) -> CardBumper:
    return CardBumper.model_validate({**CARD, **values})


def plain(**values) -> CardBumper:
    return CardBumper.model_validate({**PLAIN, **values})


def video(**values) -> VideoBumper:
    return VideoBumper.model_validate({**VIDEO, **values})


def teaser(**values) -> TeaserBumper:
    return TeaserBumper.model_validate({**TEASER, **values})


class FakeTools(FakeFfmpeg):
    """Also "makes" videos, by writing the command line into them."""

    def __init__(self) -> None:
        super().__init__()
        self.on_video = lambda: None

    def run(self, command, **options):
        if Path(command[-1]).suffix != ".mp4":
            return super().run(command, **options)
        self.commands.append(command)
        self.on_video()
        Path(command[-1]).write_text(" ".join(command), encoding="utf-8")
        return subprocess.CompletedProcess(command, 0, "", "")

    @property
    def videos(self) -> list[list[str]]:
        return [command for command in self.commands if command[-1].endswith(".mp4")]


def install(monkeypatch, engine, settings: Settings) -> FakeTools:
    """The cover clip, an imported video ``v1``, and pictures in which the whole left half is a person."""
    install_ffmpeg(monkeypatch)
    tools = FakeTools()
    monkeypatch.setattr(subprocess, "run", tools.run)
    monkeypatch.setattr(bumper_svc, "_probe", probe)
    monkeypatch.setattr(bumper_svc, "person_alpha", _left_half)
    add_cover_clip(engine, settings)
    (settings.data_dir / "assets" / "v1.mp4").write_bytes(b"video")
    with Session(engine) as s:
        s.add(Asset(id="v1", type="video", path="assets/v1.mp4", duration_sec=8.0))
        s.commit()
    return tools


def _left_half(picture, _face, _models_dir) -> np.ndarray:
    alpha = np.zeros(picture.shape[:2], np.float32)
    alpha[picture.shape[0] // 4 :, : picture.shape[1] // 2] = 1.0
    return alpha


def install_moments(monkeypatch) -> FakeVideo:
    found = FakeVideo()
    monkeypatch.setattr(bumper_suggest, "read_frames", found.read_frames)
    monkeypatch.setattr(bumper_suggest, "face_finder", found.face_finder)
    monkeypatch.setattr(bumper_suggest, "_probe", probe)
    return found


def read_clip(engine) -> Clip:
    with Session(engine, expire_on_commit=False) as s:
        return s.get(Clip, "c1")
