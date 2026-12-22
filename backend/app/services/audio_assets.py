"""Save uploaded music and sound effects (V17)."""
from __future__ import annotations

import logging
import uuid
from pathlib import Path
from typing import BinaryIO

from sqlalchemy import Engine

from app.core.config import Settings
from app.db.engine import session_scope
from app.db.tables import Asset
from app.domain.audio_mix import TABLE
from app.pipeline.audio_import import UNSUPPORTED, AudioKind, import_audio, save_failed
from app.services._common import err

log = logging.getLogger(__name__)

AUDIO_EXTS = frozenset(f".{ext}" for ext in TABLE["upload"]["extensions"])
MAX_UPLOAD_MB = int(TABLE["upload"]["max_mb"])
MAX_NAME_CHARS = 120
_CHUNK_BYTES = 1024 * 1024


def _copy_limited(source: BinaryIO, target: Path, max_mb: int) -> None:
    written = 0
    with target.open("wb") as out:
        while chunk := source.read(_CHUNK_BYTES):
            written += len(chunk)
            if written > max_mb * _CHUNK_BYTES:
                raise err("VALIDATION", f"Ukuran berkas maksimal {max_mb} MB.")
            out.write(chunk)


def save_audio_upload(
    engine: Engine, settings: Settings, source: BinaryIO, filename: str, kind: AudioKind, *,
    max_mb: int = MAX_UPLOAD_MB,
) -> Asset:
    """Check, level and store one uploaded file. A failure at any step leaves no file and no row behind."""
    ext = Path(filename).suffix.lower()
    if ext not in AUDIO_EXTS:
        raise err("VALIDATION", UNSUPPORTED)
    asset_id = uuid.uuid4().hex
    assets_dir = Path(settings.data_dir) / "assets"
    assets_dir.mkdir(parents=True, exist_ok=True)
    raw, partial = assets_dir / f"{asset_id}.upload{ext}", assets_dir / f"{asset_id}.tmp.flac"
    final = assets_dir / f"{asset_id}.flac"
    try:
        _copy_limited(source, raw, max_mb)
        duration = import_audio(raw, partial, kind)
        partial.replace(final)
    except OSError as exc:
        log.exception("Unggahan audio %s tidak bisa disimpan", asset_id)
        raise save_failed() from exc
    finally:
        raw.unlink(missing_ok=True)
        partial.unlink(missing_ok=True)

    asset = Asset(id=asset_id, type=kind, path=f"assets/{final.name}", duration_sec=duration,
                  name=Path(filename).stem[:MAX_NAME_CHARS])
    try:
        with session_scope(engine) as s:
            s.add(asset)
    except BaseException:
        final.unlink(missing_ok=True)
        raise
    return asset
