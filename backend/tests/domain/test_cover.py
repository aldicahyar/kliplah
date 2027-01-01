"""V22: what a clip's cover may contain, which moment it shows and where its picture is cut."""
import json
import math
from types import SimpleNamespace

import pytest
from pydantic import TypeAdapter, ValidationError

from app.core.config import REPO_DIR
from app.core.errors import AppError
from app.domain.bumper import DEFAULTS as BUMPER_DEFAULTS
from app.domain.canvas import CANVASES
from app.domain.cover import (
    AssetBase,
    CardCoverSpec,
    ClassicCoverSpec,
    CoverFace,
    CoverMoment,
    CoverSpec,
    CropRect,
    FrameBase,
    card_cover_to_bumper,
    changes_cover_in_video,
    cover_crop,
    cover_in_video,
    cover_moment,
    cover_position,
    cover_state,
    crop_pixel_rect,
    layout_crop_rect,
    normalize_cover,
    output_moment,
    video_label_text,
)
from app.domain.framing import PixelRect, crop_window

TABLE = json.loads((REPO_DIR / "shared" / "cover.json").read_text(encoding="utf-8"))
BUMPER_TABLE = json.loads((REPO_DIR / "shared" / "bumper.json").read_text(encoding="utf-8"))
INTRO_PRESETS = [preset for preset in BUMPER_TABLE["presets"] if "intro" in preset["positions"]]
OUTRO_ONLY_PRESETS = [preset["id"] for preset in BUMPER_TABLE["presets"] if preset["positions"] == ["outro"]]
CASES = json.loads((REPO_DIR / "shared" / "cover_cases.json").read_text(encoding="utf-8"))["cases"]
FRAME = {"kind": "frame", "project_id": "p", "source_t": 12.0}
CARD = {"kind": "kartu", "preset": "foto_penuh", "pictures": [FRAME]}
PIECES = [{"project_id": "p", "start": 10.0, "end": 20.0}, {"project_id": "p", "start": 40.0, "end": 45.0}]
PORTRAIT, WIDE = CANVASES["9:16"], CANVASES["16:9"]


def frame(source_t: float, **values) -> FrameBase:
    return FrameBase(**{**FRAME, "source_t": source_t, **values})


def face_at(x: float, y: float) -> CoverFace:
    return CoverFace(x0=x - 0.05, y0=y - 0.1, x1=x + 0.05, y1=y + 0.1)


def test_defaults_come_from_the_shared_table():
    cover = normalize_cover({"base": FRAME})
    assert {k: v for k, v in cover.items() if k != "base"} == TABLE["defaults"]
    assert cover["base"] == {**FRAME, "x": None, "focus_y": None, "zoom": 1.0, "face": None}
    assert normalize_cover(cover) == cover
    assert normalize_cover(None) is None


@pytest.mark.parametrize("patch", [
    {"text": "a" * 41}, {"small_text": "a" * 51}, {"dim": 61}, {"dim": -1}, {"dim": True}, {"layout": "tengah"},
    {"font_family": "Bangers"}, {"accent_color": "merah"}, {"accent_word": -1}, {"warna": 1}, {"text": None},
])
def test_bad_values_are_refused(patch):
    with pytest.raises(ValidationError):
        normalize_cover({"base": FRAME, **patch})


@pytest.mark.parametrize("patch", [
    {"zoom": 3.1}, {"zoom": 0.9}, {"zoom": True}, {"x": 1.1}, {"x": -0.1}, {"focus_y": math.inf}, {"source_t": -1},
    {"source_t": math.nan}, {"source_t": math.inf}, {"source_t": True}, {"project_id": ""}, {"kind": "video"}, {"warna": 1},
    {"face": {"x0": 0.5, "y0": 0.1, "x1": 0.5, "y1": 0.4}}, {"face": {"x0": 0.1, "y0": 0.1, "x1": 1.2, "y1": 0.4}},
])
def test_bad_base_is_refused(patch):
    with pytest.raises(ValidationError):
        normalize_cover({"base": {**FRAME, **patch}})


def test_cover_needs_a_base():
    with pytest.raises(ValidationError):
        normalize_cover({"text": "HALO"})


def test_spaces_and_line_breaks_are_tidied():
    cover = normalize_cover({"base": FRAME, "text": " PIKIR \n TIGA  KALI ", "small_text": "a" + " " * 60 + "b"})
    assert (cover["text"], cover["small_text"]) == ("PIKIR TIGA KALI", "a b")


@pytest.mark.parametrize("case", CASES, ids=[case["name"] for case in CASES])
def test_state_matches_the_shared_cases(case):
    assert cover_state(case["cover"], case["pieces"]) == case["state"]


def test_moment_near_the_end_moves_inside():
    assert cover_moment(frame(20.0), PIECES) == CoverMoment(0, 19.9, 9.9)
    assert cover_moment(frame(41.0), PIECES) == CoverMoment(1, 41.0, 11.0)
    assert cover_moment(frame(30.0), PIECES) is None
    assert cover_moment(frame(10.03), [{"project_id": "p", "start": 10.0, "end": 10.05}]) == CoverMoment(0, 10.0, 0.0)


def test_moment_on_a_cut_belongs_to_the_piece_that_starts_there():
    pieces = [{"project_id": "p", "start": 10.0, "end": 20.0}, {"project_id": "p", "start": 20.0, "end": 30.0}]
    assert cover_moment(frame(20.0), pieces) == CoverMoment(1, 20.0, 10.0)


def test_output_moment():
    assert output_moment(0.0, PIECES) == ("p", 10.0)
    assert output_moment(10.5, PIECES) == ("p", 40.5)
    assert output_moment(99.0, PIECES) == ("p", 45.0)
    with pytest.raises(AppError):
        output_moment(0.0, [])


@pytest.mark.parametrize("canvas, size, face, zoom, expected", [
    (PORTRAIT, (1920, 1080), (0.7, 0.4), 1.0, (0.7927, 0.5)),  # as high as the source: no room to move up or down
    (PORTRAIT, (1920, 1080), (0.7, 0.4), 2.0, (0.7376, 0.38)),
    (WIDE, (1080, 1920), (0.5, 0.3), 1.0, (0.5, 0.2444)),
    (PORTRAIT, (1920, 1080), (0.95, 0.4), 1.0, (1.0, 0.5)),  # a face at the edge stops at the edge of the picture
])
def test_automatic_position_puts_the_face_in_the_middle(canvas, size, face, zoom, expected):
    assert cover_position(frame(12.0, face=face_at(*face), zoom=zoom), *size, canvas) == expected


def test_automatic_position_follows_the_ratio():
    base = frame(12.0, face=face_at(0.5, 0.3))
    for canvas in (PORTRAIT, WIDE):
        rect = cover_crop(base, 1080, 1920, canvas)
        assert rect.y <= 0.2 * 1920 and rect.y + rect.h >= 0.4 * 1920


@pytest.mark.parametrize("position, left, top", [(0.0, 0, 0), (1.0, 1920 - 304, 1080 - 540)])
def test_position_reaches_both_edges(position, left, top):
    rect = cover_crop(frame(12.0, x=position, focus_y=position, zoom=2.0), 1920, 1080, PORTRAIT)
    assert (rect.w, rect.h, rect.x, rect.y) == (304, 540, left, top)


def test_one_axis_can_be_set_alone():
    base = frame(12.0, x=0.1, zoom=2.0, face=face_at(0.7, 0.4))
    assert cover_position(base, 1920, 1080, PORTRAIT) == (0.1, 0.38)


def test_no_face_is_centred():
    assert cover_position(frame(12.0), 1920, 1080, PORTRAIT) == (0.5, 0.5)
    assert cover_position(AssetBase(kind="asset", asset_id="a"), 1920, 1080, PORTRAIT) == (0.5, 0.5)


def _cover(**values) -> dict:
    return normalize_cover({"base": FRAME, **values})


def test_only_covers_in_the_video_change_it():
    off, on = _cover(), _cover(first_frame=True)
    assert (cover_in_video(None), cover_in_video(off), cover_in_video(on)) == (False, False, True)
    assert not changes_cover_in_video(None, off)
    assert not changes_cover_in_video(off, _cover(dim=40))
    assert not changes_cover_in_video(on, _cover(first_frame=True))
    assert changes_cover_in_video(on, None)
    assert changes_cover_in_video(off, on)
    assert changes_cover_in_video(on, _cover(first_frame=True, dim=40))


@pytest.mark.parametrize("on_video, cover, expected", [
    (True, None, "YT: Budi"),
    (False, _cover(first_frame=True, show_source_label=True), "YT: Budi"),
    (False, _cover(first_frame=True), ""),
    (False, _cover(show_source_label=True), ""),
    (False, None, ""),
])
def test_label_seen_in_the_video(on_video, cover, expected):
    project = SimpleNamespace(source_type="youtube", channel="Budi", source_platform=None, source_name=None,
                              file_source_platform=None, file_source_name=None)
    clip = SimpleNamespace(source_label_on=on_video, source_credit_on=False, cover=cover)
    assert video_label_text(clip, project) == expected
    assert video_label_text(clip, None) == ""


def test_legacy_classic_dict_validates_without_kind():
    adapter = TypeAdapter(CoverSpec)
    spec = adapter.validate_python({"base": FRAME})
    assert isinstance(spec, ClassicCoverSpec)
    dumped = normalize_cover({"base": FRAME})
    assert "kind" not in dumped


@pytest.mark.parametrize("preset", INTRO_PRESETS, ids=[preset["id"] for preset in INTRO_PRESETS])
def test_card_cover_accepts_every_intro_preset(preset):
    raw = {"kind": "kartu", "preset": preset["id"], "pictures": [FRAME] * preset["pictures"]}
    spec = TypeAdapter(CoverSpec).validate_python(raw)
    assert isinstance(spec, CardCoverSpec)
    dumped = normalize_cover(raw)
    assert dumped["kind"] == "kartu"
    assert dumped["preset"] == preset["id"]
    assert dumped["first_frame"] is False
    assert normalize_cover(dumped) == dumped


@pytest.mark.parametrize("preset_id", OUTRO_ONLY_PRESETS)
def test_card_cover_rejects_outro_only_presets(preset_id):
    needed = next(preset["pictures"] for preset in BUMPER_TABLE["presets"] if preset["id"] == preset_id)
    with pytest.raises(ValidationError):
        normalize_cover({"kind": "kartu", "preset": preset_id, "pictures": [FRAME] * needed})


@pytest.mark.parametrize("preset_id, pictures", [
    ("tiga_momen", [FRAME]),
    ("polos_warna", [FRAME]),
    ("foto_penuh", []),
    ("foto_penuh", [FRAME, FRAME]),
])
def test_card_cover_rejects_wrong_picture_count(preset_id, pictures):
    with pytest.raises(ValidationError):
        normalize_cover({"kind": "kartu", "preset": preset_id, "pictures": pictures})


@pytest.mark.parametrize("extra_field", [
    {"duration": 2.0},
    {"transition": "fade"},
    {"sound": None},
    {"sound": {"source": "builtin", "sound_id": "whoosh"}},
    {"kind": "video"},
    {"font_family": "Arial"},
])
def test_card_cover_rejects_bumper_only_and_bad_fields(extra_field):
    with pytest.raises(ValidationError):
        normalize_cover({**CARD, **extra_field})


def test_card_cover_state():
    plain = normalize_cover({"kind": "kartu", "preset": "polos_warna", "pictures": []})
    assert cover_state(plain, PIECES) == "ok"

    valid_multi = normalize_cover({
        "kind": "kartu", "preset": "tiga_momen",
        "pictures": [FRAME, {"kind": "frame", "project_id": "p", "source_t": 42.0}, {"kind": "asset", "asset_id": "a1"}],
    })
    assert cover_state(valid_multi, PIECES) == "ok"

    trimmed_multi = normalize_cover({
        "kind": "kartu", "preset": "tiga_momen",
        "pictures": [FRAME, {"kind": "frame", "project_id": "p", "source_t": 99.0}, {"kind": "asset", "asset_id": "a1"}],
    })
    assert cover_state(trimmed_multi, PIECES) == "needs_frame"
    assert cover_state(CardCoverSpec.model_validate(trimmed_multi), PIECES) == "needs_frame"


def test_card_cover_to_bumper_uses_intro_defaults_and_preserves_visuals():
    spec = CardCoverSpec(
        kind="kartu",
        preset="belah_dua",
        pictures=[
            FrameBase(kind="frame", project_id="p", source_t=12.0, x=0.2, zoom=1.5),
            AssetBase(kind="asset", asset_id="g1"),
        ],
        text="DUA SISI",
        small_text="Simak sampai habis",
        font_family="Bebas Neue",
        color="#112233",
        accent_color="#FFD21F",
        accent_word=1,
        show_logo=True,
        first_frame=True,
    )
    bumper = card_cover_to_bumper(spec)
    assert bumper.duration == BUMPER_DEFAULTS["duration"]["intro"]
    assert bumper.transition == BUMPER_DEFAULTS["transition"]
    assert bumper.sound is None
    assert bumper.kind == "kartu"
    assert bumper.preset == spec.preset
    assert bumper.pictures == spec.pictures
    assert bumper.text == spec.text
    assert bumper.small_text == spec.small_text
    assert bumper.font_family == spec.font_family
    assert bumper.color == spec.color
    assert bumper.accent_color == spec.accent_color
    assert bumper.accent_word == spec.accent_word
    assert bumper.show_logo == spec.show_logo


def test_cover_in_video_and_changes_across_classic_and_card():
    classic_off, classic_on = _cover(), _cover(first_frame=True)
    card_off = normalize_cover(CARD)
    card_on = normalize_cover({**CARD, "first_frame": True})
    assert (cover_in_video(card_off), cover_in_video(card_on)) == (False, True)
    assert not changes_cover_in_video(classic_off, card_off)
    assert changes_cover_in_video(classic_off, card_on)
    assert changes_cover_in_video(classic_on, card_off)
    assert changes_cover_in_video(classic_on, card_on)
    assert changes_cover_in_video(card_on, classic_on)


@pytest.mark.parametrize("on_video, expected", [(True, "YT: Budi"), (False, "")])
def test_video_label_text_handles_card_cover(on_video, expected):
    project = SimpleNamespace(source_type="youtube", channel="Budi", source_platform=None, source_name=None,
                              file_source_platform=None, file_source_name=None)
    clip = SimpleNamespace(
        source_label_on=on_video, source_credit_on=False, cover=normalize_cover({**CARD, "first_frame": True})
    )
    assert video_label_text(clip, project) == expected
    assert video_label_text(clip, None) == ""


def test_legacy_bases_without_crop_validate_as_none_and_keep_dump_shape():
    frame_base = FrameBase.model_validate(FRAME)
    asset_base = AssetBase.model_validate({"kind": "asset", "asset_id": "a1"})
    assert frame_base.crop is None
    assert asset_base.crop is None
    assert "crop" not in frame_base.model_dump(mode="json")
    assert "crop" not in asset_base.model_dump(mode="json")

    crop = {"x0": 0.5, "y0": 0.1, "x1": 0.85, "y1": 0.9}
    saved = normalize_cover({"base": {**FRAME, "crop": crop}})
    assert saved["base"]["crop"] == crop
    assert normalize_cover(saved) == saved


def test_crop_rect_accepts_valid_box():
    rect = CropRect.model_validate({"x0": 0.5, "y0": 0.1, "x1": 0.85, "y1": 0.9})
    assert (rect.x0, rect.y0, rect.x1, rect.y1) == (0.5, 0.1, 0.85, 0.9)


@pytest.mark.parametrize("raw", [
    {"x0": 0.5, "y0": 0.1, "x1": 0.5, "y1": 0.9},
    {"x0": 0.7, "y0": 0.1, "x1": 0.5, "y1": 0.9},
    {"x0": 0.1, "y0": 0.5, "x1": 0.8, "y1": 0.5},
    {"x0": 0.1, "y0": 0.8, "x1": 0.8, "y1": 0.3},
])
def test_crop_rect_rejects_empty_or_inverted_box_in_indonesian(raw):
    with pytest.raises(ValidationError, match="Area potong harus punya lebar dan tinggi."):
        CropRect.model_validate(raw)


@pytest.mark.parametrize("raw", [
    {"x0": -0.01, "y0": 0.1, "x1": 0.5, "y1": 0.9},
    {"x0": 0.1, "y0": 0.1, "x1": 1.01, "y1": 0.9},
    {"x0": 0.1, "y0": math.nan, "x1": 0.5, "y1": 0.9},
    {"x0": 0.1, "y0": 0.1, "x1": math.inf, "y1": 0.9},
    {"x0": False, "y0": 0.1, "x1": 0.5, "y1": 0.9},
    {"x0": 0.1, "y0": 0.1, "x1": 0.5, "y1": 0.9, "extra": 1},
])
def test_crop_rect_rejects_out_of_range_and_extra_fields(raw):
    with pytest.raises(ValidationError):
        CropRect.model_validate(raw)


@pytest.mark.parametrize("crop_raw, src_w, src_h, expected", [
    ({"x0": 0.5, "y0": 0.1, "x1": 0.85, "y1": 0.9}, 1920, 1080, PixelRect(w=672, h=864, x=960, y=108)),
    ({"x0": 0.0, "y0": 0.0, "x1": 1.0, "y1": 1.0}, 1920, 1080, PixelRect(w=1920, h=1080, x=0, y=0)),
    ({"x0": 0.9999, "y0": 0.9999, "x1": 1.0, "y1": 1.0}, 100, 100, PixelRect(w=1, h=1, x=99, y=99)),
    ({"x0": 0.0, "y0": 0.0, "x1": 0.0001, "y1": 0.0001}, 100, 100, PixelRect(w=1, h=1, x=0, y=0)),
    ({"x0": 0.5001, "y0": 0.5001, "x1": 0.5002, "y1": 0.5002}, 100, 100, PixelRect(w=1, h=1, x=50, y=50)),
])
def test_crop_pixel_rect_maps_and_clamps_inside_source(crop_raw, src_w, src_h, expected):
    assert crop_pixel_rect(CropRect.model_validate(crop_raw), src_w, src_h) == expected


def test_layout_crop_rect_follows_active_crop_segment():
    segment = {"layout": "face_crop", "params": {"x": 0.733, "zoom": 1.0}}
    rect = layout_crop_rect(segment, 1920, 1080, PORTRAIT)
    assert rect is not None
    assert rect.x0 > 0.45
    assert rect.x1 <= 1.0
    assert (rect.x0 + rect.x1) / 2 == pytest.approx(0.733, abs=0.002)
    assert crop_pixel_rect(rect, 1920, 1080) == crop_window(1920, 1080, PORTRAIT.width, PORTRAIT.height, 0.733, 1.0)

    gameplay = {"layout": "gameplay_full", "params": {"x": 0.733, "zoom": 1.5, "focus_y": 0.2}}
    zoomed = layout_crop_rect(gameplay, 1920, 1080, PORTRAIT)
    assert zoomed is not None
    assert zoomed.x1 - zoomed.x0 < rect.x1 - rect.x0
    assert zoomed.y1 - zoomed.y0 < 1.0
    assert crop_pixel_rect(zoomed, 1920, 1080) == crop_window(
        1920, 1080, PORTRAIT.width, PORTRAIT.height, 0.733, 1.5, 0.2
    )


@pytest.mark.parametrize("segment", [
    None,
    {"layout": "fit_blur", "params": {"y": 0.0, "scale": 1.0}},
    {"layout": "fit_solid", "params": {"y": -0.15, "scale": 1.0}},
    {"layout": "stack", "params": {}},
    {"layout": "unknown", "params": {}},
])
def test_layout_crop_rect_returns_none_for_non_crop_segments(segment):
    assert layout_crop_rect(segment, 1920, 1080, PORTRAIT) is None


def test_layout_crop_rect_handles_invalid_dimensions_and_defaults_bad_params():
    segment = {"layout": "face_crop", "params": {"x": "bad", "zoom": 0.5, "focus_y": math.inf}}
    rect = layout_crop_rect(segment, 1920, 1080, PORTRAIT)
    assert rect is not None
    assert crop_pixel_rect(rect, 1920, 1080) == crop_window(1920, 1080, PORTRAIT.width, PORTRAIT.height, 0.5, 1.0)
    assert layout_crop_rect({"layout": "face_crop", "params": {"x": 0.5}}, 0, 1080, PORTRAIT) is None
    assert layout_crop_rect({"layout": "face_crop", "params": {"x": 0.5}}, 1920, 0, PORTRAIT) is None
