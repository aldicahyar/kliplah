"""The user's collection of intros and outros (V23b). Clips keep copies, so nothing here changes a clip."""
import logging
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path

from sqlalchemy import Engine, text
from sqlmodel import Session, select

from app.core.config import Settings
from app.db.engine import session_scope
from app.db.tables import BumperPreset, Clip, utcnow
from app.domain.bumper import Bumpers, BumperSpec, Position, VideoBumper
from app.domain.bumper_saved import SavedCard, read_saved, to_saved
from app.services._common import domain_errors, err, fetch
from app.services.bumper_refs import check_bumper_refs, check_card_sound, check_saved_refs
from app.services.bumper_suggest import card_from_saved, saved_card_sample
from app.services.preset_names import clean_name, flush_unique, name_clash

log = logging.getLogger(__name__)

NOUN = "bumper"
UNREADABLE = "Bumper ini tidak bisa dibaca lagi. Hapus lalu buat ulang."


@dataclass(frozen=True)
class SavedPreset:
    id: str
    name: str
    position: Position
    bumper: SavedCard | VideoBumper | None
    problem: str | None
    created_at: datetime
    updated_at: datetime


def _to_out(row: BumperPreset) -> SavedPreset:
    bumper = read_saved(row.spec, row.position)
    if bumper is None:
        log.warning("Bumper %s di koleksi tidak bisa dibaca.", row.id)
    return SavedPreset(
        id=row.id, name=row.name, position=row.position, bumper=bumper, problem=UNREADABLE if bumper is None else None,
        created_at=row.created_at, updated_at=row.updated_at)


def _check_name_free(session: Session, name: str, position: Position, exclude_id: str | None = None) -> None:
    taken = session.exec(select(BumperPreset.id).where(
        BumperPreset.position == position, BumperPreset.name_key == name.casefold())).first()
    if taken is not None and taken != exclude_id:
        raise name_clash(name, NOUN)


def _recipe(session: Session, spec: BumperSpec, position: Position) -> dict:
    with domain_errors(NOUN):
        saved = to_saved(spec, position)
    check_saved_refs(session, saved)
    return saved.model_dump(mode="json")


def list_saved(engine: Engine) -> list[SavedPreset]:
    with session_scope(engine) as s:
        stmt = select(BumperPreset).order_by(BumperPreset.created_at.desc(), text("rowid DESC"))
        return [_to_out(row) for row in s.exec(stmt).all()]


def create_saved(engine: Engine, name: str, position: Position, spec: BumperSpec) -> SavedPreset:
    cleaned = clean_name(name, NOUN)
    with session_scope(engine) as s:
        recipe = _recipe(s, spec, position)
        _check_name_free(s, cleaned, position)
        row = BumperPreset(name=cleaned, name_key=cleaned.casefold(), position=position, spec=recipe)
        s.add(row)
        flush_unique(s, cleaned, NOUN)
        return _to_out(row)


def update_saved(
    engine: Engine, preset_id: str, *, name: str | None = None, spec: BumperSpec | None = None
) -> SavedPreset:
    cleaned = clean_name(name, NOUN) if name is not None else None
    with session_scope(engine) as s:
        row = fetch(s, BumperPreset, preset_id, "Bumper")
        if cleaned is not None:
            _check_name_free(s, cleaned, row.position, exclude_id=row.id)
            row.name, row.name_key = cleaned, cleaned.casefold()
        if spec is not None:
            row.spec = _recipe(s, spec, row.position)
        row.updated_at = utcnow()
        s.add(row)
        flush_unique(s, row.name, NOUN)
        return _to_out(row)


def delete_saved(engine: Engine, preset_id: str) -> None:
    with session_scope(engine) as s:
        s.delete(fetch(s, BumperPreset, preset_id, "Bumper"))


def _readable(session: Session, preset_id: str) -> tuple[Position, SavedCard | VideoBumper]:
    saved = _to_out(fetch(session, BumperPreset, preset_id, "Bumper"))
    if saved.bumper is None:
        raise err("INVALID_STATE", UNREADABLE)
    return saved.position, saved.bumper


def use_saved(engine: Engine, settings: Settings, clip_id: str, position: Position, preset_id: str) -> BumperSpec:
    """The saved bumper, complete for this clip; it is not stored in the clip."""
    with session_scope(engine) as s:
        clip = fetch(s, Clip, clip_id, "Klip")
        made_for, saved = _readable(s, preset_id)
        if made_for != position:
            raise err("VALIDATION", f"Bumper ini disimpan sebagai {made_for}, jadi tidak bisa menjadi {position}.")
        if isinstance(saved, VideoBumper):
            check_bumper_refs(s, clip.project_id, Bumpers(**{position: saved}))
            return saved
        if position == "outro":
            check_card_sound(s, saved.sound)
    return card_from_saved(engine, settings, clip_id, position, saved)


def saved_sample(engine: Engine, settings: Settings, clip_id: str, preset_id: str) -> Path:
    """A small picture of a saved card with this clip's own pictures."""
    with session_scope(engine) as s:
        fetch(s, Clip, clip_id, "Klip")
        position, saved = _readable(s, preset_id)
    if isinstance(saved, VideoBumper):
        raise err("NOT_FOUND", "Contoh hanya ada untuk kartu.")
    return saved_card_sample(engine, settings, clip_id, position, saved, f"saved_{preset_id}")
