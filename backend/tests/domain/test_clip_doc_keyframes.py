"""Tests for StickerKeyframe, StickerStyle.keyframes, and ZoomEffect pan validation (V15e Task 2)."""
import pytest
from pydantic import ValidationError

from app.domain.clip_doc import Overlay, StickerStyle, ZoomEffect, validate_effects
from app.core.errors import AppError


def _valid_kf(t: float = 0.0, **overrides) -> dict:
    base = {
        "t": t,
        "x": 0.5,
        "y": 0.5,
        "scale": 1.0,
        "opacity": 1.0,
        "ease": "easeInOutSine",
    }
    base.update(overrides)
    return base


def _sticker_overlay(kfs=None, **style_overrides) -> dict:
    style = {"size": 160, "opacity": 1.0, **style_overrides}
    if kfs is not None:
        style["keyframes"] = kfs
    return {
        "id": "stk1",
        "type": "sticker",
        "start": 1.0,
        "end": 4.0,
        "x": 0.5,
        "y": 0.5,
        "rotation": 0.0,
        "source": {"kind": "emoji", "emoji": "😀"},
        "style": style,
    }


def test_sticker_keyframes_round_trip():
    kfs = [
        _valid_kf(0.0, x=0.2, y=0.3, scale=0.6, opacity=0.8, ease="linear"),
        _valid_kf(1.5, x=0.8, y=0.7, scale=1.4, opacity=1.0, ease="easeInOutSine"),
    ]
    raw = _sticker_overlay(kfs)
    dumped = Overlay.model_validate(raw).model_dump()
    assert dumped["style"]["keyframes"] == kfs


def test_sticker_without_keyframes_has_no_key():
    raw = _sticker_overlay()
    dumped = Overlay.model_validate(raw).model_dump()
    assert "keyframes" not in dumped["style"]


def test_keyframes_empty_list_dropped():
    raw = _sticker_overlay([])
    dumped = Overlay.model_validate(raw).model_dump()
    assert "keyframes" not in dumped["style"]


@pytest.mark.parametrize(
    "bad_kf",
    [
        _valid_kf(0.0, x=1.2),
        _valid_kf(0.0, scale=5.0),
        _valid_kf(0.0, opacity=-0.1),
        _valid_kf(0.0, ease="bounce"),
        _valid_kf(0.0, extra_field=1),
        _valid_kf(float("nan")),
        _valid_kf(0.0, x=True),
    ],
)
def test_keyframe_out_of_range_422(bad_kf):
    with pytest.raises(ValidationError):
        Overlay.model_validate(_sticker_overlay([bad_kf]))


def test_keyframe_limit_422():
    kfs = [_valid_kf(round(i * 0.1, 3)) for i in range(21)]
    with pytest.raises(ValidationError) as exc:
        StickerStyle.model_validate({"size": 160, "opacity": 1.0, "keyframes": kfs})
    assert "Batas 20 keyframe per stiker." in str(exc.value)


def test_keyframe_gap_422():
    kfs = [_valid_kf(0.0), _valid_kf(0.02)]
    with pytest.raises(ValidationError) as exc:
        StickerStyle.model_validate({"size": 160, "opacity": 1.0, "keyframes": kfs})
    assert "Keyframe stiker tidak boleh berdekatan kurang dari satu bingkai." in str(exc.value)


def test_keyframe_gap_one_frame_ok():
    kfs = [_valid_kf(0.0), _valid_kf(0.033)]
    st = StickerStyle.model_validate({"size": 160, "opacity": 1.0, "keyframes": kfs})
    assert len(st.keyframes) == 2


def test_keyframes_rejected_on_label_and_shape():
    # Choice: reject keyframes on all non-sticker overlays (label, shape, arrow, emoji)
    label = {
        "id": "l1",
        "type": "label",
        "start": 0.0,
        "end": 2.0,
        "x": 0.5,
        "y": 0.5,
        "text": "Halo",
        "style": {"keyframes": [_valid_kf(0.0)]},
    }
    shape = {
        "id": "sh1",
        "type": "shape",
        "start": 0.0,
        "end": 2.0,
        "x": 0.5,
        "y": 0.5,
        "style": {
            "shape": "rect",
            "w": 200,
            "h": 100,
            "fill": "#FFD400",
            "outline_color": "#FFFFFF",
            "outline_width": 4,
            "opacity": 1.0,
            "keyframes": [_valid_kf(0.0)],
        },
    }
    emoji_legacy = {
        "id": "e1",
        "type": "emoji",
        "start": 0.0,
        "end": 2.0,
        "x": 0.5,
        "y": 0.5,
        "emoji": "😀",
        "style": {"size": 160, "keyframes": [_valid_kf(0.0)]},
    }
    for raw in (label, shape, emoji_legacy):
        with pytest.raises(ValidationError):
            Overlay.model_validate(raw)


def test_zoom_pan_round_trip():
    raw = {
        "id": "z1",
        "type": "zoom",
        "start": 1.0,
        "end": 3.0,
        "scale": 1.3,
        "x": 0.3,
        "y": 0.5,
        "end_x": 0.7,
        "end_y": 0.5,
        "motion": "smooth",
    }
    dumped = ZoomEffect.model_validate(raw).model_dump()
    assert dumped == raw
    validated = validate_effects([raw], duration=10.0)
    assert validated == [raw]


def test_zoom_pan_half_422():
    raw = {
        "id": "z1",
        "type": "zoom",
        "start": 1.0,
        "end": 3.0,
        "scale": 1.3,
        "x": 0.3,
        "y": 0.5,
        "end_x": 0.7,
        "motion": "smooth",
    }
    with pytest.raises(ValidationError) as exc:
        ZoomEffect.model_validate(raw)
    assert "Pusat akhir zoom harus berisi x dan y." in str(exc.value)
    with pytest.raises(ValidationError) as exc2:
        ZoomEffect.model_validate({**{k: v for k, v in raw.items() if k != "end_x"}, "end_y": 0.4})
    assert "Pusat akhir zoom harus berisi x dan y." in str(exc2.value)


def test_zoom_without_pan_has_no_keys():
    raw = {
        "id": "z1",
        "type": "zoom",
        "start": 1.0,
        "end": 3.0,
        "scale": 1.3,
        "x": 0.3,
        "y": 0.5,
        "motion": "smooth",
    }
    dumped = ZoomEffect.model_validate(raw).model_dump()
    assert "end_x" not in dumped
    assert "end_y" not in dumped
    with pytest.raises(ValidationError):
        validate_effects([{**raw, "end_x": 1.5, "end_y": 0.5}], duration=10.0)
