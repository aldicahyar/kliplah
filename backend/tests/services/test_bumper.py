"""V23: making an intro or outro: keys, kept files, missing sources and leftovers."""
import os
import threading
import time
from dataclasses import replace
from pathlib import Path

import pytest
from sqlmodel import Session

from app.core.errors import AppError
from app.db.tables import Clip, Project
from app.domain.bumper import normalize_bumpers
from app.domain.cover import CoverFace, normalize_cover
from app.domain.render_spec import bumper_dir
from app.domain.sfx_set import load_sfx_set
from app.pipeline.bumper_scenes import build_scene
from app.pipeline.bumper_segment import DEFAULT_TAGS
from app.pipeline.person_cutout import NoPersonFound
from app.services import bumper as bumper_svc
from app.services.bumper import (
    MOMENT_GONE,
    SOURCE_GONE,
    bumper_inputs,
    load_card,
    make_sample,
    make_segment,
    preview_bumper,
)
from app.services.clip_duplicate import duplicate_clip
from tests.bumper_world import CARD, card, install, plain, read_clip, teaser, video
from tests.cover_world import FRAME, change_row

HALF = (540, 960)
LOGO = {"logo": {"enabled": False, "asset_id": "logo1", "size": 200, "opacity": 0.9, "anchor": "top-right"}}


@pytest.fixture
def tools(monkeypatch, engine, settings):
    return install(monkeypatch, engine, settings)


@pytest.fixture
def inputs(engine, settings, tools):
    def gather(spec, position="intro"):
        with Session(engine) as s:
            return bumper_inputs(s, settings, s.get(Clip, "c1"), position, spec)

    return gather


@pytest.fixture
def folder(settings, engine, tools) -> Path:
    return bumper_dir(read_clip(engine), settings)


def test_the_same_card_is_made_once(inputs, tools):
    first = make_segment(inputs(card()), HALF)
    made = len(tools.commands)
    assert first.path.is_file() and first.frames == 60 and first.pictures[0].can_move_x
    assert make_segment(inputs(card()), HALF) == first
    assert len(tools.commands) == made


@pytest.mark.parametrize("values", [
    {"text": "Lain"}, {"duration": 1.5}, {"transition": "potong"}, {"color": "#112233"}, {"preset": "majalah"},
    {"pictures": [{**FRAME, "source_t": 13.0}]}, {"pictures": [{**FRAME, "zoom": 1.5}]}, {"show_logo": True},
    {"sound": {"source": "builtin", "sound_id": "whoosh"}},
])
def test_the_key_follows_the_card(inputs, engine, values):
    change_row(engine, style_override=LOGO)
    if "sound" in values:
        values = {"sound": {**values["sound"], "sound_id": load_sfx_set()[0].id}}
    assert make_segment(inputs(card(**values)), HALF).key != make_segment(inputs(card()), HALF).key


def test_the_key_follows_everything_around_the_card(inputs, engine, tmp_path):
    ready = inputs(card())
    cover = tmp_path / "final_1.jpg"
    cover.write_bytes(b"x")
    keys = {make_segment(ready, HALF).key, make_segment(ready, (1080, 1920)).key,
            make_segment(ready, HALF, tags=replace(DEFAULT_TAGS, range="pc")).key,
            make_segment(ready, HALF, cover=cover).key}
    change_row(engine, aspect="1:1")
    keys.add(make_segment(inputs(card()), HALF).key)
    assert len(keys) == 5


def test_the_label_is_on_the_outro_card_only_when_it_belongs_there(inputs, engine):
    spec = plain(duration=2.0)
    assert inputs(spec, "outro").label is None
    change_row(engine, source_label_on=True, style_override={"source_label": {"timing": "outro"}})
    text, _look = inputs(spec, "outro").label
    assert "Budi" in text and inputs(spec, "intro").label is None
    before = make_segment(inputs(spec, "outro"), HALF).key
    change_row(engine, Project, channel="Sari")
    assert make_segment(inputs(spec, "outro"), HALF).key != before
    change_row(engine, source_label_on=False)
    assert inputs(spec, "outro").label is None


def test_few_files_are_kept(inputs, folder, engine):
    change_row(engine, bumpers=normalize_bumpers({"intro": CARD}))
    kept = inputs(card()).pictures[0].name
    make_segment(inputs(card()), HALF)
    for second in range(9):
        spec = card(pictures=[{**FRAME, "source_t": 13.0 + second / 2}])
        make_segment(inputs(spec), HALF)
        make_segment(inputs(spec), (1080, 1920))
    assert len(list(folder.glob("preview_*.mp4"))) == len(list(folder.glob("preview_*.json"))) == 4
    assert len(list(folder.glob("final_*.mp4"))) == 2
    assert len(list(folder.glob("base_*.png"))) <= 8 and (folder / kept).is_file()
    assert not list(folder.glob("tmp_*"))


def test_saved_card_cover_picture_survives_bumper_pruning(inputs, folder, engine):
    change_row(engine, bumpers=None, cover=normalize_cover({"kind": "kartu", "preset": "foto_penuh", "pictures": [FRAME]}))
    kept = inputs(card()).pictures[0].name
    make_segment(inputs(card()), HALF)
    for second in range(9):
        spec = card(pictures=[{**FRAME, "source_t": 13.0 + second / 2}])
        make_segment(inputs(spec), HALF)
    assert len(list(folder.glob("base_*.png"))) <= 8 and (folder / kept).is_file()


def test_a_duplicate_gets_the_pictures(inputs, engine, settings, folder):
    change_row(engine, bumpers=normalize_bumpers({"intro": CARD}))
    make_segment(inputs(card()), HALF)
    copy = duplicate_clip(engine, "c1", "1:1", settings=settings)
    assert [p.name for p in bumper_dir(copy, settings).iterdir()] == [p.name for p in folder.glob("base_*.png")]


def test_a_moment_outside_the_clip_is_still_taken(inputs, tools):
    make_segment(inputs(card(pictures=[{**FRAME, "source_t": 30.0}])), HALF)
    assert tools.seeks == [("source.mp4", "30")]


def test_kept_picture_survives_a_deleted_source(inputs, settings):
    make_segment(inputs(card()), HALF)
    (settings.data_dir / "projects" / "p1" / "source.mp4").unlink()
    assert make_segment(inputs(card(text="Lain")), HALF).path.is_file()
    with pytest.raises(AppError) as error:
        inputs(card(pictures=[{**FRAME, "source_t": 14.0}]))
    assert error.value.message == SOURCE_GONE


def test_a_video_fills_the_screen(inputs, tools):
    made = make_segment(inputs(video(trim_start=1.0, x=0.25)), HALF)
    graph = " ".join(tools.videos[0])
    assert "force_original_aspect_ratio=increase" in graph and "(iw-ow)*0.25" in graph
    assert made.pictures[0].can_move_x and not made.pictures[0].can_move_y


def test_a_silent_intro_video_and_a_loud_outro_video(inputs, tools):
    make_segment(inputs(video()), HALF)
    make_segment(inputs(video(), "outro"), HALF)
    silent, loud = tools.videos
    assert "anullsrc" in " ".join(silent) and "anullsrc" not in " ".join(loud)


def test_a_teaser_is_cut_from_the_finished_clip(inputs, tools, tmp_path):
    clip_video = tmp_path / "main.mp4"
    clip_video.write_bytes(b"x")
    make_segment(replace(inputs(teaser()), video=clip_video), (1080, 1920))
    command = tools.videos[0]
    assert command[command.index("-ss") + 1] == "2" and command.count(str(clip_video)) == 2


def test_a_teaser_without_its_moment(inputs):
    with pytest.raises(AppError) as error:
        inputs(teaser(source_t=30.0))
    assert (error.value.status, error.value.message) == (409, MOMENT_GONE)


def test_a_card_without_the_person_it_needs(inputs, monkeypatch):
    def nobody(*_args):
        raise NoPersonFound

    monkeypatch.setattr(bumper_svc, "person_alpha", nobody)
    ready = inputs(card(preset="stiker_orang"))
    with pytest.raises(NoPersonFound):
        make_segment(ready, HALF)
    assert make_sample(ready, "contoh").is_file()


def test_two_requests_for_the_same_card_run_ffmpeg_once(inputs, tools):
    ready, together = inputs(plain()), threading.Barrier(2)
    made = []

    def ask():
        together.wait()
        made.append(make_segment(ready, HALF))

    threads = [threading.Thread(target=ask) for _ in range(2)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    assert made[0] == made[1] and len(tools.videos) == 1


def test_a_clip_deleted_meanwhile_leaves_no_folder(engine, settings, tools, folder):
    def delete():
        with Session(engine) as s:
            s.delete(s.get(Clip, "c1"))
            s.commit()

    tools.on_video = delete
    preview_bumper(engine, settings, "c1", "intro", plain())
    assert not folder.parent.exists()


def test_a_failure_leaves_nothing_behind(inputs, tools, folder):
    def fail():
        raise OSError("disk full")

    tools.on_video = fail
    with pytest.raises(AppError) as error:
        make_segment(inputs(plain()), HALF)
    assert error.value.message == "Bumper gagal dibuat. Coba lagi." and list(folder.iterdir()) == []


def test_what_a_crash_left_is_cleared_once_nobody_can_need_it(inputs, folder):
    folder.mkdir(parents=True, exist_ok=True)
    for name in ("tmp_lama", "tmp_baru"):
        (folder / name).mkdir()
        (folder / name / "0.png").write_bytes(b"x")
    (folder / "tmp_lama.mp4").write_bytes(b"x")
    two_hours_ago = time.time() - 7200
    for name in ("tmp_lama", "tmp_lama.mp4"):
        os.utime(folder / name, (two_hours_ago, two_hours_ago))
    make_segment(inputs(plain()), HALF)
    assert [path.name for path in folder.glob("tmp_*")] == ["tmp_baru"]


@pytest.mark.parametrize("preset, position", [
    ("stiker_orang", "intro"), ("teks_belakang", "intro"), ("part_dua", "outro"),
])
def test_load_card_pre_crops_person_and_remaps_face_without_mutating_spec(inputs, monkeypatch, preset, position):
    import numpy as np

    seen: list[tuple] = []

    def spy(picture, face, _models_dir):
        seen.append((picture.shape, face))
        alpha = np.zeros(picture.shape[:2], np.float32)
        alpha[picture.shape[0] // 4 :, : picture.shape[1] // 2] = 1.0
        return alpha

    monkeypatch.setattr(bumper_svc, "person_alpha", spy)
    crop = {"x0": 0.25, "y0": 0.25, "x1": 0.75, "y1": 0.75}
    face = {"x0": 0.4, "y0": 0.35, "x1": 0.6, "y1": 0.55}
    ready = inputs(card(preset=preset, pictures=[{**FRAME, "crop": crop, "face": face}]), position)
    card_inp = load_card(ready)

    assert len(seen) == 1
    assert seen[0][0] == (540, 960, 3)
    remapped = seen[0][1]
    assert (remapped.x0, remapped.y0, remapped.x1, remapped.y1) == pytest.approx((0.3, 0.2, 0.7, 0.6))
    assert card_inp.pictures[0].shape == (540, 960, 3)
    assert card_inp.cutout.shape == (540, 960)
    assert card_inp.spec.pictures[0].face == remapped
    assert card_inp.spec.pictures[0].crop is None
    # Original input spec must stay untouched for caching keys and reuse.
    assert ready.spec.pictures[0].crop is not None
    assert ready.spec.pictures[0].face == CoverFace.model_validate(face)
    assert build_scene(card_inp).layers


def test_load_card_clears_face_outside_crop_and_uses_cropped_fallback_shape(inputs, monkeypatch):
    import numpy as np

    seen: list[tuple] = []

    def nobody(picture, face, _models_dir):
        seen.append((picture.shape, face))
        raise NoPersonFound

    monkeypatch.setattr(bumper_svc, "person_alpha", nobody)
    crop = {"x0": 0.5, "y0": 0.5, "x1": 1.0, "y1": 1.0}
    outside_face = {"x0": 0.1, "y0": 0.1, "x1": 0.2, "y1": 0.3}
    ready = inputs(card(preset="stiker_orang", pictures=[{**FRAME, "crop": crop, "face": outside_face}]))
    card_inp = load_card(ready, need_person=False)

    assert seen == [((540, 960, 3), None)]
    assert card_inp.cutout.shape == (540, 960)
    assert np.all(card_inp.cutout == 1.0)
    assert card_inp.spec.pictures[0].face is None
    assert ready.spec.pictures[0].face == CoverFace.model_validate(outside_face)
