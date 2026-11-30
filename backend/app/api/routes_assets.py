"""Asset routes: upload logo PNG/JPG/WEBP and serve the file."""
import uuid
from pathlib import Path

from fastapi import APIRouter, Depends, File, UploadFile
from sqlalchemy import Engine

from app.api.deps import file_or_404, get_engine_dep, get_settings_dep
from app.core.config import Settings
from app.core.errors import AppError
from app.db.engine import session_scope
from app.db.tables import Asset

router = APIRouter(prefix="/assets", tags=["assets"])

ALLOWED_TYPES = {"image/png", "image/jpeg", "image/webp"}
ALLOWED_EXTS = {".png", ".jpg", ".jpeg", ".webp"}
MAX_BYTES = 5 * 1024 * 1024  # 5 MB


def _ext_from_content_type(ct: str) -> str:
    return {
        "image/png": ".png",
        "image/jpeg": ".jpg",
        "image/webp": ".webp",
    }.get(ct, "")


@router.post("", status_code=201)
async def upload_asset(
    file: UploadFile = File(...),
    engine: Engine = Depends(get_engine_dep),
    settings: Settings = Depends(get_settings_dep),
) -> dict:
    """Upload a logo image (PNG/JPEG/WEBP, max 5 MB). Returns {id, type, url}."""
    ct = (file.content_type or "").lower()
    if ct not in ALLOWED_TYPES:
        # Also accept by extension
        suffix = Path(file.filename or "").suffix.lower()
        if suffix not in ALLOWED_EXTS:
            raise AppError("VALIDATION", "Aset harus berupa gambar PNG, JPEG, atau WEBP.", status=422)
        ext = suffix
    else:
        ext = _ext_from_content_type(ct)
        if not ext:
            suffix = Path(file.filename or "").suffix.lower()
            ext = suffix if suffix in ALLOWED_EXTS else ".png"

    data = await file.read()
    if len(data) > MAX_BYTES:
        raise AppError("VALIDATION", f"Ukuran file aset melebihi batas 5 MB ({len(data)} bytes).", status=422)
    if not data:
        raise AppError("VALIDATION", "File aset tidak boleh kosong.", status=422)

    asset_id = uuid.uuid4().hex
    rel_path = f"assets/{asset_id}{ext}"
    out_path = Path(settings.data_dir) / rel_path
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_bytes(data)

    with session_scope(engine) as s:
        asset = Asset(id=asset_id, type="logo", path=rel_path)
        s.add(asset)

    return {"id": asset_id, "type": "logo", "url": f"/api/assets/{asset_id}/file"}


@router.get("/{asset_id}/file")
def asset_file(
    asset_id: str,
    engine: Engine = Depends(get_engine_dep),
    settings: Settings = Depends(get_settings_dep),
):
    with session_scope(engine) as s:
        asset = s.get(Asset, asset_id)
    if asset is None:
        raise AppError("NOT_FOUND", f"Aset '{asset_id}' tidak ditemukan.", status=404)
    path = Path(settings.data_dir) / asset.path
    # determine media type from path
    ext = path.suffix.lower()
    mt = {"png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg", "webp": "image/webp"}.get(ext.lstrip("."), "application/octet-stream")
    return file_or_404(path, "aset", media_type=mt)
