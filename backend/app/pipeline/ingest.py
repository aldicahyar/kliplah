"""Get a source video into the project folder: from YouTube (yt-dlp) or a local file."""
import copy
import hashlib
import json
import logging
import math
import re
import shutil
import subprocess
import time
from collections import deque
from collections.abc import Callable
from dataclasses import asdict
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

from yt_dlp import YoutubeDL
from yt_dlp.utils import DownloadCancelled, DownloadError, ExtractorError, download_range_func

from app.core.config import DEFAULT_RANGE_MAX_HEIGHT, Settings, default_encode_threads
from app.core.errors import AppError
from app.core.fs import atomic_write_json, project_dir, read_json
from app.core.models import HeatPoint, VideoMeta
from app.domain.languages import normalize_language
from app.domain.ranges import RangeFile, normalize_ranges
from app.pipeline.source_tags import read_file_source

log = logging.getLogger(__name__)

_ID_RE = re.compile(r"^[A-Za-z0-9_-]{11}$")
_YT_HOSTS = {"youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com"}
SAFETY_MARGIN = 2 * 1024**3
RANGE_DURATION_TOLERANCE_SEC = 2.0


class IngestError(Exception):
    def __init__(self, code: str, message: str, retryable: bool = False):
        super().__init__(message)
        self.code = code
        self.retryable = retryable


def parse_youtube_id(url: str) -> str:
    u = urlparse(url.strip())
    host = (u.hostname or "").lower()
    vid = None
    if host == "youtu.be":
        vid = u.path.lstrip("/").split("/")[0]
    elif host in _YT_HOSTS:
        if u.path == "/watch":
            vid = parse_qs(u.query).get("v", [None])[0]
        elif u.path.startswith(("/shorts/", "/live/", "/embed/")):
            vid = u.path.split("/")[2]
    if not vid or not _ID_RE.match(vid):
        raise IngestError("INVALID_URL", "Link ini bukan link video YouTube yang valid.")
    return vid


def ytdl_format_opts(max_height: int) -> dict[str, Any]:
    """Shared yt-dlp format and sort options for probing, full downloads, and range downloads."""
    return {
        "format": f"bv*[height<={max_height}][dynamic_range=?SDR]+ba/b[height<={max_height}][dynamic_range=?SDR]",
        "format_sort": ["height", "vcodec:h264", "ext:mp4:m4a"],
    }


def estimate_stream_bytes(fmt: dict, duration: float | None) -> int | None:
    """Estimate bytes for one format dict: filesize -> filesize_approx -> tbr*1000/8*duration."""
    if not isinstance(fmt, dict):
        return None
    exact = _positive_int(fmt.get("filesize"))
    if exact is not None:
        return exact
    approx = _positive_int(fmt.get("filesize_approx"))
    if approx is not None:
        return approx
    tbr = fmt.get("tbr")
    if _is_num(tbr) and tbr > 0 and _is_num(duration) and duration is not None and duration > 0:
        return int(round(float(tbr) * 1000.0 / 8.0 * float(duration)))
    return None


def estimate_download_bytes(info: dict) -> int | None:
    """Sum stream byte estimates for `requested_formats` (or single format `info`); None if any stream unknown."""
    if not isinstance(info, dict):
        return None
    duration = info.get("duration")
    dur = float(duration) if _is_num(duration) and duration > 0 else None
    requested = info.get("requested_formats")
    if isinstance(requested, list) and len(requested) > 0:
        total = 0
        for fmt in requested:
            if not isinstance(fmt, dict):
                return None
            size = estimate_stream_bytes(fmt, dur)
            if size is None:
                return None
            total += size
        return total if total > 0 else None
    return estimate_stream_bytes(info, dur)


RESOLUTION_TIERS = (720, 1080, 1440, 2160)


def select_video_format(info: dict, max_height: int) -> tuple[dict | None, dict | None]:
    """Run yt-dlp's format selector in-memory on `info` for `max_height`; returns (video_fmt, audio_fmt)."""
    if not isinstance(info, dict):
        return None, None
    formats = info.get("formats")
    if not isinstance(formats, list) or not formats:
        return None, None
    work = copy.deepcopy(info)
    work.setdefault("id", "probe")
    work.setdefault("title", "probe")
    work.setdefault("extractor", "youtube")
    for idx, fmt in enumerate(work["formats"]):
        if isinstance(fmt, dict):
            fmt.setdefault("format_id", str(idx))
            fmt.setdefault("url", f"https://example.invalid/{idx}")
    opts = {**ytdl_format_opts(max_height), "quiet": True, "no_warnings": True, "simulate": True}
    try:
        with YoutubeDL(opts) as ydl:
            res = ydl.process_ie_result(work, download=False)
    except (DownloadError, ExtractorError):
        return None, None
    if not isinstance(res, dict):
        return None, None
    requested = res.get("requested_formats")
    if isinstance(requested, list) and requested:
        video_fmt = next((f for f in requested if isinstance(f, dict) and f.get("vcodec") not in (None, "none")), None)
        audio_fmt = next(
            (f for f in requested if isinstance(f, dict) and f.get("acodec") not in (None, "none") and f.get("vcodec") in (None, "none")),
            None,
        )
        return video_fmt, audio_fmt
    if res.get("vcodec") not in (None, "none") and _is_num(res.get("height")) and int(res["height"]) > 0:
        return res, None
    return None, None


def resolution_options_from_info(info: dict) -> list[dict]:
    """Return available download resolutions (720p..2160p) using the exact yt-dlp selector."""
    formats = info.get("formats") if isinstance(info, dict) else None
    if not isinstance(formats, list) or not formats:
        return []
    duration = info.get("duration")
    dur = float(duration) if _is_num(duration) and duration > 0 else None

    out: list[dict] = []
    prev_cap = 0
    for height in RESOLUTION_TIERS:
        # The option value is the yt-dlp height cap (`height<=cap`); a tier is offered only when the selected
        # format falls between the previous cap and this one, so every option downloads something different.
        video_fmt, audio_fmt = select_video_format(info, height)
        if video_fmt is not None and _is_num(video_fmt.get("height")) and prev_cap < int(video_fmt["height"]) <= height:
            v_bytes = estimate_stream_bytes(video_fmt, dur)
            if audio_fmt is None:
                est = v_bytes
            else:
                a_bytes = estimate_stream_bytes(audio_fmt, dur)
                est = (v_bytes + a_bytes) if (v_bytes is not None and a_bytes is not None) else None
            label = f"{resolution_class(video_fmt.get('width'), int(video_fmt['height']))}p"
            out.append({"height": height, "label": label, "estimated_bytes": est})
        prev_cap = height
    return out


def resolution_class(width: int | None, height: int) -> int:
    """'1080p'-style class of dimensions: 1920x800 and 1080x1920 are both 1080p; without width, the height."""
    h = int(height)
    if not _is_num(width) or width is None or width <= 0:
        return h
    w = int(width)
    return max(min(w, h), int(round(max(w, h) * 9 / 16)))


def meta_from_info(info: dict) -> VideoMeta:
    heat = [HeatPoint(start=h["start_time"], end=h["end_time"], value=h["value"])
            for h in (info.get("heatmap") or [])]
    chapters = [{"start": float(c["start_time"]), "end": float(c["end_time"]), "title": c.get("title") or ""}
                for c in (info.get("chapters") or [])]
    subs = info.get("subtitles") or {}
    auto_caps = info.get("automatic_captions") or {}
    orig = sorted(k.removesuffix("-orig") for k in auto_caps if k.endswith("-orig") and k != "-orig")
    subtitles = {"manual": sorted(lang for lang in subs if lang != "live_chat"),
                 "auto": orig if orig else sorted(auto_caps)}
    raw_lang = info.get("language")
    try:
        lang = normalize_language(raw_lang) if isinstance(raw_lang, str) else None
    except AppError:
        lang = None
    raw_desc = info.get("description")
    desc = raw_desc.strip()[:2000] if isinstance(raw_desc, str) and raw_desc.strip() else None
    return VideoMeta(source_type="youtube", project_id=info["id"], title=info.get("title") or info["id"],
                     channel=info.get("channel") or info.get("uploader"), duration=float(info.get("duration") or 0),
                     video_id=info["id"], heatmap=heat, chapters=chapters, subtitles=subtitles,
                     has_live_chat="live_chat" in subs, language=lang,
                     estimated_bytes=estimate_download_bytes(info),
                     resolution_options=resolution_options_from_info(info),
                     description=desc)


def ytdl_base_opts(settings: Settings, cookies_browser: str = "") -> dict:
    """yt-dlp options shared by probing and downloading."""
    # deno is yt-dlp's only default JS runtime; node (>= 22, installed via nvm) also solves YouTube's JS
    # challenges with the yt-dlp-ejs scripts, so formats are not missing and downloads are not throttled.
    opts: dict = {"quiet": True, "noprogress": True, "noplaylist": True,
                  "js_runtimes": {"deno": {}, "node": {}}}
    if cookies_browser:
        opts["cookiesfrombrowser"] = (cookies_browser,)
    return opts


def ensure_disk_space(path: Path, needed_bytes: int) -> None:
    free = shutil.disk_usage(path)[2]
    if free < needed_bytes + SAFETY_MARGIN:
        raise IngestError("DISK_FULL", f"Ruang disk tidak cukup: sisa {free / 1024**3:.1f} GB, "
                                       f"butuh sekitar {(needed_bytes + SAFETY_MARGIN) / 1024**3:.1f} GB.")


def _map_download_error(err: Exception) -> IngestError:
    msg = str(err)
    low = msg.lower()
    if "not a bot" in low:
        return IngestError("DOWNLOAD_BLOCKED", "YouTube memblokir unduhan sementara. Coba lagi nanti, "
                                               "atau unggah file videonya langsung.")
    if ("could not copy" in low and "cookie" in low) or "database is locked" in low:
        return IngestError("DOWNLOAD_BLOCKED", "Cookie browser terkunci. Tutup browser itu atau pilih browser "
                                               "lain di pengaturan cookies_browser.")
    if any(k in low for k in ("confirm your age", "age-restricted", "sign in to confirm")):
        return IngestError("AGE_RESTRICTED", "Video ini dibatasi umur. Isi pengaturan cookies_browser "
                                             "(mis. chrome) lalu coba lagi.")
    if any(k in low for k in ("private video", "video unavailable", "removed", "members-only")):
        return IngestError("VIDEO_UNAVAILABLE", "Video ini privat, dihapus, atau tidak tersedia.")
    return IngestError("NETWORK", f"Gagal mengunduh: {msg[-200:]}", retryable=True)


def _watch_url(vid: str) -> str:
    return f"https://www.youtube.com/watch?v={vid}"


def probe_youtube(url: str, settings: Settings, cookies_browser: str = "") -> VideoMeta:
    """Read video metadata (duration, heatmap, chapters, subtitles, live chat) without downloading."""
    vid = parse_youtube_id(url)
    opts = {**ytdl_base_opts(settings, cookies_browser), **ytdl_format_opts(settings.max_video_height)}
    try:
        with YoutubeDL(opts) as ydl:
            info = ydl.extract_info(_watch_url(vid), download=False)
    except DownloadError as e:
        raise _map_download_error(e) from e
    return meta_from_info(info)


def _range_files(ranges: list[tuple[float, float]]) -> list[RangeFile]:
    return [RangeFile(i, s, e, f"source_r{i}.mp4") for i, (s, e) in enumerate(ranges)]


def _cached_meta(meta_path: Path, d: Path, ranges: list | None) -> VideoMeta | None:
    """The saved meta when it matches the requested ranges and all its files exist."""
    cached = read_json(meta_path)
    if not cached:
        return None
    meta = VideoMeta.model_validate(cached)
    if not ranges:
        return meta if not meta.ranges and (d / "source.mp4").exists() else None
    wanted = [(f.start, f.end) for f in _range_files(normalize_ranges(ranges, meta.duration or None))]
    plan = read_json(d / ".ranges_plan.json")
    source = plan if isinstance(plan, list) else meta.ranges
    have = [(float(r["start"]), float(r["end"])) for r in source]
    if have == wanted and len(meta.ranges) == len(wanted) and all((d / r["file"]).exists() for r in meta.ranges):
        return meta
    return None


def _adjust_range_to_file_duration(rf: RangeFile, path: Path) -> RangeFile:
    """Adjust `rf.end` to `start + real_duration` if ffprobe differs by > 2 s from requested length."""
    expected = rf.end - rf.start
    try:
        real = probe_duration(path)
    except (subprocess.SubprocessError, OSError, ValueError, KeyError, TypeError) as e:
        log.warning("Gagal membaca durasi %s dengan ffprobe: %s", rf.file, e)
        return rf
    if real <= 0:
        log.warning("Durasi ffprobe untuk %s tidak valid (%.3f dtk); memakai rentang diminta.", rf.file, real)
        return rf
    if abs(real - expected) > RANGE_DURATION_TOLERANCE_SEC:
        new_end = round(rf.start + real, 3) + 0.0
        log.warning(
            "Durasi %s (%.2f dtk) berbeda > %.0f dtk dari rentang diminta (%.2f dtk); "
            "end disesuaikan ke %.3f.",
            rf.file, real, RANGE_DURATION_TOLERANCE_SEC, expected, new_end,
        )
        return RangeFile(rf.index, rf.start, new_end, rf.file)
    return rf


def _is_num(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def _positive_int(value: Any) -> int | None:
    if _is_num(value) and value > 0:
        return int(round(value))
    return None


class _StreamAggregator:
    """Byte-weighted aggregate download progress across one or more yt-dlp streams."""

    def __init__(self, expected_streams: int = 1, locked_single_total: int | None = None) -> None:
        self.expected_streams = max(1, expected_streams)
        self._locked_single_total = locked_single_total
        self._stream_totals: dict[str, int] = {}
        self._active_bytes: dict[str, int] = {}
        self._completed_bytes: dict[str, int] = {}

    @classmethod
    def from_info(cls, info: dict[str, Any]) -> "_StreamAggregator":
        duration = info.get("duration")
        dur = float(duration) if _is_num(duration) and duration > 0 else None
        requested = info.get("requested_formats")
        if isinstance(requested, list) and len(requested) >= 2:
            agg = cls(expected_streams=len(requested))
            for idx, fmt in enumerate(requested):
                if not isinstance(fmt, dict):
                    continue
                fid = fmt.get("format_id")
                key = str(fid) if fid else f"stream_{idx}"
                size = estimate_stream_bytes(fmt, dur)
                if size is not None:
                    agg._stream_totals[key] = size
            return agg
        single_size = estimate_download_bytes(info)
        return cls(expected_streams=1, locked_single_total=single_size)

    def _stream_key(self, d: dict[str, Any]) -> str:
        raw_key = (
            (d.get("info_dict") or {}).get("format_id")
            or d.get("tmpfilename")
            or d.get("filename")
            or "default"
        )
        return str(raw_key)

    def _lock_stream_total(self, key: str, d: dict[str, Any]) -> None:
        if key in self._stream_totals:
            exact = _positive_int(d.get("total_bytes"))
            if exact is not None and exact > self._stream_totals[key]:
                self._stream_totals[key] = exact
            return
        if self.expected_streams == 1 and self._locked_single_total is not None and not self._stream_totals:
            self._stream_totals[key] = self._locked_single_total
            return
        size = _positive_int(d.get("total_bytes")) or _positive_int(d.get("total_bytes_estimate"))
        if size is not None:
            self._stream_totals[key] = size

    def total_bytes(self) -> int | None:
        if len(self._stream_totals) < self.expected_streams:
            return None
        total = sum(self._stream_totals.values())
        return total if total > 0 else None

    def downloaded_bytes(self) -> int:
        return sum(self._completed_bytes.values()) + sum(self._active_bytes.values())

    def update(self, d: dict[str, Any]) -> tuple[float, int, int | None]:
        """Record a downloading/finished hook dict and return (sub_frac_0_to_0_95, downloaded, total)."""
        status = d.get("status")
        key = self._stream_key(d)
        self._lock_stream_total(key, d)

        raw_dl = d.get("downloaded_bytes")
        dl_val = int(raw_dl) if _is_num(raw_dl) and raw_dl >= 0 else None

        if status == "downloading":
            if dl_val is not None and key not in self._completed_bytes:
                self._active_bytes[key] = max(self._active_bytes.get(key, 0), dl_val)
        elif status == "finished":
            final_dl = dl_val if dl_val is not None else self._active_bytes.get(key, self._stream_totals.get(key, 0))
            self._active_bytes.pop(key, None)
            self._completed_bytes[key] = max(self._completed_bytes.get(key, 0), final_dl)
            if key not in self._stream_totals and final_dl > 0:
                self._stream_totals[key] = final_dl

        downloaded = self.downloaded_bytes()
        total = self.total_bytes()
        all_done = len(self._completed_bytes) >= self.expected_streams and not self._active_bytes
        if total is not None and total > 0:
            ratio = 1.0 if all_done else min(1.0, max(0.0, float(downloaded) / float(total)))
            return ratio * 0.95, downloaded, total
        if all_done and downloaded > 0:
            return 0.95, downloaded, downloaded
        return 0.0, downloaded, None


class _DownloadProgressTracker:
    """Monotonic byte-weighted yt-dlp progress tracker with moving-average speed."""

    def __init__(
        self,
        on_progress: Callable[[float, dict[str, Any] | None], None],
        *,
        clock: Callable[[], float] = time.monotonic,
        speed_window_sec: float = 5.0,
    ) -> None:
        self.on_progress = on_progress
        self.last_frac = 0.0
        self._clock = clock
        self._speed_window_sec = speed_window_sec
        self._speed_samples: deque[tuple[float, float]] = deque()
        self._full_agg = _StreamAggregator()

    def configure_full(self, info: dict[str, Any]) -> None:
        self._full_agg = _StreamAggregator.from_info(info)

    def _record_speed(self, d: dict[str, Any]) -> float | None:
        now = self._clock()
        raw_speed = d.get("speed")
        if _is_num(raw_speed) and raw_speed > 0:
            self._speed_samples.append((now, float(raw_speed)))
        cutoff = now - self._speed_window_sec
        while self._speed_samples and self._speed_samples[0][0] < cutoff:
            self._speed_samples.popleft()
        if not self._speed_samples:
            return None
        avg = sum(s for _, s in self._speed_samples) / len(self._speed_samples)
        return round(avg, 1)

    @staticmethod
    def _compute_eta(downloaded: int, total: int | None, speed_bps: float | None) -> int | None:
        if total is None or total <= 0 or speed_bps is None or speed_bps <= 0:
            return None
        remaining = max(0, total - downloaded)
        return int(round(float(remaining) / float(speed_bps)))

    def emit(self, frac: float, detail: dict[str, Any] | None = None) -> None:
        clamped = max(self.last_frac, min(0.99, round(float(frac), 4)))
        self.last_frac = clamped
        self.on_progress(clamped, detail)

    def progress_hook(self, d: dict[str, Any]) -> None:
        status = d.get("status")
        if status not in ("downloading", "finished"):
            return
        speed_bps = self._record_speed(d)
        sub_frac, downloaded, total = self._full_agg.update(d)
        eta_sec = self._compute_eta(downloaded, total, speed_bps) if status == "downloading" else (0 if total else None)
        self.emit(
            sub_frac,
            {
                "phase": "downloading",
                "downloaded_bytes": downloaded,
                "total_bytes": total,
                "speed_bps": speed_bps,
                "eta_sec": eta_sec,
            },
        )

    def pp_hook(self, d: dict[str, Any]) -> None:
        status = d.get("status")
        if status in ("started", "processing"):
            self.emit(max(self.last_frac, 0.95), {"phase": "merging"})
        elif status == "finished":
            self.emit(max(self.last_frac, 0.99), {"phase": "merging"})

    def range_hooks(
        self, idx: int, total_parts: int, *, expected_streams: int = 1
    ) -> tuple[Callable[[dict[str, Any]], None], Callable[[dict[str, Any]], None]]:
        part_base = {"phase": "range", "part": idx + 1, "total_parts": total_parts}
        agg = _StreamAggregator(expected_streams=expected_streams)

        def on_dl(d: dict[str, Any]) -> None:
            status = d.get("status")
            if status not in ("downloading", "finished"):
                return
            speed_bps = self._record_speed(d)
            sub_frac, downloaded, total = agg.update(d)
            eta_sec = self._compute_eta(downloaded, total, speed_bps) if status == "downloading" else (0 if total else None)
            detail: dict[str, Any] = {
                **part_base,
                "downloaded_bytes": downloaded,
                "total_bytes": total,
                "speed_bps": speed_bps,
                "eta_sec": eta_sec,
            }
            self.emit((idx + sub_frac) / total_parts, detail)

        def on_pp(d: dict[str, Any]) -> None:
            status = d.get("status")
            if status in ("started", "processing"):
                self.emit((idx + 0.95) / total_parts, dict(part_base))
            elif status == "finished":
                self.emit((idx + 0.99) / total_parts, dict(part_base))

        return on_dl, on_pp


def ingest_youtube(
    url: str,
    settings: Settings,
    project_id: str | None = None,
    ranges: list[list[float]] | None = None,
    cookies_browser: str = "",
    encode_threads: int | None = None,
    range_max_height: int | None = None,
    max_height: int | None = None,
    on_progress: Callable[[float, dict[str, Any] | None], None] | None = None,
    on_meta: Callable[[VideoMeta], None] | None = None,
) -> tuple[Path, VideoMeta]:
    """Download a YouTube video into the project folder.

    `project_id` names the project folder and `meta.project_id`; default is the YouTube video id.
    Without `ranges` the whole video becomes `source.mp4`. With `ranges` each normalized range is
    downloaded to `source_r<i>.mp4` (keyframe-accurate cuts with fast ultrafast re-encode); files
    already present are kept, so an interrupted ingest resumes. Returns the first media file and meta.
    """
    vid = parse_youtube_id(url)
    d = project_dir(settings, project_id or vid)
    meta_path = d / "meta.json"
    cached = _cached_meta(meta_path, d, ranges)
    if cached:
        first = cached.ranges[0]["file"] if cached.ranges else "source.mp4"
        return d / first, cached

    h = max_height if max_height is not None else settings.max_video_height
    base_opts = {
        **ytdl_base_opts(settings, cookies_browser),
        **ytdl_format_opts(h),
        "merge_output_format": "mp4",
        "outtmpl": str(d / "source.%(ext)s"),
    }
    tracker = _DownloadProgressTracker(on_progress) if on_progress is not None else None
    opts = dict(base_opts)
    if tracker is not None and not ranges:
        opts["progress_hooks"] = [tracker.progress_hook]
        opts["postprocessor_hooks"] = [tracker.pp_hook]
    try:
        with YoutubeDL(opts) as ydl:
            info = ydl.extract_info(_watch_url(vid), download=False)
            early_meta = meta_from_info(info)
            if project_id:
                early_meta = early_meta.model_copy(update={"project_id": project_id})
            if on_meta is not None:
                on_meta(early_meta)
            norm = normalize_ranges(ranges, float(info.get("duration") or 0) or None)
            if norm is None:
                if tracker is not None:
                    tracker.configure_full(info)
                size = info.get("filesize_approx") or int((info.get("duration") or 3600) * 1.5 * 1024**2)
                ensure_disk_space(d, size)
                ydl.download([_watch_url(vid)])
        files = _range_files(norm) if norm else []
        plan_path = d / ".ranges_plan.json"
        if files:
            wanted = [asdict(f) for f in files]
            saved = read_json(plan_path)
            if saved is None:
                prev_meta = read_json(meta_path)
                saved = prev_meta.get("ranges") if prev_meta else None
            if saved is not None and saved != wanted:
                for stale in d.glob("source_r*.mp4"):
                    stale.unlink(missing_ok=True)
            atomic_write_json(plan_path, wanted)
            ensure_disk_space(d, int(sum(f.end - f.start for f in files) * 1.5 * 1024**2))
        threads = max(1, encode_threads if encode_threads is not None else default_encode_threads())
        rh = range_max_height if range_max_height is not None else DEFAULT_RANGE_MAX_HEIGHT
        adjusted: list[RangeFile] = []
        total_parts = len(files)
        for idx, f in enumerate(files):
            out_path = d / f.file
            if not out_path.exists():
                if tracker is not None:
                    tracker.emit(idx / total_parts, {"phase": "range", "part": idx + 1, "total_parts": total_parts})
                range_opts = {
                    **base_opts,
                    **ytdl_format_opts(rh),
                    "outtmpl": str(d / f"source_r{f.index}.%(ext)s"),
                    "download_ranges": download_range_func(None, [(f.start, f.end)]),
                    "force_keyframes_at_cuts": True,
                    "external_downloader_args": {
                        "ffmpeg_o": [
                            "-c:v", "libx264", "-preset", "ultrafast", "-crf", "23",
                            "-threads", str(threads), "-c:a", "aac", "-b:a", "128k",
                        ],
                    },
                }
                if tracker is not None:
                    ph, pp = tracker.range_hooks(idx, total_parts)
                    range_opts["progress_hooks"] = [ph]
                    range_opts["postprocessor_hooks"] = [pp]
                try:
                    with YoutubeDL(range_opts) as ydl:
                        ydl.download([_watch_url(vid)])
                except DownloadCancelled:
                    out_path.unlink(missing_ok=True)
                    raise
                if not out_path.exists():
                    raise IngestError("NETWORK", f"Unduhan rentang ke-{f.index + 1} selesai tapi file videonya "
                                                 "tidak ditemukan.", retryable=True)
            if tracker is not None:
                tracker.emit((idx + 1) / total_parts, {"phase": "range", "part": idx + 1, "total_parts": total_parts})
            adjusted.append(_adjust_range_to_file_duration(f, out_path))
    except DownloadError as e:
        raise _map_download_error(e) from e
    if not adjusted and not (d / "source.mp4").exists():
        raise IngestError("NETWORK", "Unduhan selesai tapi file video tidak ditemukan.", retryable=True)
    meta = meta_from_info(info).model_copy(update={"ranges": [asdict(f) for f in adjusted]})
    if project_id:
        meta = meta.model_copy(update={"project_id": project_id})
    atomic_write_json(meta_path, meta.model_dump())
    if not adjusted:
        (d / ".ranges_plan.json").unlink(missing_ok=True)
    return d / (adjusted[0].file if adjusted else "source.mp4"), meta


def probe_duration(path: Path) -> float:
    out = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "json", str(path)],
                         capture_output=True, text=True, check=True).stdout
    return float(json.loads(out)["format"]["duration"])


def heatmap_peak_ranges(
    heatmap: list[HeatPoint],
    duration: float,
    *,
    threshold: float = 0.65,
    merge_gap_sec: float = 15.0,
    min_span_sec: float = 15.0,
    pad_sec: float = 10.0,
    max_suggestions: int = 5,
) -> list[dict[str, float]]:
    """Derive top chronological peak ranges from YouTube heatmap points."""
    hot = [pt for pt in heatmap if float(pt.value) >= threshold and float(pt.end) > float(pt.start)]
    if not hot:
        return []
    hot.sort(key=lambda pt: (float(pt.start), float(pt.end)))
    merged: list[list[float]] = []
    for pt in hot:
        s, e, v = float(pt.start), float(pt.end), float(pt.value)
        if merged and s - merged[-1][1] <= merge_gap_sec:
            merged[-1][1] = max(merged[-1][1], e)
            merged[-1][2] = max(merged[-1][2], v)
        else:
            merged.append([s, e, v])

    padded: list[dict[str, float]] = []
    max_dur = max(0.0, float(duration or 0.0))
    for s, e, peak in merged:
        if e - s < min_span_sec:
            s = max(0.0, s - pad_sec)
            e = e + pad_sec
            if max_dur > 0.0:
                e = min(max_dur, e)
        elif max_dur > 0.0:
            e = min(max_dur, e)
        s = round(max(0.0, s), 3)
        e = round(max(s, e), 3)
        if e > s:
            padded.append({"start": s, "end": e, "peak": round(peak, 4)})

    # Padding can make neighbouring ranges overlap; merge again so suggestions never overlap (Minor).
    rejoined: list[dict[str, float]] = []
    for item in padded:
        if rejoined and item["start"] <= rejoined[-1]["end"]:
            last = rejoined[-1]
            last["end"] = max(last["end"], item["end"])
            last["peak"] = max(last["peak"], item["peak"])
        else:
            rejoined.append(dict(item))
    padded = rejoined

    top = sorted(padded, key=lambda item: (-item["peak"], item["start"]))[:max_suggestions]
    return sorted(top, key=lambda item: item["start"])


PROBE_FILE_TIMEOUT_SEC = 60


def probe_media_file(path: Path, *, fallback_title: str | None = None) -> dict:
    """Inspect a local video file with `ffprobe` (duration, resolution, audio stream, chapters)."""
    path = Path(path)
    try:
        proc = subprocess.run(
            ["ffprobe", "-v", "error", "-show_format", "-show_streams", "-show_chapters", "-of", "json", str(path)],
            capture_output=True,
            encoding="utf-8",  # ffprobe always prints UTF-8; the Windows default garbles non-Latin titles
            errors="replace",
            check=True,
            timeout=PROBE_FILE_TIMEOUT_SEC,
        )
        data = json.loads(proc.stdout or "{}")
    except FileNotFoundError as e:
        raise IngestError("FFMPEG_MISSING", "ffprobe tidak ditemukan. Pasang ffmpeg (berisi ffprobe) lalu coba lagi.") from e
    except subprocess.TimeoutExpired as e:
        raise IngestError("VALIDATION", "ffprobe terlalu lama membaca file video; file mungkin rusak atau terlalu besar.") from e
    except (subprocess.CalledProcessError, json.JSONDecodeError) as e:
        raise IngestError("VALIDATION", "Gagal membaca metadata file video dengan ffprobe.") from e

    fmt = data.get("format") or {}
    streams = data.get("streams") or []
    try:
        duration = max(0.0, float(fmt.get("duration") or 0.0))
    except (TypeError, ValueError):
        duration = 0.0

    video_stream = next((s for s in streams if isinstance(s, dict) and s.get("codec_type") == "video"), None)
    if video_stream is None:
        raise IngestError("VALIDATION", "File yang dipilih tidak memiliki stream video yang valid.")
    if duration <= 0.0:
        raise IngestError("VALIDATION", "Durasi file video tidak valid atau bernilai nol.")
    width = int(video_stream["width"]) if video_stream and isinstance(video_stream.get("width"), int) else None
    height = int(video_stream["height"]) if video_stream and isinstance(video_stream.get("height"), int) else None
    has_audio = any(isinstance(s, dict) and s.get("codec_type") == "audio" for s in streams)

    tags = fmt.get("tags") if isinstance(fmt.get("tags"), dict) else {}
    raw_title = tags.get("title") if isinstance(tags.get("title"), str) else None
    title = (raw_title.strip() if raw_title and raw_title.strip() else None) or fallback_title or path.stem

    chapters: list[dict] = []
    for ch in data.get("chapters") or []:
        if not isinstance(ch, dict):
            continue
        try:
            cs = float(ch.get("start_time"))
            ce = float(ch.get("end_time"))
        except (TypeError, ValueError):
            continue
        if ce > cs:
            ch_tags = ch.get("tags") if isinstance(ch.get("tags"), dict) else {}
            ch_title = ch_tags.get("title") if isinstance(ch_tags.get("title"), str) else ""
            chapters.append({"start": cs, "end": ce, "title": ch_title or ""})

    return {
        "title": title,
        "duration": duration,
        "width": width,
        "height": height,
        "has_audio": has_audio,
        "chapters": chapters,
    }


def _file_id(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        h.update(f.read(10 * 1024**2))
    h.update(str(path.stat().st_size).encode())
    return "file-" + h.hexdigest()[:12]


def _file_source_fields(path: Path) -> dict[str, str | None]:
    platform, name = read_file_source(path)
    return {"file_source_platform": platform, "file_source_name": name}


def ingest_file(path: Path, settings: Settings, project_id: str | None = None,
                ranges: list[list[float]] | None = None) -> tuple[Path, VideoMeta]:
    """`project_id` names the project folder and `meta.project_id`; default is a content hash of the file."""
    path = Path(path)
    if not path.is_file():
        raise IngestError("INVALID_URL", f"File tidak ditemukan: {path}")
    pid = project_id or _file_id(path)
    d = project_dir(settings, pid)
    src, meta_path = d / "source.mp4", d / "meta.json"

    cached = _cached_meta(meta_path, d, ranges)
    if cached is not None:
        return d / (cached.ranges[0]["file"] if cached.ranges else "source.mp4"), cached

    if ranges:
        dur = probe_duration(path)
        norm = normalize_ranges(ranges, dur or None)
        files = _range_files(norm)
        plan_path = d / ".ranges_plan.json"
        wanted = [asdict(f) for f in files]
        saved = read_json(plan_path)
        if saved is not None and saved != wanted:
            for stale in d.glob("source_r*.mp4"):
                stale.unlink(missing_ok=True)
        atomic_write_json(plan_path, wanted)
        ensure_disk_space(d, int(sum(f.end - f.start for f in files) * 1.5 * 1024**2))
        threads = max(1, default_encode_threads())
        adjusted: list[RangeFile] = []
        for f in files:
            out_path = d / f.file
            if not out_path.exists():
                out_path.parent.mkdir(parents=True, exist_ok=True)
                part_path = out_path.with_name(f"{out_path.name}.part")
                part_path.unlink(missing_ok=True)
                try:
                    subprocess.run(
                        [
                            "ffmpeg", "-v", "error", "-y",
                            "-ss", f"{f.start:.3f}", "-to", f"{f.end:.3f}",
                            "-i", str(path),
                            "-c:v", "libx264", "-preset", "ultrafast", "-crf", "23",
                            "-threads", str(threads), "-c:a", "aac", "-b:a", "128k",
                            "-f", "mp4", str(part_path),
                        ],
                        check=True,
                    )
                    part_path.replace(out_path)
                except subprocess.CalledProcessError as e:
                    part_path.unlink(missing_ok=True)
                    raise IngestError(
                        "FFMPEG_ERROR",
                        f"Gagal memotong rentang ke-{f.index + 1} dengan ffmpeg.",
                    ) from e
                except BaseException:
                    part_path.unlink(missing_ok=True)
                    raise
            adjusted.append(_adjust_range_to_file_duration(f, out_path))
        meta = VideoMeta(
            source_type="upload",
            project_id=pid,
            title=path.stem,
            duration=dur,
            ranges=[asdict(f) for f in adjusted],
            **_file_source_fields(path),
        )
        atomic_write_json(meta_path, meta.model_dump())
        return d / adjusted[0].file, meta

    ensure_disk_space(d, path.stat().st_size)
    if path.suffix.lower() == ".mp4":
        shutil.copyfile(path, src)
    else:
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(path), "-c", "copy", str(src)], check=True)
    meta = VideoMeta(
        source_type="upload",
        project_id=pid,
        title=path.stem,
        duration=probe_duration(src),
        **_file_source_fields(path),
    )
    atomic_write_json(meta_path, meta.model_dump())
    return src, meta
