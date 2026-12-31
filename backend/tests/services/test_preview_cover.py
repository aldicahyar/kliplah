"""V22: a preview from the start of the clip shows the cover, and only then depends on it."""
from functools import partial
from pathlib import Path

import pytest
from sqlmodel import Session

from app.core.config import Settings
from app.core.errors import AppError
from app.db.engine import get_engine, init_db
from app.db.tables import Asset, Clip, Project
from app.domain.bumper import normalize_bumpers
from app.domain.cover import normalize_cover
from app.pipeline.render_v2 import PreviewWindow
from app.services import cover as cover_svc
from app.services import preview as preview_svc
from app.services.preview import PreviewRunner, preview_key
from tests.cover_world import FRAME, add_cover_clip, change_row, install_ffmpeg, probe

START, LATER = PreviewWindow(0.0, 8.0), PreviewWindow(0.1, 8.1)


@pytest.fixture
def settings(tmp_path):
    return Settings(_env_file=None, data_dir=tmp_path)


@pytest.fixture
def ffmpeg(monkeypatch):
    monkeypatch.setattr(preview_svc, "_probe", probe)
    return install_ffmpeg(monkeypatch)


@pytest.fixture
def engine(settings, ffmpeg):
    eng = get_engine(settings)
    init_db(eng)
    add_cover_clip(eng, settings)
    return eng


@pytest.fixture
def change(engine):
    return partial(change_row, engine)


@pytest.fixture
def key(engine, settings, change):
    """Key of the preview with a cover made of ``cover``; ``None`` is a clip without a cover."""
    def _key(window: PreviewWindow = START, **cover) -> str:
        change(cover=normalize_cover({"base": FRAME, "text": "SATU", **cover}) if cover else None)
        with Session(engine) as s:
            return preview_key(s.get(Clip, "c1"), s, settings, window)

    return _key


def test_key_ignores_a_cover_that_is_not_shown(key, ffmpeg):
    assert key(first_frame=False) == key()
    assert key(LATER, first_frame=True) == key(LATER)
    assert key(first_frame=True, base={**FRAME, "source_t": 30.0}) == key()  # the moment was trimmed away
    assert ffmpeg.commands == []


def test_key_follows_the_cover_in_the_video(key, change):
    keys = [key(), key(first_frame=True), key(first_frame=True, text="DUA"), key(first_frame=True, show_source_label=True)]
    change(Project, source_name="Ani")
    keys.append(key(first_frame=True, show_source_label=True))
    change(style_override={"source_label": {"color": "#FF0000"}})
    keys.append(key(first_frame=True, show_source_label=True))
    assert len(set(keys)) == len(keys)


def test_hidden_name_does_not_change_the_key(key, change):
    before = key(first_frame=True)
    change(Project, source_name="Ani")
    assert key(first_frame=True) == before


@pytest.mark.parametrize("at, in_video, shown", [(0.0, True, True), (0.0, False, False), (3.0, True, False)])
def test_command_of_the_preview(engine, settings, change, at, in_video, shown):
    change(cover=normalize_cover({"base": FRAME, "text": "SATU", "first_frame": in_video}))
    *_rest, state, command = PreviewRunner()._build_spec_and_cmd(engine, settings, "c1", at)
    assert state == "run"
    assert any(Path(part).name.startswith("final_") for part in command) is shown


def test_cover_that_cannot_be_made(engine, settings, change):
    change(cover=normalize_cover({"base": {"kind": "asset", "asset_id": "g1"}, "first_frame": True}))
    with Session(engine) as s:
        (settings.data_dir / s.get(Asset, "g1").path).unlink()
    with pytest.raises(AppError) as error:
        PreviewRunner()._build_spec_and_cmd(engine, settings, "c1", 0.0)
    assert (error.value.status, error.value.message) == (409, "Gambar sampul tidak ditemukan; unggah ulang.")


def test_an_intro_takes_the_cover_over(key, change):
    """V23: the preview of the clip has no intro, so it has no cover either."""
    intro = {"kind": "kartu", "duration": 1.0, "preset": "polos_warna", "pictures": []}
    change(bumpers=None)
    without_cover = key()
    with_cover = key(first_frame=True)
    change(bumpers=normalize_bumpers({"intro": intro}))
    assert key(first_frame=True) == without_cover != with_cover
    change(bumpers=normalize_bumpers({"outro": intro}))
    assert key(first_frame=True) == with_cover


def test_opening_cover_key_works_for_card_cover(engine, settings, change):
    intro = {"kind": "kartu", "duration": 1.0, "preset": "polos_warna", "pictures": []}
    card = normalize_cover({"kind": "kartu", "preset": "polos_warna", "pictures": [], "first_frame": True})
    change(cover=card, bumpers=None)
    with Session(engine) as s:
        opened = cover_svc.opening_cover_key(s, settings, s.get(Clip, "c1"))
    assert opened is not None and len(opened) == 16

    change(bumpers=normalize_bumpers({"intro": intro}))
    with Session(engine) as s:
        assert cover_svc.opening_cover_key(s, settings, s.get(Clip, "c1")) is None

    change(bumpers=normalize_bumpers({"outro": intro}))
    with Session(engine) as s:
        assert cover_svc.opening_cover_key(s, settings, s.get(Clip, "c1")) == opened
