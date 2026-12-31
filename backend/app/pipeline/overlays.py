"""Bundled Twemoji PNG lookup, emoji/speaker-emoji overlay conversion, and logo asset resolution (S4)."""
import math
from collections.abc import Sequence
from pathlib import Path

from pydantic import ValidationError
from sqlalchemy import Engine
from sqlalchemy.orm import Session as SASession
from sqlmodel import Session

from app.core.config import Settings
from app.core.errors import AppError
from app.db.engine import get_engine, session_scope
from app.db.tables import Asset
from app.domain.canvas import DEFAULT_CANVAS, Canvas
from app.domain.clip_doc import Overlay, StickerSource, StickerStyle, SubtitleLineV2
from app.domain.emoji_set import EMOJI_DIR, EMOJI_SET_PATH, emoji_file
from app.pipeline.render_v2 import LOGO_ANCHORS, LogoInput, PngOverlay

SPEAKER_EMOJI_SIZE = 96
DEFAULT_EMOJI_SIZE = 160
SPEAKER_EMOJI_DISTANCE_FACTOR = 1.2


def _finite_float(value: object, name: str) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise AppError("VALIDATION", f"Nilai '{name}' harus berupa angka valid.", status=422)
    return float(value)


def _positive_int(value: object, name: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
        raise AppError("VALIDATION", f"Nilai '{name}' harus bilangan bulat positif.", status=422)
    return value


def emoji_png(emoji: str) -> Path:
    """Resolve an emoji character (with or without U+FE0F) to its bundled Twemoji PNG path."""
    filename = emoji_file(emoji)
    if filename is None:
        raise AppError("VALIDATION", f"Emoji '{emoji}' belum tersedia.", status=422)
    path = EMOJI_DIR / filename
    if not path.is_file():
        raise AppError("VALIDATION", f"Emoji '{emoji}' belum tersedia.", status=422)
    return path


def _speaker_emoji_y(sub_cfg: dict, canvas: Canvas, block_top: float | None) -> float:
    """Centre of the emoji above the subtitle, as a fraction of the canvas; offsets are already canvas px.

    ``block_top`` is the measured top of a line with keywords; without it the text counts as one row.
    """
    pos = sub_cfg.get("position") or {}
    anchor = pos.get("anchor", "bottom")
    offset_y = _finite_float(pos.get("offset_y", 420), "subtitle.position.offset_y")
    sub_size = _positive_int(sub_cfg.get("size", 104), "subtitle.size")
    if block_top is not None:
        sub_top = block_top
    elif anchor == "bottom":
        sub_top = canvas.height - offset_y - sub_size
    elif anchor == "middle":
        sub_top = (canvas.height / 2) + offset_y - (sub_size / 2)
    elif anchor == "top":
        sub_top = offset_y
    else:
        raise AppError("VALIDATION", f"Anchor posisi '{anchor}' tidak dikenal.", status=422)
    center_y = sub_top - SPEAKER_EMOJI_DISTANCE_FACTOR * SPEAKER_EMOJI_SIZE
    half = SPEAKER_EMOJI_SIZE / 2
    return max(half, min(canvas.height - half, center_y)) / canvas.height


def _resolve_sticker_asset(
    asset_id: str,
    session_or_engine: Engine | Session | SASession | None,
    settings: Settings | None,
    resolver: object | None,
) -> Path:
    asset_fn = getattr(resolver, "asset", None) if resolver is not None else None
    if callable(asset_fn):
        resolved = Path(asset_fn(asset_id))
        if not resolved.is_file():
            raise AppError("VALIDATION", "Gambar stiker tidak ditemukan; hapus atau ganti unsurnya", status=422)
        return resolved

    db = session_or_engine
    if db is None and settings is not None:
        db = get_engine(settings)
    if db is None:
        raise AppError("VALIDATION", "Gambar stiker tidak ditemukan; hapus atau ganti unsurnya", status=422)

    if isinstance(db, SASession):
        asset = db.get(Asset, asset_id, populate_existing=True)
    elif isinstance(db, Engine):
        with session_scope(db) as session:
            asset = session.get(Asset, asset_id, populate_existing=True)
    else:
        raise TypeError("session_or_engine harus berupa sqlalchemy.Engine atau sqlmodel.Session")

    if asset is None or asset.type != "image" or not asset.path:
        raise AppError("VALIDATION", "Gambar stiker tidak ditemukan; hapus atau ganti unsurnya", status=422)

    raw_path = Path(asset.path)
    if raw_path.is_absolute():
        path = raw_path
    elif settings is not None:
        path = Path(settings.data_dir) / raw_path
    else:
        raise AppError("VALIDATION", "Gambar stiker tidak ditemukan; hapus atau ganti unsurnya", status=422)

    if not path.is_file():
        raise AppError("VALIDATION", "Gambar stiker tidak ditemukan; hapus atau ganti unsurnya", status=422)
    return path


def overlay_pngs(
    overlays: list[Overlay],
    lines: list[dict],
    style: dict,
    *,
    session_or_engine: Engine | Session | SASession | None = None,
    settings: Settings | None = None,
    resolver: object | None = None,
    canvas: Canvas = DEFAULT_CANVAS,
    block_tops: Sequence[float | None] | None = None,
) -> list[PngOverlay]:
    """Build ``PngOverlay`` inputs from legacy emoji overlays, speaker emojis, and V15c stickers.

    ``block_tops`` belongs to ``lines`` one by one: see ``ass_keyword.keyword_block_tops``.
    """
    out: list[PngOverlay] = []
    parsed: list[Overlay] = [
        raw_ov if isinstance(raw_ov, Overlay) else Overlay.model_validate(raw_ov)
        for raw_ov in overlays
    ]
    for ov in parsed:
        if ov.type != "emoji":
            continue
        start = _finite_float(ov.start, "overlay.start")
        end = _finite_float(ov.end, "overlay.end")
        if end <= start:
            raise AppError("VALIDATION", "Rentang waktu overlay emoji tidak valid.", status=422)
        x = _finite_float(ov.x, "overlay.x")
        y = _finite_float(ov.y, "overlay.y")
        rotation = _finite_float(ov.rotation, "overlay.rotation")
        ov_style = ov.style or {}
        if not isinstance(ov_style, dict):
            raise AppError("VALIDATION", "Gaya overlay emoji harus berupa objek.", status=422)
        raw_size = ov_style.get("size")
        size = DEFAULT_EMOJI_SIZE if raw_size is None else _positive_int(raw_size, "overlay.style.size")
        out.append(
            PngOverlay(
                path=emoji_png(ov.emoji or ""),
                x=x,
                y=y,
                size=size,
                start=start,
                end=end,
                rotation=rotation,
            )
        )

    sticker_ovs = [(idx, ov) for idx, ov in enumerate(parsed) if ov.type == "sticker"]
    sticker_ovs.sort(key=lambda pair: (pair[1].start, pair[0]))
    for _, ov in sticker_ovs:
        start = _finite_float(ov.start, "overlay.start")
        end = _finite_float(ov.end, "overlay.end")
        if end <= start:
            raise AppError("VALIDATION", "Rentang waktu stiker tidak valid.", status=422)
        x = _finite_float(ov.x, "overlay.x")
        y = _finite_float(ov.y, "overlay.y")
        rotation = _finite_float(ov.rotation, "overlay.rotation")
        try:
            st = StickerStyle.model_validate(ov.style or {})
        except (ValidationError, ValueError) as exc:
            raise AppError("VALIDATION", "Data keyframe stiker tidak valid.", status=422) from exc
        src = StickerSource.model_validate(ov.source)
        if src.kind == "emoji":
            assert src.emoji is not None
            path = emoji_png(src.emoji)
            height = max(1, round(st.size / src.aspect)) if src.aspect else st.size
        else:
            assert src.asset_id is not None
            assert src.aspect is not None
            path = _resolve_sticker_asset(src.asset_id, session_or_engine, settings, resolver)
            height = max(1, round(st.size / src.aspect))
        anim = st.animation
        out.append(
            PngOverlay(
                path=path,
                x=x,
                y=y,
                size=st.size,
                height=height,
                start=start,
                end=end,
                rotation=rotation,
                opacity=st.opacity,
                in_type=anim.in_ if anim else "none",
                out_type=anim.out if anim else "none",
                legacy=False,
                keyframes=tuple(kf.model_dump() for kf in st.keyframes) if st.keyframes else (),
            )
        )

    sub_cfg = (style or {}).get("subtitle") or {}
    if sub_cfg.get("enabled", True) and sub_cfg.get("speaker_emoji"):
        for line, block_top in zip(lines, block_tops or [None] * len(lines), strict=True):
            if isinstance(line, SubtitleLineV2):
                emoji = line.speaker_emoji
                raw_start, raw_end = line.start, line.end
            else:
                emoji = line.get("speaker_emoji")
                raw_start, raw_end = line.get("start"), line.get("end")
            if emoji is None or (isinstance(emoji, str) and not emoji.strip()):
                continue
            start = _finite_float(raw_start, "line.start")
            end = _finite_float(raw_end, "line.end")
            if end <= start:
                continue
            out.append(
                PngOverlay(
                    path=emoji_png(emoji),
                    x=0.5,
                    y=_speaker_emoji_y(sub_cfg, canvas, block_top),
                    size=SPEAKER_EMOJI_SIZE,
                    start=start,
                    end=end,
                    rotation=0.0,
                )
            )
    return out


def resolve_logo(
    session_or_engine: Engine | Session | SASession,
    style: dict,
    settings: Settings,
) -> LogoInput | None:
    """Resolve enabled ``style['logo']`` ``Asset`` row and file path into a ``LogoInput``."""
    logo_cfg = (style or {}).get("logo")
    if not logo_cfg:
        return None
    if not isinstance(logo_cfg, dict):
        raise AppError("VALIDATION", "Konfigurasi logo tidak valid.", status=422)
    if not logo_cfg.get("enabled"):
        return None

    asset_id = logo_cfg.get("asset_id")
    if not isinstance(asset_id, str) or not asset_id.strip():
        raise AppError("VALIDATION", "Logo tidak ditemukan; unggah ulang.", status=422)

    if isinstance(session_or_engine, SASession):
        asset = session_or_engine.get(Asset, asset_id, populate_existing=True)
    elif isinstance(session_or_engine, Engine):
        with session_scope(session_or_engine) as session:
            asset = session.get(Asset, asset_id, populate_existing=True)
    else:
        raise TypeError("session_or_engine harus berupa sqlalchemy.Engine atau sqlmodel.Session")

    if asset is None or not asset.path:
        raise AppError("VALIDATION", "Logo tidak ditemukan; unggah ulang.", status=422)

    raw_path = Path(asset.path)
    path = raw_path if raw_path.is_absolute() else Path(settings.data_dir) / raw_path
    if not path.is_file():
        raise AppError("VALIDATION", "Logo tidak ditemukan; unggah ulang.", status=422)

    anchor = logo_cfg.get("anchor")
    if anchor not in LOGO_ANCHORS:
        raise AppError("VALIDATION", f"Anchor logo '{anchor}' tidak dikenal.", status=422)
    size = _positive_int(logo_cfg.get("size"), "logo.size")
    opacity = _finite_float(logo_cfg.get("opacity"), "logo.opacity")
    if not 0.0 <= opacity <= 1.0:
        raise AppError("VALIDATION", "Opasitas logo harus antara 0 dan 1.", status=422)

    return LogoInput(path=path, anchor=anchor, size=size, opacity=opacity)
