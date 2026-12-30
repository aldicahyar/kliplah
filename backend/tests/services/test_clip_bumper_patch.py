"""V23: saving the intro and outro of a clip, and when that makes the rendered video out of date."""
import copy

import pytest
from sqlmodel import Session

from app.api.schemas import ClipOut
from app.core.errors import AppError
from app.db.tables import Asset, Clip, utcnow
from app.domain.bumper import normalize_bumpers
from app.services.clip_duplicate import duplicate_clip
from app.services.clip_versions import read_groups
from app.services.clips import get_clip, patch_clip

PLAIN = {"kind": "kartu", "duration": 2.0, "preset": "polos_warna", "pictures": [], "text": "Halo"}
VIDEO = {"kind": "video", "duration": 2.0, "asset_id": "v1"}


@pytest.fixture
def assets(engine):
    with Session(engine) as s:
        s.add(Asset(id="v1", type="video", path="assets/v1.mp4", duration_sec=5.0))
        s.add(Asset(id="v2", type="video", path="assets/v2.mp4", duration_sec=5.0, hidden_at=utcnow()))
        s.add(Asset(id="g1", type="image", path="assets/g1.png"))
        s.commit()


def save(engine, settings, clip, **bumpers) -> Clip:
    return patch_clip(engine, clip.id, {"bumpers": bumpers}, settings=settings)


def photo(project_id: str, **base) -> dict:
    return {**PLAIN, "preset": "foto_penuh",
            "pictures": [base or {"kind": "frame", "project_id": project_id, "source_t": 13.0}]}


def test_bumpers_are_stored_complete_and_can_be_removed(engine, settings, make_clip):
    clip = make_clip()
    assert save(engine, settings, clip, intro=PLAIN).bumpers == normalize_bumpers({"intro": PLAIN})
    assert get_clip(engine, clip.id).bumpers["intro"]["text"] == "Halo"
    assert save(engine, settings, clip, intro=None, outro=None).bumpers is None


@pytest.mark.parametrize("raw", [{"intro": {**PLAIN, "duration": 9}}, "kartu", {"tengah": PLAIN}, []])
def test_bad_bumpers_are_refused(engine, settings, make_clip, raw):
    clip = make_clip()
    with pytest.raises(AppError) as exc:
        patch_clip(engine, clip.id, {"bumpers": raw}, settings=settings)
    assert (exc.value.code, exc.value.status) == ("VALIDATION", 422)
    assert "bumpers" in exc.value.message
    assert get_clip(engine, clip.id).bumpers is None


def test_no_change_while_rendering(engine, settings, make_clip):
    with pytest.raises(AppError) as exc:
        save(engine, settings, make_clip(status="rendering"), intro=PLAIN)
    assert exc.value.code == "INVALID_STATE"


def test_compilations_have_no_bumpers(engine, settings):
    clip = Clip(project_id=None, kind="compilation", origin="manual", rank=1, score=0,
                pieces=[{"project_id": "p1", "start": 0.0, "end": 5.0}])
    with Session(engine, expire_on_commit=False) as s:
        s.add(clip)
        s.commit()
    with pytest.raises(AppError) as exc:
        save(engine, settings, clip, intro=PLAIN)
    assert (exc.value.status, exc.value.message) == (422, "Bumper hanya bisa dipasang di klip dari satu project.")
    assert patch_clip(engine, clip.id, {"bumpers": None}, settings=settings).bumpers is None


NOT_FOUND = "Video bumper tidak ditemukan; unggah ulang."


@pytest.mark.parametrize("spec, message", [
    ({**VIDEO, "asset_id": "tidak-ada"}, NOT_FOUND), ({**VIDEO, "asset_id": "g1"}, NOT_FOUND),
    ({**VIDEO, "trim_start": 3.1}, "Potongan video melewati panjang videonya."),
    ({**PLAIN, "sound": {"source": "builtin", "sound_id": "tidak-ada"}},
     "Berkas efek suara tidak ditemukan; hapus atau ganti efeknya."),
    (photo("", kind="asset", asset_id="v1"), "Gambar sampul tidak ditemukan; unggah ulang."),
    (photo("project-lain"), "Gambar dan cuplikan bumper harus dari project klip ini."),
    ({"kind": "cuplikan", "duration": 1.0, "project_id": "project-lain", "source_t": 13.0},
     "Gambar dan cuplikan bumper harus dari project klip ini."),
])
def test_what_a_bumper_points_at_must_exist(engine, settings, make_clip, assets, spec, message):
    with pytest.raises(AppError) as exc:
        save(engine, settings, make_clip(), intro=spec)
    assert (exc.value.status, exc.value.message) == (422, message)


@pytest.mark.parametrize("spec", [
    VIDEO, {**VIDEO, "asset_id": "v2"}, {**VIDEO, "trim_start": 3.04}, photo("", kind="asset", asset_id="g1")])
def test_existing_files_are_accepted_also_when_hidden(engine, settings, make_clip, assets, spec):
    assert save(engine, settings, make_clip(), intro=spec).bumpers["intro"]["kind"] == spec["kind"]


@pytest.mark.parametrize("before, after, flagged", [
    (None, {"intro": PLAIN}, True), ({"intro": PLAIN}, {"intro": PLAIN}, False), ({"intro": PLAIN}, {}, True),
    ({"intro": PLAIN}, {"intro": {**PLAIN, "text": "Lain"}}, True),
])
def test_a_real_change_needs_a_rerender(engine, settings, make_clip, before, after, flagged):
    clip = make_clip(status="rendered", bumpers=normalize_bumpers(before))
    assert save(engine, settings, clip, **after).needs_rerender is flagged


def test_a_copy_has_its_own_bumpers(engine, settings, make_clip):
    clip = make_clip(bumpers=normalize_bumpers({"intro": PLAIN}))
    before = copy.deepcopy(clip.bumpers)
    twin = duplicate_clip(engine, clip.id, "16:9", settings=settings)
    assert twin.bumpers == before
    save(engine, settings, twin, intro={**PLAIN, "text": "Lain"})
    assert get_clip(engine, clip.id).bumpers == before


def test_trimming_is_never_refused_and_the_state_tells(engine, settings, make_clip, ready_project):
    pid = ready_project[0].id
    teaser = {"kind": "cuplikan", "duration": 2.0, "project_id": pid, "source_t": 13.0}
    clip = make_clip(bumpers=normalize_bumpers({"intro": teaser}))

    def states() -> dict:
        stored = get_clip(engine, clip.id)
        group = read_groups(engine, [stored])[stored.id]
        return ClipOut.model_validate({**stored.model_dump(), "group": group}).bumper_states.model_dump()

    assert states() == {"intro": "ok", "outro": "none"}
    for start, end, expected in ((15.0, 24.0, "needs_moment"), (12.0, 13.5, "needs_moment"), (12.0, 24.0, "ok")):
        patch_clip(engine, clip.id, {"pieces": [{"project_id": pid, "start": start, "end": end}]}, settings=settings)
        assert states()["intro"] == expected
