"""V23b: the collection of intros and outros, and using one in another clip."""
import contextlib
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier, BrokenBarrierError

import pytest

from app.core.errors import AppError
from app.db.engine import session_scope
from app.db.tables import BumperPreset
from app.services import bumper_presets
from app.services.bumper_presets import create_saved, delete_saved, list_saved, update_saved
from tests.bumper_world import card, install, plain, read_clip, teaser, video
from tests.cover_world import change_row

UNREADABLE = "Bumper ini tidak bisa dibaca lagi. Hapus lalu buat ulang."
UPLOAD = {"kind": "asset", "asset_id": "g1"}


@pytest.fixture(autouse=True)
def world(monkeypatch, engine, settings):
    return install(monkeypatch, engine, settings)


def spoil(engine, preset_id: str) -> None:
    with session_scope(engine) as s:
        row = s.get(BumperPreset, preset_id)
        row.spec = {**row.spec, "preset": "sudah_dihapus"}
        s.add(row)


def refused(work, code="VALIDATION") -> str:
    with pytest.raises(AppError) as exc:
        work()
    assert exc.value.code == code
    return exc.value.message


def test_newest_first(engine):
    made = [create_saved(engine, name, "outro", plain()) for name in ("A", "B", "C")]
    update_saved(engine, made[0].id, spec=plain(text="Baru"))
    listed = list_saved(engine)
    assert [saved.name for saved in listed] == ["C", "B", "A"]
    assert listed[2].bumper.text == "Baru" and listed[2].problem is None and listed[2].position == "outro"


def test_names(engine):
    assert create_saved(engine, "  Kartu   biru ", "intro", plain()).name == "Kartu biru"
    assert refused(lambda: create_saved(engine, "  ", "intro", plain())) == "Nama bumper tidak boleh kosong."
    assert refused(lambda: create_saved(engine, "x" * 41, "intro", plain())) == (
        "Nama bumper paling banyak 40 karakter.")
    clash = "Bumper bernama 'KARTU BIRU' sudah ada."
    assert refused(lambda: create_saved(engine, "KARTU BIRU", "intro", plain()), "INVALID_STATE") == clash
    other = create_saved(engine, "Kartu biru", "outro", plain())
    second = create_saved(engine, "Lain", "intro", plain())
    assert refused(lambda: update_saved(engine, second.id, name="KARTU BIRU"), "INVALID_STATE") == clash
    assert update_saved(engine, other.id, name="KARTU BIRU").name == "KARTU BIRU"


def test_two_at_the_same_moment(engine, monkeypatch):
    both, check = Barrier(2, timeout=1), bumper_presets._check_name_free

    def together(*args, **kwargs):
        """Hold on to a name that was just found free, until the other has checked it too or cannot."""
        check(*args, **kwargs)
        with contextlib.suppress(BrokenBarrierError):
            both.wait()

    monkeypatch.setattr(bumper_presets, "_check_name_free", together)

    def save(_n):
        try:
            return create_saved(engine, "Sama", "intro", plain()).name
        except AppError as exc:
            return exc.message

    with ThreadPoolExecutor(2) as pool:
        assert sorted(pool.map(save, range(2))) == ["Bumper bernama 'Sama' sudah ada.", "Sama"]


def test_everything_it_points_at_must_exist(engine):
    for spec in (card(pictures=[{**UPLOAD, "asset_id": "x"}]), video(asset_id="x")):
        assert "tidak ditemukan" in refused(lambda spec=spec: create_saved(engine, "A", "intro", spec))
    assert list_saved(engine) == []


def test_intro_strips_unknown_sound_while_outro_refuses_it(engine):
    bad_sound = plain(sound={"source": "builtin", "sound_id": "tidak_ada"})
    saved = create_saved(engine, "Intro visual", "intro", bad_sound)
    assert saved.bumper is not None and saved.bumper.sound is None
    assert "tidak ditemukan" in refused(lambda: create_saved(engine, "Outro bersuara", "outro", bad_sound))
    assert [item.id for item in list_saved(engine)] == [saved.id]


def test_a_teaser_and_another_position_are_refused(engine):
    assert "Cuplikan berisi momen klip ini" in refused(lambda: create_saved(engine, "A", "intro", teaser()))
    saved = create_saved(engine, "A", "outro", plain())
    refused(lambda: update_saved(engine, saved.id, spec=card()))
    assert list_saved(engine) == [saved]


def test_unreadable_row_is_listed(engine):
    broken, good = (create_saved(engine, name, "intro", plain()) for name in ("Rusak", "Bagus"))
    spoil(engine, broken.id)
    listed = {saved.id: saved for saved in list_saved(engine)}
    assert (listed[broken.id].bumper, listed[broken.id].problem) == (None, UNREADABLE)
    assert listed[good.id] == good
    delete_saved(engine, broken.id)
    assert [saved.id for saved in list_saved(engine)] == [good.id]


def test_clips_do_not_change_with_the_collection(engine):
    stored = {"intro": card().model_dump(mode="json"), "outro": None}
    change_row(engine, bumpers=stored)
    saved = create_saved(engine, "A", "intro", card())
    update_saved(engine, saved.id, name="B", spec=plain())
    delete_saved(engine, saved.id)
    assert read_clip(engine).bumpers == stored


def test_unknown_id(engine):
    for work in (lambda: update_saved(engine, "x", name="A"), lambda: delete_saved(engine, "x")):
        refused(work, "NOT_FOUND")
