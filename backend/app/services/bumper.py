"""Make the intro or outro of a clip: gather what it needs from the database, then make it once per content (V23)."""
import logging
import os
import subprocess
from collections.abc import Callable
from contextlib import AbstractContextManager
from dataclasses import asdict, dataclass, replace
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import uuid4

import numpy as np
from pydantic import ValidationError
from sqlalchemy import Engine
from sqlmodel import Session

from app.core.config import Settings
from app.core.errors import AppError
from app.core.fs import atomic_write_json, read_json, remove_leftovers
from app.core.keyed_lock import KeyedLock
from app.db.engine import session_scope
from app.db.tables import Asset, Clip, Project
from app.domain.audio_mix import VOLUME_MAX, sfx_gain
from app.domain.bumper import (
    FRAME_RATE,
    Bumpers,
    BumperSound,
    BumperSpec,
    CardBumper,
    Position,
    TeaserBumper,
    VideoBumper,
    bumper_frames,
    presets,
    read_bumpers,
    teaser_start,
)
from app.domain.canvas import Canvas, canvas_for
from app.domain.color_filter import resolve_filter
from app.domain.cover import (
    AssetBase,
    CardCoverSpec,
    CoverFace,
    FrameBase,
    cover_moment,
    crop_pixel_rect,
    parse_cover,
)
from app.domain.framing import PixelRect, preview_size
from app.domain.render_spec import bumper_dir
from app.domain.sfx_set import sfx_path
from app.domain.source_label import clip_label_text
from app.domain.style import effective_style
from app.pipeline.ass_cover import still_label
from app.pipeline.bumper_card import card_command, still_command, write_scene
from app.pipeline.bumper_scenes import build_scene, picture_places, text_covers_face
from app.pipeline.bumper_scenes.types import CardInput, CardScene, PicturePlace
from app.pipeline.bumper_segment import DEFAULT_TAGS, ColorTags, SoundInput, fade_for, teaser_command, video_command
from app.pipeline.cover_image import read_picture
from app.pipeline.person_cutout import person_alpha
from app.pipeline.render import _probe
from app.pipeline.render_v2 import LogoInput
from app.services._common import domain_errors, err, fetch
from app.services.bumper_refs import check_bumper_refs
from app.services.cover import (
    BasePicture,
    FrameSource,
    asset_name,
    clip_logo,
    color_at,
    digest,
    ensure_picture,
    frame_name,
    frame_source,
    picture_source,
    prune,
    still_there,
)
from app.services.cover_jobs import clip_places, remove_what_was_deleted
from app.services.styles import clip_base_style

log = logging.getLogger(__name__)

BUMPER_FORMAT_VERSION = 2  # raise it when the same choices should give a different result
KEEP_PREVIEWS, KEEP_FINALS = 4, 2
SAMPLE_SHORT_SIDE = 240
FFMPEG_TIMEOUT_S = 120
FAILED = "Bumper gagal dibuat. Coba lagi."
SOURCE_GONE = "Video sumber sudah dihapus. Pilih gambar lain untuk bumper."
MOMENT_GONE = "Momen cuplikan intro sudah terpangkas dari klip. Pilih lagi di menu Bumper."
_NEAR_S = 0.1  # length of video looked at around a moment outside the clip
_LOCKS = KeyedLock()


def hold_lock(name: str) -> AbstractContextManager[None]:
    """Serialize work touching ``name`` with bumper generation and pruning."""
    return _LOCKS.hold(name)


@dataclass(frozen=True)
class BumperInputs:
    """Everything an intro or outro needs, so no database session is open while ffmpeg runs.

    ``video`` is the imported video of a video bumper; for a teaser the caller fills in the finished clip.
    """

    folder: Path
    canvas: Canvas
    position: Position
    spec: BumperSpec
    models_dir: Path
    pictures: tuple[BasePicture, ...] = ()
    label: tuple[str, dict] | None = None
    logo: LogoInput | None = None
    sound: SoundInput | None = None
    video: Path | None = None
    start: float = 0.0


@dataclass(frozen=True)
class Segment:
    path: Path
    frames: int
    key: str
    covers_face: bool
    pictures: tuple[PicturePlace, ...] = ()


def _moment(clip: Clip, style: dict, base: FrameBase) -> tuple[dict | None, float, dict | None]:
    """The piece showing ``base``, its time, and the color filter there. A moment outside the clip has no piece and
    gets the filter the clip has everywhere else."""
    moment = cover_moment(base, clip.pieces)
    if moment is None:
        return None, base.source_t, resolve_filter(None, style["color_filter"])
    return clip.pieces[moment.piece_index], moment.source_t, color_at(clip, style, moment.output_t)


def _picture_name(clip: Clip, style: dict, base: FrameBase | AssetBase) -> str:
    if isinstance(base, AssetBase):
        return asset_name(base)
    _piece, source_t, color = _moment(clip, style, base)
    return frame_name(base.project_id, source_t, color)


def _saved_card_cover_pictures(clip: Clip) -> list[FrameBase | AssetBase]:
    if clip.cover is None:
        return []
    try:
        parsed = parse_cover(clip.cover)
    except ValidationError:
        log.warning("Sampul tersimpan klip %s tidak valid saat menjaga cache gambar bumper.", clip.id)
        return []
    return list(parsed.pictures) if isinstance(parsed, CardCoverSpec) else []


def saved_names(clip: Clip, style: dict) -> tuple[str, ...]:
    """Pictures of the stored intro, outro, and card cover: their videos may be deleted by now."""
    bumpers = read_bumpers(clip.bumpers)
    bases: list[FrameBase | AssetBase] = [
        base for spec in (bumpers.intro, bumpers.outro) if isinstance(spec, CardBumper) for base in spec.pictures
    ]
    bases.extend(_saved_card_cover_pictures(clip))
    return tuple(_picture_name(clip, style, base) for base in bases)


def frame_for(session: Session, settings: Settings, clip: Clip, style: dict, base: FrameBase) -> FrameSource:
    piece, source_t, color = _moment(clip, style, base)
    try:
        if piece is not None:
            return frame_source(session, settings, piece, source_t, color)
        try:
            start = max(0.0, source_t - _NEAR_S)
            before = {"project_id": base.project_id, "start": start, "end": start + _NEAR_S}
            return frame_source(session, settings, before, source_t, color)
        except AppError as exc:
            if exc.code == "INVALID_STATE":
                raise
            # Nothing was downloaded before the moment: it is the start of a range.
            after = {"project_id": base.project_id, "start": source_t, "end": source_t + _NEAR_S}
            return frame_source(session, settings, after, source_t, color)
    except AppError as exc:
        log.info("Gambar bumper klip %s di detik %s tidak bisa diambil: %s", clip.id, source_t, exc.message)
        raise err("INVALID_STATE", SOURCE_GONE) from exc


def _pictures(
    session: Session, settings: Settings, clip: Clip, style: dict, bases: list[FrameBase | AssetBase]
) -> tuple[BasePicture, ...]:
    folder, names = bumper_dir(clip, settings), [_picture_name(clip, style, base) for base in bases]
    spared = (*names, *saved_names(clip, style))
    found = []
    for base, name in zip(bases, names, strict=True):
        source = None
        if not (folder / name).is_file():
            source = (picture_source(session, settings, base) if isinstance(base, AssetBase)
                      else frame_for(session, settings, clip, style, base))
        found.append(BasePicture(folder, name, source, spared, FAILED))
    return tuple(found)


def _sound(session: Session, settings: Settings, sound: BumperSound | None) -> SoundInput | None:
    if sound is None:
        return None
    if sound.source == "builtin":
        path = sfx_path(sound.sound_id)
    else:
        asset = session.get(Asset, sound.sound_id)
        path = None if asset is None else Path(settings.data_dir) / asset.path
    if path is None or not path.is_file():
        raise err("INVALID_STATE", "Berkas efek suara tidak ditemukan; hapus atau ganti efeknya.")
    return SoundInput(path, sfx_gain(VOLUME_MAX, sound.volume))


def _video(session: Session, settings: Settings, spec: VideoBumper) -> Path:
    path = Path(settings.data_dir) / fetch(session, Asset, spec.asset_id, "Video").path
    if not path.is_file():
        raise err("INVALID_STATE", "Video bumper tidak ditemukan; unggah ulang.")
    return path


def _outro_label(session: Session, clip: Clip, style: dict, position: Position) -> tuple[str, dict] | None:
    if position != "outro" or style["source_label"]["timing"] != "outro":
        return None
    text = clip_label_text(clip, session.get(Project, clip.project_id))
    return (text, still_label(style["source_label"])) if text else None


def bumper_inputs(
    session: Session, settings: Settings, clip: Clip, position: Position, spec: BumperSpec
) -> BumperInputs:
    """Refuses with a message for the user when ``spec`` cannot be made for this clip."""
    with domain_errors("bumpers"):
        checked = Bumpers(**{position: spec})
    check_bumper_refs(session, clip.project_id, checked)
    spec = checked.intro if position == "intro" else checked.outro
    inputs = BumperInputs(bumper_dir(clip, settings), canvas_for(clip.aspect), position, spec,
                          Path(settings.data_dir) / "models")
    if isinstance(spec, VideoBumper):
        return replace(inputs, video=_video(session, settings, spec))
    if isinstance(spec, TeaserBumper):
        start = teaser_start(spec, clip.pieces)
        if start is None:
            raise err("INVALID_STATE", MOMENT_GONE)
        return replace(inputs, start=start)
    style = effective_style(clip_base_style(session, clip), clip.style_override)
    return replace(
        inputs, pictures=_pictures(session, settings, clip, style, spec.pictures),
        label=_outro_label(session, clip, style, position),
        logo=clip_logo(session, settings, clip, style) if spec.show_logo else None,
        sound=_sound(session, settings, spec.sound))


def _key(inputs: BumperInputs, out_size: tuple[int, int], tags: ColorTags, cover: Path | None) -> str:
    """Same key, same video. Pictures, uploads and covers never change under the same name; a rendered clip does."""
    logo, sound, teaser = inputs.logo, inputs.sound, None
    if isinstance(inputs.spec, TeaserBumper):
        teaser = [inputs.start, inputs.video.stat().st_mtime_ns]
    return digest([
        BUMPER_FORMAT_VERSION, inputs.canvas.id, out_size, inputs.position, inputs.spec.model_dump(mode="json"),
        [picture.name for picture in inputs.pictures], inputs.label, logo and [logo.path.name, logo.size, logo.opacity],
        sound and [sound.path.name, sound.gain], inputs.video and inputs.video.name, teaser, asdict(tags),
        cover and cover.name,
    ])


def _remap_face(face: CoverFace | None, crop: PixelRect, src_w: int, src_h: int) -> CoverFace | None:
    if face is None:
        return None
    centre_x, centre_y = (face.x0 + face.x1) / 2 * src_w, (face.y0 + face.y1) / 2 * src_h
    if not (crop.x <= centre_x <= crop.x + crop.w and crop.y <= centre_y <= crop.y + crop.h):
        return None
    x0 = max(0.0, min(1.0, (face.x0 * src_w - crop.x) / crop.w))
    y0 = max(0.0, min(1.0, (face.y0 * src_h - crop.y) / crop.h))
    x1 = max(0.0, min(1.0, (face.x1 * src_w - crop.x) / crop.w))
    y1 = max(0.0, min(1.0, (face.y1 * src_h - crop.y) / crop.h))
    if x1 <= x0 or y1 <= y0:
        return None
    return CoverFace(x0=x0, y0=y0, x1=x1, y1=y1)


def _prepare_person(
    pictures: tuple[np.ndarray, ...], spec: CardBumper, preset_id: str, models_dir: Path, *, need_person: bool
) -> tuple[tuple[np.ndarray, ...], CardBumper, np.ndarray]:
    base, first = spec.pictures[0], pictures[0]
    if base.crop is not None:
        height, width = first.shape[:2]
        crop = crop_pixel_rect(base.crop, width, height)
        first = first[crop.y : crop.y + crop.h, crop.x : crop.x + crop.w]
        updates: dict[str, object] = {"crop": None}
        if isinstance(base, FrameBase):
            updates["face"] = _remap_face(base.face, crop, width, height)
        # Copy instead of mutating ``inputs.spec`` so cache keys and caller state stay intact.
        base = base.model_copy(update=updates)
        spec = spec.model_copy(update={"pictures": [base, *spec.pictures[1:]]})
        pictures = (first, *pictures[1:])
    try:
        cutout = person_alpha(first, base.face if isinstance(base, FrameBase) else None, models_dir)
    except AppError as exc:
        if need_person:
            raise
        log.info("Contoh %s tanpa potongan orang: %s", preset_id, exc.message)
        cutout = np.ones(first.shape[:2], np.float32)
    return pictures, spec, cutout


def load_card(inputs: BumperInputs, *, need_person: bool = True) -> CardInput:
    """The card's pictures, taken from their videos if that has not happened yet.

    With ``need_person`` off, a picture without a person is used whole.
    """
    spec, preset = inputs.spec, presets()[inputs.spec.preset]
    with _LOCKS.hold(str(inputs.folder)):  # another request may not prune them before they are read
        pictures = tuple(read_picture(ensure_picture(picture)) for picture in inputs.pictures)
    cutout = None
    if preset.needs_person:
        pictures, spec, cutout = _prepare_person(pictures, spec, preset.id, inputs.models_dir, need_person=need_person)
    return CardInput(canvas=inputs.canvas, spec=spec, preset=preset, pictures=pictures, cutout=cutout,
                     label=inputs.label, logo=inputs.logo, duration=spec.duration)


def _run_ffmpeg(command: Callable[[Path], list[str]], target: Path) -> None:
    """Put the result of ``command(path)`` at ``target`` once it is complete."""
    temporary = target.with_name(f"tmp_{uuid4().hex}{target.suffix}")
    try:
        subprocess.run(command(temporary), capture_output=True, text=True, encoding="utf-8", errors="replace",
                       check=True, timeout=FFMPEG_TIMEOUT_S)
        os.replace(temporary, target)
    except (OSError, subprocess.SubprocessError) as exc:
        log.exception("Bumper %s gagal dibuat: %s", target.name, getattr(exc, "stderr", None) or exc)
        raise AppError("UNKNOWN", FAILED, status=500) from exc
    finally:
        temporary.unlink(missing_ok=True)


def _make_card(
    inputs: BumperInputs, out_size: tuple[int, int], tags: ColorTags, cover: Path | None, path: Path
) -> CardScene:
    spec, frames = inputs.spec, bumper_frames(inputs.spec)
    scene = build_scene(load_card(inputs))
    with TemporaryDirectory(prefix="tmp_", dir=inputs.folder, ignore_cleanup_errors=True) as work:
        files = write_scene(scene, Path(work))
        _run_ffmpeg(lambda out: card_command(
            files, inputs.canvas, frames, out, sound=inputs.sound, fade=fade_for(inputs.position, spec.transition),
            tags=tags, cover=cover, out_size=out_size), path)
    return scene


def _video_place(inputs: BumperInputs) -> tuple[PicturePlace, ...]:
    stream = next(s for s in _probe(inputs.video)["streams"] if s["codec_type"] == "video")
    across = stream["width"] * inputs.canvas.height - stream["height"] * inputs.canvas.width
    return (PicturePlace(0, inputs.spec.x, inputs.spec.focus_y, can_move_x=across > 0, can_move_y=across < 0),)


def _make(
    inputs: BumperInputs, out_size: tuple[int, int], tags: ColorTags, cover: Path | None, path: Path
) -> tuple[bool, tuple[PicturePlace, ...]]:
    """Write the video; returns what only the making of it tells: whether a face is covered, and the places."""
    spec = inputs.spec
    if isinstance(spec, CardBumper):
        scene = _make_card(inputs, out_size, tags, cover, path)
        return text_covers_face(scene), picture_places(scene, len(spec.pictures))
    if isinstance(spec, VideoBumper):
        _run_ffmpeg(lambda out: video_command(
            inputs.video, spec, out_size, inputs.canvas, out, position=inputs.position, tags=tags, cover=cover), path)
        return False, _video_place(inputs)
    _run_ffmpeg(lambda out: teaser_command(
        inputs.video, inputs.start, spec, out, canvas=inputs.canvas, tags=tags, cover=cover), path)
    return False, ()


def make_segment(
    inputs: BumperInputs, out_size: tuple[int, int], *, tags: ColorTags = DEFAULT_TAGS, cover: Path | None = None
) -> Segment:
    """The one place where intros and outros are made: previews and renders all come from here."""
    key, frames = _key(inputs, out_size, tags, cover), bumper_frames(inputs.spec)
    whole = out_size == (inputs.canvas.width, inputs.canvas.height)
    kind, keep = ("final", KEEP_FINALS) if whole else ("preview", KEEP_PREVIEWS)
    path = inputs.folder / f"{kind}_{key}.mp4"
    facts = path.with_suffix(".json")
    inputs.folder.mkdir(parents=True, exist_ok=True)
    with _LOCKS.hold(str(path)):
        known = read_json(facts)
        if known is None or not still_there(path) or not still_there(facts):
            remove_leftovers(inputs.folder, "tmp_*")
            covers_face, places = _make(inputs, out_size, tags, cover, path)
            known = {"covers_face": covers_face, "pictures": [asdict(place) for place in places]}
            atomic_write_json(facts, known)
            for suffix in (".mp4", ".json"):
                prune(inputs.folder, f"{kind}_*{suffix}", keep - 1, (path.with_suffix(suffix).name,))
    return Segment(path, frames, key, known["covers_face"], tuple(PicturePlace(**place) for place in known["pictures"]))


def make_sample(inputs: BumperInputs, name: str) -> Path:
    """A small picture of the card once everything stands still; one is kept for each ``name``."""
    spec, canvas = inputs.spec, inputs.canvas
    shrink = SAMPLE_SHORT_SIDE / min(canvas.width, canvas.height)
    size = round(canvas.width * shrink), round(canvas.height * shrink)
    path = inputs.folder / f"sample_{name}_{_key(inputs, size, DEFAULT_TAGS, None)}.jpg"
    inputs.folder.mkdir(parents=True, exist_ok=True)
    with _LOCKS.hold(str(path)):
        if not still_there(path):
            scene = build_scene(load_card(inputs, need_person=False))
            with TemporaryDirectory(prefix="tmp_", dir=inputs.folder, ignore_cleanup_errors=True) as work:
                files = write_scene(scene, Path(work))
                _run_ffmpeg(lambda out: still_command(
                    files, canvas, spec.duration - 1 / FRAME_RATE, out, size), path)
            prune(inputs.folder, f"sample_{name}_*.jpg", 0, (path.name,))
    return path


def preview_bumper(engine: Engine, settings: Settings, clip_id: str, position: Position, spec: BumperSpec) -> Segment:
    """``spec`` on the clip at half size; nothing is saved to the clip."""
    if isinstance(spec, TeaserBumper):
        raise err("VALIDATION", "Cuplikan diputar langsung dari klip.")
    with session_scope(engine) as session:
        clip = fetch(session, Clip, clip_id, "Klip")
        inputs, places = bumper_inputs(session, settings, clip, position, spec), clip_places(clip, settings)
    try:
        return make_segment(inputs, preview_size(inputs.canvas))
    finally:
        remove_what_was_deleted(engine, settings, places)
