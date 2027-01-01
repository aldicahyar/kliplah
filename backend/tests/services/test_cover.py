"""V22: making a cover from a clip: keys, cached files, missing sources and leftovers."""
import subprocess
from functools import partial
from pathlib import Path

import pytest
from sqlmodel import Session

from app.core.errors import AppError
from app.db.tables import Clip, Project
from app.domain.cover import CardCoverSpec, ClassicCoverSpec, normalize_cover, parse_cover
from app.domain.render_spec import cover_dir
from app.domain.style import default_style, effective_style
from app.pipeline import bumper_card, bumper_scenes, cover_image
from app.pipeline.bumper_scenes.types import CardScene, Layer, PicturePlace
from app.pipeline.person_cutout import NoPersonFound
from app.pipeline.text_box import BoxRect
from app.services import bumper as bumper_svc
from app.services import cover as cover_svc
from app.services.cover import CoverUnavailable, cover_for_render, cover_inputs, cover_key, make_cover, preview_cover, saved_cover
from app.api.schemas_cover import CoverPreviewOut
from tests.cover_world import FRAME, LAYOUT, FakeFfmpeg, add_cover_clip, change_row, install_ffmpeg, probe


@pytest.fixture
def ffmpeg(monkeypatch) -> FakeFfmpeg:
    return install_ffmpeg(monkeypatch)


@pytest.fixture
def world(engine, settings, ffmpeg):
    add_cover_clip(engine, settings)


@pytest.fixture
def change(engine, world):
    """Change columns of the clip or the project."""
    return partial(change_row, engine)


@pytest.fixture
def make(engine, settings, world):
    """Compose the clip's cover with a few fields changed, without saving it."""
    def run(*, preview: bool = True, base: dict | None = None, **values):
        with Session(engine) as s:
            clip = s.get(Clip, "c1")
            stored = clip.cover or normalize_cover({"base": FRAME})
            spec = ClassicCoverSpec.model_validate({**stored, **values, "base": {**stored["base"], **(base or {})}})
            inputs = cover_inputs(s, settings, clip, spec)
        return make_cover(inputs, spec, preview=preview)

    return run


@pytest.fixture
def folder(settings, engine, world) -> Path:
    with Session(engine) as s:
        return cover_dir(s.get(Clip, "c1"), settings)


LOGO = {"logo": {"enabled": False, "asset_id": "logo1", "size": 200, "opacity": 0.9, "anchor": "top-right"}}


def test_same_cover_is_made_once(make, ffmpeg):
    first = make()
    assert len(ffmpeg.commands) == 2 and first.path.is_file()
    assert make() == first
    assert len(ffmpeg.commands) == 2


def test_new_text_reuses_the_frame(make, ffmpeg):
    make()
    assert make(text="LAIN").path != make().path
    assert ffmpeg.seeks == [("source.mp4", "12")]


@pytest.mark.parametrize("change_", [
    {"text": "LAIN"}, {"small_text": "ep. 12"}, {"dim": 40}, {"layout": "atas"}, {"font_family": "Bebas Neue"},
    {"uppercase": False}, {"accent_color": "#FFCC00", "accent_word": 1}, {"show_source_label": True},
    {"show_logo": True}, {"base": {"x": 0.1}}, {"base": {"focus_y": 0.1}}, {"base": {"zoom": 1.5}},
    {"base": {"source_t": 13.0}}, {"base": {"face": {"x0": 0.7, "y0": 0.1, "x1": 0.8, "y1": 0.3}}},
])
def test_key_follows_what_is_drawn(make, change, change_):
    change(style_override=LOGO, source_label_on=False)
    before = make()
    assert make(**change_).key != before.key


def test_key_ignores_what_is_not_drawn(make, change):
    before = make()
    assert make(first_frame=True).key == before.key
    assert make(show_logo=True).key == before.key  # the clip has no logo picture
    change(style_override={**LOGO, "source_label": {"color": "#FF0000"}})
    assert make().key == before.key
    shown = make(show_source_label=True)
    change(style_override={**LOGO, "source_label": {
        "color": "#FF0000", "timing": "custom", "start": 1.0, "end": 2.0, "x": 0.4, "y": 0.4,
        "animation": {"in": "typewriter", "out": "fade"}}})
    assert make(show_source_label=True).key == shown.key


def test_key_follows_the_clip(make, change):
    keys = [make(show_source_label=True, show_logo=True).key]
    for model, values in (
        (Clip, {"aspect": "1:1"}),
        (Project, {"source_name": "Ani"}),
        (Clip, {"style_override": LOGO}),
        (Clip, {"style_override": {**LOGO, "source_label": {"color": "#FF0000"}}}),
        (Clip, {"style_override": {**LOGO, "color_filter": {"contrast": 40}}}),
    ):
        change(model, **values)
        keys.append(make(show_source_label=True, show_logo=True).key)
    assert len(set(keys)) == len(keys)


def test_preview_and_full_size_are_apart(make):
    small, full = make(preview=True), make(preview=False)
    assert small.key != full.key
    assert (small.path.name, full.path.name) == (f"preview_{small.key}.jpg", f"final_{full.key}.jpg")
    assert len(small.key) == 16


def test_position_in_use_is_reported(make):
    face = {"x0": 0.65, "y0": 0.3, "x1": 0.75, "y1": 0.5}
    found = make(base={"face": face})
    assert (found.x, found.focus_y, found.can_move_x, found.can_move_y) == (0.7927, 0.5, True, False)
    moved = make(base={"face": face, "x": 0.1, "zoom": 2.0})
    assert (moved.x, moved.focus_y, moved.can_move_x, moved.can_move_y) == (0.1, 0.38, True, True)


def test_text_over_the_face_is_reported(make):
    face = {"x0": 0.65, "y0": 0.1, "x1": 0.75, "y1": 0.3}
    assert make(layout="atas", base={"face": face}).covers_face is True
    assert make(layout="bawah", base={"face": face}).covers_face is False


def test_ranged_project_uses_its_own_file(make, change, ffmpeg, settings):
    project_dir = settings.data_dir / "projects" / "p1"
    for name in ("source_r0.mp4", "source_r1.mp4"):
        (project_dir / name).write_bytes(b"video")
    change(Project, ranges=[[5.0, 25.0], [35.0, 50.0]])
    make(base={"source_t": 41.0})
    assert ffmpeg.seeks == [("source_r1.mp4", "6")]


def test_filter_of_the_moment(make, change, ffmpeg):
    off = {"start": 10.0, "end": 15.0, "piece_index": 1, "color": {"mode": "none"}, **LAYOUT}
    change(style_override={"color_filter": {"contrast": 40}},
           layout_segments=[{"start": 0.0, "end": 10.0, "piece_index": 0, **LAYOUT}, off])
    make()
    make(base={"source_t": 41.0})
    with_filter, without = [command for command in ffmpeg.commands if "-ss" in command]
    assert "lutyuv" in " ".join(with_filter) and "lutyuv" not in " ".join(without)


def test_own_picture_has_no_filter(engine, make, change, ffmpeg):
    change(style_override={"color_filter": {"contrast": 40}},
           cover=normalize_cover({"base": {"kind": "asset", "asset_id": "g1"}}))
    image = make()
    assert ffmpeg.seeks == [] and "lutyuv" not in " ".join(ffmpeg.commands[0])
    assert (image.x, image.focus_y) == (0.5, 0.5)


def test_missing_own_picture(make, change, settings):
    change(cover=normalize_cover({"base": {"kind": "asset", "asset_id": "g1"}}))
    (settings.data_dir / "assets" / "g1.png").unlink()
    with pytest.raises(AppError) as exc:
        make()
    assert exc.value.message == "Gambar sampul tidak ditemukan; unggah ulang."


def test_a_logo_is_not_an_own_picture(make, change):
    change(cover=normalize_cover({"base": {"kind": "asset", "asset_id": "logo1"}}))
    with pytest.raises(AppError) as exc:
        make()
    assert exc.value.message == "Gambar sampul tidak ditemukan; unggah ulang."


def test_the_frame_on_screen_is_taken(make, ffmpeg, monkeypatch):
    def probe_25_fps(path):
        info = probe(path)
        return {**info, "streams": [{**info["streams"][0], "avg_frame_rate": "25/1"}]}

    monkeypatch.setattr(cover_svc, "_probe", probe_25_fps)
    make()
    make(base={"source_t": 10.0})
    assert [t for _, t in ffmpeg.seeks] == ["11.961", "10"]


def test_a_frame_from_hdr_is_converted(make, monkeypatch):
    commands = []
    real = cover_svc.frame_command
    monkeypatch.setattr(cover_svc, "frame_command", lambda *args, **options: commands.append(
        real(*args, **options)) or commands[-1])
    monkeypatch.setattr(cover_svc, "_probe", lambda path: {
        **probe(path), "streams": [{**probe(path)["streams"][0], "color_transfer": "smpte2084"}]})
    make()
    assert "tonemap" in " ".join(commands[0])


def _prune_when_reused(monkeypatch, prefix: str) -> None:
    """Another request removes the file right after it was found."""
    def utime(path, *_args, **_options):
        if Path(path).name.startswith(prefix):
            Path(path).unlink()
            raise FileNotFoundError(path)

    monkeypatch.setattr(cover_svc.os, "utime", utime)


def test_picture_pruned_by_another_request_is_made_again(make, monkeypatch):
    make()
    _prune_when_reused(monkeypatch, "preview")
    assert make().path.stat().st_size > 0


def test_base_pruned_by_another_request_leaves_no_empty_file(make, folder, monkeypatch):
    make()
    _prune_when_reused(monkeypatch, "base")
    with pytest.raises(AppError):
        make(text="LAIN")
    assert all(path.stat().st_size > 0 for path in folder.iterdir())


@pytest.mark.parametrize("first_frame", [False, True])
def test_unreadable_logo_stops_only_a_video_that_shows_the_cover(engine, settings, change, caplog, first_frame):
    cover = normalize_cover({"base": FRAME, "show_logo": True, "first_frame": first_frame})
    change(style_override=LOGO, cover=cover)
    (settings.data_dir / "assets" / "logo1.png").write_bytes(b"")
    with Session(engine) as s:
        clip = s.get(Clip, "c1")
        if first_frame:
            with pytest.raises(AppError):
                cover_for_render(s, settings, clip)
        else:
            assert cover_for_render(s, settings, clip) is None
            assert "dirender tanpa sampul" in caplog.text


def test_deleted_source(make, settings):
    make()
    (settings.data_dir / "projects" / "p1" / "source.mp4").unlink()
    assert make(text="TETAP BISA").path.is_file()
    with pytest.raises(AppError) as exc:
        make(base={"source_t": 13.0})
    assert (exc.value.code, exc.value.message) == ("INVALID_STATE", "Video sumber sudah dihapus")


@pytest.mark.parametrize("columns, message", [
    ({"cover": None}, "Klip ini belum punya sampul."),
    ({"pieces": [{"project_id": "p1", "start": 14.0, "end": 20.0}]},
     "Momen sampul sudah terpangkas dari klip. Pilih frame lagi."),
])
def test_cover_that_cannot_be_made(engine, settings, change, columns, message):
    change(**columns)
    with pytest.raises(CoverUnavailable) as exc:
        saved_cover(engine, settings, "c1")
    assert (exc.value.code, exc.value.status, exc.value.message) == ("INVALID_STATE", 409, message)


def test_saved_cover_is_full_size(engine, settings, world):
    assert saved_cover(engine, settings, "c1").path.name.startswith("final_")


def test_logo_of_a_clip_that_hides_it(make, change, ffmpeg):
    change(style_override=LOGO)
    make(show_logo=True)
    assert "logo1.png" in " ".join(ffmpeg.commands[-1])


def test_missing_logo_file_is_left_out(make, change, ffmpeg, settings):
    change(style_override=LOGO)
    (settings.data_dir / "assets" / "logo1.png").unlink()
    make(show_logo=True)
    assert "logo1.png" not in " ".join(ffmpeg.commands[-1])


def test_compilation_has_no_label(make, change):
    unlabelled = make().key
    assert make(show_source_label=True).key != unlabelled
    change(project_id=None, kind="compilation", style=default_style())
    assert make(show_source_label=True).key == make().key


def test_empty_moment_steps_back(make, ffmpeg):
    ffmpeg.empty = {"12", "11.5"}
    make()
    assert [t for _, t in ffmpeg.seeks] == ["12", "11.5", "10"]


def test_moment_without_any_picture(make, ffmpeg, folder):
    ffmpeg.empty = {"12", "11.5", "10"}
    with pytest.raises(AppError) as exc:
        make()
    assert exc.value.message == "Momen ini tidak punya gambar. Pilih frame lain."
    assert list(folder.iterdir()) == []


def test_never_steps_back_before_the_video(make, change, ffmpeg):
    change(pieces=[{"project_id": "p1", "start": 0.0, "end": 8.0}])
    ffmpeg.empty = {"0.3", "0"}
    with pytest.raises(AppError):
        make(base={"source_t": 0.3})
    assert [t for _, t in ffmpeg.seeks] == ["0.3", "0"]


def _names(folder: Path, prefix: str) -> set[str]:
    return {path.name for path in folder.glob(f"{prefix}_*")}


def test_saved_base_is_never_pruned(engine, settings, make, folder, change):
    (saved,) = _names(make().path.parent, "base")
    for i in range(8):
        make(base={"source_t": 13.0 + i * 0.5})
        assert saved in _names(folder, "base")
    assert len(_names(folder, "base")) <= 8  # the saved one, the one in use and six more
    (settings.data_dir / "projects" / "p1" / "source.mp4").unlink()
    assert make(text="MASIH BISA").path.is_file()


def test_leftovers_are_limited(make, folder):
    for i in range(8):
        make(text=f"KE {i}")
        make(text=f"KE {i}", preview=False)
    assert (len(_names(folder, "preview")), len(_names(folder, "final"))) == (4, 2)
    assert {path.name.split("_")[0] for path in folder.iterdir()} == {"base", "preview", "final"}


def test_failed_compose_leaves_no_files(make, ffmpeg, folder, monkeypatch):
    make()
    before = {path.name for path in folder.iterdir()}

    def fail(command, **_options):
        raise subprocess.CalledProcessError(1, command, stderr="rusak")

    monkeypatch.setattr(cover_image.subprocess, "run", fail)
    with pytest.raises(AppError) as exc:
        make(text="GAGAL")
    assert exc.value.message == "Sampul gagal dibuat. Coba lagi."
    assert {path.name for path in folder.iterdir()} == before


def test_key_can_be_read_without_making_anything(engine, settings, world, ffmpeg):
    with Session(engine) as s:
        clip = s.get(Clip, "c1")
        spec = parse_cover(clip.cover)
        inputs = cover_inputs(s, settings, clip, spec)
    assert ffmpeg.commands == []
    assert cover_key(inputs, spec, preview=False) == saved_cover(engine, settings, "c1").key


def test_effective_style_is_used(make, change):
    """The project's style and the clip's own changes both reach the cover."""
    before = make(show_source_label=True).key
    change(Project, style=effective_style(default_style(), {"source_label": {"color": "#00FF00"}}))
    after = make(show_source_label=True).key
    change(style_override={"source_label": {"color": "#0000FF"}})
    assert len({before, after, make(show_source_label=True).key}) == 3


def _mock_card_pipeline(monkeypatch, *, place: PicturePlace | None = None, covers_face: bool = False):
    calls: dict[str, list] = {"load": [], "build": [], "write": [], "still": []}
    layers = ()
    if place is not None:
        import numpy as np

        layers = (Layer(picture=np.zeros((10, 10, 3), np.uint8), x=0.0, y=0.0, source=place),)
    text_rect = BoxRect(0, 0, 100, 100) if covers_face else None
    faces = (BoxRect(0, 0, 100, 100),) if covers_face else ()
    scene = CardScene(layers=layers, text_ass=None, text_rect=text_rect, faces=faces)

    def fake_load(inputs, *, need_person=True):
        calls["load"].append((inputs, need_person))
        return object()

    def fake_build(card_input):
        calls["build"].append(card_input)
        return scene

    def fake_write(built, work):
        calls["write"].append((built, work))
        return object()

    def fake_still(files, canvas, at, out, out_size):
        calls["still"].append((files, canvas, at, out, out_size))
        return ["ffmpeg", "-y", str(out)]

    monkeypatch.setattr(bumper_svc, "load_card", fake_load)
    monkeypatch.setattr(bumper_scenes, "build_scene", fake_build)
    monkeypatch.setattr(bumper_card, "write_scene", fake_write)
    monkeypatch.setattr(bumper_card, "still_command", fake_still)
    return calls


def test_preview_card_cover_returns_pictures_and_caches_facts(engine, settings, world, ffmpeg, folder, monkeypatch):
    place = PicturePlace(index=0, x=0.25, focus_y=0.75, can_move_x=True, can_move_y=False)
    calls = _mock_card_pipeline(monkeypatch, place=place, covers_face=True)
    spec = CardCoverSpec.model_validate({"kind": "kartu", "preset": "foto_penuh", "pictures": [FRAME], "text": "HALO"})

    first = preview_cover(engine, settings, "c1", spec)
    assert (first.path.parent, first.path.name) == (folder, f"preview_{first.key}.jpg")
    assert first.path.is_file() and first.path.with_suffix(".json").is_file()
    assert (first.covers_face, first.pictures) == (True, (place,))
    assert (first.x, first.focus_y, first.can_move_x, first.can_move_y) == (0.25, 0.75, True, False)
    assert len(calls["load"]) == 1 and calls["load"][0][1] is True
    assert len(ffmpeg.commands) == 1

    second = preview_cover(engine, settings, "c1", spec)
    assert second == first
    assert len(calls["load"]) == 1 and len(calls["build"]) == 1 and len(calls["write"]) == 1
    assert len(calls["still"]) == 1 and len(ffmpeg.commands) == 1


def test_preview_card_cover_without_pictures_uses_centered_legacy_coords(engine, settings, world, ffmpeg, monkeypatch):
    _mock_card_pipeline(monkeypatch, place=None, covers_face=False)
    spec = CardCoverSpec.model_validate({"kind": "kartu", "preset": "polos_warna", "pictures": [], "text": "HALO"})

    image = preview_cover(engine, settings, "c1", spec)
    assert image.pictures == ()
    assert (image.x, image.focus_y, image.can_move_x, image.can_move_y) == (0.5, 0.5, False, False)


def test_preview_classic_cover_returns_empty_pictures(engine, settings, world, ffmpeg):
    spec = ClassicCoverSpec.model_validate({"base": FRAME, "text": "PIKIR TIGA KALI"})
    image = preview_cover(engine, settings, "c1", spec)
    assert image.pictures == ()
    assert (image.x, image.focus_y, image.can_move_x, image.can_move_y) == (0.5, 0.5, True, False)
    out = CoverPreviewOut(
        url=f"/api/clips/c1/cover/preview/{image.key}",
        text_covers_face=image.covers_face,
        x=image.x,
        focus_y=image.focus_y,
        can_move_x=image.can_move_x,
        can_move_y=image.can_move_y,
    )
    assert out.pictures == []


def test_card_cover_key_ignores_first_frame(engine, settings, world):
    from app.services.cover_card import card_cover_inputs, card_cover_key

    off = CardCoverSpec.model_validate({"kind": "kartu", "preset": "polos_warna", "pictures": [], "first_frame": False})
    on = off.model_copy(update={"first_frame": True})
    with Session(engine) as s:
        clip = s.get(Clip, "c1")
        key_off = card_cover_key(card_cover_inputs(s, settings, clip, off), off, preview=True)
        key_on = card_cover_key(card_cover_inputs(s, settings, clip, on), on, preview=True)
    assert key_off == key_on and len(key_off) == 16


@pytest.mark.parametrize("first_frame", [False, True])
def test_card_cover_for_render_respects_first_frame_on_no_person(
    engine, settings, change, caplog, monkeypatch, first_frame
):
    card = normalize_cover(
        {"kind": "kartu", "preset": "stiker_orang", "pictures": [FRAME], "text": "HALO", "first_frame": first_frame}
    )
    change(cover=card)

    def missing_person(_inputs, *, need_person=True):
        raise NoPersonFound()

    monkeypatch.setattr(bumper_svc, "load_card", missing_person)
    with Session(engine) as s:
        clip = s.get(Clip, "c1")
        if first_frame:
            with pytest.raises(NoPersonFound):
                cover_for_render(s, settings, clip)
        else:
            assert cover_for_render(s, settings, clip) is None
            assert "dirender tanpa sampul" in caplog.text


def test_saved_cover_uses_full_canvas_size(engine, settings, change, ffmpeg, monkeypatch):
    place = PicturePlace(index=0, x=0.4, focus_y=0.6, can_move_x=True, can_move_y=True)
    calls = _mock_card_pipeline(monkeypatch, place=place)
    change(cover=normalize_cover({"kind": "kartu", "preset": "foto_penuh", "pictures": [FRAME], "text": "HALO"}))

    image = saved_cover(engine, settings, "c1")
    assert image.path.name == f"final_{image.key}.jpg"
    assert image.path.with_suffix(".json").is_file()
    assert calls["still"][0][4] == (1080, 1920)


def test_card_cover_prunes_jpg_and_json(engine, settings, world, ffmpeg, folder, monkeypatch):
    _mock_card_pipeline(monkeypatch, place=None)
    for i in range(6):
        spec = CardCoverSpec.model_validate({"kind": "kartu", "preset": "polos_warna", "pictures": [], "text": f"T{i}"})
        preview_cover(engine, settings, "c1", spec)
    assert len(list(folder.glob("preview_*.jpg"))) == 4
    assert len(list(folder.glob("preview_*.json"))) == 4


def test_classic_cover_with_free_crop_updates_key_and_passes_pixel_rect(make, monkeypatch):
    from app.domain.framing import PixelRect

    seen: list[PixelRect | None] = []
    real_compose = cover_svc.compose_command

    def spy(inp, out):
        seen.append(inp.free_crop)
        return real_compose(inp, out)

    monkeypatch.setattr(cover_svc, "compose_command", spy)
    plain = make(text="TANPA CROP")
    explicit_none = make(text="TANPA CROP", base={"crop": None})
    assert explicit_none.key == plain.key
    assert seen[-1] is None

    crop_a = {"x0": 0.25, "y0": 0.25, "x1": 0.75, "y1": 0.75}
    crop_b = {"x0": 0.1, "y0": 0.2, "x1": 0.6, "y1": 0.7}
    face = {"x0": 0.4, "y0": 0.1, "x1": 0.6, "y1": 0.3}
    first = make(text="TANPA CROP", base={"crop": crop_a, "face": face})
    second = make(text="TANPA CROP", base={"crop": crop_b, "face": face})

    assert first.key != plain.key and second.key != first.key
    assert seen[-2] == PixelRect(960, 540, 480, 270)
    assert seen[-1] == PixelRect(960, 540, 192, 216)
    assert (first.covers_face, first.x, first.focus_y, first.can_move_x, first.can_move_y) == (
        False, 0.5, 0.5, False, False,
    )
