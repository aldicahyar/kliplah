"""Bundled Twemoji PNG lookup, emoji/speaker-emoji overlay conversion, and logo asset resolution (S4)."""
import json
import math
from functools import lru_cache
from pathlib import Path

from sqlalchemy import Engine
from sqlalchemy.orm import Session as SASession
from sqlmodel import Session

from app.core.config import BACKEND_DIR, Settings
from app.core.errors import AppError
from app.db.engine import session_scope
from app.db.tables import Asset
from app.domain.clip_doc import Overlay, SubtitleLineV2
from app.pipeline.render import OUT_H
from app.pipeline.render_v2 import LOGO_ANCHORS, LogoInput, PngOverlay

EMOJI_SET_PATH = BACKEND_DIR / "app" / "data" / "emoji_set.json"
EMOJI_DIR = BACKEND_DIR / "assets" / "emoji"
SPEAKER_EMOJI_SIZE = 96
DEFAULT_EMOJI_SIZE = 160
SPEAKER_EMOJI_DISTANCE_FACTOR = 1.2

_SPEAKER_CENTER_MIN_Y = SPEAKER_EMOJI_SIZE / 2
_SPEAKER_CENTER_MAX_Y = OUT_H - SPEAKER_EMOJI_SIZE / 2


def _finite_float(value: object, name: str) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise AppError("VALIDATION", f"Nilai '{name}' harus berupa angka valid.", status=422)
    return float(value)


def _positive_int(value: object, name: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
        raise AppError("VALIDATION", f"Nilai '{name}' harus bilangan bulat positif.", status=422)
    return value


@lru_cache
def _load_emoji_maps(set_path: str) -> tuple[dict[str, str], dict[str, str]]:
    raw = json.loads(Path(set_path).read_text(encoding="utf-8"))
    by_emoji: dict[str, str] = {}
    by_codepoints: dict[str, str] = {}
    for entry in raw:
        filename = entry["file"]
        norm_emoji = entry["emoji"].replace("\ufe0f", "")
        norm_cp = "-".join(part for part in entry["codepoints"].lower().split("-") if part != "fe0f")
        by_emoji[norm_emoji] = filename
        by_codepoints[norm_cp] = filename
    return by_emoji, by_codepoints


def emoji_png(emoji: str) -> Path:
    """Resolve an emoji character (with or without U+FE0F) to its bundled Twemoji PNG path."""
    if not isinstance(emoji, str) or not emoji.strip():
        raise AppError("VALIDATION", f"Emoji '{emoji}' belum tersedia.", status=422)
    cleaned = emoji.strip().replace("\ufe0f", "")
    codepoints = "-".join(f"{ord(ch):x}" for ch in cleaned)
    by_emoji, by_codepoints = _load_emoji_maps(str(EMOJI_SET_PATH))
    filename = by_emoji.get(cleaned) or by_codepoints.get(codepoints)
    if filename is None:
        raise AppError("VALIDATION", f"Emoji '{emoji}' belum tersedia.", status=422)
    path = EMOJI_DIR / filename
    if not path.is_file():
        raise AppError("VALIDATION", f"Emoji '{emoji}' belum tersedia.", status=422)
    return path


def _speaker_emoji_y(sub_cfg: dict) -> float:
    pos = sub_cfg.get("position") or {}
    anchor = pos.get("anchor", "bottom")
    offset_y = _finite_float(pos.get("offset_y", 420), "subtitle.position.offset_y")
    sub_size = _positive_int(sub_cfg.get("size", 104), "subtitle.size")
    if anchor == "bottom":
        sub_top = OUT_H - offset_y - sub_size
    elif anchor == "middle":
        sub_top = (OUT_H / 2) + offset_y - (sub_size / 2)
    elif anchor == "top":
        sub_top = offset_y
    else:
        raise AppError("VALIDATION", f"Anchor posisi '{anchor}' tidak dikenal.", status=422)
    center_y = sub_top - SPEAKER_EMOJI_DISTANCE_FACTOR * SPEAKER_EMOJI_SIZE
    clamped = max(_SPEAKER_CENTER_MIN_Y, min(_SPEAKER_CENTER_MAX_Y, center_y))
    return clamped / OUT_H


def overlay_pngs(overlays: list[Overlay], lines: list[dict], style: dict) -> list[PngOverlay]:
    """Build ``PngOverlay`` inputs from emoji overlays and enabled per-line ``speaker_emoji`` entries."""
    out: list[PngOverlay] = []
    for raw_ov in overlays:
        ov = raw_ov if isinstance(raw_ov, Overlay) else Overlay.model_validate(raw_ov)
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

    sub_cfg = (style or {}).get("subtitle") or {}
    if sub_cfg.get("enabled", True) and sub_cfg.get("speaker_emoji"):
        speaker_y: float | None = None
        for line in lines:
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
            if speaker_y is None:
                speaker_y = _speaker_emoji_y(sub_cfg)
            out.append(
                PngOverlay(
                    path=emoji_png(emoji),
                    x=0.5,
                    y=speaker_y,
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
