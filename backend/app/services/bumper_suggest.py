"""A complete card for a preset, made from the clip's own moments and words (V23). Nothing is saved to the clip."""
import logging
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from threading import BoundedSemaphore

from pydantic import ValidationError
from sqlalchemy import Engine
from sqlmodel import Session

from app.core.config import Settings
from app.core.errors import AppError
from app.core.fs import atomic_write_json, read_json
from app.core.keyed_lock import KeyedLock
from app.db.engine import session_scope
from app.db.tables import Clip
from app.domain.bumper import DEFAULTS, LIMITS, SPOKEN_PRESETS, CardBumper, Position, Preset, checked_at, presets
from app.domain.bumper_saved import SavedCard
from app.domain.cover import AssetBase, FrameBase, cover_moment, output_moment, tidy_text
from app.domain.render_spec import DiskSourceResolver, bumper_dir
from app.domain.timeline import Piece, output_duration
from app.pipeline.cover_frames import FrameSample, face_finder, main_face, read_frames
from app.pipeline.person_cutout import NoPersonFound
from app.pipeline.render import _probe
from app.pipeline.render_v2 import PieceInput
from app.services._common import domain_errors, err, fetch, is_uploaded_image
from app.services.bumper import SOURCE_GONE, bumper_inputs, load_card, make_sample
from app.services.bumper_refs import NOT_FOR_COMPILATIONS
from app.services.clip_sound import playback_piece
from app.services.cover import digest
from app.services.cover_jobs import clip_places, remove_what_was_deleted
from app.services.cover_materials import candidates

log = logging.getLogger(__name__)

MOMENTS_FILE = "moments.json"
MOMENTS = 8  # looked at when the cover has not suggested enough pictures yet
MIN_GAP_S = 1.5  # between two pictures of one card, when the clip is long enough
SAMPLES_AT_ONCE = 2
_SAMPLE_TURN = BoundedSemaphore(SAMPLES_AT_ONCE)
_SEARCHES = KeyedLock()

Base = FrameBase | AssetBase


@dataclass(frozen=True)
class _Clip:
    """What a suggestion needs to know about the clip."""

    pieces: list[dict]
    project_id: str
    cover_text: str
    hook: str
    subtitles: list[dict]
    candidates: list[FrameBase]
    folder: Path


def shorten(text: str, limit: int) -> str:
    """The words of ``text`` that fit into ``limit`` characters; a single longer one, or a language written without
    spaces, is cut at the limit."""
    clean = tidy_text(text)
    if len(clean) <= limit:
        return clean
    return clean[: limit + 1].rpartition(" ")[0].rstrip(" ,;:-") or clean[:limit]


def _read_clip(session: Session, settings: Settings, clip_id: str) -> _Clip:
    clip = fetch(session, Clip, clip_id, "Klip")
    if clip.project_id is None:
        raise err("VALIDATION", NOT_FOR_COMPILATIONS)
    found = [candidate.base for candidate in candidates(clip, settings)]
    cover = clip.cover or {}
    cover_text = "" if cover.get("kind") == "kartu" else cover.get("text", "")
    return _Clip(
        pieces=clip.pieces, project_id=clip.project_id, cover_text=cover_text,
        hook=clip.hook_text or "", subtitles=clip.subtitles or [],
        candidates=[base for base in found if base.project_id == clip.project_id and base.crop is None],
        folder=bumper_dir(clip, settings))


def _time_of(base: Base, pieces: list[dict]) -> float | None:
    moment = cover_moment(base, pieces) if isinstance(base, FrameBase) else None
    return None if moment is None else moment.output_t


def _spoken_at(clip: _Clip, base: Base | None) -> str:
    """The subtitle line on screen at the moment of the picture; empty when nobody speaks there."""
    at = None if base is None else _time_of(base, clip.pieces)
    if at is None:
        return ""
    return next((line["text"] for line in clip.subtitles if line["start"] <= at < line["end"]), "")


def _usual_text(clip: _Clip, preset: Preset, position: Position, pictures: list[Base]) -> str:
    if position == "outro":
        return preset.default_text
    if preset.id in SPOKEN_PRESETS:
        return shorten(_spoken_at(clip, next(iter(pictures), None)), LIMITS["text"])
    return shorten(clip.cover_text or clip.hook, LIMITS["text"])


def _planned_moments(session: Session, settings: Settings, clip: _Clip) -> list[tuple[FrameBase, PieceInput]]:
    """Moments spread evenly over the clip, each with the video that shows it."""
    resolver = DiskSourceResolver(session, settings, probe=_probe)
    total = output_duration([Piece.model_validate(piece) for piece in clip.pieces])
    planned = []
    for i in range(MOMENTS):
        project_id, source_t = output_moment((i + 0.5) / MOMENTS * total, clip.pieces)
        base = FrameBase(kind="frame", project_id=project_id, source_t=source_t)
        moment = cover_moment(base, clip.pieces)
        if moment is None or project_id != clip.project_id:
            continue
        piece = clip.pieces[moment.piece_index]
        video = playback_piece(resolver.piece(project_id, piece["start"], piece["end"]))
        planned.append((base.model_copy(update={"source_t": moment.source_t}),
                        PieceInput(video.path, video.start + moment.source_t - piece["start"], video.end, video.width,
                                   video.height, video.has_audio)))
    return planned


def _stored_moments(path: Path, content: str) -> list[FrameBase] | None:
    stored = read_json(path)
    try:
        if stored is None or stored["content"] != content:
            return None
        return [FrameBase.model_validate(item) for item in stored["items"]]
    except (KeyError, TypeError, ValidationError) as exc:
        log.warning("Momen di %s tidak bisa dibaca: %s", path, exc)
        return None


def _moments(engine: Engine, settings: Settings, clip: _Clip) -> list[FrameBase]:
    """A few moments of the clip with their main faces; those with a face come first."""
    path, content = clip.folder / MOMENTS_FILE, digest([clip.pieces, MOMENTS])
    with _SEARCHES.hold(str(path)):
        found = _stored_moments(path, content)
        if found is not None:
            return found
        try:
            with session_scope(engine) as session:
                planned = _planned_moments(session, settings, clip)
        except AppError as exc:
            raise err("INVALID_STATE", SOURCE_GONE) from exc
        found = []
        with face_finder(Path(settings.data_dir) / "models") as find_faces:
            for base, video in planned:
                for picture in read_frames(video.path, video.start, 1.0, 1, (video.width, video.height)):
                    face = main_face(FrameSample(base.project_id, base.source_t, 0.0, 0.0, find_faces(picture)))
                    found.append(base.model_copy(update={"face": face and face.box}))
        found.sort(key=lambda base: base.face is None)
        clip.folder.mkdir(parents=True, exist_ok=True)
        atomic_write_json(path, {"content": content, "items": [base.model_dump(mode="json") for base in found]})
    return found


def _add_moments(chosen: list[Base], more: list[FrameBase], count: int, pieces: list[dict]) -> list[Base]:
    """``chosen`` with moments from ``more`` that keep their distance; the distance shrinks before a picture repeats."""
    total = output_duration([Piece.model_validate(piece) for piece in pieces])
    result = list(chosen)
    for gap in (MIN_GAP_S, min(MIN_GAP_S, total / MOMENTS / 2)):
        for base in more:
            at = _time_of(base, pieces)
            taken = [t for t in (_time_of(other, pieces) for other in result) if t is not None]
            if len(result) < count and at is not None and all(abs(at - t) >= gap for t in taken):
                result.append(base)
    return result


def _choose_pictures(engine: Engine, settings: Settings, clip: _Clip, preset: Preset, kept: list[Base]) -> list[Base]:
    chosen = _add_moments(kept[: preset.pictures], clip.candidates, preset.pictures, clip.pieces)
    if len(chosen) < preset.pictures:
        chosen = _add_moments(chosen, _moments(engine, settings, clip), preset.pictures, clip.pieces)
    if len(chosen) < preset.pictures:
        raise err("INVALID_STATE", "Klip ini tidak punya cukup gambar untuk preset ini. Pilih preset lain.")
    return chosen


def _text(clip: _Clip, position: Position, preset: Preset, pictures: list[Base], current: CardBumper | None) -> str:
    """The user's own words stay; a text that was only suggested makes room for the one that suits the new preset."""
    if current is not None:
        suggested = _usual_text(clip, presets()[current.preset], position, current.pictures)
        if current.text != suggested:
            return current.text
    return _usual_text(clip, preset, position, pictures)


def _card(
    clip: _Clip, position: Position, preset: Preset, pictures: list[Base], current: CardBumper | None
) -> CardBumper:
    text = _text(clip, position, preset, pictures, current)
    kept = {}
    if current is not None:
        kept = current.model_dump(include={
            "duration", "transition", "small_text", "color", "accent_color", "show_logo", "sound"})
        same_word = text == current.text and (current.accent_word or 0) < len(text.split())
        kept["accent_word"] = current.accent_word if same_word else None
    with domain_errors("bumpers"):
        return checked_at(CardBumper.model_validate({
            "kind": "kartu", "duration": DEFAULTS["duration"][position], **kept, "preset": preset.id,
            "pictures": [base.model_dump() for base in pictures], "text": text}), position)


def _shows_a_person(engine: Engine, settings: Settings, clip_id: str, position: Position, card: CardBumper) -> bool:
    with session_scope(engine) as session:
        inputs = bumper_inputs(session, settings, fetch(session, Clip, clip_id, "Klip"), position, card)
    try:
        load_card(inputs)
    except NoPersonFound:
        return False
    return True


def _pictures_with_a_person(engine: Engine, settings: Settings, clip: _Clip, kept: list[Base]):
    """Pictures in the order to try them; the clip is only searched once the others have failed."""
    yield from kept[:1]
    yield from clip.candidates
    yield from _moments(engine, settings, clip)


def _with_a_person(
    engine: Engine, settings: Settings, clip_id: str, clip: _Clip, position: Position, kept: list[Base],
    make_card: Callable[[Base], CardBumper],
) -> CardBumper:
    """The card with the first picture that shows somebody."""
    for base in _pictures_with_a_person(engine, settings, clip, kept):
        card = make_card(base)
        if _shows_a_person(engine, settings, clip_id, position, card):
            return card
    raise NoPersonFound


def _kept_pictures(current: CardBumper | None, pieces: list[dict], in_clip_only: bool) -> list[Base]:
    """Pictures from ``current`` that may stay; trimmed frames are dropped when ``in_clip_only`` is set."""
    if current is None:
        return []
    if not in_clip_only:
        return list(current.pictures)
    return [
        base for base in current.pictures
        if not isinstance(base, FrameBase) or cover_moment(base, pieces) is not None
    ]


@contextmanager
def _reading(engine: Engine, settings: Settings, clip_id: str) -> Iterator[_Clip]:
    """The clip to make a card from; when it is deleted meanwhile, nothing made for it stays behind."""
    with session_scope(engine) as session:
        clip = _read_clip(session, settings, clip_id)
        places = clip_places(fetch(session, Clip, clip_id, "Klip"), settings)
    try:
        yield clip
    finally:
        remove_what_was_deleted(engine, settings, places)


def suggest_card(
    engine: Engine, settings: Settings, clip_id: str, position: Position, preset_id: str, current: CardBumper | None,
    *, in_clip_only: bool = False,
) -> CardBumper:
    """A card that is ready to use. What the user changed in ``current`` stays."""
    preset = presets().get(preset_id)
    if preset is None or position not in preset.positions:
        raise err("VALIDATION", "Preset ini tidak bisa dipakai di posisi ini.")
    with _reading(engine, settings, clip_id) as clip:
        kept = _kept_pictures(current, clip.pieces, in_clip_only)
        if not preset.needs_person:
            pictures = _choose_pictures(engine, settings, clip, preset, kept)
            return _card(clip, position, preset, pictures, current)
        return _with_a_person(engine, settings, clip_id, clip, position, kept,
                              lambda base: _card(clip, position, preset, [base], current))


def _sample(
    engine: Engine, settings: Settings, clip_id: str, position: Position, name: str,
    make_card: Callable[[_Clip], CardBumper],
) -> Path:
    """A small picture of the card, which always has words on it; also without a person to cut out."""
    with _reading(engine, settings, clip_id) as clip, _SAMPLE_TURN:
        card = make_card(clip)
        card = card.model_copy(update={"text": card.text or presets()[card.preset].label})
        with session_scope(engine) as session:
            inputs = bumper_inputs(session, settings, fetch(session, Clip, clip_id, "Klip"), position, card)
        return make_sample(inputs, name)


def preset_sample(engine: Engine, settings: Settings, clip_id: str, preset_id: str) -> Path:
    """A small picture of the preset with this clip's own pictures."""
    preset = presets().get(preset_id)
    if preset is None:
        raise err("VALIDATION", "Preset bumper tidak dikenal.")
    position = preset.positions[0]
    return _sample(engine, settings, clip_id, position, preset_id, lambda clip: _card(
        clip, position, preset, _choose_pictures(engine, settings, clip, preset, []), None))


def _open_places(engine: Engine, saved: SavedCard) -> list[AssetBase | None]:
    """The pictures the saved card brings; a picture that is gone leaves its place open."""
    with session_scope(engine) as session:
        return [base if base is not None and is_uploaded_image(session, base.asset_id) else None
                for base in saved.pictures]


def _filled(engine: Engine, settings: Settings, clip: _Clip, saved: SavedCard) -> list[Base]:
    places = _open_places(engine, saved)
    kept = [base for base in places if base is not None]
    chosen = _choose_pictures(engine, settings, clip, presets()[saved.preset], kept)
    moments = iter(chosen[len(kept):])
    return [base or next(moments) for base in places]


def _from_saved(clip: _Clip, position: Position, saved: SavedCard, pictures: list[Base]) -> CardBumper:
    """The saved look with this clip's pictures; an intro also gets this clip's words."""
    text = saved.text if position == "outro" else _usual_text(clip, presets()[saved.preset], position, pictures)
    return CardBumper.model_validate(
        {**saved.model_dump(), "pictures": [base.model_dump() for base in pictures], "text": text})


def card_from_saved(
    engine: Engine, settings: Settings, clip_id: str, position: Position, saved: SavedCard
) -> CardBumper:
    """A card that is ready to use in this clip. Its own picture stays, also when nobody is seen on it."""
    with _reading(engine, settings, clip_id) as clip:
        if not presets()[saved.preset].needs_person or any(_open_places(engine, saved)):
            return _from_saved(clip, position, saved, _filled(engine, settings, clip, saved))
        return _with_a_person(engine, settings, clip_id, clip, position, [],
                              lambda base: _from_saved(clip, position, saved, [base]))


def saved_card_sample(
    engine: Engine, settings: Settings, clip_id: str, position: Position, saved: SavedCard, name: str
) -> Path:
    return _sample(engine, settings, clip_id, position, name, lambda clip: _from_saved(
        clip, position, saved, _filled(engine, settings, clip, saved)))
