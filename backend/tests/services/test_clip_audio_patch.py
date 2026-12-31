"""PATCH of the clip's audio document (V17a Task 2)."""
import pytest
from sqlmodel import Session

from app.api.schemas import ClipOut
from app.core.errors import AppError
from app.db.tables import Asset, utcnow
from app.services import clip_versions, clips

DEFAULTS = {"voice_volume": 100, "music_volume": 20, "sfx_volume": 80, "music": None, "sfx": []}


def sfx(sfx_id: str, start: float, sound_id: str = "pop", source: str = "builtin") -> dict:
    return {"id": sfx_id, "source": source, "sound_id": sound_id, "start": start}


@pytest.fixture
def add_asset(engine):
    def add(asset_type: str, *, hidden: bool = False, duration_sec: float | None = 60.0) -> str:
        asset = Asset(type=asset_type, path="assets/x.flac", duration_sec=duration_sec,
                      hidden_at=utcnow() if hidden else None)
        with Session(engine, expire_on_commit=False) as s:
            s.add(asset)
            s.commit()
        return asset.id
    return add


@pytest.fixture
def patch(engine, settings):
    return lambda clip, **fields: clips.patch_clip(engine, clip.id, fields, settings=settings)


def test_patch_hook_leaves_audio_empty(engine, make_clip, patch):
    out = patch(make_clip(), hook_text="Hook baru")
    assert out.audio == {}
    payload = {**out.model_dump(), "group": clip_versions.read_groups(engine, [out])[out.id]}
    assert ClipOut.model_validate(payload).audio.model_dump() == DEFAULTS


def test_patch_audio_round_trip_and_needs_rerender(engine, make_clip, patch, add_asset):
    clip = make_clip(status="rendered")
    music_id = add_asset("music")
    out = patch(clip, audio={"music": {"asset_id": music_id, "offset": 5}, "sfx": [sfx("a", 1)]})
    assert out.needs_rerender is True
    stored = clips.get_clip(engine, clip.id).audio
    assert stored["music"] == {"asset_id": music_id, "start": 0.0, "end": None, "offset": 5.0,
                               "fade_in": 0.5, "fade_out": 1.5, "auto_level": False}
    assert stored["sfx"] == [{**sfx("a", 1.0), "volume": 100, "auto": False}]


def test_patch_default_audio_is_no_change(make_clip, patch):
    out = patch(make_clip(status="rendered"), audio=DEFAULTS)
    assert out.audio == {} and out.needs_rerender is False


def test_audio_remapped_when_only_pieces_sent(ready_project, make_clip, patch):
    project, _ = ready_project
    clip = make_clip(12.0, 24.0, audio={"sfx": [sfx("a", 1), sfx("b", 6)]})
    out = patch(clip, pieces=[{"project_id": project.id, "start": 16.0, "end": 24.0}])
    assert [(s["id"], s["start"]) for s in out.audio["sfx"]] == [("b", 2.0)]


def test_audio_sent_with_pieces_is_not_remapped(ready_project, make_clip, patch):
    project, _ = ready_project
    clip = make_clip(16.0, 24.0)
    out = patch(clip, pieces=[{"project_id": project.id, "start": 12.0, "end": 24.0}],
                audio={"sfx": [sfx("a", 1), sfx("b", 6)]})
    assert [(s["id"], s["start"]) for s in out.audio["sfx"]] == [("a", 1.0), ("b", 6.0)]


@pytest.mark.parametrize("asset_type", [None, "sfx", "image"])
def test_music_ref_must_be_music_asset(make_clip, patch, add_asset, asset_type):
    asset_id = add_asset(asset_type) if asset_type else "tidak-ada"
    with pytest.raises(AppError, match="Berkas musik tidak ditemukan; hapus atau ganti musiknya.") as e:
        patch(make_clip(), audio={"music": {"asset_id": asset_id}})
    assert e.value.status == 422


def test_hidden_music_is_still_valid(make_clip, patch, add_asset):
    asset_id = add_asset("music", hidden=True)
    assert patch(make_clip(), audio={"music": {"asset_id": asset_id}}).audio["music"]["asset_id"] == asset_id


def test_unknown_sounds_are_422(make_clip, patch, add_asset):
    music_id = add_asset("music")
    for item in (sfx("a", 1, "tidak-ada"), sfx("a", 1, "tidak-ada", "asset"), sfx("a", 1, music_id, "asset")):
        with pytest.raises(AppError, match="Berkas efek suara tidak ditemukan; hapus atau ganti efeknya.") as e:
            patch(make_clip(), audio={"sfx": [item]})
        assert e.value.status == 422


def test_uploaded_sfx_is_accepted(make_clip, patch, add_asset):
    asset_id = add_asset("sfx", duration_sec=0.4)
    assert patch(make_clip(), audio={"sfx": [sfx("a", 1, asset_id, "asset")]}).audio["sfx"][0]["sound_id"] == asset_id


def test_offset_past_song_end_is_422(make_clip, patch, add_asset):
    asset_id = add_asset("music", duration_sec=10.0)
    assert patch(make_clip(), audio={"music": {"asset_id": asset_id, "offset": 9.0}}).audio["music"]["offset"] == 9.0
    with pytest.raises(AppError, match="Bagian lagu melewati panjang lagunya.") as e:
        patch(make_clip(), audio={"music": {"asset_id": asset_id, "offset": 9.1}})
    assert e.value.status == 422


def test_invalid_audio_is_422(make_clip, patch):
    for bad in ({"voice_volume": 101}, None, [1]):
        with pytest.raises(AppError) as e:
            patch(make_clip(), audio=bad)
        assert e.value.code == "VALIDATION" and e.value.status == 422
