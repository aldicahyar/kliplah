"""Make the cover of a clip: gather what it needs from the database, then compose it once per content."""
import hashlib
import json
import logging
import os
import shutil
from collections.abc import Callable
from dataclasses import dataclass
from functools import cache, partial
from pathlib import Path
from uuid import uuid4

from sqlalchemy import Engine
from sqlmodel import Session

from app.core.config import Settings
from app.core.errors import AppError
from app.db.engine import session_scope
from app.db.tables import Asset, Clip, Project
from app.domain.bumper import opens_with_cover
from app.domain.canvas import Canvas, canvas_for
from app.domain.color_filter import resolve_filter
from app.domain.cover import (
    AssetBase,
    CardCoverSpec,
    ClassicCoverSpec,
    CoverMoment,
    CoverSpec,
    FrameBase,
    cover_crop,
    cover_moment,
    cover_position,
    cover_state,
    crop_pixel_rect,
    parse_cover,
)
from app.domain.framing import preview_size
from app.domain.render_spec import DiskSourceResolver, cover_dir
from app.domain.source_label import source_info
from app.domain.style import effective_style
from app.pipeline.ass_cover import cover_ass, cover_text, covers_face, still_label
from app.pipeline.bumper_scenes.types import PicturePlace
from app.pipeline.cover_image import (
    COVER_FAILED,
    ComposeInput,
    compose_command,
    frame_command,
    picture_command,
    picture_size,
    shown_frame_seek,
    write_image,
)
from app.pipeline.overlays import resolve_logo
from app.pipeline.render import _probe
from app.pipeline.render_v2 import LogoInput
from app.services._common import fetch
from app.services.styles import clip_base_style

log = logging.getLogger(__name__)

COVER_FORMAT_VERSION = 1  # raise it when the same choices should give a different picture
KEEP_BASES, KEEP_FINALS, KEEP_PREVIEWS = 6, 2, 4
# Sound may outlast the picture, and the last frame may start well before the end: then look a little earlier.
STEPS_BACK_S = (0.0, 0.5, 2.0)
COVER_FILE = "cover.jpg"
_EPS = 0.0005


class CoverUnavailable(AppError):
    def __init__(self, message: str):
        super().__init__("INVALID_STATE", message, status=409)


@dataclass(frozen=True)
class FrameSource:
    path: Path
    seek_t: float
    height: int
    color: dict | None
    hdr_transfer: str | None = None


@dataclass(frozen=True)
class BasePicture:
    """An uncropped picture kept as ``name`` in ``folder``. Pictures in ``spared`` are never pruned to make room."""

    folder: Path
    name: str
    source: FrameSource | Path | None  # None: the picture is already there
    spared: tuple[str | None, ...]
    failure: str = COVER_FAILED


@dataclass(frozen=True)
class CoverInputs:
    """Everything a cover needs besides its ``CoverSpec``, so no database session is open while ffmpeg runs."""

    folder: Path
    canvas: Canvas
    base_name: str
    source: FrameSource | Path | None  # None: the base picture is already there
    saved_base: str | None  # never pruned, because its video may be deleted by now
    label: tuple[str, dict] | None
    logo: LogoInput | None
    spared_bases: tuple[str, ...] = ()  # pinned candidates kept so re-cropping survives video deletion


@dataclass(frozen=True)
class CoverImage:
    """A finished cover; ``x`` and ``focus_y`` are the place in use, also when it was automatic."""

    path: Path
    key: str
    covers_face: bool
    x: float
    focus_y: float
    can_move_x: bool
    can_move_y: bool
    pictures: tuple[PicturePlace, ...] = ()


def digest(value: object) -> str:
    """Short name for ``value``: 16 hex characters."""
    return hashlib.sha1(json.dumps(value, sort_keys=True, ensure_ascii=False).encode("utf-8")).hexdigest()[:16]


def segment_at(clip: Clip, output_t: float) -> dict | None:
    """Layout segment active at ``output_t``, or ``None`` if none has started by then."""
    started = [segment for segment in clip.layout_segments if segment["start"] <= output_t + _EPS]
    return max(started, key=lambda s: s["start"], default=None)


def color_at(clip: Clip, style: dict, output_t: float) -> dict | None:
    """Color filter the video has at ``output_t``."""
    segment = segment_at(clip, output_t) or {}
    return resolve_filter(segment.get("color"), style["color_filter"])


def _moment(clip: Clip, base: FrameBase) -> CoverMoment:
    moment = cover_moment(base, clip.pieces)
    if moment is None:
        raise CoverUnavailable("Momen sampul sudah terpangkas dari klip. Pilih frame lagi.")
    return moment


def asset_name(base: AssetBase) -> str:
    return f"base_{digest(['asset', base.asset_id])}.png"


def frame_name(project_id: str, source_t: float, color: dict | None) -> str:
    return f"base_{digest(['frame', project_id, source_t, color])}.png"


def _base_name(clip: Clip, style: dict, base: FrameBase | AssetBase) -> str:
    """Name without anything about the source file, so the picture is still found after that file is deleted."""
    if isinstance(base, AssetBase):
        return asset_name(base)
    moment = _moment(clip, base)
    return frame_name(base.project_id, moment.source_t, color_at(clip, style, moment.output_t))


def _pinned_base_names(clip: Clip, style: dict, folder: Path) -> tuple[str, ...]:
    # Imported lazily because ``cover_materials`` imports cache helpers from this module.
    from app.services.cover_materials import stored_candidates

    names: list[str] = []
    for candidate in stored_candidates(folder):
        if not candidate.pinned:
            continue
        moment = cover_moment(candidate.base, clip.pieces)
        if moment is not None:
            color = color_at(clip, style, moment.output_t)
            names.append(frame_name(candidate.base.project_id, moment.source_t, color))
        else:
            color = resolve_filter(None, style["color_filter"])
            names.append(frame_name(candidate.base.project_id, candidate.base.source_t, color))
    return tuple(dict.fromkeys(names))


def _saved_base_name(clip: Clip, style: dict) -> str | None:
    if clip.cover is None:
        return None
    spec = parse_cover(clip.cover)
    if isinstance(spec, CardCoverSpec):
        return None
    try:
        return _base_name(clip, style, spec.base)
    except CoverUnavailable:
        return None


def picture_source(session: Session, settings: Settings, base: AssetBase) -> Path:
    asset = session.get(Asset, base.asset_id)
    path = Path(settings.data_dir) / asset.path if asset is not None and asset.type == "image" else None
    if path is None or not path.is_file():
        raise AppError("NOT_FOUND", "Gambar sampul tidak ditemukan; unggah ulang.", status=404)
    return path


def frame_source(
    session: Session, settings: Settings, piece: dict, source_t: float, color: dict | None
) -> FrameSource:
    """The frame at ``source_t``, which lies inside ``piece``."""
    probe = cache(_probe)  # the resolver keeps no frame rate, and asking ffprobe twice takes time
    video = DiskSourceResolver(session, settings, probe=probe).piece(piece["project_id"], piece["start"], piece["end"])
    seek_t = shown_frame_seek(video.start + (source_t - piece["start"]), video.start, probe(video.path))
    return FrameSource(video.path, seek_t, video.height, color, video.hdr_transfer)


def _label(session: Session, clip: Clip, style: dict) -> tuple[str, dict] | None:
    project = session.get(Project, clip.project_id) if clip.project_id else None
    text = source_info(project).label_text if project is not None else ""
    return (text, still_label(style["source_label"])) if text else None


def clip_logo(session: Session, settings: Settings, clip: Clip, style: dict) -> LogoInput | None:
    """The clip's logo, also when the video does not show it. ``None``, and a warning, when it is not usable."""
    look = style["logo"] or {}
    if not look.get("asset_id"):
        return None
    try:
        return resolve_logo(session, {"logo": {**look, "enabled": True}}, settings)
    except AppError as exc:
        log.warning("Gambar untuk klip %s dibuat tanpa logo: %s", clip.id, exc.message)
        return None


def cover_inputs(session: Session, settings: Settings, clip: Clip, spec: ClassicCoverSpec) -> CoverInputs:
    style = effective_style(clip_base_style(session, clip), clip.style_override)
    folder, base_name = cover_dir(clip, settings), _base_name(clip, style, spec.base)
    source: FrameSource | Path | None = None
    if not (folder / base_name).is_file():
        if isinstance(spec.base, AssetBase):
            source = picture_source(session, settings, spec.base)
        else:
            moment = _moment(clip, spec.base)
            source = frame_source(session, settings, clip.pieces[moment.piece_index], moment.source_t,
                                  color_at(clip, style, moment.output_t))
    return CoverInputs(
        folder=folder,
        canvas=canvas_for(clip.aspect),
        base_name=base_name,
        source=source,
        saved_base=_saved_base_name(clip, style),
        label=_label(session, clip, style) if spec.show_source_label else None,
        logo=clip_logo(session, settings, clip, style) if spec.show_logo else None,
        spared_bases=_pinned_base_names(clip, style, folder),
    )


def cover_key(inputs: CoverInputs, spec: ClassicCoverSpec, *, preview: bool) -> str:
    """Same key, same picture. Known without making anything, so ``base`` counts with the user's own numbers."""
    drawn = spec.model_dump(mode="json", exclude={"first_frame", "show_source_label", "show_logo"})
    logo = inputs.logo and [inputs.logo.path.name, inputs.logo.size, inputs.logo.opacity]
    return digest([
        COVER_FORMAT_VERSION, preview, inputs.canvas.id, inputs.base_name, drawn, inputs.label, logo,
    ])


def _modified(path: Path) -> int:
    try:
        return path.stat().st_mtime_ns
    except FileNotFoundError:  # pruned by another request
        return 0


def prune(folder: Path, pattern: str, keep: int, spare: tuple[str | None, ...] = ()) -> None:
    files = sorted((path for path in folder.glob(pattern) if path.name not in spare), key=_modified, reverse=True)
    for path in files[keep:]:
        try:
            path.unlink(missing_ok=True)
        except OSError:  # still being sent to the browser; the next call removes it
            log.debug("Berkas %s masih dipakai", path.name)


def still_there(path: Path) -> bool:
    """Whether ``path`` can be used again; it then counts as new, because pictures in use are pruned last."""
    try:
        os.utime(path)
    except FileNotFoundError:  # not made yet, or pruned by another request
        return False
    return True


def ensure_picture(picture: BasePicture) -> Path:
    """The uncropped picture, taken only once."""
    path, source = picture.folder / picture.name, picture.source
    if still_there(path):
        return path
    if source is None:
        raise AppError("UNKNOWN", picture.failure, status=500)
    picture.folder.mkdir(parents=True, exist_ok=True)
    if isinstance(source, Path):
        written = write_image(partial(picture_command, source), path, picture.failure)
    else:
        times = dict.fromkeys(max(0.0, source.seek_t - back) for back in STEPS_BACK_S)
        written = any(write_image(partial(frame_command, source.path, t, source.height, source.color,
                                          hdr_transfer=source.hdr_transfer), path, picture.failure) for t in times)
    if not written:
        raise CoverUnavailable("Momen ini tidak punya gambar. Pilih frame lain.")
    prune(picture.folder, "base_*.png", KEEP_BASES, (picture.name, *picture.spared))
    return path


def ensure_base(inputs: CoverInputs) -> Path:
    """The uncropped picture behind the text."""
    return ensure_picture(
        BasePicture(inputs.folder, inputs.base_name, inputs.source, (inputs.saved_base, *inputs.spared_bases))
    )


def make_cover(inputs: CoverInputs, spec: ClassicCoverSpec, *, preview: bool) -> CoverImage:
    """The one place where covers are composed: previews, downloads and renders all come from here."""
    base = ensure_base(inputs)
    size, canvas = picture_size(base), inputs.canvas
    crop = cover_crop(spec.base, *size, canvas)
    free_crop = None if spec.base.crop is None else crop_pixel_rect(spec.base.crop, *size)
    layout = cover_text(spec, canvas, inputs.label, _logo_size(inputs.logo))
    key = cover_key(inputs, spec, preview=preview)
    kind, keep = ("preview", KEEP_PREVIEWS) if preview else ("final", KEEP_FINALS)
    path = inputs.folder / f"{kind}_{key}.jpg"
    if not still_there(path):
        ass_path = inputs.folder / f"tmp_{uuid4().hex}.ass"
        try:
            ass_path.write_text(cover_ass(spec, layout, canvas), encoding="utf-8")
            composed = ComposeInput(
                base=base, crop=crop, canvas=canvas, dim=spec.dim, block=layout.main and layout.main.rect,
                ass_path=ass_path, logo=inputs.logo, logo_box=layout.logo_box,
                out_size=preview_size(canvas) if preview else (canvas.width, canvas.height),
                free_crop=free_crop,
            )
            write_image(partial(compose_command, composed), path)
        finally:
            ass_path.unlink(missing_ok=True)
        prune(inputs.folder, f"{kind}_*.jpg", keep - 1, (path.name,))
    if free_crop is not None:
        return CoverImage(
            path=path, key=key, covers_face=False, x=0.5, focus_y=0.5, can_move_x=False, can_move_y=False,
        )
    x, focus_y = cover_position(spec.base, *size, canvas)
    face = spec.base.face if isinstance(spec.base, FrameBase) else None
    return CoverImage(
        path=path, key=key, covers_face=covers_face(layout, crop, face, size, canvas), x=x, focus_y=focus_y,
        can_move_x=crop.w < size[0], can_move_y=crop.h < size[1],
    )


def _logo_size(logo: LogoInput | None) -> tuple[int, int] | None:
    """Size on the canvas: the clip's logo width, with the height that belongs to it."""
    if logo is None:
        return None
    width, height = picture_size(logo.path)
    return logo.size, max(1, round(logo.size * height / width))


def _prepare_cover(
    session: Session, settings: Settings, clip: Clip, spec: ClassicCoverSpec | CardCoverSpec, *, preview: bool
) -> Callable[[], CoverImage]:
    if isinstance(spec, CardCoverSpec):
        # Imported lazily because ``cover_card`` imports shared cache helpers from this module via ``bumper``.
        from app.services import cover_card

        card_inputs = cover_card.card_cover_inputs(session, settings, clip, spec)
        return lambda: cover_card.make_card_cover(card_inputs, spec, preview=preview)
    classic_inputs = cover_inputs(session, settings, clip, spec)
    return lambda: make_cover(classic_inputs, spec, preview=preview)


def saved_cover(engine: Engine, settings: Settings, clip_id: str) -> CoverImage:
    """The stored cover at full size, as it would be right now."""
    with session_scope(engine) as session:
        clip = fetch(session, Clip, clip_id, "Klip")
        if clip.cover is None:
            raise CoverUnavailable("Klip ini belum punya sampul.")
        spec = parse_cover(clip.cover)
        build = _prepare_cover(session, settings, clip, spec, preview=False)
    return build()


def preview_cover(engine: Engine, settings: Settings, clip_id: str, spec: CoverSpec) -> CoverImage:
    """``spec`` on the clip at half size; nothing is saved to the clip."""
    with session_scope(engine) as session:
        clip = fetch(session, Clip, clip_id, "Klip")
        build = _prepare_cover(session, settings, clip, spec, preview=True)
    return build()


def cover_for_render(session: Session, settings: Settings, clip: Clip) -> CoverImage | None:
    """The cover for a finished video; ``None`` without a usable one. Only a cover in the video may stop its render."""
    if cover_state(clip.cover, clip.pieces) != "ok":
        return None
    spec = parse_cover(clip.cover)
    try:
        return _prepare_cover(session, settings, clip, spec, preview=False)()
    except (AppError, OSError) as exc:
        if spec.first_frame:
            raise
        log.warning("Klip %s dirender tanpa sampul: %s", clip.id, exc)
        return None


def opening_cover_key(session: Session, settings: Settings, clip: Clip) -> str | None:
    """Key of the cover the clip itself starts with; ``None`` when it starts with the footage."""
    if not opens_with_cover(clip) or cover_state(clip.cover, clip.pieces) != "ok":
        return None
    spec = parse_cover(clip.cover)
    if isinstance(spec, CardCoverSpec):
        from app.services import cover_card

        return cover_card.card_cover_key(cover_card.card_cover_inputs(session, settings, clip, spec), spec, preview=False)
    return cover_key(cover_inputs(session, settings, clip, spec), spec, preview=False)


def publish_cover(image: CoverImage | None, out_dir: Path) -> None:
    """Make ``cover.jpg`` next to the video the cover it was rendered with. A locked file never costs the video."""
    target = out_dir / COVER_FILE
    copy = out_dir / f"{COVER_FILE}.tmp"
    try:
        if image is None:
            target.unlink(missing_ok=True)
        else:
            shutil.copyfile(image.path, copy)
            os.replace(copy, target)
    except OSError as exc:
        log.warning("%s tidak bisa diperbarui: %s", target, exc)
        copy.unlink(missing_ok=True)
