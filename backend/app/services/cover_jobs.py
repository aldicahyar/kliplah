"""Background work for covers, the prompts of video bumpers and camera pictures. States live in memory: after a restart nothing is running and results stay on disk."""
import logging
import threading
from collections.abc import Callable
from contextlib import nullcontext
from dataclasses import dataclass
from functools import partial
from pathlib import Path
from typing import Literal

from sqlalchemy import Engine
from sqlmodel import col, select

from app.core.config import Settings
from app.core.errors import AppError
from app.db.engine import session_scope
from app.db.tables import Clip, Project
from app.domain.render_spec import clip_output_dir
from app.services.bumper_prompts import FAILED as VIDEO_PROMPT_FAILED
from app.services.bumper_prompts import write_video_prompt
from app.services.clip_delete import remove_clip_folder
from app.services.cover_materials import find_frames
from app.services.cover_texts import write_image_prompt, write_texts
from app.services.materials import _fetch_editable_clip
from app.services.split_shots import FAILED as SHOTS_FAILED
from app.services.split_shots import find_clip_shots
from app.services.storage import remove_project_folders

log = logging.getLogger(__name__)

JobKind = Literal["frames", "texts", "image_prompt", "intro_video_prompt", "outro_video_prompt", "camera_shots"]
_SEARCHES: frozenset[JobKind] = frozenset({"frames", "camera_shots"})  # these read the whole clip
Runner = Callable[[Callable[[], None]], None]


@dataclass(frozen=True)
class JobStatus:
    state: Literal["idle", "running", "failed"]
    message: str | None = None


_IDLE = JobStatus("idle")

# What runs for each kind, and what the user reads when it fails for an unknown reason.
WORK: dict[JobKind, tuple[Callable[[Engine, Settings, str], None], str]] = {
    "frames": (find_frames, "Pencarian frame gagal. Coba lagi."),
    "texts": (write_texts, "Teks sampul gagal dibuat. Coba lagi."),
    "image_prompt": (write_image_prompt, "Prompt gambar gagal dibuat. Coba lagi."),
    "intro_video_prompt": (partial(write_video_prompt, position="intro"), VIDEO_PROMPT_FAILED),
    "outro_video_prompt": (partial(write_video_prompt, position="outro"), VIDEO_PROMPT_FAILED),
    "camera_shots": (find_clip_shots, SHOTS_FAILED),
}


def _in_thread(work: Callable[[], None]) -> None:
    threading.Thread(target=work, daemon=True).start()


class CoverJobs:
    def __init__(self, runner: Runner = _in_thread):
        self._runner = runner
        self._guard = threading.Lock()
        self._search_turn = threading.Lock()  # a search uses the whole processor, so they take turns
        self._states: dict[tuple[JobKind, str], JobStatus] = {}

    def status(self, kind: JobKind, clip_id: str) -> JobStatus:
        with self._guard:
            return self._states.get((kind, clip_id), _IDLE)

    def start(self, kind: JobKind, clip_id: str, work: Callable[[], None], failure: str) -> None:
        """Run ``work`` in the background; nothing happens when the same work is still running."""
        with self._guard:
            if self._states.get((kind, clip_id), _IDLE).state == "running":
                return
            self._states[kind, clip_id] = JobStatus("running")
        self._runner(lambda: self._run(kind, clip_id, work, failure))

    def _run(self, kind: JobKind, clip_id: str, work: Callable[[], None], failure: str) -> None:
        message: str | None = None
        try:
            with self._search_turn if kind in _SEARCHES else nullcontext():
                work()
        except AppError as exc:
            log.warning("Pekerjaan sampul %s untuk klip %s gagal: %s", kind, clip_id, exc.message)
            message = exc.message
        except Exception:
            log.exception("Pekerjaan sampul %s untuk klip %s gagal", kind, clip_id)
            message = failure
        with self._guard:
            if message is None:
                self._states.pop((kind, clip_id), None)
            else:
                self._states[kind, clip_id] = JobStatus("failed", message)


@dataclass(frozen=True)
class ClipPlaces:
    """Where the work for a clip writes, and the projects whose videos it reads."""

    clip_id: str
    clip_folder: Path
    project_ids: frozenset[str]


def clip_places(clip: Clip, settings: Settings) -> ClipPlaces:
    ids = {clip.project_id, *(piece["project_id"] for piece in clip.pieces)}
    return ClipPlaces(clip.id, clip_output_dir(clip, settings), frozenset(ids - {None}))


def remove_what_was_deleted(engine: Engine, settings: Settings, places: ClipPlaces) -> None:
    """Deleting does not wait for this work, which may make a folder again or keep a video that is being read."""
    with session_scope(engine) as session:
        clip_is_there = session.get(Clip, places.clip_id) is not None
        there = set(session.exec(select(Project.id).where(col(Project.id).in_(places.project_ids))))
    if not clip_is_there:
        remove_clip_folder(places.clip_id, places.clip_folder, Path(settings.data_dir))
    for project_id in places.project_ids - there:
        remove_project_folders(settings, project_id)


def start_job(jobs: CoverJobs, engine: Engine, settings: Settings, clip_id: str, kind: JobKind) -> None:
    """Start making suggestions of ``kind``; refused while the clip is being rendered."""
    with session_scope(engine) as session:
        places = clip_places(_fetch_editable_clip(session, clip_id), settings)
    work, failure = WORK[kind]

    def work_and_clean_up() -> None:
        try:
            work(engine, settings, clip_id)
        finally:
            remove_what_was_deleted(engine, settings, places)

    jobs.start(kind, clip_id, work_and_clean_up, failure)
