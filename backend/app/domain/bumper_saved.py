"""What the collection keeps of an intro or outro (V23b): the look, but nothing that belongs to one clip."""
import logging
from typing import Annotated

from pydantic import Field, TypeAdapter, ValidationError

from app.core.errors import AppError
from app.domain.bumper import DEFAULTS, BumperSpec, CardBumper, Position, TeaserBumper, VideoBumper, checked_at
from app.domain.cover import AssetBase

log = logging.getLogger(__name__)

TEASER_REFUSED = "Cuplikan berisi momen klip ini, jadi tidak bisa disimpan ke koleksi."


class SavedCard(CardBumper):
    """A card whose open places (``None``) are filled with moments of the clip that uses it."""

    pictures: list[AssetBase | None]


SavedBumper = Annotated[SavedCard | VideoBumper, Field(discriminator="kind")]
_SAVED = TypeAdapter(SavedBumper)


def _intro_defaults() -> dict[str, object]:
    """Intro cards keep only their look in the collection; words and playback timing stay per clip."""
    return {
        "text": "",
        "accent_word": None,
        "small_text": "",
        "sound": None,
        "duration": float(DEFAULTS["duration"]["intro"]),
        "transition": DEFAULTS["transition"],
    }


def to_saved(spec: BumperSpec, position: Position) -> SavedCard | VideoBumper:
    if isinstance(spec, TeaserBumper):
        raise AppError("VALIDATION", TEASER_REFUSED)
    checked = checked_at(spec, position)
    if isinstance(checked, VideoBumper):
        return checked
    pictures = [base if isinstance(base, AssetBase) else None for base in checked.pictures]
    overrides = _intro_defaults() if position == "intro" else {}
    return SavedCard.model_validate({
        **checked.model_dump(exclude={"pictures"}), **overrides,
        "pictures": [base and base.model_dump() for base in pictures]})


def read_saved(raw: dict, position: Position) -> SavedCard | VideoBumper | None:
    """``None`` when it can no longer be used, for example because its preset is gone."""
    try:
        parsed = checked_at(_SAVED.validate_python(raw), position)
    except ValidationError as exc:
        log.warning("Isi koleksi bumper tidak bisa dibaca: %s", exc.errors()[0]["msg"])
        return None
    if position == "intro" and isinstance(parsed, SavedCard):
        return parsed.model_copy(update={
            "sound": None,
            "duration": float(DEFAULTS["duration"]["intro"]),
            "transition": DEFAULTS["transition"],
        })
    return parsed
