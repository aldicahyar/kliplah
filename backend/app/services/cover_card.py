"""Render and cache still covers made from intro card presets."""
from dataclasses import asdict, dataclass
from pathlib import Path
from tempfile import TemporaryDirectory

from sqlmodel import Session

from app.core.config import Settings
from app.core.errors import AppError
from app.core.fs import atomic_write_json, read_json
from app.db.tables import Clip
from app.domain.bumper import FRAME_RATE
from app.domain.cover import CardCoverSpec, card_cover_to_bumper
from app.domain.framing import preview_size
from app.domain.render_spec import cover_dir
from app.pipeline import bumper_card, bumper_scenes
from app.pipeline.bumper_scenes.types import PicturePlace
from app.pipeline.cover_image import COVER_FAILED, write_image
from app.services import bumper as bumper_svc
from app.services.cover import KEEP_FINALS, KEEP_PREVIEWS, CoverImage, digest, prune, still_there

CARD_COVER_KIND = "kartu"
_DEFAULT_POS = (0.5, 0.5, False, False)


@dataclass(frozen=True)
class CardCoverInputs:
    """Everything a card cover needs besides its spec, so no DB session stays open while ffmpeg runs."""

    folder: Path
    bumper: bumper_svc.BumperInputs


@dataclass(frozen=True)
class _CardFacts:
    covers_face: bool
    pictures: tuple[PicturePlace, ...]


def card_cover_inputs(session: Session, settings: Settings, clip: Clip, spec: CardCoverSpec) -> CardCoverInputs:
    bumper = bumper_svc.bumper_inputs(session, settings, clip, "intro", card_cover_to_bumper(spec))
    return CardCoverInputs(folder=cover_dir(clip, settings), bumper=bumper)


def card_cover_key(inputs: CardCoverInputs, spec: CardCoverSpec, *, preview: bool) -> str:
    """Same key, same card cover still; ignores ``first_frame`` because it is not drawn on the still."""
    drawn = spec.model_dump(mode="json", exclude={"first_frame"})
    logo = inputs.bumper.logo
    return digest([
        CARD_COVER_KIND,
        bumper_svc.BUMPER_FORMAT_VERSION,
        preview,
        inputs.bumper.canvas.id,
        drawn,
        [picture.name for picture in inputs.bumper.pictures],
        logo and [logo.path.name, logo.size, logo.opacity],
    ])


def _legacy_position(places: tuple[PicturePlace, ...]) -> tuple[float, float, bool, bool]:
    if not places:
        return _DEFAULT_POS
    first = places[0]
    return first.x, first.focus_y, first.can_move_x, first.can_move_y


def _read_facts(path: Path) -> _CardFacts | None:
    known = read_json(path)
    if not isinstance(known, dict) or "covers_face" not in known or not isinstance(known.get("pictures"), list):
        return None
    places = tuple(PicturePlace(**place) for place in known["pictures"])
    return _CardFacts(covers_face=bool(known["covers_face"]), pictures=places)


def _render_card_still(inputs: CardCoverInputs, spec: CardCoverSpec, path: Path, *, preview: bool) -> _CardFacts:
    bumper = inputs.bumper
    out_size = preview_size(bumper.canvas) if preview else (bumper.canvas.width, bumper.canvas.height)
    # ``load_card`` already holds the bumper folder lock, so only the target still path is locked by the caller.
    scene = bumper_scenes.build_scene(bumper_svc.load_card(bumper, need_person=True))
    with TemporaryDirectory(prefix="tmp_", dir=inputs.folder, ignore_cleanup_errors=True) as work:
        files = bumper_card.write_scene(scene, Path(work))
        written = write_image(
            lambda out: bumper_card.still_command(
                files, bumper.canvas, bumper.spec.duration - 1 / FRAME_RATE, out, out_size
            ),
            path,
        )
    if not written:
        raise AppError("UNKNOWN", COVER_FAILED, status=500)
    return _CardFacts(
        covers_face=bumper_scenes.text_covers_face(scene),
        pictures=bumper_scenes.picture_places(scene, len(spec.pictures)),
    )


def make_card_cover(inputs: CardCoverInputs, spec: CardCoverSpec, *, preview: bool) -> CoverImage:
    """Render or reuse a card cover still and its cached face and picture facts in ``cover_dir``."""
    key = card_cover_key(inputs, spec, preview=preview)
    kind, keep = ("preview", KEEP_PREVIEWS) if preview else ("final", KEEP_FINALS)
    path = inputs.folder / f"{kind}_{key}.jpg"
    facts_path = path.with_suffix(".json")
    inputs.folder.mkdir(parents=True, exist_ok=True)
    with bumper_svc.hold_lock(str(path)):
        facts = _read_facts(facts_path)
        if facts is None or not still_there(path) or not still_there(facts_path):
            facts = _render_card_still(inputs, spec, path, preview=preview)
            atomic_write_json(
                facts_path,
                {"covers_face": facts.covers_face, "pictures": [asdict(place) for place in facts.pictures]},
            )
            for suffix in (".jpg", ".json"):
                prune(inputs.folder, f"{kind}_*{suffix}", keep - 1, (path.with_suffix(suffix).name,))
    x, focus_y, can_move_x, can_move_y = _legacy_position(facts.pictures)
    return CoverImage(
        path=path,
        key=key,
        covers_face=facts.covers_face,
        x=x,
        focus_y=focus_y,
        can_move_x=can_move_x,
        can_move_y=can_move_y,
        pictures=facts.pictures,
    )
