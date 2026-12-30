"""Asset routes: upload logo/image PNG/JPG/WEBP, music/sfx audio or video, list, hide, and serve the file."""
import shutil
import struct
import subprocess
import uuid
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, Depends, File, Form, Query, Response, UploadFile
from fastapi.concurrency import run_in_threadpool
from sqlalchemy import Engine
from sqlmodel import select

from app.api.deps import file_or_404, get_engine_dep, get_settings_dep
from app.api.schemas import ERROR_RESPONSES, AssetListOut, AssetOut
from app.core.config import Settings
from app.core.errors import AppError
from app.db.engine import session_scope
from app.db.tables import Asset, utcnow
from app.services.audio_assets import save_audio_upload
from app.services.video_assets import save_video_upload

router = APIRouter(prefix="/assets", tags=["assets"], responses=ERROR_RESPONSES)

_MIME_PNG = "image/png"
_MIME_JPEG = "image/jpeg"
_MIME_WEBP = "image/webp"
_ERR_INVALID_IMAGE = "Berkas gambar tidak dapat dibaca atau rusak."

ALLOWED_TYPES = {_MIME_PNG, _MIME_JPEG, _MIME_WEBP}
ALLOWED_EXTS = {".png", ".jpg", ".jpeg", ".webp"}
MAX_BYTES = 5 * 1024 * 1024  # 5 MB
MAX_IMAGE_DIM = 4096
_PNG_SIG = b"\x89PNG\r\n\x1a\n"


def _ext_from_content_type(ct: str) -> str:
    return {
        _MIME_PNG: ".png",
        _MIME_JPEG: ".jpg",
        _MIME_WEBP: ".webp",
    }.get(ct, "")


def _asset_to_out(asset: Asset) -> AssetOut:
    return AssetOut(
        id=asset.id,
        type=asset.type,
        url=f"/api/assets/{asset.id}/file",
        width=asset.width,
        height=asset.height,
        name=asset.name,
        duration_sec=asset.duration_sec,
        hidden=asset.hidden_at is not None,
        created_at=asset.created_at,
    )


def _normalize_image_to_png(raw_in: Path, out_png: Path) -> tuple[int, int]:
    ffmpeg_bin = shutil.which("ffmpeg")
    if not ffmpeg_bin:
        raise AppError("INVALID_STATE", "ffmpeg tidak ditemukan.", status=422)
    try:
        proc = subprocess.run(
            [
                ffmpeg_bin,
                "-hide_banner",
                "-v",
                "error",
                "-y",
                "-i",
                str(raw_in),
                "-frames:v",
                "1",
                "-pix_fmt",
                "rgba",
                str(out_png),
            ],
            capture_output=True,
            text=True,
            timeout=30,
        )
    except subprocess.TimeoutExpired as exc:
        raise AppError("VALIDATION", _ERR_INVALID_IMAGE, status=422) from exc
    if proc.returncode != 0 or not out_png.is_file():
        raise AppError("VALIDATION", _ERR_INVALID_IMAGE, status=422)
    with out_png.open("rb") as fh:
        hdr = fh.read(24)
    if len(hdr) < 24 or hdr[:8] != _PNG_SIG or hdr[12:16] != b"IHDR":
        raise AppError("VALIDATION", _ERR_INVALID_IMAGE, status=422)
    width, height = struct.unpack(">II", hdr[16:24])
    if width <= 0 or height <= 0:
        raise AppError("VALIDATION", _ERR_INVALID_IMAGE, status=422)
    if max(width, height) > MAX_IMAGE_DIM:
        raise AppError(
            "VALIDATION",
            f"Ukuran sisi gambar melebihi batas {MAX_IMAGE_DIM} px ({width}x{height}).",
            status=422,
        )
    return int(width), int(height)


def _resolve_image_ext(content_type: str | None, filename: str | None) -> str:
    ct = (content_type or "").lower()
    if ct not in ALLOWED_TYPES:
        suffix = Path(filename or "").suffix.lower()
        if suffix not in ALLOWED_EXTS:
            raise AppError("VALIDATION", "Aset harus berupa gambar PNG, JPEG, atau WEBP.", status=422)
        return suffix
    ext = _ext_from_content_type(ct)
    if ext:
        return ext
    suffix = Path(filename or "").suffix.lower()
    return suffix if suffix in ALLOWED_EXTS else ".png"


def _save_logo_asset(engine: Engine, data_dir: Path, asset_id: str, ext: str, data: bytes) -> AssetOut:
    rel_path = f"assets/{asset_id}{ext}"
    (data_dir / rel_path).write_bytes(data)
    with session_scope(engine) as s:
        s.add(Asset(id=asset_id, type="logo", path=rel_path))
    return AssetOut(id=asset_id, type="logo", url=f"/api/assets/{asset_id}/file")


async def _save_sticker_image(
    engine: Engine,
    data_dir: Path,
    asset_id: str,
    ext: str,
    filename: str | None,
    data: bytes,
) -> AssetOut:
    clean_name = Path(filename or "gambar.png").name[:120] or "gambar.png"
    rel_path = f"assets/{asset_id}.png"
    out_path = data_dir / rel_path
    assets_dir = data_dir / "assets"
    tmp_in = assets_dir / f"{asset_id}.upload{ext}"
    tmp_out = assets_dir / f"{asset_id}.tmp.png"
    try:
        tmp_in.write_bytes(data)
        width, height = await run_in_threadpool(_normalize_image_to_png, tmp_in, tmp_out)
        tmp_out.replace(out_path)
    finally:
        tmp_in.unlink(missing_ok=True)
        tmp_out.unlink(missing_ok=True)

    with session_scope(engine) as s:
        asset = Asset(
            id=asset_id,
            type="image",
            path=rel_path,
            width=width,
            height=height,
            name=clean_name,
        )
        s.add(asset)
        s.flush()
        s.refresh(asset)
        return _asset_to_out(asset)


@router.post("", status_code=201)
async def upload_asset(
    file: UploadFile = File(...),
    type: Literal["logo", "image", "music", "sfx", "video"] = Form("logo"),
    engine: Engine = Depends(get_engine_dep),
    settings: Settings = Depends(get_settings_dep),
) -> AssetOut:
    """Upload a logo (raw), a sticker image (normalized to single-frame RGBA PNG, max 5 MB / 4096 px),
    music / a sound effect (levelled to 48 kHz stereo FLAC, max 100 MB), or a video for an intro or outro
    (1 to 30 s, converted to H.264, max 100 MB)."""
    if type == "video":
        return _asset_to_out(
            await run_in_threadpool(save_video_upload, engine, settings, file.file, file.filename or "")
        )
    if type in ("music", "sfx"):
        return _asset_to_out(
            await run_in_threadpool(save_audio_upload, engine, settings, file.file, file.filename or "", type)
        )
    ext = _resolve_image_ext(file.content_type, file.filename)

    data = await file.read()
    if len(data) > MAX_BYTES:
        raise AppError("VALIDATION", f"Ukuran file aset melebihi batas 5 MB ({len(data)} bytes).", status=422)
    if not data:
        raise AppError("VALIDATION", "File aset tidak boleh kosong.", status=422)

    asset_id = uuid.uuid4().hex
    data_dir = Path(settings.data_dir)
    (data_dir / "assets").mkdir(parents=True, exist_ok=True)

    if type == "logo":
        return _save_logo_asset(engine, data_dir, asset_id, ext, data)
    return await _save_sticker_image(engine, data_dir, asset_id, ext, file.filename, data)


@router.get("")
def list_assets(
    type: Literal["image", "logo", "music", "sfx", "video"] = Query("image"),
    include_hidden: bool = Query(False),
    engine: Engine = Depends(get_engine_dep),
) -> AssetListOut:
    with session_scope(engine) as s:
        stmt = select(Asset).where(Asset.type == type)
        if not include_hidden:
            stmt = stmt.where(Asset.hidden_at.is_(None))  # type: ignore[union-attr]
        rows = s.exec(stmt.order_by(Asset.created_at.desc())).all()  # type: ignore[attr-defined]
        return AssetListOut(assets=[_asset_to_out(r) for r in rows])


@router.delete("/{asset_id}", status_code=204)
def delete_asset(
    asset_id: str,
    engine: Engine = Depends(get_engine_dep),
) -> Response:
    with session_scope(engine) as s:
        asset = s.get(Asset, asset_id)
        if asset is None:
            raise AppError("NOT_FOUND", f"Aset '{asset_id}' tidak ditemukan.", status=404)
        if asset.hidden_at is None:
            asset.hidden_at = utcnow()
            s.add(asset)
    return Response(status_code=204)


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
    ext = path.suffix.lower()
    mt = {"png": _MIME_PNG, "jpg": _MIME_JPEG, "jpeg": _MIME_JPEG, "webp": _MIME_WEBP,
          "flac": "audio/flac", "mp4": "video/mp4"}.get(
        ext.lstrip("."), "application/octet-stream"
    )
    return file_or_404(path, "aset", media_type=mt)
