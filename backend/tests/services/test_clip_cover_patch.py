"""V22: saving a clip's cover, and when that makes the rendered video out of date."""
import pytest
from sqlmodel import Session

from app.api.schemas import ClipOut
from app.core.errors import AppError
from app.db.tables import Asset
from app.domain.cover import normalize_cover
from app.services.clip_versions import read_groups
from app.services.clips import get_clip, patch_clip


@pytest.fixture
def cover(ready_project):
    def make(**values) -> dict:
        base = {"kind": "frame", "project_id": ready_project[0].id, "source_t": 13.0}
        return {"base": base, **values}

    return make


def test_cover_is_stored_complete_and_can_be_removed(engine, settings, make_clip, cover):
    clip = make_clip()
    assert patch_clip(engine, clip.id, {"cover": cover(text=" PIKIR  TIGA ")}, settings=settings).cover == (
        normalize_cover(cover(text="PIKIR TIGA")))
    assert get_clip(engine, clip.id).cover["text"] == "PIKIR TIGA"
    assert patch_clip(engine, clip.id, {"cover": None}, settings=settings).cover is None


@pytest.mark.parametrize("raw", [{"text": "HALO"}, "sampul", {"base": {"kind": "frame"}}, []])
def test_bad_cover_is_refused(engine, settings, make_clip, raw):
    clip = make_clip()
    with pytest.raises(AppError) as exc:
        patch_clip(engine, clip.id, {"cover": raw}, settings=settings)
    assert (exc.value.code, exc.value.status) == ("VALIDATION", 422)
    assert "cover" in exc.value.message
    assert get_clip(engine, clip.id).cover is None


def test_no_cover_change_while_rendering(engine, settings, make_clip, cover):
    clip = make_clip(status="rendering")
    with pytest.raises(AppError) as exc:
        patch_clip(engine, clip.id, {"cover": cover()}, settings=settings)
    assert exc.value.code == "INVALID_STATE"


@pytest.mark.parametrize("kind", ["image", "logo", None])
def test_own_picture_must_be_an_uploaded_image(engine, settings, make_clip, kind):
    if kind is not None:
        with Session(engine) as s:
            s.add(Asset(id="g1", type=kind, path="assets/g1.png"))
            s.commit()
    clip, raw = make_clip(), {"base": {"kind": "asset", "asset_id": "g1"}}
    if kind == "image":
        assert patch_clip(engine, clip.id, {"cover": raw}, settings=settings).cover == normalize_cover(raw)
        return
    with pytest.raises(AppError) as exc:
        patch_clip(engine, clip.id, {"cover": raw}, settings=settings)
    assert (exc.value.status, exc.value.message) == (422, "Gambar sampul tidak ditemukan; unggah ulang.")


@pytest.mark.parametrize("before, after, flagged", [
    (None, {}, False),
    ({}, {"dim": 40}, False),
    ({}, None, False),
    ({}, {"first_frame": True}, True),
    ({"first_frame": True}, {"first_frame": True, "dim": 40}, True),
    ({"first_frame": True}, None, True),
])
def test_only_a_cover_in_the_video_needs_a_rerender(engine, settings, make_clip, cover, before, after, flagged):
    stored = None if before is None else normalize_cover(cover(**before))
    clip = make_clip(status="rendered", cover=stored)
    patch = {"cover": None if after is None else cover(**after)}
    assert patch_clip(engine, clip.id, patch, settings=settings).needs_rerender is flagged


def test_state_follows_the_pieces(engine, settings, make_clip, cover, ready_project):
    clip = make_clip(cover=normalize_cover(cover()))

    def state() -> str:
        stored = get_clip(engine, clip.id)
        group = read_groups(engine, [stored])[stored.id]
        return ClipOut.model_validate({**stored.model_dump(), "group": group}).cover_state

    assert state() == "ok"
    for start, expected in ((15.0, "needs_frame"), (12.0, "ok")):
        piece = {"project_id": ready_project[0].id, "start": start, "end": 24.0}
        patch_clip(engine, clip.id, {"pieces": [piece]}, settings=settings)
        assert state() == expected
