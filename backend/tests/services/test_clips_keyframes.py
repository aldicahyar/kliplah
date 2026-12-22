"""Service tests for sticker keyframe remap and _fit_items (V15e Task 2)."""
import copy

from sqlmodel import Session

from app.db.tables import Clip
from app.services import clips as clip_svc
from app.services.preview import preview_key


def _sticker_with_kfs(start: float, end: float, kfs: list[dict], *, ov_id: str = "s1") -> dict:
    return {
        "id": ov_id,
        "type": "sticker",
        "start": start,
        "end": end,
        "x": 0.5,
        "y": 0.5,
        "rotation": 0.0,
        "source": {"kind": "emoji", "emoji": "😀"},
        "style": {"size": 160, "opacity": 1.0, "keyframes": kfs},
    }


def _kf(t: float, x: float = 0.5, ease: str = "easeInOutSine") -> dict:
    return {"t": t, "x": x, "y": 0.5, "scale": 1.0, "opacity": 1.0, "ease": ease}


def test_piece_trim_front_shifts_keyframes(engine, settings, ready_project, make_clip):
    proj, _ = ready_project
    ov = _sticker_with_kfs(2.0, 5.0, [_kf(0.0, 0.2), _kf(2.0, 0.8)])
    clip = make_clip(start=10.0, end=20.0, overlays=[ov])
    # Trim 2.4s from front of piece: piece [10,20] -> [12.4,20].
    # Sticker old [2,5] = src [12,15]; front 0.4s (src [12,12.4]) is cut.
    # New sticker starts at 0.0, so t shifts by -0.4.
    updated = clip_svc.patch_clip(
        engine,
        clip.id,
        {"pieces": [{"project_id": proj.id, "start": 12.4, "end": 20.0}]},
        settings=settings,
    )
    got = updated.overlays[0]
    assert got["start"] == 0.0
    assert got["end"] == 2.6
    assert [k["t"] for k in got["style"]["keyframes"]] == [-0.4, 1.6]


def test_piece_delete_before_sticker_keeps_t(engine, settings, ready_project, make_clip):
    proj, _ = ready_project
    ov = _sticker_with_kfs(6.0, 9.0, [_kf(0.0, 0.2), _kf(1.5, 0.8)])
    clip = make_clip(start=0.0, end=12.0, overlays=[ov])
    # Delete [0, 4] before sticker -> sticker shifts from [6,9] to [2,5] intact, t unchanged
    updated = clip_svc.patch_clip(
        engine,
        clip.id,
        {"pieces": [{"project_id": proj.id, "start": 4.0, "end": 12.0}]},
        settings=settings,
    )
    got = updated.overlays[0]
    assert got["start"] == 2.0
    assert got["end"] == 5.0
    assert [k["t"] for k in got["style"]["keyframes"]] == [0.0, 1.5]


def test_piece_delete_middle_keeps_t(engine, settings, ready_project, make_clip):
    proj, _ = ready_project
    ov = _sticker_with_kfs(2.0, 8.0, [_kf(0.0, 0.2), _kf(4.0, 0.8)])
    clip = make_clip(start=0.0, end=12.0, overlays=[ov])
    # Delete middle [4, 6] inside sticker [2, 8] -> remapped to [2, 6], front intact, t unchanged
    updated = clip_svc.patch_clip(
        engine,
        clip.id,
        {
            "pieces": [
                {"project_id": proj.id, "start": 0.0, "end": 4.0},
                {"project_id": proj.id, "start": 6.0, "end": 12.0},
            ]
        },
        settings=settings,
    )
    got = updated.overlays[0]
    assert got["start"] == 2.0
    assert got["end"] == 6.0
    assert [k["t"] for k in got["style"]["keyframes"]] == [0.0, 4.0]


def test_fit_items_clamp_shifts_keyframes():
    ov = _sticker_with_kfs(-0.4, 2.0, [_kf(0.0, 0.2), _kf(1.0, 0.8)])
    fitted = clip_svc._fit_items([ov], duration=5.0)
    assert len(fitted) == 1
    assert fitted[0]["start"] == 0.0
    assert fitted[0]["end"] == 2.0
    assert [k["t"] for k in fitted[0]["style"]["keyframes"]] == [-0.4, 0.6]


def test_old_clip_patch_round_trip_v15e(engine, settings, make_clip):
    from app.domain.clip_doc import Overlay, ZoomEffect
    from app.pipeline.render_v2 import PreviewWindow

    raw_ov = {
        "id": "stk-old",
        "type": "sticker",
        "start": 1.0,
        "end": 4.0,
        "x": 0.5,
        "y": 0.5,
        "rotation": 0.0,
        "source": {"kind": "emoji", "emoji": "😀"},
        "style": {"size": 160, "opacity": 1.0, "animation": {"in": "pop", "out": "fade"}},
    }
    raw_fx = [
        {"id": "z1", "type": "zoom", "start": 1.0, "end": 3.0, "scale": 1.3, "x": 0.5, "y": 0.5, "motion": "smooth"}
    ]
    old_ov = Overlay.model_validate(raw_ov).model_dump()
    old_fx = [ZoomEffect.model_validate(e).model_dump() for e in raw_fx]
    clip = make_clip(start=10.0, end=20.0, status="rendered", overlays=[old_ov], effects=old_fx)

    win = PreviewWindow(start=0.0, end=8.0)
    with Session(engine, expire_on_commit=False) as s:
        before_clip = s.get(Clip, clip.id)
        before_key = preview_key(before_clip, s, settings, win)
        before_ov = copy.deepcopy(before_clip.overlays)
        before_fx = copy.deepcopy(before_clip.effects)

    updated = clip_svc.patch_clip(
        engine,
        clip.id,
        {"overlays": before_ov, "effects": before_fx},
        settings=settings,
    )
    assert updated.needs_rerender is False
    assert updated.overlays == before_ov
    assert updated.effects == before_fx
    assert "keyframes" not in updated.overlays[0]["style"]
    assert "end_x" not in updated.effects[0]
    assert "end_y" not in updated.effects[0]
    with Session(engine, expire_on_commit=False) as s:
        after_clip = s.get(Clip, clip.id)
        after_key = preview_key(after_clip, s, settings, win)
    assert after_key == before_key


def test_duplicate_clip_keeps_keyframes_and_pan(engine, settings, make_clip):
    # Backend has no duplicate_clip endpoint; verify model copy + PATCH preserves both keyframes and pan.
    ov = _sticker_with_kfs(1.0, 4.0, [_kf(0.0, 0.2), _kf(2.0, 0.8)])
    fx = [
        {
            "id": "z1",
            "type": "zoom",
            "start": 1.0,
            "end": 3.0,
            "scale": 1.4,
            "x": 0.3,
            "y": 0.5,
            "end_x": 0.7,
            "end_y": 0.5,
            "motion": "smooth",
        }
    ]
    src = make_clip(start=10.0, end=20.0, overlays=[ov], effects=fx)
    dup = make_clip(
        start=10.0,
        end=20.0,
        rank=2,
        overlays=copy.deepcopy(src.overlays),
        effects=copy.deepcopy(src.effects),
    )
    from app.domain.clip_doc import Overlay

    updated = clip_svc.patch_clip(
        engine,
        dup.id,
        {"overlays": dup.overlays, "effects": dup.effects},
        settings=settings,
    )
    assert updated.overlays == [Overlay.model_validate(ov).model_dump()]
    assert updated.effects == fx
