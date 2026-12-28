"""User-created look presets stored separately from style templates."""
import logging
from dataclasses import dataclass
from datetime import datetime

from sqlalchemy import Engine, text
from sqlalchemy.exc import IntegrityError
from sqlmodel import Session, select

from app.db.engine import session_scope
from app.db.tables import UserStylePreset, utcnow
from app.domain.style_presets import (
    UNREADABLE_PRESET_MESSAGE,
    load_presets,
    preset_style_from_clip,
    read_preset_style,
)
from app.services._common import domain_errors, err, fetch

log = logging.getLogger(__name__)

NAME_MAX_CHARS = 40


@dataclass(frozen=True)
class UserPreset:
    id: str
    name: str
    style: dict | None
    problem: str | None
    created_at: datetime
    updated_at: datetime


def _clean_name(name: str) -> str:
    if not isinstance(name, str):
        raise err("VALIDATION", "Nama preset tidak boleh kosong.")
    cleaned = " ".join(name.split())
    if not cleaned:
        raise err("VALIDATION", "Nama preset tidak boleh kosong.")
    if len(cleaned) > NAME_MAX_CHARS:
        raise err("VALIDATION", f"Nama preset paling banyak {NAME_MAX_CHARS} karakter.")
    return cleaned


def _clash_error(name: str):
    return err("INVALID_STATE", f"Preset bernama '{name}' sudah ada.")


def _check_name_free(session: Session, name: str, exclude: UserStylePreset | None = None) -> None:
    key = name.casefold()
    if exclude is not None and exclude.name_key == key:
        return
    existing = session.exec(select(UserStylePreset).where(UserStylePreset.name_key == key)).first()
    if existing is not None:
        raise _clash_error(name)
    if any(preset.name.casefold() == key for preset in load_presets()):
        raise _clash_error(name)


def _to_out(row: UserStylePreset) -> UserPreset:
    style, problem = read_preset_style(row.style)
    if problem == UNREADABLE_PRESET_MESSAGE:
        log.warning("Isi preset pengguna %s tidak bisa dibaca.", row.id)
    return UserPreset(
        id=row.id,
        name=row.name,
        style=style,
        problem=problem,
        created_at=row.created_at,
        updated_at=row.updated_at,
    )


def _flush_unique(session: Session, name: str) -> None:
    try:
        session.flush()
    except IntegrityError as exc:
        raise _clash_error(name) from exc


def list_presets(engine: Engine) -> list[UserPreset]:
    with session_scope(engine) as s:
        stmt = select(UserStylePreset).order_by(UserStylePreset.created_at.desc(), text("rowid DESC"))
        return [_to_out(row) for row in s.exec(stmt).all()]


def create_preset(engine: Engine, name: str, style: dict) -> UserPreset:
    cleaned = _clean_name(name)
    with domain_errors("style"):
        picked = preset_style_from_clip(style)
    with session_scope(engine) as s:
        _check_name_free(s, cleaned)
        row = UserStylePreset(name=cleaned, name_key=cleaned.casefold(), style=picked)
        s.add(row)
        _flush_unique(s, cleaned)
        return _to_out(row)


def update_preset(
    engine: Engine,
    preset_id: str,
    *,
    name: str | None = None,
    style: dict | None = None,
) -> UserPreset:
    cleaned = _clean_name(name) if name is not None else None
    picked: dict | None = None
    if style is not None:
        with domain_errors("style"):
            picked = preset_style_from_clip(style)
    with session_scope(engine) as s:
        row = fetch(s, UserStylePreset, preset_id, "Preset")
        if cleaned is not None:
            _check_name_free(s, cleaned, exclude=row)
            row.name = cleaned
            row.name_key = cleaned.casefold()
        if picked is not None:
            row.style = picked
        row.updated_at = utcnow()
        s.add(row)
        _flush_unique(s, cleaned or row.name)
        return _to_out(row)


def delete_preset(engine: Engine, preset_id: str) -> None:
    with session_scope(engine) as s:
        row = fetch(s, UserStylePreset, preset_id, "Preset")
        s.delete(row)
