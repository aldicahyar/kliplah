"""Download, parse, and range-clip YouTube json3 subtitles."""
from dataclasses import dataclass
import json
import re
from pathlib import Path
from typing import Literal

from yt_dlp import YoutubeDL
from yt_dlp.utils import DownloadError

from app.core.config import Settings
from app.core.errors import AppError
from app.core.models import VideoMeta, Word
from app.domain.languages import safe_normalize_language
from app.domain.ranges import RangeFile
from app.pipeline.ingest import _map_download_error, _watch_url, ytdl_base_opts

SUBTITLE_PAUSE_SPLIT_SEC = 1.0
SUGGEST_SUBS_TIMEOUT_SEC = 10.0
TRANSCRIPT_SOURCES = ("auto", "youtube_manual", "youtube_auto", "whisper")
_TAG_RE = re.compile(r"<[^>]+>|\{\\[^}]*\}")


@dataclass(frozen=True)
class SubtitlePlan:
    """Resolved subtitle/transcription plan before downloading or running Whisper."""

    source: str
    language: str | None
    needs_translation: bool | None


def _r(t: float) -> float:
    return round(t, 3) + 0.0


def _clean_words(text: str) -> list[str]:
    return [tok for tok in _TAG_RE.sub("", text).split() if tok]


def distribute_words(toks: list[str], start: float, end: float, *, approx: bool) -> list[Word]:
    """Distribute timing over ``toks`` proportional to character length."""
    total = sum(len(t) for t in toks)
    if not toks or total <= 0:
        return []
    dur = max(0.0, end - start)
    out: list[Word] = []
    acc = 0
    for tok in toks:
        w_start = _r(start + dur * (acc / total))
        acc += len(tok)
        w_end = _r(start + dur * (acc / total))
        out.append(Word(w=tok, start=w_start, end=w_end, approx=approx))
    return out


_distribute_words = distribute_words


def _match_lang(langs: list[str], raw: str | None, norm: str | None) -> str | None:
    if raw and raw in langs:
        return raw
    if not norm:
        return None
    if norm in langs:
        return norm
    for code in sorted(langs):
        if safe_normalize_language(code) == norm:
            return code
    return None


def _pick_manual_lang(manual: list[str], target_raw: str, target_norm: str,
                      source_raw: str | None, source_norm: str | None) -> str:
    for raw, norm in ((target_raw, target_norm), (source_raw, source_norm), ("en", "en")):
        hit = _match_lang(manual, raw, norm)
        if hit is not None:
            return hit
    return sorted(manual)[0]


def resolve_subtitle_plan(requested: str, meta: VideoMeta, target_language: str,
                          source_language: str | None = None) -> SubtitlePlan:
    """Resolve ``auto|youtube_manual|youtube_auto|whisper`` against ``meta.subtitles``."""
    if requested not in TRANSCRIPT_SOURCES:
        raise AppError("VALIDATION", f"Sumber transkrip harus salah satu dari: {', '.join(TRANSCRIPT_SOURCES)}.",
                       status=422)
    if meta.source_type == "upload":
        return SubtitlePlan("whisper", None, None)

    norm_target = safe_normalize_language(target_language) or "id"
    norm_source = safe_normalize_language(source_language)
    if requested == "whisper":
        return SubtitlePlan("whisper", norm_source, None)

    manual = meta.subtitles.get("manual") or []
    auto = meta.subtitles.get("auto") or []

    if requested in ("auto", "youtube_manual"):
        if not manual:
            if requested == "auto":
                return SubtitlePlan("whisper", norm_source, None)
            raise AppError("VALIDATION", "Subtitle resmi YouTube tidak tersedia untuk video ini.", status=422)
        chosen = _pick_manual_lang(manual, target_language, norm_target, source_language, norm_source)
        return SubtitlePlan("youtube_manual", chosen, (safe_normalize_language(chosen) or chosen) != norm_target)

    if not auto:
        raise AppError("VALIDATION", "Subtitle otomatis YouTube tidak tersedia untuk video ini.", status=422)
    chosen = _match_lang(auto, target_language, norm_target) or sorted(auto)[0]
    return SubtitlePlan("youtube_auto", chosen, (safe_normalize_language(chosen) or chosen) != norm_target)


def resolve_transcript_source(requested: str, meta: VideoMeta, target_language: str,
                              source_language: str | None = None) -> str:
    """Resolve ``auto|youtube_manual|youtube_auto|whisper`` against ``meta.subtitles``."""
    return resolve_subtitle_plan(requested, meta, target_language, source_language).source


def _auto_sub_lang(video_id: str, lang: str, settings: Settings, cookies_browser: str) -> str:
    """Ask yt-dlp for `<lang>-orig` rather than machine-translated `<lang>` when available."""
    with YoutubeDL(ytdl_base_opts(settings, cookies_browser)) as ydl:
        extract = getattr(ydl, "extract_info", None)
        if not callable(extract):
            return lang
        info = extract(_watch_url(video_id), download=False) or {}
    caps = info.get("automatic_captions") or {}
    orig = f"{lang}-orig"
    return orig if orig in caps else lang


def download_subs(video_id: str, lang: str, kind: Literal["manual", "auto"], out: Path,
                  settings: Settings, cookies_browser: str = "") -> Path:
    """Download YouTube `json3` subtitles into `out` (`projects/<id>/subs/<video_id>.<lang>.json3`), reusing cache."""
    out = Path(out)
    sub_dir = out.parent if out.suffix == ".json3" else out
    dest = out if out.suffix == ".json3" else sub_dir / f"{video_id}.{lang}.json3"
    if dest.exists():
        return dest
    sub_dir.mkdir(parents=True, exist_ok=True)
    try:
        sub_lang = _auto_sub_lang(video_id, lang, settings, cookies_browser) if kind == "auto" else lang
        opts = {
            **ytdl_base_opts(settings, cookies_browser),
            "skip_download": True,
            "writesubtitles": kind == "manual",
            "writeautomaticsub": kind == "auto",
            "subtitleslangs": [sub_lang],
            "subtitlesformat": "json3",
            "outtmpl": str(sub_dir / f"{video_id}.%(ext)s"),
        }
        with YoutubeDL(opts) as ydl:
            ydl.download([_watch_url(video_id)])
    except DownloadError as e:
        mapped = _map_download_error(e)
        raise AppError(mapped.code, str(mapped), retryable=mapped.retryable) from e
    written = sub_dir / f"{video_id}.{sub_lang}.json3"
    if not written.exists() and sub_lang != lang and (sub_dir / f"{video_id}.{lang}.json3").exists():
        written = sub_dir / f"{video_id}.{lang}.json3"
    if not written.exists():
        raise AppError("INVALID_STATE", f"Subtitle {lang} tidak tersedia")
    if written != dest:
        written.replace(dest)
    return dest


def load_caption_info(video_id: str, settings: Settings, cookies_browser: str = "") -> dict:
    """One yt-dlp extraction; returns {"subtitles": {...}, "automatic_captions": {...}}."""
    try:
        with YoutubeDL(ytdl_base_opts(settings, cookies_browser)) as ydl:
            info = ydl.extract_info(_watch_url(video_id), download=False) or {}
    except AppError:
        raise
    except DownloadError as e:
        mapped = _map_download_error(e)
        raise AppError(mapped.code, str(mapped), retryable=mapped.retryable) from e
    except Exception as e:
        raise AppError("INVALID_STATE", f"Info subtitle {video_id} tidak tersedia") from e
    return {
        "subtitles": dict(info.get("subtitles") or {}),
        "automatic_captions": dict(info.get("automatic_captions") or {}),
    }


def fetch_json3(
    info: dict,
    lang: str,
    kind: Literal["manual", "auto"],
    settings: Settings,
    cookies_browser: str = "",
    *,
    timeout: float = SUGGEST_SUBS_TIMEOUT_SEC,
) -> dict:
    """Fetch one json3 caption track by URL from `info`, single attempt, raising AppError on any failure."""
    caps = (info.get("automatic_captions") if kind == "auto" else info.get("subtitles")) or {}
    key = f"{lang}-orig" if kind == "auto" and f"{lang}-orig" in caps else lang
    formats = caps.get(key) or []
    url = next((f.get("url") for f in formats if isinstance(f, dict) and f.get("ext") == "json3" and f.get("url")), None)
    if not url:
        raise AppError("INVALID_STATE", f"Subtitle {lang} tidak tersedia")
    opts = {**ytdl_base_opts(settings, cookies_browser), "socket_timeout": timeout}
    try:
        with YoutubeDL(opts) as ydl:
            with ydl.urlopen(url) as resp:
                return json.loads(resp.read())
    except AppError:
        raise
    except Exception as e:
        raise AppError("INVALID_STATE", f"Subtitle {lang} tidak tersedia") from e


def parse_json3(data: dict) -> list[Word]:
    """Parse YouTube json3 events into Words on the original timeline."""
    words: list[Word] = []
    for ev in data.get("events") or []:
        if not isinstance(ev, dict) or ev.get("aAppend"):
            continue
        segs = ev.get("segs")
        t_start = ev.get("tStartMs")
        dur_ms = ev.get("dDurationMs")
        if not isinstance(segs, list) or not segs or t_start is None or dur_ms is None or int(dur_ms) <= 0:
            continue
        start_ms = int(t_start)
        end_ms = start_ms + int(dur_ms)
        if any(isinstance(s, dict) and "tOffsetMs" in s for s in segs):
            items: list[tuple[int, list[str]]] = []
            for s in segs:
                if not isinstance(s, dict):
                    continue
                toks = _clean_words(s.get("utf8") or "")
                if toks:
                    items.append((start_ms + int(s.get("tOffsetMs") or 0), toks))
            for idx, (seg_ms, toks) in enumerate(items):
                next_ms = items[idx + 1][0] if idx + 1 < len(items) else end_ms
                w_start = _r(seg_ms / 1000.0)
                w_end = _r(max(seg_ms, next_ms) / 1000.0)
                if len(toks) == 1:
                    words.append(Word(w=toks[0], start=w_start, end=w_end, approx=False))
                else:
                    words.extend(distribute_words(toks, w_start, w_end, approx=False))
        else:
            raw_text = "".join(s.get("utf8") or "" for s in segs if isinstance(s, dict))
            toks = _clean_words(raw_text)
            if toks:
                words.extend(distribute_words(toks, _r(start_ms / 1000.0), _r(end_ms / 1000.0), approx=True))
    return words


def clip_words_to_ranges(words: list[Word], ranges: list[RangeFile]) -> list[tuple[RangeFile, list[Word]]]:
    """Group original-timeline words by range and return range-local word times (w - rf.start)."""
    out: list[tuple[RangeFile, list[Word]]] = []
    for rf in sorted(ranges, key=lambda r: r.start):
        local: list[Word] = []
        for w in words:
            if rf.start <= w.start < rf.end:
                end = min(w.end, rf.end)
                local.append(w.model_copy(update={
                    "start": _r(w.start - rf.start),
                    "end": _r(max(w.start, end) - rf.start),
                }))
        out.append((rf, local))
    return out
