"""Project service: create (YouTube link or upload), list, get, delete, retry and update."""
import copy
from datetime import datetime, timedelta
import json
import logging
import math
import re
import shutil
import uuid
from pathlib import Path
from typing import Any, Literal

from sqlalchemy import Engine, delete, func, or_
from sqlmodel import Session, col, select

from app.core.config import Settings, get_settings
from app.core.errors import AppError
from app.db.engine import session_scope
from app.db.tables import Clip, Job, JobStep, Project, StyleTemplate, utcnow
from app.domain.canvas import DEFAULT_ASPECT, canvas_for
from app.domain.languages import (
    is_weak_local_translation,
    language_name,
    normalize_language,
    safe_normalize_language,
)
from app.domain.layouts import FACECAM_LAYOUTS
from app.domain.profiles import profile_for
from app.domain.ranges import normalize_ranges
from app.pipeline.burned_subs import detect_burned_subtitles, sample_frames, suggested_offset_y
from app.pipeline.ingest import (
    IngestError,
    heatmap_peak_ranges,
    parse_youtube_id,
    probe_media_file,
    probe_youtube,
)
from app.pipeline.youtube_subs import (
    TRANSCRIPT_SOURCES,
    fetch_json3,
    load_caption_info,
    parse_json3,
    resolve_subtitle_plan,
)
from app.services import steps, styles
from app.services.estimates import (
    CHAT_SEC_PER_HOUR,
    DOWNLOAD_SEC_PER_HOUR,
    ENCODE_FACTOR,
    LLM_SEC_PER_CLIP,
    LLM_SEC_PER_WINDOW,
    LLM_WINDOW_SEC,
    STAGE_KEYS,
    TRANSLATE_SEC_PER_MIN,
    WHISPER_FACTOR,
    WHISPER_FACTORS,
    base_height,
    estimate_seconds,
    group_of,
    resolution_factor,
    whisper_factor,
)
from app.services.focus_topics import focus_topics, lang_base
from app.providers.llm import OllamaClient
from app.services._common import domain_errors, err, fetch
from app.services.project_source import SOURCE_KEYS, apply_source
from app.services.settings_store import FRAME_MODES, MOMENT_SOURCES, get_app_settings
from app.worker import queue

logger = logging.getLogger(__name__)

UPDATABLE = ("style", "facecam_box", "keep_source", "content_type", *SOURCE_KEYS)
CLIP_COUNT_STATUSES = (
    "proposed",
    "ready",
    "approved",
    "rendering",
    "rendered",
    "render_failed",
    "rejected",
)


def _breakdown_minutes(secs: dict[str, float]) -> tuple[int, dict[str, int]]:
    """Convert stage seconds to integer minutes whose sum equals `max(1, round(total_sec / 60))`."""
    total_sec = sum(secs.values())
    if total_sec <= 0:
        return 0, {k: 0 for k in secs}
    target = max(1, round(total_sec / 60.0))
    exact = {k: v / 60.0 for k, v in secs.items()}
    mins = {k: math.floor(v) for k, v in exact.items()}
    diff = target - sum(mins.values())
    if diff > 0:
        order = sorted((k for k in secs if secs[k] > 0), key=lambda k: (exact[k] - mins[k], exact[k]), reverse=True)
        for k in order[:diff]:
            mins[k] += 1
    return sum(mins.values()), mins


def _content_profile(content_type: str):
    with domain_errors("content_type"):
        if not isinstance(content_type, str):
            raise err("VALIDATION", "Jenis konten harus berupa teks.")
        return profile_for(content_type)


def _check_positive_int(name: str, value: Any) -> None:
    if not isinstance(value, int) or isinstance(value, bool) or value < 1:
        raise err("VALIDATION", f"'{name}' harus bilangan bulat minimal 1.")


def _normalize_optional_text(value: Any, message: str) -> str | None:
    if value is None:
        return None
    if not isinstance(value, str):
        raise err("VALIDATION", message)
    return value.strip() or None


def _normalize_duration_sec(value: Any) -> float | None:
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or value < 0:
        raise err("VALIDATION", "Durasi video harus berupa angka tidak negatif.")
    # 0 means the probe found no duration: store "unknown" so the worker uses the real one (a 0 s project would
    # reject every clip). (keputusan Minor: normalise to None instead of refusing, so a blank probe still creates.)
    return None if value == 0 else float(value)


def _upload_filename(upload_path: Path, original_filename: str | None) -> str:
    name = Path(original_filename or upload_path.name).name  # no directories from the client
    if not name or name in (".", ".."):
        raise err("VALIDATION", "Nama file unggahan tidak valid.")
    return name


def _normalize_source(source_language: Any) -> str | None:
    with domain_errors("source_language"):
        if source_language is not None and not isinstance(source_language, str):
            raise err("VALIDATION", "Bahasa sumber harus berupa teks.")
        return normalize_language(source_language)


def _normalize_target(target_language: Any) -> str:
    with domain_errors("target_language"):
        if target_language is not None and not isinstance(target_language, str):
            raise err("VALIDATION", "Bahasa target harus berupa teks.")
        if isinstance(target_language, str) and target_language.strip().lower() == "auto":
            raise err("VALIDATION", "Bahasa target tidak boleh 'auto'.")
        return normalize_language(target_language) or "id"


def _probe_warnings(effective_dur: float, plan, cand_lang: str | None, needs_tr: bool,
                    resolved_moment: str) -> list[str]:
    warnings: list[str] = []
    if effective_dur > 7200:
        warnings.append("Durasi video lebih dari 2 jam; pilih rentang waktu atau sumber transkrip youtube_auto "
                        "agar proses lebih cepat dan hemat ruang disk.")
    if needs_tr and cand_lang is not None and is_weak_local_translation(cand_lang) and resolved_moment == "ollama":
        warnings.append(
            f"Bahasa sumber {language_name(cand_lang, 'id')} kurang akurat diterjemahkan dengan Ollama lokal; "
            "pertimbangkan jalur Claude manual."
        )
    if plan.source == "whisper" and cand_lang is not None and cand_lang not in ("id", "en"):
        warnings.append(
            f"Bahasa sumber {language_name(cand_lang, 'id')} bukan Indonesia/Inggris; "
            "pertimbangkan whisper_model 'medium' agar transkrip lebih akurat."
        )
    return warnings


def probe(engine: Engine, url: str, *, ranges: list | None = None, source_language: str | None = None,
          target_language: str = "id", content_type: str | None = None, moment_source: str | None = None,
          max_clips: int | None = None, whisper_model: str | None = None,
          settings: Settings | None = None) -> dict:
    """Inspect a YouTube link without downloading: metadata, subtitle/chat flags, resource estimates, warnings.

    `whisper_model` overrides the app setting for the transcription estimate (the CLI passes its own model).
    """
    settings = settings or get_settings()
    norm_source = _normalize_source(source_language)
    norm_target = _normalize_target(target_language)
    with session_scope(engine) as s:
        app = get_app_settings(s, settings=settings)
    cookies_browser = app["cookies_browser"]
    resolved_type = content_type if content_type is not None else app["content_type"]
    profile = _content_profile(resolved_type)
    resolved_moment = moment_source if moment_source is not None else app["moment_source"]
    if resolved_moment not in MOMENT_SOURCES:
        raise err("VALIDATION", f"Sumber momen harus salah satu dari: {', '.join(MOMENT_SOURCES)}.")
    resolved_clips = max_clips if max_clips is not None else app["max_clips"]
    _check_positive_int("max_clips", resolved_clips)
    try:
        meta = probe_youtube(url, settings, cookies_browser=cookies_browser)
    except IngestError as e:
        raise err(e.code, str(e)) from e
    norm = normalize_ranges(ranges, meta.duration or None)
    effective_dur = sum(e - s for s, e in norm) if norm else meta.duration
    plan = resolve_subtitle_plan("auto", meta, norm_target, source_language=norm_source)
    cand_lang = safe_normalize_language(plan.language) or norm_source or safe_normalize_language(meta.language)
    needs_tr = (
        plan.needs_translation
        if plan.needs_translation is not None
        else (cand_lang is not None and cand_lang != norm_target)
    )
    est_model = whisper_model if whisper_model is not None else app["whisper_model"]
    default_dl_height = int(app["default_download_height"])
    grp = group_of(norm)
    use_whisper = plan.source == "whisper"
    need_tr = bool(needs_tr and resolved_moment == "ollama")
    need_sig = bool(meta.has_live_chat and "live_chat" in profile.signals)
    need_mom = resolved_moment == "ollama"

    def _estimate_for(height_cls: int | None, opt_bytes: int | None) -> tuple[int, dict[str, int], list[dict], float]:
        if opt_bytes is not None:
            disk_bytes = float(opt_bytes) + effective_dur * 32 * 1024
        else:
            h_eff = height_cls if (height_cls is not None and height_cls > 0) else base_height(grp)
            video_rate = (0.6 * 1024**2 if norm else 1.5 * 1024**2) * resolution_factor(h_eff)
            disk_bytes = effective_dur * (video_rate + 32 * 1024)
        opt_disk_gb = round(disk_bytes / 1024**3, 1)
        if effective_dur <= 0:
            return 0, {f"{k}_min": 0 for k in STAGE_KEYS}, [], opt_disk_gb
        with session_scope(engine) as s:
            secs, basis_rates = estimate_seconds(
                s,
                minutes=effective_dur / 60.0,
                group=grp,
                whisper_model=est_model if use_whisper else None,
                translate=need_tr,
                signals=need_sig,
                moments_ollama=need_mom,
                max_clips=resolved_clips,
                height=height_cls,
            )
        mins, brk = _breakdown_minutes({f"{k}_min": v for k, v in secs.items()})
        return mins, brk, [r.to_dict() for r in basis_rates], opt_disk_gb

    warnings = _probe_warnings(effective_dur, plan, cand_lang, needs_tr, resolved_moment)
    est_bytes = meta.estimated_bytes
    scale = (effective_dur / meta.duration) if (norm and meta.duration > 0) else None
    if est_bytes is not None and scale is not None:
        est_bytes = int(round(est_bytes * scale))

    from app.services.memory import ram_warning
    from app.services.storage import disk_space_warning

    res_options: list[dict] = []
    for opt in (meta.resolution_options or []):
        opt_bytes = opt.get("estimated_bytes")
        if opt_bytes is not None and scale is not None:
            opt_bytes = int(round(opt_bytes * scale))
        label = str(opt["label"])
        raw_cls = label[:-1] if label.endswith("p") else ""
        opt_cls = int(raw_cls) if raw_cls.isdigit() else int(opt["height"])
        opt_mins, opt_brk, opt_basis, opt_disk_gb = _estimate_for(opt_cls, opt_bytes)
        res_options.append({
            "height": opt["height"],
            "label": label,
            "estimated_bytes": opt_bytes,
            "disk_gb": opt_disk_gb,
            "process_minutes": opt_mins,
            "breakdown": opt_brk,
            "basis": opt_basis,
            "disk_warning": disk_space_warning(engine, settings, opt_bytes),
        })

    if res_options:
        default_opt = next((o for o in res_options if o["height"] == default_dl_height), None)
        if default_opt is None:
            lower = [o for o in res_options if o["height"] <= default_dl_height]
            default_opt = lower[-1] if lower else res_options[0]
        process_minutes = default_opt["process_minutes"]
        breakdown = default_opt["breakdown"]
        disk_gb = default_opt["disk_gb"]
        basis = default_opt["basis"]
        est_bytes = default_opt["estimated_bytes"]
    else:
        process_minutes, breakdown, basis, disk_gb = _estimate_for(default_dl_height, est_bytes)
        if (disk_warning := disk_space_warning(engine, settings, est_bytes)) is not None:
            warnings.append(disk_warning)

    if resolved_moment == "ollama" and (mem_warning := ram_warning(settings)) is not None:
        warnings.append(mem_warning)
    return {
        "title": meta.title,
        "channel": meta.channel,
        "description": meta.description,
        "duration": meta.duration,
        "chapters": meta.chapters,
        "has_heatmap": bool(meta.heatmap),
        "heatmap_ranges": heatmap_peak_ranges(meta.heatmap, meta.duration),
        "subtitles": meta.subtitles or {"manual": [], "auto": []},
        "has_live_chat": meta.has_live_chat,
        "transcript_source_auto": plan.source,
        "source_language_hint": meta.language,
        "subtitle_plan": {
            "source": plan.source,
            "language": plan.language,
            "needs_translation": plan.needs_translation,
        },
        "translation_engine": "ollama" if resolved_moment == "ollama" else "claude",
        "estimate": {
            "process_minutes": process_minutes,
            "breakdown": breakdown,
            "disk_gb": disk_gb,
            "basis": basis,
        },
        "estimated_download_bytes": est_bytes,
        "resolution_options": res_options,
        "default_download_height": default_dl_height,
        "warnings": warnings,
    }


_DOMAIN = re.compile(r"\b[\w-]+\.(com|id|co|net|org|me|ly|io|gg|tv)\b")
_PROMO_WORDS = ("endorse", "kerjasama", "kerja sama", "saweran", "sawer", "donasi", "sponsor", "rekomendasi barang",
                "follow", "subscribe", "instagram", "tiktok", "twitter", "facebook", "discord", "whatsapp",
                "affiliate", "afiliasi", "promo", "diskon", "business inquiries", "contact")
_TIMESTAMP_LINE = re.compile(r"^\(?\d{1,2}:\d{2}(?::\d{2})?\)?(\s|$)")


def _description_lines(description: str | None) -> list[str]:
    """Short plain lines of a video description: no links, hashtags, mentions or chapter timestamps."""
    out: list[str] = []
    for line in (description or "").splitlines():
        t = line.strip(" -*\t•")
        low = t.lower()
        if len(t) < 4 or len(t) > 80 or "http" in low or "www." in low or "@" in t or _DOMAIN.search(low):
            continue
        if t.startswith("#") or t.rstrip().endswith(":") or _TIMESTAMP_LINE.match(t):
            continue
        if any(word in low for word in _PROMO_WORDS):  # sponsor, donation and social links, not topics
            continue
        out.append(t)
    return out


def _heuristic_focus_suggestions(title: str, chapters: list[dict] | None,
                                 description: str | None = None) -> list[str]:
    """Chapter titles first; with fewer than 3, short description lines; with none at all, parts of the title."""
    out: list[str] = []
    seen: set[str] = set()

    def add(text: str) -> None:
        t = text.strip()
        if t and t.lower() not in seen and len(out) < 5:
            seen.add(t.lower())
            out.append(t)

    for ch in chapters or []:
        add(str(ch.get("title") or ""))
    if len(out) < 3:
        for line in _description_lines(description):
            add(line)
    if not out and title:
        for part in title.replace("|", "\n").replace(" - ", "\n").splitlines()[:3]:
            add(part)
    return out


SUGGEST_FOCUS_TIMEOUT_SEC = 60.0  # measured ~21 s for qwen3:4b on CPU; used for translation only


def suggest_focus(
    engine: Engine,
    *,
    url: str | None = None,
    title: str,
    description: str | None = None,
    chapters: list[dict] | None = None,
    subtitles: dict[str, list[str]] | None = None,
    content_type: str = "general",
    language: str | None = None,
    settings: Settings | None = None,
) -> dict:
    """Suggest up to 6 clickable 'Cari apa?' focus topics from YouTube transcript, else chapters/description/title."""
    del content_type  # kept for API backward compatibility
    settings = settings or get_settings()
    subs = subtitles or {}
    manual = list(subs.get("manual") or [])
    auto = list(subs.get("auto") or [])
    lang_l = lang_base(language) or (lang_base(auto[0]) if auto else None)
    is_foreign = lang_l is not None and lang_l not in ("id", "en")

    video_id: str | None = None
    if url:
        try:
            video_id = parse_youtube_id(url)
        except IngestError as exc:
            logger.warning("suggest_focus invalid url %r: %s", url, exc)

    attempts: list[tuple[str, str, str]] = []
    seen_attempts: set[tuple[str, str]] = set()

    def _add_attempt(track_lang: str, kind: str, source_label: str) -> None:
        if (track_lang, kind) not in seen_attempts:
            seen_attempts.add((track_lang, kind))
            attempts.append((track_lang, kind, source_label))

    if is_foreign:
        manual_id = next((code for code in manual if lang_base(code) == "id"), None)
        if manual_id:
            _add_attempt(manual_id, "manual", "transkrip_manual")
        if auto or manual:
            _add_attempt("id", "auto", "transkrip_terjemahan_youtube")
    else:
        if lang_l:
            for code in manual:
                if lang_base(code) == lang_l:
                    _add_attempt(code, "manual", "transkrip_manual")
                    break
            for code in auto:
                if lang_base(code) == lang_l:
                    _add_attempt(code, "auto", "transkrip_otomatis")
                    break
        for code in manual:
            if lang_base(code) in ("id", "en"):
                _add_attempt(code, "manual", "transkrip_manual")
                break
        for code in auto:
            if lang_base(code) in ("id", "en"):
                _add_attempt(code, "auto", "transkrip_otomatis")
                break

    if video_id and attempts:
        cookies_browser = ""
        with session_scope(engine) as s:
            cookies_browser = str(get_app_settings(s, settings=settings).get("cookies_browser", ""))
        info: dict | None = None
        try:
            info = load_caption_info(video_id, settings, cookies_browser=cookies_browser)
        except Exception as exc:
            logger.warning("suggest_focus info failed for %s: %s", video_id, exc)
        if info is not None:
            for track_lang, kind, source_label in attempts:
                try:
                    data = fetch_json3(info, track_lang, kind, settings, cookies_browser=cookies_browser)
                    topics = focus_topics(parse_json3(data))
                except Exception as exc:
                    logger.warning("suggest_focus failed for %s (%s/%s): %s", video_id, track_lang, kind, exc)
                    continue
                if topics:
                    return {
                        "suggestions": topics,
                        "source": source_label,
                        "needs_translation": False,
                        "language": lang_l,
                    }

    suggestions = _heuristic_focus_suggestions(title, chapters, description)
    has_chapters = any(str(c.get("title") or "").strip() for c in (chapters or []))
    if not suggestions:
        source = "kosong"
    elif has_chapters:
        source = "bab"
    elif _description_lines(description):
        source = "deskripsi"
    else:
        source = "judul"

    return {
        "suggestions": suggestions,
        "source": source,
        "needs_translation": bool(suggestions and is_foreign),
        "language": lang_l,
    }


_TRANSLATE_FOCUS_SCHEMA = {
    "type": "object",
    "properties": {"translations": {"type": "array", "items": {"type": "string"}}},
    "required": ["translations"],
}


def translate_focus_suggestions(
    suggestions: list[str],
    language: str,
    settings: Settings | None = None,
) -> dict:
    """Translate short focus suggestion phrases from a foreign language to Indonesian via Ollama."""
    settings = settings or get_settings()
    lang_label = language_name(language, "id") or language
    numbered = "\n".join(f"{i}. {text}" for i, text in enumerate(suggestions, 1))
    prompt = (
        f"Terjemahkan setiap frasa berikut dari bahasa {lang_label} ke Bahasa Indonesia. "
        "Terjemahan singkat, urutan dan jumlah sama.\n"
        'Balas hanya JSON {"translations": ["..."]}.\n'
        f"{numbered}"
    )
    try:
        client = OllamaClient(
            settings.ollama_url,
            settings.ollama_model,
            timeout=SUGGEST_FOCUS_TIMEOUT_SEC,
            should_abort=lambda: False,
            oom_retry_delays=(),
        )
        raw = client.complete_json(prompt, _TRANSLATE_FOCUS_SCHEMA)
        res = json.loads(raw) if isinstance(raw, str) else raw
        raw_list = res.get("translations") if isinstance(res, dict) else None
        if isinstance(raw_list, list) and len(raw_list) == len(suggestions):
            cleaned = [x.strip() for x in raw_list if isinstance(x, str) and x.strip()]
            if len(cleaned) == len(suggestions):
                return {"suggestions": cleaned, "translated": True}
    except Exception as exc:
        logger.warning("translate_focus_suggestions failed for %s: %s", language, exc)
    return {"suggestions": list(suggestions), "translated": False}


def probe_local_file(path: Path, *, original_filename: str | None = None) -> dict:
    """Inspect a local video file with ffprobe and return metadata + embedded chapters."""
    path = Path(path)
    if not path.is_file():
        raise err("VALIDATION", "File unggahan tidak ditemukan.")
    filename = _upload_filename(path, original_filename)
    fallback_title = Path(filename).stem or filename
    try:
        info = probe_media_file(path, fallback_title=fallback_title)
    except IngestError as e:
        raise err(e.code, str(e)) from e
    return {"filename": filename, **info}


def create_project(engine: Engine, *, url: str | None = None, upload_path: Path | None = None,
                   original_filename: str | None = None, content_type: str | None = None, ranges: list | None = None,
                   focus_prompt: str | None = None, source_language: str | None = None,
                   target_language: str = "id", transcript_source: str = "auto",
                   moment_source: str | None = None, max_clips: int | None = None, min_clip_sec: int | None = None,
                   max_clip_sec: int | None = None, style_template_id: str | None = None,
                   frame_mode: str | None = None, clip_aspect: str | None = None,
                   download_max_height: int | None = None,
                   title: str | None = None, channel: str | None = None, duration_sec: float | None = None,
                   whisper_model: str | None = None, settings: Settings | None = None) -> Project:
    """Create a `queued` project and enqueue its `process` job. An upload is moved into `uploads/<id>/`."""
    settings = settings or get_settings()
    if (url is None) == (upload_path is None):
        raise err("VALIDATION", "Isi tepat satu sumber: link YouTube atau file unggahan.")
    video_id = filename = None
    if url is not None:
        try:
            video_id = parse_youtube_id(url)
        except IngestError as e:
            raise err("INVALID_URL", str(e)) from e
    else:
        upload_path = Path(upload_path)
        if not upload_path.is_file():
            raise err("VALIDATION", "File unggahan tidak ditemukan.")
        filename = _upload_filename(upload_path, original_filename)

    norm_title = _normalize_optional_text(title, "Judul project harus berupa teks.")
    norm_channel = _normalize_optional_text(channel, "Nama kanal harus berupa teks.")
    norm_duration_sec = _normalize_duration_sec(duration_sec)

    if content_type is not None:
        _content_profile(content_type)
    norm_source = _normalize_source(source_language)
    norm_target = _normalize_target(target_language)
    if min_clip_sec is not None:
        _check_positive_int("min_clip_sec", min_clip_sec)
    if max_clip_sec is not None:
        _check_positive_int("max_clip_sec", max_clip_sec)
    if min_clip_sec is not None and max_clip_sec is not None and max_clip_sec < min_clip_sec:
        raise err("VALIDATION", "Durasi maksimal klip tidak boleh lebih kecil dari durasi minimal.")
    if moment_source is not None and moment_source not in MOMENT_SOURCES:
        raise err("VALIDATION", f"Sumber momen harus salah satu dari: {', '.join(MOMENT_SOURCES)}.")
    if transcript_source not in TRANSCRIPT_SOURCES:
        raise err("VALIDATION", f"Sumber transkrip harus salah satu dari: {', '.join(TRANSCRIPT_SOURCES)}.")
    if frame_mode is not None and frame_mode not in FRAME_MODES:
        raise err("VALIDATION", f"Bingkai harus salah satu dari: {', '.join(FRAME_MODES)}.")
    norm_aspect = DEFAULT_ASPECT if clip_aspect is None else canvas_for(clip_aspect).id
    if download_max_height is not None and download_max_height not in (720, 1080, 1440, 2160):
        raise err("VALIDATION", "Resolusi unduhan harus salah satu dari: 720p, 1080p, 1440p, atau 2160p.")
    upload_duration: float | None = None
    if upload_path is not None:
        # The server's own ffprobe wins over the duration the client sent (Minor). Without ranges a failed probe
        # does not block creation: the worker validates the file again and reports a clear error.
        try:
            probed_upload = probe_media_file(upload_path, fallback_title=Path(filename).stem)
            upload_duration = float(probed_upload["duration"]) or None
        except IngestError as e:
            if ranges:
                raise err(e.code, str(e)) from e
        if upload_duration is not None:
            norm_duration_sec = upload_duration
    with domain_errors("ranges"):
        norm_ranges = normalize_ranges(ranges, upload_duration)
    stored_ranges = [[s, e] for s, e in norm_ranges] if norm_ranges else None
    if max_clips is not None:
        _check_positive_int("max_clips", max_clips)

    default = styles.ensure_default_template(engine)
    project_id = uuid.uuid4().hex
    dest_dir = Path(settings.data_dir) / "uploads" / project_id
    with session_scope(engine) as s:
        template = default if style_template_id is None else fetch(s, StyleTemplate, style_template_id, "Template")
        app = get_app_settings(s, settings=settings)
        resolved_type = content_type if content_type is not None else app["content_type"]
        profile = _content_profile(resolved_type)
        min_sec = profile.min_sec if min_clip_sec is None else min_clip_sec
        max_sec = profile.max_sec if max_clip_sec is None else max_clip_sec
        _check_positive_int("min_clip_sec", min_sec)
        _check_positive_int("max_clip_sec", max_sec)
        if max_sec < min_sec:
            raise err("VALIDATION", "Durasi maksimal klip tidak boleh lebih kecil dari durasi minimal.")
        project = Project(
            id=project_id, source_type="youtube" if url is not None else "upload",
            youtube_url=url.strip() if url is not None else None, video_id=video_id, original_filename=filename,
            title=norm_title, channel=norm_channel, duration_sec=norm_duration_sec,
            content_type=resolved_type, ranges=stored_ranges, focus_prompt=focus_prompt,
            source_language=norm_source, target_language=norm_target, transcript_source=transcript_source,
            moment_source=moment_source or app["moment_source"],
            frame_mode=frame_mode or app.get("frame_mode", "auto"),
            clip_aspect=norm_aspect,
            download_max_height=(
                download_max_height
                if download_max_height is not None
                else (app["default_download_height"] if url is not None else None)
            ),
            max_clips=max_clips if max_clips is not None else app["max_clips"],
            min_clip_sec=min_sec, max_clip_sec=max_sec, style=copy.deepcopy(template.style),
            style_template_id=template.id,
            whisper_model=whisper_model if whisper_model is not None else app["whisper_model"],
            status="queued")
        s.add(project)
        if upload_path is not None:
            dest_dir.mkdir(parents=True, exist_ok=True)
            try:
                shutil.move(str(upload_path), str(dest_dir / filename))
            except OSError as e:
                shutil.rmtree(dest_dir, ignore_errors=True)
                raise err("VALIDATION", f"File unggahan tidak bisa dipindahkan: {e}") from e
        try:
            queue.enqueue(s, "process", project_id)
        except BaseException:
            shutil.rmtree(dest_dir, ignore_errors=True)
            raise
        return project


def list_projects(engine: Engine) -> list[Project]:
    with session_scope(engine) as s:
        return list(s.exec(select(Project).order_by(col(Project.created_at).desc())).all())


def activity(engine: Engine, *, now: datetime | None = None) -> dict:
    """Return lightweight active (queued/processing) and recent (<=10 min finished) project activity."""
    ref = now or utcnow()
    cutoff = ref - timedelta(seconds=600)
    with session_scope(engine) as s:
        active_rows = s.exec(
            select(Project).where(col(Project.status).in_(("queued", "processing")))
        ).all()
        jobs = _active_jobs_by_project(s, [p.id for p in active_rows]) if active_rows else {}
        active: list[dict] = []
        for p in active_rows:
            job = jobs.get(p.id)
            active.append({
                "id": p.id,
                "title": p.title,
                "status": p.status,
                "stage": job.stage if job else None,
                "progress": float(job.progress) if job else 0.0,
                "progress_detail": job.progress_detail if job else None,
                "started_at": job.started_at if job else None,
            })
        active.sort(key=lambda item: (item["started_at"] is None, item["started_at"] or ref))

        recent_rows = s.exec(
            select(Project)
            .where(
                col(Project.status).in_(("ready", "failed", "awaiting_moments")),
                Project.updated_at >= cutoff,
            )
            .order_by(col(Project.updated_at).desc())
        ).all()
        recent = [
            {
                "id": p.id,
                "title": p.title,
                "status": p.status,
                "updated_at": p.updated_at,
            }
            for p in recent_rows
        ]
    return {"active": active, "recent": recent}


def _active_jobs_by_project(session: Session, project_ids: list[str]) -> dict[str, Job]:
    """Return one active job per project, preferring `running` over `queued`."""
    rows = session.exec(
        select(Job)
        .where(col(Job.project_id).in_(project_ids), col(Job.status).in_(queue.ACTIVE_STATUSES))
        .order_by(Job.created_at)
    ).all()
    grouped: dict[str, list[Job]] = {}
    for job in rows:
        if job.project_id is not None:
            grouped.setdefault(job.project_id, []).append(job)
    return {
        pid: next((j for j in jobs if j.status == "running"), jobs[0])
        for pid, jobs in grouped.items()
    }


def _last_errors_by_project(session: Session, failed_ids: list[str]) -> dict[str, dict[str, str]]:
    """Return the latest failed `process` job error dict for each project in `failed_ids`."""
    if not failed_ids:
        return {}
    rows = session.exec(
        select(Job)
        .where(
            col(Job.project_id).in_(failed_ids),
            Job.type == "process",
            Job.status == "failed",
        )
        .order_by(func.coalesce(Job.finished_at, Job.created_at).desc(), col(Job.created_at).desc())
    ).all()
    errors: dict[str, dict[str, str]] = {}
    for job in rows:
        if job.project_id is not None and job.project_id not in errors:
            errors[job.project_id] = {
                "code": job.error_code or "UNKNOWN",
                "message": job.error_message or "",
            }
    return errors


def _clip_counts_by_project(session: Session, project_ids: list[str]) -> dict[str, dict[str, int]]:
    """Return per-status clip counts initialized to 0 for all known statuses."""
    counts = {pid: {st: 0 for st in CLIP_COUNT_STATUSES} for pid in project_ids}
    rows = session.exec(
        select(Clip.project_id, Clip.status, func.count())
        .where(col(Clip.project_id).in_(project_ids))
        .group_by(Clip.project_id, Clip.status)
    ).all()
    for pid, status, cnt in rows:
        if pid in counts and status in counts[pid]:
            counts[pid][status] = int(cnt)
    return counts


def _serialize_current_step(step: dict[str, Any] | None) -> dict[str, Any] | None:
    if step is None:
        return None
    ts = step.get("last_update_at")
    return {
        **step,
        "last_update_at": ts.isoformat() if hasattr(ts, "isoformat") else ts,
    }


def enrich_project_summaries(engine: Engine, items: list[Project]) -> list[dict]:
    """Attach batched `active_job`, `last_error`, `clip_counts`, and `current_step` without N+1 queries."""
    if not items:
        return []
    ids = [p.id for p in items]
    failed_ids = [p.id for p in items if p.status == "failed"]
    max_clips_by_project = {p.id: p.max_clips for p in items}
    with session_scope(engine) as s:
        active_jobs = _active_jobs_by_project(s, ids)
        last_errors = _last_errors_by_project(s, failed_ids)
        clip_counts = _clip_counts_by_project(s, ids)
        current_steps = steps.current_steps_for_jobs(
            s,
            active_jobs,
            utcnow(),
            max_clips_by_project=max_clips_by_project,
        )
        return [
            {
                **p.model_dump(mode="json"),
                "active_job": None if (job := active_jobs.get(p.id)) is None else job.model_dump(mode="json"),
                "last_error": last_errors.get(p.id),
                "clip_counts": clip_counts[p.id],
                "current_step": _serialize_current_step(current_steps.get(p.id)),
            }
            for p in items
        ]


def _active_job(session: Session, project_id: str) -> Job | None:
    jobs = session.exec(select(Job).where(Job.project_id == project_id, col(Job.status).in_(queue.ACTIVE_STATUSES))
                        .order_by(Job.created_at)).all()
    return next((j for j in jobs if j.status == "running"), jobs[0] if jobs else None)


def get_project(engine: Engine, project_id: str) -> tuple[Project, Job | None]:
    with session_scope(engine) as s:
        project = fetch(s, Project, project_id, "Project")
        return project, _active_job(s, project_id)


def delete_project(engine: Engine, project_id: str, *, settings: Settings | None = None) -> None:
    """Delete the project's jobs, clips and row, then its `projects/<id>` and `uploads/<id>` folders."""
    settings = settings or get_settings()
    with session_scope(engine) as s:
        fetch(s, Project, project_id, "Project")
        jobs = s.exec(select(Job).where(Job.project_id == project_id)).all()
        if any(j.status == "running" for j in jobs):
            raise err("INVALID_STATE", "Project sedang diproses; tunggu sampai job selesai sebelum menghapus.")
        clips = s.exec(select(Clip).where(Clip.project_id == project_id)).all()
        clip_ids = [c.id for c in clips]
        # render jobs of this project's clips (normally carry the same project_id; catch any that do not)
        other = s.exec(select(Job).where(col(Job.clip_id).in_(clip_ids))).all() if clip_ids else []
        if any(j.status == "running" for j in other):
            raise err("INVALID_STATE", "Klip project ini sedang dirender; tunggu sampai selesai sebelum menghapus.")
        all_jobs = {j.id: j for j in [*jobs, *other]}
        job_ids = list(all_jobs.keys())
        step_filter = (
            or_(JobStep.project_id == project_id, col(JobStep.job_id).in_(job_ids))
            if job_ids
            else JobStep.project_id == project_id
        )
        s.exec(delete(JobStep).where(step_filter).execution_options(synchronize_session=False))
        s.flush()
        for job in all_jobs.values():
            s.delete(job)
        s.flush()
        for clip in clips:
            s.delete(clip)
        s.flush()
        s.delete(s.get(Project, project_id))
    root = Path(settings.data_dir)
    for d in (root / "projects" / project_id, root / "uploads" / project_id):
        shutil.rmtree(d, ignore_errors=True)


def retry_project(engine: Engine, project_id: str) -> Project:
    """A `failed` or `cancelled` project goes back to `queued` and its `process` job resumes after the last completed stage."""
    with session_scope(engine) as s:
        project = fetch(s, Project, project_id, "Project")
        if project.status not in ("failed", "cancelled"):
            raise err(
                "INVALID_STATE",
                f"Hanya project yang gagal atau dibatalkan yang bisa dilanjutkan (status: '{project.status}').",
            )
        project.status = "queued"
        project.updated_at = utcnow()
        s.add(project)
        queue.enqueue(s, "process", project_id)
        return project


def cancel_project(engine: Engine, project_id: str) -> tuple[Project, Literal["cancelled", "cancelling"]]:
    """Cancel a queued or running process job cooperatively (or return idempotently when already cancelled)."""
    with session_scope(engine) as s:
        project = fetch(s, Project, project_id, "Project")
        if project.status == "cancelled":
            return project, "cancelled"
        job = s.exec(
            select(Job)
            .where(
                Job.project_id == project_id,
                Job.type == "process",
                col(Job.status).in_(queue.ACTIVE_STATUSES),
            )
            .order_by(Job.created_at)
        ).first()
        if job is None:
            raise err("INVALID_STATE", "Hanya project yang antre atau sedang diproses yang bisa dibatalkan.")
        if job.status == "queued" and queue.cancel_if_queued(s, job.id):
            project.status = "cancelled"
            project.updated_at = utcnow()
            s.add(project)
            return project, "cancelled"
        queue.request_cancel(s, job.id)
        return project, "cancelling"


def _validate_facecam(box: Any) -> dict | None:
    if box is None:
        return None
    if not isinstance(box, dict) or set(box) != {"x", "y", "w", "h"}:
        raise err("VALIDATION", "Kotak facecam harus berisi tepat x, y, w, h.")
    for k, v in box.items():
        if not isinstance(v, (int, float)) or isinstance(v, bool) or not 0 <= v <= 1:
            raise err("VALIDATION", f"Nilai '{k}' kotak facecam harus angka 0 sampai 1.")
    if box["w"] <= 0 or box["h"] <= 0 or box["x"] + box["w"] > 1 or box["y"] + box["h"] > 1:
        raise err("VALIDATION", "Kotak facecam harus berada di dalam frame dan punya luas.")
    return {k: float(box[k]) for k in ("x", "y", "w", "h")}


def update_project(engine: Engine, project_id: str, patch: dict) -> Project:
    """Change `style` or the source name (both flag affected rendered clips), `facecam_box`, `keep_source` or
    `content_type`."""
    if not isinstance(patch, dict):
        raise err("VALIDATION", "Perubahan project harus berupa objek.")
    unknown = sorted(set(patch) - set(UPDATABLE))
    if unknown:
        raise err("VALIDATION", f"Field project tidak bisa diubah: {', '.join(unknown)}.")
    fields: dict[str, Any] = {}
    if "facecam_box" in patch:
        fields["facecam_box"] = _validate_facecam(patch["facecam_box"])
    if "keep_source" in patch:
        if not isinstance(patch["keep_source"], bool):
            raise err("VALIDATION", "'keep_source' harus bernilai true atau false.")
        fields["keep_source"] = patch["keep_source"]
    if "content_type" in patch:
        _content_profile(patch["content_type"])
        fields["content_type"] = patch["content_type"]

    with session_scope(engine) as s:  # one transaction: nothing is saved if any part fails
        project = fetch(s, Project, project_id, "Project")
        if "style" in patch:
            styles.apply_project_style(s, project, patch["style"])
        if any(key in patch for key in SOURCE_KEYS):
            apply_source(s, project, patch)
        if "facecam_box" in fields and fields["facecam_box"] != project.facecam_box:
            for clip in s.exec(select(Clip).where(Clip.project_id == project_id, Clip.status == "rendered")).all():
                if any(seg.get("layout") in FACECAM_LAYOUTS for seg in clip.layout_segments):
                    clip.needs_rerender = True
                    clip.updated_at = utcnow()
                    s.add(clip)
        for k, v in fields.items():
            setattr(project, k, v)
        project.updated_at = utcnow()
        s.add(project)
        return project


def update_clip_bounds(
    engine: Engine,
    project_id: str,
    min_clip_sec: int,
    max_clip_sec: int,
) -> Project:
    """Update only `min_clip_sec` and `max_clip_sec`; refuses while the `moments` stage is actively running."""
    _check_positive_int("min_clip_sec", min_clip_sec)
    _check_positive_int("max_clip_sec", max_clip_sec)
    if max_clip_sec < min_clip_sec:
        raise err("VALIDATION", "Durasi maksimal klip tidak boleh lebih kecil dari durasi minimal.")

    with session_scope(engine) as s:
        project = fetch(s, Project, project_id, "Project")
        running_moments = s.exec(
            select(Job).where(
                Job.project_id == project_id,
                Job.type == "process",
                Job.status == "running",
                Job.stage == "moments",
            )
        ).first()
        if running_moments is not None:
            raise err(
                "INVALID_STATE",
                "Batas durasi klip tidak bisa diubah saat tahap Momen sedang berjalan.",
            )
        project.min_clip_sec = min_clip_sec
        project.max_clip_sec = max_clip_sec
        project.updated_at = utcnow()
        s.add(project)
        return project


def reanalyze_moments(
    engine: Engine,
    project_id: str,
    *,
    frame_mode: str | None = None,
    settings: Settings | None = None,
) -> dict[str, Any]:
    """Rewind completed Momen+Siapkan back to `signals` and enqueue a fresh process job."""
    settings = settings or get_settings()
    if frame_mode is not None and frame_mode not in FRAME_MODES:
        raise err("VALIDATION", f"Bingkai harus salah satu dari: {', '.join(FRAME_MODES)}.")
    from app.core.fs import project_dir
    from app.services.storage import ensure_source_available
    from app.worker.process import transcript_dir

    with session_scope(engine) as s:
        project = fetch(s, Project, project_id, "Project")
        ensure_source_available(project)
        active_job = s.exec(
            select(Job).where(
                Job.project_id == project_id,
                col(Job.status).in_(queue.ACTIVE_STATUSES),
            )
        ).first()
        if active_job is not None:
            raise err(
                "INVALID_STATE",
                "Tidak bisa mencari momen ulang selama ada job project yang sedang berjalan.",
            )
        if project.last_completed_stage not in ("moments", "prepare") and not (
            project.status == "failed" and project.last_completed_stage == "signals"
        ):
            raise err(
                "INVALID_STATE",
                "Pencarian momen ulang hanya tersedia setelah tahap Momen selesai.",
            )

        replaceable_count = s.exec(
            select(func.count(col(Clip.id))).where(
                Clip.project_id == project_id,
                col(Clip.status).in_(("proposed", "ready")),
            )
        ).one()

        pdir = project_dir(settings, project_id)
        picks_path = pdir / "picks.json"
        moments_dir = transcript_dir(settings, project) / "moments"

        project.last_completed_stage = "signals"
        project.status = "queued"
        project.ai_report = None  # the new Momen run writes a fresh one
        if frame_mode is not None:
            project.frame_mode = frame_mode
        project.updated_at = utcnow()
        s.add(project)
        job = queue.enqueue(s, "process", project_id)
        result = {
            "project": project,
            "job": job,
            "replaceable_clip_count": int(replaceable_count or 0),
        }

    if picks_path.exists():
        picks_path.unlink(missing_ok=True)
    if moments_dir.exists():
        shutil.rmtree(moments_dir, ignore_errors=True)
    return result


BURNED_SUBS_FILE = "burned_subs.json"


def burned_subtitles(engine: Engine, project_id: str, *, settings: Settings | None = None) -> dict[str, Any]:
    """Whether the source has subtitles burned into its lower part (V2 P-17), cached in the project folder.

    `suggested_offset_y` is the subtitle bottom offset (px of 1920) that keeps Kliplah's subtitles above
    that text in a face crop, and `overlaps_current` says whether the project's current offset is lower.
    """
    settings = settings or get_settings()
    from app.core.fs import atomic_write_json, project_dir, read_json
    from app.domain.style import effective_style
    from app.services.storage import ensure_source_available

    with session_scope(engine) as s:
        project = fetch(s, Project, project_id, "Project")
        ensure_source_available(project)
        current = int(effective_style(project.style or {}, {})["subtitle"]["position"]["offset_y"])
    pdir = project_dir(settings, project_id)
    cache = pdir / BURNED_SUBS_FILE
    found = read_json(cache)
    if not isinstance(found, dict):
        video = next((v for v in (pdir / "proxy.mp4", pdir / "proxy_r0.mp4", pdir / "source.mp4") if v.exists()),
                     None)
        if video is None:
            raise err("NOT_FOUND", "Video sumber atau proxy belum tersedia untuk project ini.")
        found = detect_burned_subtitles(sample_frames(video, n=16))
        atomic_write_json(cache, found)
    band_top = found.get("band_top")
    suggested = suggested_offset_y(band_top, current) if found.get("detected") and band_top is not None else current
    return {**found, "subtitle_offset_y": current, "suggested_offset_y": suggested,
            "overlaps_current": bool(found.get("detected")) and suggested > current}
