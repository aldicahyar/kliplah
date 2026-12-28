import logging

import pytest
from sqlmodel import Session

from app.core.errors import AppError
from app.db.engine import session_scope
from app.db.tables import Clip, UserStylePreset
from app.domain.style import deep_merge, default_style
from app.domain.style_presets import StylePreset, preset_style_from_clip
from app.services import styles, user_style_presets
from app.services.user_style_presets import (
    create_preset,
    delete_preset,
    list_presets,
    update_preset,
)

STYLE = default_style()


def test_names_are_trimmed_and_collapsed(engine):
    assert create_preset(engine, "  Gaya   Kanal ", STYLE).name == "Gaya Kanal"


@pytest.mark.parametrize(
    "name, message",
    [
        ("   ", "Nama preset tidak boleh kosong."),
        ("x" * 41, "Nama preset paling banyak 40 karakter."),
    ],
)
def test_bad_names_rejected(engine, name, message):
    with pytest.raises(AppError) as exc:
        create_preset(engine, name, STYLE)
    assert (exc.value.code, exc.value.status, exc.value.message) == ("VALIDATION", 422, message)


def test_forty_characters_allowed(engine):
    assert create_preset(engine, "x" * 40, STYLE).name == "x" * 40


@pytest.mark.parametrize("name", ["gaya kanal", "PODCAST KUNING"])
def test_name_clash_ignores_case(engine, name):
    create_preset(engine, "Gaya Kanal", STYLE)
    with pytest.raises(AppError) as exc:
        create_preset(engine, name, STYLE)
    assert (exc.value.code, exc.value.status) == ("INVALID_STATE", 409)
    assert exc.value.message == f"Preset bernama '{name}' sudah ada."


def test_unique_violation_becomes_name_clash(engine, monkeypatch):
    create_preset(engine, "Kanal", STYLE)
    monkeypatch.setattr(user_style_presets, "_check_name_free", lambda *a, **k: None)
    with pytest.raises(AppError) as exc:
        create_preset(engine, "kanal", STYLE)
    assert exc.value.code == "INVALID_STATE"
    assert len(list_presets(engine)) == 1


def test_newest_first_and_overwrite_keeps_place(engine):
    a = create_preset(engine, "A", STYLE)
    create_preset(engine, "B", STYLE)
    create_preset(engine, "C", STYLE)
    new_style = deep_merge(STYLE, {"subtitle": {"color": "#00FF00"}})

    updated = update_preset(engine, a.id, style=new_style)

    assert updated.name == "A"
    assert updated.created_at == a.created_at
    assert updated.style == preset_style_from_clip(new_style)
    assert [p.name for p in list_presets(engine)] == ["C", "B", "A"]


def test_rename_to_own_name_in_other_case(engine, monkeypatch):
    preset = create_preset(engine, "Kanal", STYLE)
    fake_builtin = [StylePreset(id="b", name="Kanal", description="Uji.", style={})]
    monkeypatch.setattr(user_style_presets, "load_presets", lambda: fake_builtin)

    renamed = update_preset(engine, preset.id, name="KANAL")
    assert renamed.name == "KANAL"
    assert renamed.style == preset.style


def test_rename_clash_leaves_preset_unchanged(engine):
    a = create_preset(engine, "Satu", STYLE)
    create_preset(engine, "Dua", STYLE)
    with pytest.raises(AppError) as exc:
        update_preset(engine, a.id, name="dua")
    assert (exc.value.code, exc.value.status) == ("INVALID_STATE", 409)
    assert [p.name for p in list_presets(engine) if p.id == a.id] == ["Satu"]


def test_one_broken_preset_does_not_hide_others(engine):
    good = create_preset(engine, "Bagus", STYLE)
    broken = create_preset(engine, "Rusak", STYLE)
    with session_scope(engine) as s:
        row = s.get(UserStylePreset, broken.id)
        row.style = {"font_family": "Hilang"}
        s.add(row)

    listed = {p.id: p for p in list_presets(engine)}
    assert listed[good.id].problem is None and listed[good.id].style is not None
    assert listed[broken.id].style is None
    assert listed[broken.id].problem == "Huruf 'Hilang' tidak tersedia lagi."

    renamed = update_preset(engine, broken.id, name="Diperbaiki")
    assert renamed.name == "Diperbaiki" and renamed.style is None

    repaired = update_preset(engine, broken.id, style=STYLE)
    assert repaired.problem is None and repaired.style == preset_style_from_clip(STYLE)


def test_unreadable_preset_is_logged(engine, caplog):
    broken = create_preset(engine, "Rusak", STYLE)
    with session_scope(engine) as s:
        row = s.get(UserStylePreset, broken.id)
        row.style = {"asing": 1}
        s.add(row)

    with caplog.at_level(logging.WARNING):
        listed = list_presets(engine)
    assert listed[0].problem == "Isi preset ini tidak bisa dibaca."
    assert any(broken.id in rec.message and rec.levelno == logging.WARNING for rec in caplog.records)


def test_reading_does_not_rewrite_stored_style(engine):
    preset = create_preset(engine, "Lama", STYLE)
    with session_scope(engine) as s:
        row = s.get(UserStylePreset, preset.id)
        old_style = dict(row.style)
        old_sub = dict(old_style["subtitle"])
        del old_sub["glow"]
        old_style["subtitle"] = old_sub
        row.style = old_style
        s.add(row)

    listed = list_presets(engine)
    assert "glow" in listed[0].style["subtitle"]
    with Session(engine) as s:
        stored = s.get(UserStylePreset, preset.id).style
        assert "glow" not in stored["subtitle"]


def test_update_and_delete_leave_clips_and_templates_alone(engine, make_clip):
    preset = create_preset(engine, "Kanal", STYLE)
    override = {"subtitle": {"color": "#112233"}}
    clip = make_clip(style_override=override)
    before_override = clip.style_override
    before_rerender = clip.needs_rerender
    before_updated = clip.updated_at

    update_preset(engine, preset.id, style=deep_merge(STYLE, {"subtitle": {"color": "#FFE14D"}}))
    assert all(t.name != "Kanal" for t in styles.list_templates(engine))
    delete_preset(engine, preset.id)

    with Session(engine) as s:
        after = s.get(Clip, clip.id)
        assert after.style_override == before_override
        assert after.needs_rerender == before_rerender
        assert after.updated_at == before_updated


def test_unknown_id_not_found(engine):
    with pytest.raises(AppError) as exc:
        update_preset(engine, "tidak-ada", name="Baru")
    assert (exc.value.code, exc.value.status) == ("NOT_FOUND", 404)
    with pytest.raises(AppError) as exc:
        delete_preset(engine, "tidak-ada")
    assert (exc.value.code, exc.value.status) == ("NOT_FOUND", 404)
