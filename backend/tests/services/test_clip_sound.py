"""From the clip document to the renderer's audio mix, and the editor's voice loudness (V17a Tasks 4 and 5)."""
import re

import pytest
from sqlmodel import Session

from app.core.errors import AppError
from app.db.tables import Asset, Clip, Project
from app.domain.sfx_set import sfx_path
from app.pipeline.render_v2 import PieceInput, RenderSpec
from app.services import clip_sound
from app.services.clip_sound import resolve_audio_mix, voice_loudness

MISSING = "Berkas suara tidak ditemukan; hapus atau ganti musik/efeknya."


@pytest.fixture
def spec(tmp_path):
    return RenderSpec(pieces=[PieceInput(tmp_path / "source.mp4", 0.0, 12.0, 1920, 1080, True)])


@pytest.fixture
def measured(monkeypatch):
    """Replace ffmpeg; collects the measured pieces."""
    calls: list[list[PieceInput]] = []

    def fake(pieces):
        calls.append(list(pieces))
        return -20.0
    monkeypatch.setattr(clip_sound, "measure_voice_lufs", fake)
    monkeypatch.setattr(clip_sound, "all_mono", lambda pieces: False)
    monkeypatch.setattr(clip_sound, "measure_levels", lambda pieces: [])
    return calls


@pytest.fixture
def levels(monkeypatch, measured):
    """2 s of speech, 3 s of quiet, then speech; collects the pieces that were measured."""
    calls: list[list[PieceInput]] = []

    def fake(pieces):
        calls.append(list(pieces))
        return [-20.0] * 20 + [-50.0] * 30 + [-20.0] * 70
    monkeypatch.setattr(clip_sound, "measure_levels", fake)
    return calls


@pytest.fixture
def add_sound(engine, settings):
    def add(asset_type: str, *, on_disk: bool = True) -> str:
        with Session(engine, expire_on_commit=False) as s:
            asset = Asset(type=asset_type, path="", duration_sec=30.0)
            asset.path = f"assets/{asset.id}.flac"
            s.add(asset)
            s.commit()
        if on_disk:
            path = settings.data_dir / asset.path
            path.parent.mkdir(exist_ok=True)
            path.write_bytes(b"fLaC")
        return asset.id
    return add


@pytest.fixture
def resolve(engine, settings, spec):
    def run(audio: dict):
        with Session(engine) as s:
            return resolve_audio_mix(Clip(origin="ai", rank=1, score=1, audio=audio), spec, s, settings)
    return run


def sfx(sfx_id: str, sound_id: str, start: float, **fields) -> dict:
    return {"id": sfx_id, "source": "builtin", "sound_id": sound_id, "start": start, **fields}


def test_resolve_skips_measuring_without_edits(resolve, measured):
    assert resolve({}) is None and resolve({"music_volume": 5, "sfx_volume": 3}) is None
    assert measured == []


def test_resolve_gain(resolve, measured):
    mix = resolve({"voice_volume": 50})
    assert mix.voice_gain == pytest.approx(0.997631, abs=1e-6)
    assert (mix.files, mix.music, mix.sfx) == ((), None, ())


def test_resolve_music_and_deduped_files(resolve, measured, add_sound, settings):
    song, own = add_sound("music"), add_sound("sfx")
    mix = resolve({"sfx_volume": 50, "music": {"asset_id": song, "start": 1, "offset": 2}, "sfx": [
        sfx("a", "pop", 1), sfx("b", own, 2, source="asset", volume=50), sfx("c", "pop", 3)]})
    assert mix.files == (settings.data_dir / f"assets/{song}.flac", sfx_path("pop"),
                         settings.data_dir / f"assets/{own}.flac")
    song_in = mix.music
    assert (song_in.file_index, song_in.start, song_in.end, song_in.offset, song_in.gain) == (0, 1, 12, 2, 0.2)
    assert [(s.file_index, s.start, s.gain) for s in mix.sfx] == [(1, 1, 0.5), (2, 2, 0.25), (1, 3, 0.5)]


def test_music_follows_the_quiet_parts_of_the_proxy(resolve, levels, add_sound, tmp_path):
    (tmp_path / "proxy.mp4").write_bytes(b"p")
    song = add_sound("music")
    music = resolve({"music_volume": 80, "music": {"asset_id": song, "auto_level": True}}).music
    assert (music.quiet, music.boost, music.clip_duration) == (((2.0, 5.0),), 1.25, 12.0)
    assert [p.path.name for p in levels[0]] == ["proxy.mp4"]


def test_quiet_parts_are_not_measured_when_they_are_not_used(resolve, levels, add_sound):
    song = add_sound("music")
    flat = resolve({"music": {"asset_id": song}}).music
    muted = resolve({"voice_volume": 0, "music": {"asset_id": song, "auto_level": True}}).music
    full = resolve({"music_volume": 100, "music": {"asset_id": song, "auto_level": True}}).music
    assert flat.quiet == muted.quiet == full.quiet == () and levels == []


def test_a_clip_too_quiet_to_measure_stays_level_like_in_the_editor(resolve, levels, add_sound, monkeypatch):
    monkeypatch.setattr(clip_sound, "measure_voice_lufs", lambda pieces: None)
    assert resolve({"music": {"asset_id": add_sound("music"), "auto_level": True}}).music.quiet == ()


def test_missing_file_message(resolve, measured, add_sound):
    gone = add_sound("music", on_disk=False)
    for audio in ({"music": {"asset_id": gone}}, {"music": {"asset_id": "tidak-ada"}},
                  {"sfx": [sfx("a", "tidak-ada", 1)]}, {"sfx": [sfx("a", "tidak-ada", 1, source="asset")]}):
        with pytest.raises(AppError, match=re.escape(MISSING)) as e:
            resolve(audio)
        assert e.value.status == 409 and e.value.retryable is False


# ---------- voice loudness for the editor ----------

@pytest.fixture
def source_dir(settings, ready_project, monkeypatch):
    monkeypatch.setattr(clip_sound, "_probe", lambda path: {
        "streams": [{"codec_type": "video", "width": 1920, "height": 1080}, {"codec_type": "audio"}]})
    folder = settings.data_dir / "projects" / ready_project[0].id
    (folder / "source.mp4").write_bytes(b"v")
    return folder


def test_loudness_uses_the_proxy_when_there_is_one(engine, settings, make_clip, source_dir, measured):
    clip = make_clip(12.0, 24.0)
    assert voice_loudness(engine, settings, clip.id) == (-20.0, 6.0, [])
    (source_dir / "proxy.mp4").write_bytes(b"p")
    voice_loudness(engine, settings, clip.id)
    assert [(p[0].path.name, p[0].start, p[0].end) for p in measured] == [("source.mp4", 12, 24), ("proxy.mp4", 12, 24)]


def test_quiet_parts_come_with_the_loudness(engine, settings, make_clip, source_dir, levels):
    assert voice_loudness(engine, settings, make_clip(12.0, 24.0).id).quiet == [(2.0, 5.0)]


def test_silent_clip(engine, settings, make_clip, source_dir, monkeypatch):
    monkeypatch.setattr(clip_sound, "measure_voice_lufs", lambda pieces: None)
    assert voice_loudness(engine, settings, make_clip().id) == (None, 0.0, [])


def test_mono_voice_is_corrected_for_the_browser(engine, settings, make_clip, source_dir, measured, monkeypatch):
    monkeypatch.setattr(clip_sound, "all_mono", lambda pieces: True)
    assert voice_loudness(engine, settings, make_clip().id)[1] == pytest.approx(2.99, abs=0.01)


def test_unknown_clip_and_archived_source(engine, settings, make_clip, ready_project, measured):
    with pytest.raises(AppError) as e:
        voice_loudness(engine, settings, "tidak-ada")
    assert e.value.status == 404
    clip = make_clip()
    with Session(engine) as s:
        project = s.get(Project, ready_project[0].id)
        project.status = "archived"
        s.add(project)
        s.commit()
    with pytest.raises(AppError) as e:
        voice_loudness(engine, settings, clip.id)
    assert (e.value.code, e.value.status) == ("INVALID_STATE", 409)
