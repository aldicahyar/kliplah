"""System routes: health, style schema, content profiles and app settings."""
import json
import logging
from dataclasses import asdict
from pathlib import Path
from typing import Any

import threading
import time

from fastapi import APIRouter, Depends, Request
from fastapi.responses import FileResponse
from sqlalchemy import Engine, text

from app.api.deps import file_or_404, get_engine_dep, get_settings_dep
from app.api.schemas import (
    ERROR_RESPONSES,
    AiProvidersOut,
    AiRoutingIn,
    CleanupOrphansIn,
    CleanupOut,
    EmojiListOut,
    FontsOut,
    HealthOut,
    LanguagesOut,
    PlatformLimitsIn,
    PlatformLimitsOut,
    ProfileItemOut,
    RenderQueueStatusOut,
    SettingsOut,
    SfxListOut,
    StageRatesOut,
    StorageLimitsIn,
    StorageLimitsOut,
    StorageReportOut,
    StorageSummaryOut,
    StylePresetsOut,
    StyleSchemaOut,
)
from app.api.schemas_source import SourceLabelPresetsOut
from app.core.config import BACKEND_DIR, REPO_DIR, Settings
from app.core.errors import AppError
from app.db.engine import session_scope
from app.domain.languages import LOW_CONFIDENCE_PROB, load_languages
from app.domain.profiles import load_profiles
from app.domain.sfx_set import SFX_DIR, load_sfx_set
from app.domain.source_label_presets import SourceLabelPreset, load_source_label_presets
from app.domain.style_presets import StylePreset, load_presets
from app.services import ai_providers, memory, storage
from app.services.render_queue import render_queue_status
from app.services.settings_store import (
    get_ai_routing,
    get_app_settings,
    get_platform_duration_limits,
    put_ai_routing,
    put_app_settings,
    put_platform_duration_limits,
    set_render_paused,
    set_storage_limits,
)
from scripts import check_setup

log = logging.getLogger(__name__)

router = APIRouter(prefix="/system", tags=["system"], responses=ERROR_RESPONSES)

SHARED_DIR = REPO_DIR / "shared"


def _whisper_model_cached(model: str) -> bool:
    """True when faster-whisper can load ``model`` without downloading (local folder or Hugging Face cache)."""
    try:
        if Path(model).is_dir():
            return True
        from faster_whisper.utils import _MODELS
        from huggingface_hub import try_to_load_from_cache

        repo = _MODELS.get(model, model if "/" in model else None)
        return repo is not None and isinstance(try_to_load_from_cache(repo, "model.bin"), str)
    except Exception:
        return False


def _db_ok(engine: Engine) -> bool:
    try:
        with engine.connect() as conn:
            conn.execute(text("SELECT 1"))
        return True
    except Exception:
        return False


HEALTH_CACHE_SEC = 15.0  # tool checks take up to ~3 s on a busy machine; the sidebar polls health (Minor)
_health_lock = threading.Lock()


def _tools(settings: Settings) -> dict[str, Any]:
    try:
        return check_setup.collect(settings)
    except Exception:
        log.exception("Health probe failed")
        return {}


def invalidate_health_cache(app: Any) -> None:
    """Clear the cached tool probe so the next /health reflects updated settings immediately."""
    with _health_lock:
        app.state.health_tools = None


def _cached_tools(request: Request, settings: Settings) -> dict[str, Any]:
    """Tool checks cached per app for HEALTH_CACHE_SEC; one request refreshes while others wait for it."""
    state = request.app.state
    with _health_lock:
        cached = getattr(state, "health_tools", None)
        if cached is not None and time.monotonic() - cached[0] < HEALTH_CACHE_SEC:
            return cached[1]
        tools = _tools(settings)
        state.health_tools = (time.monotonic(), tools)
        return tools


def _moments_use_ollama(engine: Engine, settings: Settings) -> bool:
    """Whether the default moment search runs on Ollama: directly, or as an `api` route through Ollama."""
    try:
        with session_scope(engine) as s:
            source = get_app_settings(s, settings=settings).get("moment_source")
            if source == "ollama":
                return True
            return source == "api" and "ollama" in (get_ai_routing(s).get("moments") or [])
    except Exception:
        return False


@router.get("/health", response_model=HealthOut)
def health(request: Request, engine: Engine = Depends(get_engine_dep),
           settings: Settings = Depends(get_settings_dep)) -> dict:
    tools = _cached_tools(request, settings)
    avail_ram = tools.get("ram_free_gb")
    if not isinstance(avail_ram, (int, float)):
        avail_ram = memory.free_ram_gb()
    avail_ram = round(float(avail_ram), 1)
    try:
        with session_scope(engine) as s:
            whisper_model = get_app_settings(s, settings=settings)["whisper_model"]
    except Exception:
        whisper_model = "large-v3-turbo"
    return {
        "ffmpeg": bool(tools.get("ffmpeg", False)),
        "ffmpeg_has_libass": bool(tools.get("ffmpeg_has_libass", False)),
        "ollama": bool(tools.get("ollama", False)),
        "ollama_model": bool(tools.get("ollama_model", False)),
        "whisper_model": whisper_model,
        "whisper_model_cached": _whisper_model_cached(whisper_model),
        "disk_free_gb": tools.get("disk_free_gb", 0.0),
        "ram_free_gb": avail_ram,
        "ram_required_gb": memory.required_ram_gb(settings, whisper_model=whisper_model),
        "ram_warning": (memory.ram_warning(settings, available_gb=avail_ram, whisper_model=whisper_model)
                        if _moments_use_ollama(engine, settings) else None),
        "data_dir": str(Path(settings.data_dir).resolve()),
        "db": _db_ok(engine),
    }


@router.get("/style-schema", response_model=StyleSchemaOut)
def style_schema() -> dict:
    def read(name: str) -> Any:
        return json.loads((SHARED_DIR / name).read_text(encoding="utf-8"))

    return {"schema": read("style_schema.json"), "default": read("style_default.json")}


@router.get("/profiles", response_model=dict[str, ProfileItemOut])
def profiles() -> dict:
    return {key: p.model_dump() for key, p in load_profiles().items()}


@router.get("/languages", response_model=LanguagesOut)
def languages() -> dict:
    return {
        "languages": [
            {"code": code, "name_id": lang.name_id, "name_en": lang.name_en, "whisper": lang.whisper}
            for code, lang in load_languages().items()
        ],
        "low_confidence_prob": LOW_CONFIDENCE_PROB,
    }


@router.get("/settings", response_model=SettingsOut)
def get_settings_route(engine: Engine = Depends(get_engine_dep),
                       settings: Settings = Depends(get_settings_dep)) -> dict:
    with session_scope(engine) as s:
        return get_app_settings(s, settings=settings)


@router.put("/settings", response_model=SettingsOut)
def put_settings_route(patch: dict[str, Any], request: Request, engine: Engine = Depends(get_engine_dep),
                       settings: Settings = Depends(get_settings_dep)) -> dict:
    with session_scope(engine) as s:
        out = put_app_settings(s, patch, settings=settings)
    invalidate_health_cache(request.app)
    return out


def _ai_providers_response(settings: Settings, routing: dict[str, Any]) -> dict[str, Any]:
    return {
        "providers": ai_providers.provider_statuses(settings),
        "routing": {
            "moments": routing["moments"],
            "materials": routing["materials"],
            "translate": routing["translate"],
        },
        "paid_provider_enabled": bool(routing["paid_provider_enabled"]),
    }


@router.get("/ai-providers", response_model=AiProvidersOut)
def get_ai_providers_route(engine: Engine = Depends(get_engine_dep),
                           settings: Settings = Depends(get_settings_dep)) -> dict:
    with session_scope(engine) as s:
        routing = get_ai_routing(s)
    return _ai_providers_response(settings, routing)


@router.put("/ai-providers", response_model=AiProvidersOut)
def put_ai_providers_route(body: AiRoutingIn, request: Request, engine: Engine = Depends(get_engine_dep),
                           settings: Settings = Depends(get_settings_dep)) -> dict:
    with session_scope(engine) as s:
        routing = put_ai_routing(s, body.model_dump(exclude_none=True))
    invalidate_health_cache(request.app)
    return _ai_providers_response(settings, routing)


@router.get("/platform-limits", response_model=PlatformLimitsOut)
def get_platform_limits_route(engine: Engine = Depends(get_engine_dep)) -> dict:
    with session_scope(engine) as s:
        return get_platform_duration_limits(s)


@router.put("/platform-limits", response_model=PlatformLimitsOut)
def put_platform_limits_route(body: PlatformLimitsIn, engine: Engine = Depends(get_engine_dep)) -> dict:
    with session_scope(engine) as s:
        return put_platform_duration_limits(s, body.model_dump(exclude_none=True))


@router.get("/render-queue", response_model=RenderQueueStatusOut)
def get_render_queue(engine: Engine = Depends(get_engine_dep)) -> dict:
    return render_queue_status(engine)


@router.post("/render-queue/pause", response_model=RenderQueueStatusOut)
def pause_render_queue(engine: Engine = Depends(get_engine_dep)) -> dict:
    with session_scope(engine) as s:
        set_render_paused(s, True)
    return render_queue_status(engine)


@router.post("/render-queue/resume", response_model=RenderQueueStatusOut)
def resume_render_queue(engine: Engine = Depends(get_engine_dep)) -> dict:
    with session_scope(engine) as s:
        set_render_paused(s, False)
    return render_queue_status(engine)


@router.get("/fonts", response_model=FontsOut)
def list_fonts() -> dict:
    fonts = json.loads((SHARED_DIR / "fonts.json").read_text(encoding="utf-8"))
    return {"fonts": [{**f, "file_url": f"/api/system/fonts/{f['file']}"} for f in fonts]}


@router.get("/fonts/{file}")
def font_file(file: str):
    catalog = json.loads((SHARED_DIR / "fonts.json").read_text(encoding="utf-8"))
    if file not in {f["file"] for f in catalog}:
        raise AppError("NOT_FOUND", f"File font '{file}' tidak ditemukan di katalog.", status=404)
    return file_or_404(BACKEND_DIR / "assets" / "fonts" / file, "font", media_type="font/ttf")


@router.get("/emoji", response_model=EmojiListOut)
def list_emoji() -> dict:
    items = json.loads((BACKEND_DIR / "app" / "data" / "emoji_set.json").read_text(encoding="utf-8"))
    return {"emoji": [{**e, "file_url": f"/api/system/emoji/{e['file']}"} for e in items]}


@router.get("/emoji/{file}")
def emoji_file(file: str):
    items = json.loads((BACKEND_DIR / "app" / "data" / "emoji_set.json").read_text(encoding="utf-8"))
    if file not in {e["file"] for e in items}:
        raise AppError("NOT_FOUND", f"File emoji '{file}' tidak ditemukan di katalog.", status=404)
    return file_or_404(BACKEND_DIR / "assets" / "emoji" / file, "emoji", media_type="image/png")


@router.get("/sfx", response_model=SfxListOut, summary="Daftar efek suara bawaan")
def list_sfx() -> dict[str, list[dict[str, Any]]]:
    return {"sfx": [{**asdict(entry), "file_url": f"/api/system/sfx/{entry.file}"} for entry in load_sfx_set()]}


@router.get("/sfx/{file}", summary="Berkas satu efek suara bawaan")
def sfx_file(file: str) -> FileResponse:
    if file not in {entry.file for entry in load_sfx_set()}:
        raise AppError("NOT_FOUND", f"Efek suara '{file}' tidak ditemukan di katalog.", status=404)
    return file_or_404(SFX_DIR / file, "efek suara", media_type="audio/flac")


@router.get("/style-presets", response_model=StylePresetsOut, summary="Daftar preset gaya bawaan")
def list_style_presets() -> dict[str, list[StylePreset]]:
    return {"presets": load_presets()}


@router.get("/source-label-presets", response_model=SourceLabelPresetsOut, summary="Daftar preset label sumber")
def list_source_label_presets() -> dict[str, list[SourceLabelPreset]]:
    return {"presets": load_source_label_presets()}


# ---------- storage (P-21) ----------

@router.get("/storage", response_model=StorageReportOut)
def get_storage(engine: Engine = Depends(get_engine_dep), settings: Settings = Depends(get_settings_dep)) -> dict:
    return storage.storage_report(engine, settings)


@router.get("/storage/summary", response_model=StorageSummaryOut)
def get_storage_summary(engine: Engine = Depends(get_engine_dep),
                        settings: Settings = Depends(get_settings_dep)) -> dict:
    return storage.storage_summary(engine, settings)


@router.post("/storage/cleanup-orphans", response_model=CleanupOut)
def cleanup_orphans(body: CleanupOrphansIn, engine: Engine = Depends(get_engine_dep),
                    settings: Settings = Depends(get_settings_dep)) -> dict:
    return storage.cleanup_orphans(engine, settings, body.names)


@router.put("/storage/limits", response_model=StorageLimitsOut)
def put_storage_limits(body: StorageLimitsIn, engine: Engine = Depends(get_engine_dep)) -> dict:
    with session_scope(engine) as s:
        limits = set_storage_limits(s, body.model_dump(exclude_none=True))
    storage.invalidate_cache()
    return limits


@router.get("/stage-rates", response_model=StageRatesOut)
def get_stage_rates(engine: Engine = Depends(get_engine_dep),
                    settings: Settings = Depends(get_settings_dep)) -> dict:
    from app.services.estimates import stage_rates

    with session_scope(engine) as s:
        app = get_app_settings(s, settings=settings)
        rates = stage_rates(s, max_clips=int(app["max_clips"]))
    return {
        "rates": [r.to_dict() for r in rates],
        "app_whisper_model": app["whisper_model"],
        "app_moment_source": app["moment_source"],
        "app_max_clips": int(app["max_clips"]),
    }
