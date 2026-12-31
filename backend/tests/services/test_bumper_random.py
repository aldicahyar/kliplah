"""V23b: a random design that does not repeat what the clips next to it use."""
import logging
import random

import pytest
from sqlalchemy import event
from sqlmodel import Session

from app.core.errors import AppError
from app.db.tables import Clip
from app.domain.cover import FrameBase, cover_moment
from app.pipeline.person_cutout import NoPersonFound
from app.services import bumper as bumper_svc
from app.services import bumper_random
from app.services.bumper_random import neighbour_presets, random_card, shuffled_presets
from tests.bumper_world import card, install, install_moments, plain, read_clip
from tests.cover_world import FRAME, change_row

OUTROS = {"tonton_lengkap", "part_dua", "kumpulan_momen", "polos_warna", "polos_buram"}
PIECES = [{"project_id": "p1", "start": 10.0, "end": 20.0}]


@pytest.fixture(autouse=True)
def moments(monkeypatch, engine, settings):
    install(monkeypatch, engine, settings)
    change_row(engine, cover=None, rank=5)
    return install_moments(monkeypatch)


@pytest.fixture
def add(engine):
    def run(clip_id, rank, outro=None, **values):
        bumpers = outro and {"intro": None, "outro": {"kind": "kartu", "preset": outro}}
        with Session(engine) as s:
            s.add(Clip(**{"id": clip_id, "project_id": "p1", "origin": "ai", "rank": rank, "score": 1, "status": "ready",
                          "pieces": PIECES, "bumpers": bumpers, **values}))
            s.commit()

    return run


@pytest.fixture
def neighbours(engine):
    def run(clip_id="c1", position="outro"):
        with Session(engine) as s:
            return neighbour_presets(s, s.get(Clip, clip_id), position)

    return run


def test_only_the_clips_right_above_and_below(add, neighbours):
    add("a", 3, "polos_warna")
    add("b", 4, "tonton_lengkap")
    add("c", 6, "part_dua")
    add("d", 7, "polos_buram")
    assert neighbours() == {"tonton_lengkap", "part_dua"} and neighbours(position="intro") == set()
    assert neighbours("a") == {"tonton_lengkap"} and neighbours("d") == {"part_dua"}


def test_rejected_clips_and_other_projects_do_not_count(add, neighbours):
    add("a", 3, "polos_warna")
    add("b", 4, "tonton_lengkap", status="rejected")
    add("c", 6, "part_dua", project_id=None)
    assert neighbours() == {"polos_warna"}


def test_versions_stand_where_their_clip_stands(add, neighbours):
    add("above", 4, "tonton_lengkap")
    add("above_wide", 20, "part_dua", version_of="above", aspect="16:9")
    add("wide", 21, "polos_buram", version_of="c1", aspect="16:9")
    add("far", 9, "kumpulan_momen")
    add("last", 10, "polos_warna")
    expected = {"tonton_lengkap", "part_dua", "kumpulan_momen"}
    assert neighbours() == neighbours("wide") == expected


def test_a_lonely_clip_and_other_kinds(add, neighbours):
    assert neighbours() == set()
    add("a", 6, bumpers={"intro": None, "outro": {"kind": "video", "asset_id": "v1"}})
    assert neighbours() == set()


def test_neighbours_take_one_question(add, engine):
    for n in range(6):
        add(f"n{n}", n)
    asked = []
    with Session(engine) as s:
        clip = s.get(Clip, "c1")
        event.listen(engine, "before_cursor_execute", lambda *args: asked.append(args[2]))
        neighbour_presets(s, clip, "outro")
    assert len(asked) == 1


def test_order_of_trying():
    for seed in range(20):
        order = shuffled_presets("outro", {"part_dua", "polos_warna"}, "tonton_lengkap", random.Random(seed))
        assert order == ["kumpulan_momen", "polos_buram", "part_dua", "polos_warna"]
    orders = {tuple(shuffled_presets("intro", set(), None, random.Random(seed))) for seed in range(20)}
    assert len({order[0] for order in orders}) > 3
    assert all(set(order[-2:]) == {"polos_warna", "polos_buram"} and len(order) == 14 for order in orders)


def test_runs_out_of_unused_presets(add, engine, settings):
    add("a", 4, "tonton_lengkap")
    for n, preset in enumerate(sorted(OUTROS - {"tonton_lengkap"})):
        add(f"v{n}", 30 + n, preset, version_of="a", aspect=f"x{n}")
    current = card(preset="kumpulan_momen", pictures=[FRAME] * 4)
    for seed in range(8):
        made = random_card(engine, settings, "c1", "outro", current, rng=random.Random(seed))
        assert made.preset in OUTROS - {"kumpulan_momen"}


def test_the_same_dice_give_the_same_card(engine, settings):
    current = plain(text="Kata saya", color="#112233", transition="potong")
    cards = [random_card(engine, settings, "c1", "intro", current, rng=random.Random(4)) for _ in range(2)]
    assert cards[0] == cards[1] and cards[0].preset != "polos_warna"
    assert (cards[0].text, cards[0].color, cards[0].transition) == ("Kata saya", "#112233", "potong")


def _order(monkeypatch, *presets):
    monkeypatch.setattr(bumper_random, "shuffled_presets", lambda *_args: list(presets))


@pytest.mark.parametrize("problem", [
    NoPersonFound(), AppError("INVALID_STATE", "Model pemotong orang belum terunduh.", status=503)])
def test_a_preset_that_cannot_be_made_is_skipped(engine, settings, monkeypatch, caplog, problem):
    def fail(*_args):
        raise problem

    monkeypatch.setattr(bumper_svc, "person_alpha", fail)
    _order(monkeypatch, "part_dua", "tonton_lengkap")
    with caplog.at_level(logging.INFO):
        assert random_card(engine, settings, "c1", "outro", None).preset == "tonton_lengkap"
    assert "part_dua" in caplog.text
    _order(monkeypatch, "part_dua")
    with pytest.raises(AppError) as exc:
        random_card(engine, settings, "c1", "outro", None)
    assert exc.value.message == problem.message


def test_a_clip_that_is_not_there(engine, settings):
    with pytest.raises(AppError) as exc:
        random_card(engine, settings, "x", "intro", None)
    assert exc.value.code == "NOT_FOUND"


def test_random_card_forwards_in_clip_only(engine, settings):
    outside = FrameBase.model_validate({**FRAME, "source_t": 30.0})
    current = card(preset="belah_dua", pictures=[outside.model_dump(), outside.model_dump()], color="#123456")
    pieces = read_clip(engine).pieces
    made = random_card(engine, settings, "c1", "intro", current, rng=random.Random(1), in_clip_only=True)
    assert made.pictures
    assert all(
        cover_moment(base, pieces) is not None
        for base in made.pictures
        if isinstance(base, FrameBase)
    )
    assert made.color == "#123456"
