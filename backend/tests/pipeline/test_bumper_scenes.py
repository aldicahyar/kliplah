"""V23: all 17 cards in all 8 shapes, with every kind of text."""
from dataclasses import replace

import cv2
import numpy as np
import pytest

from app.domain.bumper import presets
from app.domain.canvas import CANVASES
from app.domain.cover import CoverFace, CropRect
from app.domain.fonts import ass_font_spec
from app.domain.style import default_style
from app.pipeline import bumper_art as art
from app.pipeline.bumper_scenes import SCENES, build_scene, text_covers_face
from app.pipeline.bumper_scenes.common import photo, slot
from app.pipeline.caption_layout import cap_height
from app.pipeline.render_v2 import LogoInput
from app.pipeline.text_box import BoxRect
from tests.pipeline.bumper_world import TEXTS, card_input

ALL = [(preset, aspect) for preset in presets() for aspect in CANVASES]
LABEL = ("YT: Budi", default_style()["source_label"])


def layers(scene):
    return (*scene.layers, *scene.front_layers)


def test_every_preset_has_a_scene_and_every_scene_a_preset():
    assert set(SCENES) == set(presets())


def assert_usable(scene, canvas):
    first = scene.layers[0]
    assert (first.picture.shape, first.x, first.y) == ((canvas.height, canvas.width, 3), 0, 0)
    for layer in layers(scene):
        height, width = layer.picture.shape[:2]
        assert layer.picture.dtype == np.uint8
        assert layer.x < canvas.width and layer.y < canvas.height and layer.x + width > 0 and layer.y + height > 0
    if scene.text_rect is not None:
        rect, safe = scene.text_rect, canvas.safe_area_pct
        assert rect.x >= canvas.width * safe.left / 100 - 1 and rect.y >= canvas.height * safe.top / 100 - 1
        assert rect.x + rect.w <= canvas.width * (1 - safe.right / 100) + 1
        assert rect.y + rect.h <= canvas.height * (1 - safe.bottom / 100) + 1


@pytest.mark.parametrize("preset, aspect", ALL)
def test_every_kind_of_text_fits_and_leaves_the_face_free(preset, aspect):
    count = {}
    for name, values in TEXTS.items():
        scene = build_scene(card_input(preset, aspect, **values))
        assert_usable(scene, CANVASES[aspect])
        assert (scene.text_rect is None) == (name == "kosong")
        assert (scene.text_ass is None and scene.front_ass is None) == (name == "kosong")
        assert name == "satu_kata" or not text_covers_face(scene)
        count[name] = len(layers(scene))
    assert count["kosong"] <= count["biasa"]  # no empty band, panel or bubble
    assert_usable(build_scene(card_input(preset, aspect, face=False, **TEXTS["dua_teks"])), CANVASES[aspect])


def test_a_hidden_face_is_noticed():
    moved = card_input("foto_penuh", **TEXTS["biasa"])
    base = moved.spec.pictures[0].model_copy(update={"focus_y": 0.0})
    spec = moved.spec.model_copy(update={"pictures": [base]})
    assert text_covers_face(build_scene(type(moved)(**{**vars(moved), "spec": spec})))


@pytest.mark.parametrize("aspect", CANVASES)
def test_the_person_hides_little_of_the_text_behind(aspect):
    scene = build_scene(card_input("teks_belakang", aspect, **TEXTS["biasa"]))
    person = scene.front_layers[0]
    size = next(int(line.split(",")[2]) for line in scene.text_ass.splitlines() if line.startswith("Style: BumperMain"))
    hidden = scene.text_rect.y + scene.text_rect.h - person.y
    assert hidden <= 0.35 * cap_height("Anton", size) + 1


@pytest.mark.parametrize("duration, latest", [(1.0, 0.6), (2.0, 0.8), (3.0, 0.8)])
@pytest.mark.parametrize("preset", presets())
def test_movement_ends_early_enough_to_read(preset, duration, latest):
    scene = build_scene(card_input(preset, duration=duration, **TEXTS["dua_teks"]))
    for layer in layers(scene):
        slow_zoom = layer.motion.kind == "zoom" and layer.motion.duration == 0
        assert slow_zoom or layer.motion.delay + layer.motion.duration <= latest + 1e-6


@pytest.mark.parametrize("preset", presets())
def test_label_and_logo_only_when_given_and_beside_the_text(preset, tmp_path):
    path = tmp_path / "logo.png"
    cv2.imwrite(str(path), np.full((60, 120, 4), 255, np.uint8))
    logo = LogoInput(path=path, anchor="top_right", size=120)
    plain = build_scene(card_input(preset, **TEXTS["dua_teks"]))
    full = build_scene(card_input(preset, label=LABEL, logo=logo, **TEXTS["dua_teks"]))
    written = f"{full.text_ass}{full.front_ass}"
    assert "YT: Budi" in written and "YT: Budi" not in f"{plain.text_ass}{plain.front_ass}"
    assert len(layers(full)) == len(layers(plain)) + 1
    assert not text_covers_face(full)


def overlap(a: BoxRect, b: BoxRect) -> bool:
    return a.x < b.x + b.w and b.x < a.x + a.w and a.y < b.y + b.h and b.y < a.y + a.h


def written_capital(ass: str | None, style: str) -> float:
    """Height of a capital in ``style``, 0 when nothing is written in it."""
    line = next((line for line in (ass or "").splitlines() if line.startswith(f"Style: {style},")), None)
    if line is None:
        return 0.0
    _name, family, size, *_rest = line.split(",")
    return cap_height(FAMILIES[family.strip()], int(size))


FAMILIES = {ass_font_spec(family)[0]: family for row in presets().values() for family in (row.font_family, row.small_font)}


@pytest.mark.parametrize("preset, aspect", ALL)
def test_a_full_card_stays_readable(preset, aspect, tmp_path):
    path = tmp_path / "logo.png"
    cv2.imwrite(str(path), np.dstack([np.full((60, 160, 3), (1, 254, 1), np.uint8), np.full((60, 160), 255, np.uint8)]))
    logo = LogoInput(path=path, anchor="top_right", size=120)
    scene = build_scene(card_input(preset, aspect, label=LABEL, logo=logo, text="Pikir tiga kali ya dok",
                                   small_text="kata dokter muda"))
    main = written_capital(scene.text_ass, "BumperMain")
    small = max(written_capital(ass, "BumperSmall") for ass in (scene.text_ass, scene.front_ass))
    assert main >= small > 0
    shown = next(layer for layer in layers(scene) if tuple(layer.picture[0, 0][:3]) == (1, 254, 1))
    place = BoxRect(shown.x, shown.y, shown.picture.shape[1], shown.picture.shape[0])
    assert not any(overlap(place, face) for face in scene.faces)


def test_a_16_bit_logo_keeps_its_colors(tmp_path):
    path = tmp_path / "logo.png"
    deep = np.zeros((60, 120, 4), np.uint16)
    deep[...] = (0, 0, 65535, 65535)
    deep[:, :60, 3] = 0
    cv2.imwrite(str(path), deep)
    scene = build_scene(card_input("polos_warna", logo=LogoInput(path=path, anchor="top_right", size=120), text="Halo"))
    logo = scene.layers[-1].picture
    assert logo.dtype == np.uint8
    assert tuple(logo[5, -5]) == (0, 0, 255, 255) and logo[5, 5, 3] == 0


@pytest.mark.parametrize("preset", ["stiker_orang", "teks_belakang", "part_dua"])
def test_a_low_wide_cutout_does_not_become_enormous(preset):
    inp = card_input(preset, text="Halo")
    flat = np.zeros_like(inp.cutout)
    flat[1040:, :] = 1.0
    person = next(layer for layer in layers(build_scene(replace(inp, cutout=flat)))
                  if layer.picture.shape[2] == 4 and layer.motion.kind == "slide")
    assert person.picture.shape[1] <= 2 * inp.canvas.width


def test_a_strongly_enlarged_person_only_keeps_the_visible_columns():
    inp = card_input("stiker_orang", text="Halo")
    base = inp.spec.pictures[0].model_copy(update={"zoom": 3.0, "x": 0.3})
    zoomed = replace(inp, spec=inp.spec.model_copy(update={"pictures": [base]}))
    person = zoomed_layer = next(layer for layer in build_scene(zoomed).layers if layer.motion.kind == "slide")
    margin = 40
    assert person.x >= -margin and zoomed_layer.x + person.picture.shape[1] <= inp.canvas.width + margin
    # The body is 600 of 1920 columns wide around the middle; its left edge must stay where the zoom puts it.
    face = build_scene(zoomed).faces[0]
    assert face.x + face.w / 2 == pytest.approx(0.3 * inp.canvas.width, abs=3)


@pytest.mark.parametrize("aspect", ["9:16", "4:5", "1:1"])
@pytest.mark.parametrize("text", ["Bahkan ga cuma sampai", "Saya tidak pernah bilang begitu di sana"])
def test_the_bubble_makes_way_for_a_large_face(aspect, text):
    """Somebody who fills the frame leaves no room above the eyes, so the bubble goes below the chin."""
    close = {"x0": 0.4, "y0": 0.12, "x1": 0.6, "y1": 0.52}
    inp = card_input("kotak_pesan", aspect, text=text)
    picture = inp.spec.pictures[0].model_copy(update={"face": CoverFace.model_validate(close)})
    scene = build_scene(replace(inp, spec=inp.spec.model_copy(update={"pictures": [picture]})))
    assert not text_covers_face(scene)
    bubble, face = scene.layers[1], scene.faces[0]
    assert bubble.y >= face.y + face.h * 0.9 and bubble.y + bubble.picture.shape[0] <= 0.85 * inp.canvas.height


def test_photo_with_free_crop_uses_contain_with_blur_and_locks_pan(monkeypatch):
    inp = card_input("foto_penuh", text="Halo")
    crop = CropRect(x0=0.25, y0=0.2, x1=0.75, y1=0.7)
    base = inp.spec.pictures[0].model_copy(update={"crop": crop})
    cropped_inp = replace(inp, spec=inp.spec.model_copy(update={"pictures": [base]}))
    seen: list[tuple] = []
    real = art.contain_with_blur

    def spy(picture, rect, target_size):
        seen.append((picture.shape, rect, target_size))
        return real(picture, rect, target_size)

    monkeypatch.setattr(art, "contain_with_blur", spy)
    place = slot(cropped_inp.canvas, (0.0, 0.0, 1.0, 1.0), (0.33, 0.5, 0.29))
    layer, face = photo(cropped_inp, 0, place)

    assert len(seen) == 1
    assert seen[0][0] == (1080, 1920, 3)
    assert (seen[0][1].x, seen[0][1].y, seen[0][1].w, seen[0][1].h) == (480, 216, 960, 540)
    assert seen[0][2] == (place.w, place.h)
    assert face is None
    assert (layer.source.x, layer.source.focus_y, layer.source.can_move_x, layer.source.can_move_y) == (
        0.5, 0.5, False, False,
    )


@pytest.mark.parametrize("preset", ["polos_buram", "polaroid", "tonton_lengkap"])
def test_backdrop_presets_pre_crop_picture_before_blurring(preset, monkeypatch):
    inp = card_input(preset, text="Halo")
    crop = CropRect(x0=0.25, y0=0.25, x1=0.75, y1=0.75)
    base = inp.spec.pictures[0].model_copy(update={"crop": crop})
    marked = inp.pictures[0].copy()
    marked[270:810, 480:1440] = (10, 200, 30)
    cropped_inp = replace(inp, spec=inp.spec.model_copy(update={"pictures": [base]}), pictures=(marked,))
    seen: list[tuple] = []
    real = art.blurred_backdrop

    def spy(picture, size, brightness):
        seen.append((picture.shape, tuple(int(v) for v in picture[0, 0])))
        return real(picture, size, brightness)

    monkeypatch.setattr(art, "blurred_backdrop", spy)
    build_scene(cropped_inp)

    assert seen, f"Expected blurred_backdrop to be called for {preset}"
    # First call is _backdrop (polaroid and tonton_lengkap also call blurred_backdrop inside contain_with_blur).
    assert seen[0] == ((540, 960, 3), (10, 200, 30))
