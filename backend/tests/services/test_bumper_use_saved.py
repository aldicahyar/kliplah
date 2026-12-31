"""V23b: a bumper of the collection in another clip gets the pictures and words of that clip."""
import contextlib
import json
import shutil
from itertools import count

import pytest
from sqlmodel import Session

from app.core.errors import AppError
from app.db.engine import session_scope
from app.db.tables import Asset, BumperPreset, Clip
from app.domain.bumper import DEFAULTS
from app.domain.render_spec import bumper_dir
from app.pipeline.person_cutout import NoPersonFound
from app.services import bumper as bumper_svc
from app.services import bumper_suggest
from app.services.bumper_presets import create_saved, saved_sample, use_saved
from app.services.bumper_refs import NOT_FOR_COMPILATIONS
from tests.bumper_world import card, install, install_moments, plain, read_clip, video
from tests.cover_world import FRAME, change_row

LINES = [{"start": 0.0, "end": 15.0, "text": "Ini kata klip tujuan", "words": [], "source": "transcript"}]
UPLOAD = {"kind": "asset", "asset_id": "g1", "x": 0.2, "focus_y": 0.7, "zoom": 1.5}
OTHER = {**FRAME, "project_id": "p_asal", "source_t": 3.0}


@pytest.fixture(autouse=True)
def moments(monkeypatch, engine, settings):
    install(monkeypatch, engine, settings)
    change_row(engine, cover=None, hook_text="Hook klip tujuan", subtitles=LINES)
    return install_moments(monkeypatch)


@pytest.fixture
def use(engine, settings):
    """Save a bumper that was made in another clip, then use it in ``c1``."""
    names = (f"Koleksi {n}" for n in count())

    def run(spec, position="intro", at=None):
        saved = create_saved(engine, next(names), position, spec)
        return use_saved(engine, settings, "c1", at or position, saved.id)

    return run


def refused(work, code="VALIDATION") -> str:
    with pytest.raises(AppError) as exc:
        work()
    assert exc.value.code == code
    return exc.value.message


def remove(engine, model, row_id) -> None:
    with session_scope(engine) as s:
        s.delete(s.get(model, row_id))


def test_no_words_or_pictures_of_the_first_clip(use):
    made = use(card(preset="kutipan", pictures=[OTHER], text="Rahasia klip asal", small_text="Budi", color="#112233",
                    font_family="Anton", duration=1.5, transition="potong"))
    everything = json.dumps(made.model_dump(mode="json"))
    assert not [word for word in ("p_asal", "Rahasia", "Budi") if word in everything]
    assert made.text == "Ini kata klip tujuan" and made.pictures[0].project_id == "p1"
    assert (made.preset, made.color, made.font_family) == ("kutipan", "#112233", "Anton")
    assert (made.duration, made.transition, made.sound) == (
        DEFAULTS["duration"]["intro"], DEFAULTS["transition"], None,
    )


def test_legacy_intro_preset_with_deleted_sound_still_applies(engine, settings):
    legacy_spec = {
        **card(pictures=[OTHER]).model_dump(mode="json"),
        "pictures": [None],
        "text": "",
        "accent_word": None,
        "small_text": "",
        "sound": {"source": "asset", "sound_id": "missing", "volume": 80},
    }
    row = BumperPreset(name="Lama", name_key="lama", position="intro", spec=legacy_spec)
    with session_scope(engine) as s:
        s.add(row)
        s.flush()
        preset_id = row.id
    made = use_saved(engine, settings, "c1", "intro", preset_id)
    assert made.sound is None


def test_an_intro_gets_the_hook(use):
    assert use(card(pictures=[OTHER], text="Rahasia")).text == "Hook klip tujuan"


def test_uploads_keep_their_places(use):
    made = use(card(preset="tiga_momen", pictures=[OTHER, UPLOAD, OTHER]))
    assert made.pictures[1].model_dump() == UPLOAD
    assert made.pictures[0].source_t != made.pictures[2].source_t


@pytest.mark.parametrize("text, accent", [("Ikuti kanal ini", 1), ("", None), ("Masih banyak lagi", 2)])
def test_an_outro_brings_its_words(use, text, accent):
    made = use(card(preset="kumpulan_momen", pictures=[OTHER] * 4, text=text, accent_word=accent), "outro")
    assert (made.text, made.accent_word) == (text, accent)
    assert len({base.source_t for base in made.pictures}) == 4


def test_nothing_is_stored_in_the_clip(use, engine):
    use(card(pictures=[OTHER]))
    assert read_clip(engine).bumpers is None


def test_pictures_are_tried_until_one_shows_a_person(use, monkeypatch):
    tried = []

    def alpha(picture, *_args):
        tried.append(1)
        if len(tried) < 3:
            raise NoPersonFound
        return picture[..., 0].astype("float32") + 1

    monkeypatch.setattr(bumper_svc, "person_alpha", alpha)
    assert use(card(preset="stiker_orang", pictures=[OTHER])).pictures[0].project_id == "p1" and len(tried) == 3


def test_nobody_in_the_clip(use, engine, monkeypatch):
    def nobody(*_args):
        raise NoPersonFound

    monkeypatch.setattr(bumper_svc, "person_alpha", nobody)
    with pytest.raises(NoPersonFound):
        use(card(preset="stiker_orang", pictures=[OTHER]))
    assert read_clip(engine).bumpers is None


def test_hidden_upload_still_works(use, engine):
    with session_scope(engine) as s:
        for asset_id in ("v1", "g1"):
            asset = s.get(Asset, asset_id)
            asset.hidden_at = asset.created_at
            s.add(asset)
    assert use(video(trim_start=1.0), "outro") == video(trim_start=1.0, volume=100)
    assert use(card(pictures=[UPLOAD])).pictures[0].asset_id == "g1"


def test_missing_video_is_refused(engine, settings):
    saved = create_saved(engine, "Video", "intro", video())
    remove(engine, Asset, "v1")
    assert refused(lambda: use_saved(engine, settings, "c1", "intro", saved.id)) == (
        "Video bumper tidak ditemukan; unggah ulang.")


def test_a_missing_picture_makes_room_for_a_moment(engine, settings):
    saved = create_saved(engine, "Foto", "intro", card(pictures=[UPLOAD]))
    remove(engine, Asset, "g1")
    assert use_saved(engine, settings, "c1", "intro", saved.id).pictures[0].kind == "frame"


def test_only_at_its_own_position(use):
    refused(lambda: use(plain(), "intro", at="outro"))


def test_not_in_a_compilation(use, engine):
    change_row(engine, project_id=None)
    assert refused(lambda: use(card(pictures=[OTHER]))) == NOT_FOR_COMPILATIONS
    assert refused(lambda: use(video())) == NOT_FOR_COMPILATIONS


def test_unreadable_and_unknown(engine, settings):
    saved = create_saved(engine, "Rusak", "intro", plain())
    with session_scope(engine) as s:
        row = s.get(BumperPreset, saved.id)
        row.spec = {}
        s.add(row)
    for work in (lambda: use_saved(engine, settings, "c1", "intro", saved.id),
                 lambda: saved_sample(engine, settings, "c1", saved.id)):
        assert refused(work, "INVALID_STATE") == "Bumper ini tidak bisa dibaca lagi. Hapus lalu buat ulang."
    refused(lambda: use_saved(engine, settings, "c1", "intro", "x"), "NOT_FOUND")
    refused(lambda: use_saved(engine, settings, "x", "intro", saved.id), "NOT_FOUND")


def test_samples_leave_each_other_alone(engine, settings):
    saved = [create_saved(engine, name, "intro", card(pictures=[OTHER], color=color))
             for name, color in (("A", "#112233"), ("B", "#445566"))]
    paths = [saved_sample(engine, settings, "c1", item.id) for item in saved]
    built_in = bumper_suggest.preset_sample(engine, settings, "c1", "foto_penuh")
    again = saved_sample(engine, settings, "c1", saved[0].id)
    assert again == paths[0] and paths[0].name.startswith(f"sample_saved_{saved[0].id}_")
    assert all(path.is_file() for path in (*paths, built_in)) and len({*paths, built_in}) == 3


def test_a_video_has_no_sample(engine, settings):
    saved = create_saved(engine, "Video", "intro", video())
    refused(lambda: saved_sample(engine, settings, "c1", saved.id), "NOT_FOUND")


def test_a_clip_deleted_meanwhile_leaves_no_folder(engine, settings, monkeypatch):
    saved = create_saved(engine, "A", "intro", card(pictures=[OTHER]))
    folder, make = bumper_dir(read_clip(engine), settings), bumper_suggest.make_sample

    def delete_first(*args, **kwargs):
        with Session(engine) as session:
            session.delete(session.get(Clip, "c1"))
            session.commit()
        shutil.rmtree(folder.parent, ignore_errors=True)
        return make(*args, **kwargs)

    monkeypatch.setattr(bumper_suggest, "make_sample", delete_first)
    with contextlib.suppress(AppError):
        saved_sample(engine, settings, "c1", saved.id)
    assert not folder.parent.exists()
