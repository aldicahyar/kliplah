"""Save uploaded videos for the intro and outro of clips (V23)."""
import logging
import uuid
from pathlib import Path
from typing import BinaryIO

from sqlalchemy import Engine

from app.core.config import Settings
from app.core.fs import remove_leftovers
from app.db.engine import session_scope
from app.db.tables import Asset
from app.pipeline.video_import import import_video, save_failed
from app.services.audio_assets import MAX_NAME_CHARS
from app.services.uploads import copy_limited

log = logging.getLogger(__name__)

MAX_UPLOAD_MB = 100


def save_video_upload(engine: Engine, settings: Settings, source: BinaryIO, filename: str) -> Asset:
    """Check, convert and store one uploaded file. A failure at any step leaves no file and no row behind."""
    asset_id = uuid.uuid4().hex
    assets_dir = Path(settings.data_dir) / "assets"
    assets_dir.mkdir(parents=True, exist_ok=True)
    for pattern in ("*.upload", "*.tmp.*"):
        remove_leftovers(assets_dir, pattern)
    raw, partial = assets_dir / f"{asset_id}.upload", assets_dir / f"{asset_id}.tmp.mp4"
    final = assets_dir / f"{asset_id}.mp4"
    try:
        copy_limited(source, raw, MAX_UPLOAD_MB)
        video = import_video(raw, partial)
        partial.replace(final)
    except OSError as exc:
        log.exception("Unggahan video %s tidak bisa disimpan", asset_id)
        raise save_failed() from exc
    finally:
        raw.unlink(missing_ok=True)
        partial.unlink(missing_ok=True)

    asset = Asset(id=asset_id, type="video", path=f"assets/{final.name}", duration_sec=video.duration_s,
                  width=video.width, height=video.height, name=Path(filename).stem[:MAX_NAME_CHARS])
    try:
        with session_scope(engine) as s:
            s.add(asset)
    except BaseException:
        final.unlink(missing_ok=True)
        raise
    return asset
