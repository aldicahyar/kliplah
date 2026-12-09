"""App-wide settings kept in the `appsetting` table, one row per key: `value = {"value": <setting>}`."""
from typing import Any

from sqlmodel import Session

from app.core.config import (
    DEFAULT_DOWNLOAD_HEIGHT,
    DEFAULT_RANGE_MAX_HEIGHT,
    DOWNLOAD_HEIGHTS,
    RANGE_MAX_HEIGHTS,
    Settings,
    cpu_count,
    default_encode_threads,
    get_settings,
)
from app.core.errors import AppError
from app.db.tables import AppSetting
from app.domain.profiles import profile_for

MOMENT_SOURCES = ("claude_manual", "ollama", "api")
FRAME_MODES = ("auto", "full", "face")
WHISPER_MODELS = ("small", "medium", "large-v3-turbo")
COOKIE_BROWSERS = ("", "chrome", "edge", "firefox", "brave", "opera", "vivaldi")


def _defaults(settings: Settings | None = None) -> dict[str, Any]:
    cfg = settings or get_settings()
    return {"moment_source": cfg.default_moment_source, "max_clips": 8, "content_type": "general",
            "cookies_browser": "", "encode_threads": default_encode_threads(),
            "range_max_height": DEFAULT_RANGE_MAX_HEIGHT, "default_download_height": DEFAULT_DOWNLOAD_HEIGHT,
            "max_upload_gb": 8, "frame_mode": "auto", "whisper_model": "large-v3-turbo"}


def _validate(key: str, value: Any) -> None:
    if key == "moment_source" and value not in MOMENT_SOURCES:
        raise AppError("VALIDATION", f"Sumber momen harus salah satu dari: {', '.join(MOMENT_SOURCES)}.")
    if key == "max_clips" and (not isinstance(value, int) or isinstance(value, bool) or value < 1):
        raise AppError("VALIDATION", "Jumlah klip maksimal harus bilangan bulat minimal 1.")
    if key == "content_type":
        profile_for(value)  # raises VALIDATION for an unknown content type
    if key == "cookies_browser" and (not isinstance(value, str) or value not in COOKIE_BROWSERS):
        raise AppError("VALIDATION", "Browser cookies harus kosong atau salah satu dari: "
                                     f"{', '.join(b for b in COOKIE_BROWSERS if b)}.")
    if key == "encode_threads":
        cores = cpu_count()
        if not isinstance(value, int) or isinstance(value, bool) or not 1 <= value <= cores:
            raise AppError("VALIDATION", f"encode_threads harus bilangan bulat antara 1 sampai {cores}.")
    if key == "range_max_height":
        if not isinstance(value, int) or isinstance(value, bool) or value not in RANGE_MAX_HEIGHTS:
            opts = ", ".join(str(h) for h in RANGE_MAX_HEIGHTS)
            raise AppError("VALIDATION", f"range_max_height harus salah satu dari: {opts}.")
    if key == "default_download_height":
        if not isinstance(value, int) or isinstance(value, bool) or value not in DOWNLOAD_HEIGHTS:
            opts = ", ".join(str(h) for h in DOWNLOAD_HEIGHTS)
            raise AppError("VALIDATION", f"Resolusi unduhan bawaan harus salah satu dari: {opts}.")
    if key == "max_upload_gb":
        if not isinstance(value, int) or isinstance(value, bool) or not 1 <= value <= 100:
            raise AppError("VALIDATION", "Batas ukuran unggahan harus bilangan bulat antara 1 sampai 100 GB.")
    if key == "frame_mode" and value not in FRAME_MODES:
        raise AppError("VALIDATION", f"Bingkai harus salah satu dari: {', '.join(FRAME_MODES)}.")
    if key == "whisper_model" and (not isinstance(value, str) or value not in WHISPER_MODELS):
        raise AppError("VALIDATION", f"Model Whisper harus salah satu dari: {', '.join(WHISPER_MODELS)}.")


def get_app_settings(session: Session, *, settings: Settings | None = None) -> dict[str, Any]:
    out = _defaults(settings)
    for key in out:
        row = session.get(AppSetting, key, populate_existing=True)
        if row is not None and "value" in row.value:
            out[key] = row.value["value"]
    return out


def put_app_settings(session: Session, patch: dict[str, Any], *, settings: Settings | None = None) -> dict[str, Any]:
    """Validate the whole patch first, then save it; returns the merged settings."""
    known = _defaults(settings)
    unknown = sorted(set(patch) - set(known))
    if unknown:
        raise AppError("VALIDATION", f"Pengaturan tidak dikenal: {', '.join(unknown)}.")
    for key, value in patch.items():
        _validate(key, value)
    for key, value in patch.items():
        row = session.get(AppSetting, key) or AppSetting(key=key)
        row.value = {"value": value}  # JSON column is not mutation-tracked: always reassign
        session.add(row)
    session.commit()
    return get_app_settings(session, settings=settings)


RENDER_PAUSED_KEY = "render_paused"


def is_render_paused(session: Session) -> bool:
    """Return whether the render queue is currently paused (default False)."""
    row = session.get(AppSetting, RENDER_PAUSED_KEY, populate_existing=True)
    if row is not None and isinstance(row.value, dict):
        return bool(row.value.get("value", False))
    return False


def set_render_paused(session: Session, paused: bool) -> bool:
    """Persist the render queue pause state in a dedicated AppSetting row."""
    row = session.get(AppSetting, RENDER_PAUSED_KEY) or AppSetting(key=RENDER_PAUSED_KEY)
    row.value = {"value": bool(paused)}
    session.add(row)
    session.commit()
    return bool(paused)


AI_ROUTING_KEY = "ai_routing"
AI_ROUTING_TASKS = ("moments", "materials", "translate")
VALID_AI_PROVIDERS = ("gemini", "groq", "openrouter", "paid", "ollama")


def default_ai_routing() -> dict[str, Any]:
    return {
        "moments": ["gemini", "ollama"],
        "materials": ["groq", "gemini", "ollama"],
        "translate": ["groq", "gemini", "ollama"],
        "paid_provider_enabled": False,
    }


def _validate_ai_chain(task: str, chain: Any) -> list[str]:
    if not isinstance(chain, list) or not chain or not all(isinstance(p, str) for p in chain):
        raise AppError("VALIDATION", f"Rantai provider '{task}' harus berupa daftar non-kosong.", status=422)
    unknown = [p for p in chain if p not in VALID_AI_PROVIDERS]
    if unknown:
        raise AppError("VALIDATION", f"Provider tidak dikenal pada '{task}': {', '.join(unknown)}.", status=422)
    if len(set(chain)) != len(chain):
        raise AppError("VALIDATION", f"Rantai provider '{task}' tidak boleh mengandung duplikat.", status=422)
    if task == "moments" and "groq" in chain:
        raise AppError("VALIDATION", "Provider 'groq' dilarang untuk task 'moments' karena batas token gratis.", status=422)
    if chain[-1] != "ollama":
        raise AppError("VALIDATION", f"Rantai provider '{task}' harus diakhiri dengan 'ollama'.", status=422)
    return list(chain)


def get_ai_routing(session: Session) -> dict[str, Any]:
    """Return the persisted AI provider routing configuration or defaults."""
    out = default_ai_routing()
    row = session.get(AppSetting, AI_ROUTING_KEY, populate_existing=True)
    if row is not None and isinstance(row.value, dict):
        saved = row.value.get("value")
        if isinstance(saved, dict):
            for task in AI_ROUTING_TASKS:
                if isinstance(saved.get(task), list):
                    out[task] = list(saved[task])
            if isinstance(saved.get("paid_provider_enabled"), bool):
                out["paid_provider_enabled"] = saved["paid_provider_enabled"]
    return out


def put_ai_routing(session: Session, payload: dict[str, Any]) -> dict[str, Any]:
    """Validate and persist AI provider routing configuration."""
    if not isinstance(payload, dict):
        raise AppError("VALIDATION", "Konfigurasi routing AI harus berupa objek.", status=422)
    allowed_keys = set(AI_ROUTING_TASKS) | {"paid_provider_enabled"}
    unknown = sorted(set(payload) - allowed_keys)
    if unknown:
        raise AppError("VALIDATION", f"Field routing AI tidak dikenal: {', '.join(unknown)}.", status=422)

    merged = get_ai_routing(session)
    for task in AI_ROUTING_TASKS:
        if task in payload:
            merged[task] = _validate_ai_chain(task, payload[task])
    if "paid_provider_enabled" in payload:
        val = payload["paid_provider_enabled"]
        if not isinstance(val, bool):
            raise AppError("VALIDATION", "'paid_provider_enabled' harus bernilai boolean.", status=422)
        merged["paid_provider_enabled"] = val

    row = session.get(AppSetting, AI_ROUTING_KEY) or AppSetting(key=AI_ROUTING_KEY)
    row.value = {"value": merged}
    session.add(row)
    session.commit()
    return get_ai_routing(session)


PLATFORM_LIMITS_KEY = "platform_duration_limits"
PLATFORM_KEYS = ("tiktok", "reels", "shorts")


def default_platform_duration_limits() -> dict[str, dict[str, Any]]:
    return {
        "tiktok": {"max_sec": 60, "estimated": True, "note": "perkiraan, cek ulang"},
        "reels": {"max_sec": 90, "estimated": True, "note": "perkiraan, cek ulang"},
        "shorts": {"max_sec": 60, "estimated": True, "note": "perkiraan, cek ulang"},
    }


def _normalize_limit_entry(platform: str, raw: Any, *, default_estimated: bool = False) -> dict[str, Any]:
    if not isinstance(raw, dict):
        raise AppError("VALIDATION", f"Batas durasi '{platform}' harus berupa objek.", status=422)
    max_sec = raw.get("max_sec")
    if not isinstance(max_sec, int) or isinstance(max_sec, bool) or max_sec < 1:
        raise AppError("VALIDATION", f"max_sec untuk '{platform}' harus bilangan bulat minimal 1.", status=422)
    estimated = raw.get("estimated", default_estimated)
    if not isinstance(estimated, bool):
        raise AppError("VALIDATION", f"estimated untuk '{platform}' harus bernilai boolean.", status=422)
    note = raw.get("note", "")
    if note is None:
        note = ""
    if not isinstance(note, str):
        raise AppError("VALIDATION", f"note untuk '{platform}' harus berupa string.", status=422)
    return {"max_sec": max_sec, "estimated": estimated, "note": note}


def get_platform_duration_limits(session: Session) -> dict[str, dict[str, Any]]:
    """Return normalized platform duration limits for tiktok, reels, and shorts."""
    out = default_platform_duration_limits()
    row = session.get(AppSetting, PLATFORM_LIMITS_KEY, populate_existing=True)
    if row is not None and isinstance(row.value, dict):
        saved = row.value.get("value")
        if isinstance(saved, dict):
            for platform in PLATFORM_KEYS:
                if platform in saved:
                    try:
                        out[platform] = _normalize_limit_entry(
                            platform,
                            saved[platform],
                            default_estimated=out[platform]["estimated"],
                        )
                    except AppError:
                        pass
    return out


def put_platform_duration_limits(session: Session, payload: dict[str, Any]) -> dict[str, dict[str, Any]]:
    """Validate and persist platform duration limits under 'platform_duration_limits'."""
    if not isinstance(payload, dict):
        raise AppError("VALIDATION", "Payload batas durasi platform harus berupa objek.", status=422)
    unknown = sorted(set(payload) - set(PLATFORM_KEYS))
    if unknown:
        raise AppError("VALIDATION", f"Platform tidak dikenal: {', '.join(unknown)}.", status=422)

    merged = get_platform_duration_limits(session)
    for platform in PLATFORM_KEYS:
        if platform in payload:
            merged[platform] = _normalize_limit_entry(platform, payload[platform], default_estimated=False)

    row = session.get(AppSetting, PLATFORM_LIMITS_KEY) or AppSetting(key=PLATFORM_LIMITS_KEY)
    row.value = {"value": merged}
    session.add(row)
    session.commit()
    return get_platform_duration_limits(session)


STORAGE_LIMITS_KEY = "storage_limits"
STORAGE_LIMIT_FIELDS = ("data_max_gb", "disk_min_free_gb", "archive_after_days")
STORAGE_LIMIT_LABELS = {
    "data_max_gb": "Batas data Kliplah (GB)",
    "disk_min_free_gb": "Batas sisa disk (GB)",
    "archive_after_days": "Saran arsip (hari)",
}


def default_storage_limits() -> dict[str, int]:
    return {"data_max_gb": 20, "disk_min_free_gb": 20, "archive_after_days": 14}


def _valid_limit(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and 1 <= value <= 10000


def get_storage_limits(session: Session) -> dict[str, int]:
    """Storage reminder limits (P-21); invalid saved values fall back to the defaults."""
    out = default_storage_limits()
    row = session.get(AppSetting, STORAGE_LIMITS_KEY, populate_existing=True)
    saved = row.value.get("value") if row is not None and isinstance(row.value, dict) else None
    if isinstance(saved, dict):
        for key in STORAGE_LIMIT_FIELDS:
            if _valid_limit(saved.get(key)):
                out[key] = saved[key]
    return out


def set_storage_limits(session: Session, payload: dict[str, Any]) -> dict[str, int]:
    """Validate (whole numbers 1-10000) and persist a partial update of the storage limits."""
    if not isinstance(payload, dict):
        raise AppError("VALIDATION", "Batas penyimpanan harus berupa objek.", status=422)
    unknown = sorted(set(payload) - set(STORAGE_LIMIT_FIELDS))
    if unknown:
        raise AppError("VALIDATION", f"Batas penyimpanan tidak dikenal: {', '.join(unknown)}.", status=422)
    for key, value in payload.items():
        if not _valid_limit(value):
            raise AppError("VALIDATION", f"{STORAGE_LIMIT_LABELS[key]} harus bilangan bulat 1 sampai 10000.",
                           status=422)
    merged = {**get_storage_limits(session), **payload}
    row = session.get(AppSetting, STORAGE_LIMITS_KEY) or AppSetting(key=STORAGE_LIMITS_KEY)
    row.value = {"value": merged}
    session.add(row)
    session.commit()
    return get_storage_limits(session)
