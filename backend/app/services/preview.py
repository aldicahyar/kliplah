"""On-demand 8-second ffmpeg render preview service (V14)."""
import copy
import hashlib
import json
import logging
import shutil
import subprocess
import threading
import time
from collections import deque
from collections.abc import Callable
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import Any, Literal

from pydantic import ValidationError
from sqlalchemy import Engine
from sqlmodel import Session

from app.core.config import Settings
from app.core.errors import AppError
from app.core.fs import read_json
from app.core.models import VideoMeta
from app.db.engine import session_scope
from app.db.tables import Asset, Clip, Project
from app.domain.bumper import footage_label_text, opens_with_cover
from app.domain.canvas import DEFAULT_ASPECT
from app.domain.person_name import clip_has_names
from app.domain.ranges import RangeFile, SourceMap
from app.domain.render_spec import (
    DiskSourceResolver,
    clip_output_dir,
    compose_render_spec,
)
from app.domain.source_label import without_source_label
from app.domain.style import (
    deep_merge,
    default_style,
    effective_style,
    without_idle_panel_keys,
    without_unset_keyword_keys,
)
from app.domain.timeline import Piece, output_duration
from app.pipeline.command_file import runnable_command
from app.pipeline.render import RenderError, _probe, finalize_preview_output
from app.pipeline.render_v2 import PreviewWindow, build_render_command_v2
from app.services._common import domain_errors, fetch
from app.services.clips import _ensure_sources
from app.services.cover import cover_for_render, opening_cover_key
from app.services.styles import clip_base_style

log = logging.getLogger(__name__)

PREVIEW_LEN = 8.0
PREVIEW_FORMAT_VERSION = 3
PREVIEW_KEEP = 3
PREVIEW_STALL_TIMEOUT_SEC = 60.0


@dataclass
class PreviewStatus:
    """In-memory state of one clip preview render."""

    key: str
    state: Literal["running", "ready", "failed", "cancelled"]
    progress: float
    window: PreviewWindow
    message: str | None = None


class _PreviewCancelled(Exception):
    """Raised internally when a preview ffmpeg process is cancelled by a newer request."""


def _r3(value: float) -> float:
    return round(float(value), 3) + 0.0


def preview_window(at: float, duration: float) -> PreviewWindow:
    """Compute the 8-second preview window clamped to ``[0, duration]``, rounding ``at`` to 0.1 s."""
    dur = _r3(max(0.0, float(duration)))
    rounded_at = round(float(at), 1) + 0.0
    max_start = max(0.0, _r3(dur - PREVIEW_LEN))
    start = _r3(max(0.0, min(rounded_at, max_start)))
    end = _r3(min(dur, start + PREVIEW_LEN))
    return PreviewWindow(start=start, end=end)


def preview_dir(clip: Clip, settings: Settings) -> Path:
    """Directory storing cached preview ``.mp4`` and ``.ass`` files for ``clip``."""
    return clip_output_dir(clip, settings) / "preview"


def _project_source_map(project: Project, settings: Settings) -> SourceMap | None:
    pdir = Path(settings.data_dir) / "projects" / project.id
    meta_raw = read_json(pdir / "meta.json")
    if meta_raw and meta_raw.get("ranges"):
        return SourceMap.from_meta(VideoMeta.model_validate(meta_raw), pdir)
    if project.ranges:
        files = [
            RangeFile(i, float(r[0]), float(r[1]), f"source_r{i}.mp4")
            for i, r in enumerate(project.ranges)
        ]
        return SourceMap(files, pdir)
    return None


def _file_stat(path: Path | None) -> tuple[str, int, int] | None:
    if path is None:
        return None
    try:
        st = path.stat()
    except OSError:
        return (str(path), -1, -1)
    return (str(path), st.st_size, st.st_mtime_ns)


def _piece_source_stat(project: Project | None, start: float, end: float, settings: Settings) -> tuple[str, int, int] | None:
    if project is None:
        return None
    pdir = Path(settings.data_dir) / "projects" / project.id
    smap = _project_source_map(project, settings)
    if smap is not None:
        rf = smap.locate_span(start, end)
        path = smap.path(rf) if rf is not None else None
    else:
        path = pdir / "source.mp4"
    return _file_stat(path)


def _secondary_source_stat(project: Project | None, start: float, settings: Settings) -> tuple[str, int, int] | None:
    if project is None:
        return None
    pdir = Path(settings.data_dir) / "projects" / project.id
    smap = _project_source_map(project, settings)
    if smap is not None:
        rf = smap.locate(start)
        path = smap.path(rf) if rf is not None else None
    else:
        path = pdir / "source.mp4"
    return _file_stat(path)


def _logo_fingerprint(style: dict, session: Session, settings: Settings) -> Any:
    logo_cfg = (style or {}).get("logo")
    if not isinstance(logo_cfg, dict) or not logo_cfg.get("enabled"):
        return None
    asset_id = logo_cfg.get("asset_id")
    stat_info = None
    if isinstance(asset_id, str) and asset_id.strip():
        asset = session.get(Asset, asset_id, populate_existing=True)
        if asset is not None and asset.path:
            raw_path = Path(asset.path)
            resolved = raw_path if raw_path.is_absolute() else Path(settings.data_dir) / raw_path
            stat_info = _file_stat(resolved)
    return {"cfg": logo_cfg, "asset": stat_info}


def preview_key(clip: Clip, session: Session, settings: Settings, window: PreviewWindow) -> str:
    """Short SHA-1 hex key covering clip edit doc, style, logo, facecam, language, source stats, and window."""
    base_raw = clip_base_style(session, clip) or {}
    base_style = deep_merge(default_style(), base_raw)
    try:
        eff_style = effective_style(base_style, clip.style_override)
    except AppError:
        eff_style = deep_merge(base_style, clip.style_override or {})

    projects_cache: dict[str, Project | None] = {}

    def get_proj(pid: str | None) -> Project | None:
        if not pid:
            return None
        if pid not in projects_cache:
            projects_cache[pid] = session.get(Project, pid, populate_existing=True)
        return projects_cache[pid]

    piece_pids: list[str] = []
    piece_stats: list[Any] = []
    for raw_p in clip.pieces or []:
        if not isinstance(raw_p, dict):
            continue
        pid = raw_p.get("project_id")
        if isinstance(pid, str) and pid not in piece_pids:
            piece_pids.append(pid)
        proj = get_proj(pid if isinstance(pid, str) else None)
        piece_stats.append(
            _piece_source_stat(
                proj,
                float(raw_p.get("start", 0.0)),
                float(raw_p.get("end", 0.0)),
                settings,
            )
        )

    sec_stats: list[Any] = []
    for seg in clip.layout_segments or []:
        if not isinstance(seg, dict) or seg.get("layout") != "stack":
            continue
        sec_ref = (seg.get("params") or {}).get("secondary")
        if isinstance(sec_ref, dict) and isinstance(sec_ref.get("project_id"), str):
            sproj = get_proj(sec_ref["project_id"])
            try:
                sec_start = float(sec_ref.get("start", 0.0))
            except (TypeError, ValueError) as exc:
                raise _unavailable("Segmen sekunder klip tidak valid untuk pratinjau.") from exc
            sec_stats.append(_secondary_source_stat(sproj, sec_start, settings))

    facecam_boxes = {
        pid: (proj.facecam_box if (proj := get_proj(pid)) is not None else None)
        for pid in sorted(piece_pids)
    }

    clip_proj = get_proj(clip.project_id)
    label_text = footage_label_text(clip, clip_proj, eff_style["source_label"]["timing"])
    has_names = clip_has_names(clip.layout_segments)
    panel_active = bool(eff_style["title_panel"]["enabled"] or base_style["title_panel"]["enabled"])
    # Empty V25a/V25c style keys are left out, so previews cached earlier stay valid.
    keyed_base = without_idle_panel_keys(without_unset_keyword_keys(base_style))
    keyed_override = without_idle_panel_keys(clip.style_override or {}, keep_title_panel=panel_active)

    # A label that is not drawn must not change the key, so previews cached before V21 stay valid too.
    payload = {
        "v": PREVIEW_FORMAT_VERSION,
        "window_start": _r3(window.start),
        "window_end": _r3(window.end),
        "pieces": clip.pieces,
        "layout_segments": clip.layout_segments,
        "overlays": clip.overlays,
        "style_override": keyed_override if label_text else without_source_label(keyed_override),
        "base_style": keyed_base if label_text else without_source_label(keyed_base),
        "hook_text": clip.hook_text,
        "subtitles": clip.subtitles,
        "logo": _logo_fingerprint(eff_style, session, settings),
        "facecam_boxes": facecam_boxes,
        "language": {
            "source": clip_proj.source_language if clip_proj is not None else None,
            "target": clip_proj.target_language if clip_proj is not None else None,
        },
        "piece_stats": piece_stats,
        "secondary_stats": sec_stats,
    }
    if has_names:
        payload["name_label"] = eff_style["name_label"]
    if clip.effects:
        payload["effects"] = clip.effects
    if clip.hook_marks:
        payload["hook_marks"] = clip.hook_marks
    if clip.aspect != DEFAULT_ASPECT:  # left out for 9:16, so previews cached before V20 stay valid
        payload["aspect"] = clip.aspect
    if label_text:
        payload["source_label"] = label_text
    opening_cover = opening_cover_key(session, settings, clip) if window.start <= 0 else None
    if opening_cover is not None:
        payload["cover"] = opening_cover
    raw = json.dumps(payload, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    return hashlib.sha1(raw).hexdigest()[:16]


def _run(
    cmd: list[str],
    on_progress: Callable[[float], None] | None,
    stop_event: threading.Event,
    *,
    stall_timeout: float = PREVIEW_STALL_TIMEOUT_SEC,
) -> None:
    """Execute preview ffmpeg subprocess with progress reporting, stall timeout, and cancellation."""
    if not cmd:
        raise RenderError("RENDER_FAILED", "Perintah ffmpeg pratinjau kosong.")
    if cmd[0] == "ffmpeg" and shutil.which("ffmpeg") is None:
        raise RenderError("FFMPEG_MISSING", "ffmpeg tidak ditemukan. Jalankan scripts/check_setup.py.")
    proc = subprocess.Popen(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    state: dict[str, Any] = {"last": time.monotonic(), "value": None}
    tail: deque[str] = deque(maxlen=20)

    def read_out() -> None:
        if proc.stdout is None:
            return
        for line in proc.stdout:
            if line.startswith("out_time_ms="):
                try:
                    v = int(line.split("=", 1)[1])
                except ValueError:
                    continue
                if v != state["value"]:
                    state["value"], state["last"] = v, time.monotonic()
                    if on_progress is not None:
                        on_progress(v / 1_000_000)

    def read_err() -> None:
        if proc.stderr is None:
            return
        for line in proc.stderr:
            tail.append(line.rstrip())

    threads = [threading.Thread(target=read_out, daemon=True), threading.Thread(target=read_err, daemon=True)]
    for t in threads:
        t.start()

    try:
        while proc.poll() is None:
            if stop_event.is_set():
                proc.kill()
                proc.wait()
                raise _PreviewCancelled()
            if time.monotonic() - state["last"] > stall_timeout:
                proc.kill()
                proc.wait()
                raise RenderError(
                    "RENDER_STALLED",
                    f"ffmpeg pratinjau tidak bergerak selama {stall_timeout:.0f} detik.",
                )
            stop_event.wait(0.1)
    finally:
        for t in threads:
            t.join(timeout=2)

    if stop_event.is_set():
        raise _PreviewCancelled()
    if proc.returncode != 0:
        raise RenderError("RENDER_FAILED", "Pratinjau gagal:\n" + "\n".join(tail))


@dataclass
class _RunHandle:
    clip_id: str
    key: str
    partial: Path
    status: PreviewStatus
    stop_event: threading.Event = field(default_factory=threading.Event)
    done_event: threading.Event = field(default_factory=threading.Event)
    thread: threading.Thread | None = None


def _unavailable(message: str) -> AppError:
    return AppError("PREVIEW_UNAVAILABLE", message, status=409)


class PreviewRunner:
    """Single-slot preview ffmpeg runner with per-clip caching and automatic cancellation."""

    def __init__(self) -> None:
        self._start_lock = threading.Lock()
        self._state_lock = threading.Lock()
        self._active: _RunHandle | None = None
        self._statuses: dict[tuple[str, str], PreviewStatus] = {}
        self._completion_seq = 0
        self._completed_order: dict[tuple[str, str], int] = {}

    def _prune_dir(self, clip_id: str, pdir: Path, keep_key: str) -> None:
        if not pdir.is_dir():
            return
        mp4s = [p for p in pdir.glob("*.mp4") if not p.name.endswith(".partial.mp4")]
        with self._state_lock:
            order_map = {k: v for (cid, k), v in self._completed_order.items() if cid == clip_id}

        def sort_key(p: Path) -> tuple[int, int, str]:
            try:
                mtime = p.stat().st_mtime_ns
            except OSError:
                mtime = 0
            return (1 if p.stem == keep_key else 0, mtime, f"{order_map.get(p.stem, 0):012d}:{p.stem}")

        mp4s.sort(key=sort_key, reverse=True)
        removed_stems: list[str] = []
        for old_mp4 in mp4s[PREVIEW_KEEP:]:
            try:
                old_mp4.unlink(missing_ok=True)
                removed_stems.append(old_mp4.stem)
            except OSError:
                pass
            try:
                old_mp4.with_suffix(".ass").unlink(missing_ok=True)
            except OSError:
                pass

        kept_stems = {p.stem for p in mp4s[:PREVIEW_KEEP]} | {keep_key}
        for ass_file in pdir.glob("*.ass"):
            if ass_file.stem not in kept_stems and not (pdir / f"{ass_file.stem}.partial.mp4").exists():
                try:
                    ass_file.unlink(missing_ok=True)
                except OSError:
                    pass

        if removed_stems:
            with self._state_lock:
                for stem in removed_stems:
                    k = (clip_id, stem)
                    if self._active is None or (self._active.clip_id, self._active.key) != k:
                        self._statuses.pop(k, None)
                    self._completed_order.pop(k, None)

    def _set_status_locked(self, entry_key: tuple[str, str], st: PreviewStatus) -> None:
        self._statuses[entry_key] = copy.copy(st)
        while len(self._statuses) > 128:
            oldest = next(
                (
                    k
                    for k in self._statuses
                    if k != entry_key and (self._active is None or (self._active.clip_id, self._active.key) != k)
                ),
                None,
            )
            if oldest is None:
                break
            self._statuses.pop(oldest, None)
            self._completed_order.pop(oldest, None)

    def _build_spec_and_cmd(
        self,
        engine: Engine,
        settings: Settings,
        clip_id: str,
        at: float,
        *,
        allow_join: bool = True,
    ) -> tuple[PreviewWindow, str, Path, str, list[str]]:
        with session_scope(engine) as session:
            clip = fetch(session, Clip, clip_id, "Klip")
            if not clip.pieces:
                raise _unavailable("Klip belum memiliki potongan video.")
            try:
                pieces = [Piece.model_validate(p) for p in clip.pieces]
                duration = output_duration(pieces)
            except (AppError, ValidationError) as exc:
                msg = exc.message if isinstance(exc, AppError) else "Potongan video klip tidak valid."
                raise _unavailable(msg) from exc
            if duration <= 0:
                raise _unavailable("Durasi klip tidak valid untuk pratinjau.")

            window = preview_window(at, duration)
            try:
                _ensure_sources(session, clip)
                key = preview_key(clip, session, settings, window)
            except AppError as exc:
                raise _unavailable(exc.message) from exc

            pdir = preview_dir(clip, settings)
            final = pdir / f"{key}.mp4"
            if final.is_file():
                return window, key, pdir, "ready", []

            # Also check if same key is already running before invoking ffprobe/compose_render_spec
            if allow_join:
                with self._state_lock:
                    active = self._active
                    if (
                        active is not None
                        and not active.done_event.is_set()
                        and active.clip_id == clip_id
                        and active.key == key
                    ):
                        return window, key, pdir, "join", []

            try:
                with domain_errors("style"):
                    base_style = deep_merge(default_style(), clip_base_style(session, clip) or {})
                resolver = DiskSourceResolver(session, settings, probe=_probe)
                spec = compose_render_spec(
                    clip,
                    base_style,
                    resolver,
                    settings,
                    session=session,
                    ass_path=pdir / f"{key}.ass",
                )
                if window.start <= 0 and opens_with_cover(clip):
                    cover = cover_for_render(session, settings, clip)
                    spec = replace(spec, cover_path=cover and cover.path)
                partial = pdir / f"{key}.partial.mp4"
                cmd = build_render_command_v2(spec, partial, window=window)
            except AppError as exc:
                if exc.code == "NOT_FOUND":
                    raise
                raise _unavailable(exc.message) from exc

            return window, key, pdir, "run", cmd

    def _run_worker(
        self,
        handle: _RunHandle,
        cmd: list[str],
        pdir: Path,
        final: Path,
        win_dur: float,
    ) -> None:
        clip_id = handle.clip_id
        key = handle.key
        partial = handle.partial

        def on_progress(sec: float) -> None:
            frac = min(max(sec / win_dur, 0.0), 0.99) if win_dur > 0 else 0.0
            with self._state_lock:
                if handle.status.state == "running":
                    handle.status.progress = round(frac, 3)
                    self._set_status_locked((clip_id, key), handle.status)

        try:
            with runnable_command(cmd, pdir / f"{key}.graph.txt") as runnable:
                _run(runnable, on_progress, handle.stop_event)
            if handle.stop_event.is_set():
                raise _PreviewCancelled()
            finalize_preview_output(partial, final, win_dur)
        except _PreviewCancelled:
            try:
                partial.unlink(missing_ok=True)
            except OSError:
                pass
            with self._state_lock:
                handle.status.state = "cancelled"
                handle.status.message = None
                self._set_status_locked((clip_id, key), handle.status)
                if self._active is handle:
                    self._active = None
                handle.done_event.set()
            return
        except (RenderError, AppError, OSError) as exc:
            try:
                partial.unlink(missing_ok=True)
            except OSError:
                pass
            msg = exc.message if isinstance(exc, AppError) else str(exc)
            with self._state_lock:
                if handle.stop_event.is_set():
                    handle.status.state = "cancelled"
                    handle.status.message = None
                else:
                    handle.status.state = "failed"
                    handle.status.message = msg
                self._set_status_locked((clip_id, key), handle.status)
                if self._active is handle:
                    self._active = None
                handle.done_event.set()
            return

        with self._state_lock:
            self._completion_seq += 1
            self._completed_order[(clip_id, key)] = self._completion_seq

        if not handle.stop_event.is_set():
            try:
                self._prune_dir(clip_id, pdir, key)  # before "ready": what is on disk is then final
            except OSError as exc:  # leftovers must not keep a finished preview from being shown
                log.warning("Pratinjau lama klip %s tidak bisa dibersihkan: %s", clip_id, exc)

        with self._state_lock:
            if handle.stop_event.is_set():
                handle.status.state = "cancelled"
                handle.status.message = None
            else:
                handle.status.state = "ready"
                handle.status.progress = 1.0
                handle.status.message = None
            self._set_status_locked((clip_id, key), handle.status)
            if self._active is handle:
                self._active = None
            handle.done_event.set()

    def request(self, engine: Engine, settings: Settings, clip_id: str, at: float) -> PreviewStatus:
        """Return cached ``ready`` status, join matching ``running``, or cancel older and start new preview."""
        with self._start_lock:
            window, key, pdir, mode, cmd = self._build_spec_and_cmd(engine, settings, clip_id, at)
            if mode == "ready":
                ready_st = PreviewStatus(key=key, state="ready", progress=1.0, window=window, message=None)
                with self._state_lock:
                    self._set_status_locked((clip_id, key), ready_st)
                return ready_st

            if mode == "join":
                with self._state_lock:
                    active = self._active
                    if (
                        active is not None
                        and not active.done_event.is_set()
                        and active.clip_id == clip_id
                        and active.key == key
                    ):
                        return copy.copy(active.status)
                    finished = self._statuses.get((clip_id, key))
                if finished is not None and finished.state == "ready" and (pdir / f"{key}.mp4").is_file():
                    return copy.copy(finished)
                window, key, pdir, mode, cmd = self._build_spec_and_cmd(
                    engine, settings, clip_id, at, allow_join=False
                )
                if mode == "ready":
                    ready_st = PreviewStatus(key=key, state="ready", progress=1.0, window=window, message=None)
                    with self._state_lock:
                        self._set_status_locked((clip_id, key), ready_st)
                    return ready_st

            prev: _RunHandle | None = None
            with self._state_lock:
                if self._active is not None and not self._active.done_event.is_set():
                    if self._active.clip_id == clip_id and self._active.key == key:
                        return copy.copy(self._active.status)
                    prev = self._active
                    prev.stop_event.set()
                    prev.status.state = "cancelled"
                    self._set_status_locked((prev.clip_id, prev.key), prev.status)

            if prev is not None:
                prev.done_event.wait(timeout=5.0)
                if prev.thread is not None and prev.thread.is_alive():
                    prev.thread.join(timeout=5.0)
                try:
                    prev.partial.unlink(missing_ok=True)
                except OSError:
                    pass

            pdir.mkdir(parents=True, exist_ok=True)
            partial = pdir / f"{key}.partial.mp4"
            final = pdir / f"{key}.mp4"
            win_dur = _r3(window.end - window.start)
            status = PreviewStatus(key=key, state="running", progress=0.0, window=window, message=None)
            handle = _RunHandle(clip_id=clip_id, key=key, partial=partial, status=status)
            thread = threading.Thread(
                target=self._run_worker,
                args=(handle, cmd, pdir, final, win_dur),
                daemon=True,
                name=f"preview-{clip_id[:8]}-{key[:6]}",
            )
            handle.thread = thread

            with self._state_lock:
                self._active = handle
                self._set_status_locked((clip_id, key), status)

            thread.start()
            return copy.copy(status)

    def status(self, clip_id: str, key: str) -> PreviewStatus | None:
        """Return latest in-memory ``PreviewStatus`` for ``(clip_id, key)``, or ``None`` if unknown."""
        with self._state_lock:
            st = self._statuses.get((clip_id, key))
            return copy.copy(st) if st is not None else None


RUNNER = PreviewRunner()
