"""A random design for the intro or outro that the clips next to it do not use yet (V23b)."""
import logging
import random

from sqlalchemy import Engine
from sqlmodel import Session, select

from app.core.config import Settings
from app.core.errors import AppError
from app.db.engine import session_scope
from app.db.tables import Clip
from app.domain.bumper import CardBumper, Position, presets
from app.domain.clip_groups import primary_id
from app.pipeline.person_cutout import NoPersonFound
from app.services._common import err, fetch
from app.services.bumper_suggest import suggest_card

log = logging.getLogger(__name__)

PLAIN_PRESETS = ("polos_warna", "polos_buram")  # they show no clear picture of the clip


def neighbour_presets(session: Session, clip: Clip, position: Position) -> set[str]:
    """Card presets of the clips right above and below in the project, in every ratio they were made in.

    A version of a clip stands where that clip stands.
    """
    rows = session.exec(
        select(Clip.id, Clip.version_of, Clip.status, Clip.bumpers)
        .where(Clip.project_id == clip.project_id).order_by(Clip.rank, Clip.created_at)).all()
    own = primary_id(clip)
    order = [row.id for row in rows if row.version_of is None and (row.status != "rejected" or row.id == own)]
    if own not in order:
        return set()
    at = order.index(own)
    beside = {*order[max(0, at - 1):at], *order[at + 1:at + 2]}
    # Read as stored: what a neighbour has may no longer be a valid bumper.
    specs = [(row.bumpers or {}).get(position) or {} for row in rows if primary_id(row) in beside]
    return {spec["preset"] for spec in specs if spec.get("preset")}


def shuffled_presets(position: Position, avoid: set[str], current: str | None, rng: random.Random) -> list[str]:
    """The presets in the order to try them: those in ``avoid`` last, and within both groups the plain ones last."""
    order = [preset for preset in presets().values() if position in preset.positions and preset.id != current]
    rng.shuffle(order)
    order.sort(key=lambda preset: (preset.id in avoid, preset.id in PLAIN_PRESETS))
    return [preset.id for preset in order]


def random_card(
    engine: Engine, settings: Settings, clip_id: str, position: Position, current: CardBumper | None,
    *, rng: random.Random | None = None, in_clip_only: bool = False,
) -> CardBumper:
    """A ready card of another preset. A preset this clip has no picture for is skipped."""
    with session_scope(engine) as session:
        avoid = neighbour_presets(session, fetch(session, Clip, clip_id, "Klip"), position)
    problem = err("INVALID_STATE", "Tidak ada preset lain untuk posisi ini.")
    for preset_id in shuffled_presets(position, avoid, current and current.preset, rng or random.Random()):
        try:
            return suggest_card(
                engine, settings, clip_id, position, preset_id, current, in_clip_only=in_clip_only
            )
        except AppError as exc:
            if not isinstance(exc, NoPersonFound) and exc.code != "INVALID_STATE":
                raise
            log.info("Acak melewati preset %s untuk klip %s: %s", preset_id, clip_id, exc.message)
            problem = exc
    raise problem
