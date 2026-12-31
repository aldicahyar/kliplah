"""Keywords picked by the AI in the background (V25a). The outcome is a file next to the clip; the clip never changes.

Progress lives in memory: after a restart nothing is running, and the last finished result is still on disk.
"""
import logging
import threading
from collections.abc import Callable
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import Literal, TypeVar

from pydantic import BaseModel, ConfigDict, StrictInt, ValidationError
from sqlalchemy import Engine

from app.core.config import Settings
from app.core.fs import atomic_write_json, read_json
from app.db.engine import session_scope
from app.db.tables import Clip, Project
from app.domain.keyword_rules import TextLine
from app.domain.render_spec import keywords_path
from app.domain.text_marks import word_key
from app.pipeline.keyword_ai import BATCH_LINES, UnreadableAnswer, ask_keywords
from app.providers.llm import LLMClient, LLMUnavailable
from app.services import clips
from app.services._common import err, fetch
from app.services.cover_jobs import Runner, _in_thread, clip_places, remove_what_was_deleted
from app.services.keywords import check_line_ids
from app.services.materials import _client_for

log = logging.getLogger(__name__)

T = TypeVar("T")

RESULT_VERSION = 1

_UNREACHABLE = "AI tidak bisa dihubungi. Kata kunci yang sekarang tidak berubah."
_NOTHING_FITS = "AI belum menemukan kata kunci yang cocok."
_NO_WORDS = "Klip ini belum punya teks untuk diolah AI."
_STOPPED = "AI berhenti di tengah. Usulan dari {checked} baris tetap bisa dipakai."
_FAILED = "Pencarian kata kunci gagal. Kata kunci yang sekarang tidak berubah."


# ---------- jobs in memory ----------

@dataclass(frozen=True)
class KeywordJobStatus:
    state: Literal["idle", "running", "failed"]
    checked: int = 0
    total: int = 0
    message: str | None = None


_IDLE = KeywordJobStatus("idle")


class KeywordRun:
    """One run for a clip. After it was cancelled, nothing it does counts any more."""

    def __init__(self, jobs: "KeywordJobs", clip_id: str):
        self._jobs, self._clip_id = jobs, clip_id

    def advance(self, checked: int) -> bool:
        """Report how many lines are done; ``False`` when the run was cancelled and has to stop."""
        return self._jobs._advance(self._clip_id, self, checked)

    def finish(self, message: str | None = None, save: Callable[[], None] | None = None) -> None:
        """End the run, failed when there is a ``message``. ``save`` is skipped when the run was cancelled."""
        self._jobs._finish(self._clip_id, self, message, save)


class KeywordJobs:
    """At most one run per clip, and one at work at a time: a local AI has no room for two.

    Results are read, written and removed under the same lock as the states, so a cancelled run can never write over a
    newer one, and Windows never has to replace a file that is being read.
    """

    def __init__(self, runner: Runner = _in_thread):
        self._runner = runner
        self._guard = threading.Lock()
        self._turn = threading.Lock()
        self._runs: dict[str, tuple[KeywordRun, KeywordJobStatus]] = {}

    def status(self, clip_id: str) -> KeywordJobStatus:
        return self.snapshot(clip_id, lambda: None)[0]

    def snapshot(self, clip_id: str, read: Callable[[], T]) -> tuple[KeywordJobStatus, T]:
        """The status and what ``read`` finds on disk, both of the same moment."""
        with self._guard:
            return self._status(clip_id), read()

    def start(self, clip_id: str, work: Callable[[KeywordRun], None], total: int = 0) -> None:
        """Run ``work`` in the background; nothing happens when the clip already has a run."""
        run = KeywordRun(self, clip_id)
        with self._guard:
            if self._status(clip_id).state == "running":
                return
            self._runs[clip_id] = run, KeywordJobStatus("running", 0, total)
        self._runner(lambda: self._run(clip_id, run, work))

    def cancel(self, clip_id: str, discard: Callable[[], None] | None = None) -> None:
        """Drop the run of a clip. Without one, forget its failure and ``discard`` what is on disk."""
        with self._guard:
            was_running = self._status(clip_id).state == "running"
            self._runs.pop(clip_id, None)
            if not was_running and discard is not None:
                discard()

    def _run(self, clip_id: str, run: KeywordRun, work: Callable[[KeywordRun], None]) -> None:
        with self._turn:
            if not run.advance(0):  # cancelled while it waited
                return
            try:
                work(run)
                run.finish()
            except Exception:
                log.exception("Pencarian kata kunci untuk klip %s gagal", clip_id)
                run.finish(_FAILED)

    def _status(self, clip_id: str) -> KeywordJobStatus:
        return self._runs[clip_id][1] if clip_id in self._runs else _IDLE

    def _is_active(self, clip_id: str, run: KeywordRun) -> bool:
        current, status = self._runs.get(clip_id, (None, _IDLE))
        return current is run and status.state == "running"

    def _advance(self, clip_id: str, run: KeywordRun, checked: int) -> bool:
        with self._guard:
            if not self._is_active(clip_id, run):
                return False
            self._runs[clip_id] = run, replace(self._status(clip_id), checked=checked)
            return True

    def _finish(self, clip_id: str, run: KeywordRun, message: str | None, save: Callable[[], None] | None) -> None:
        with self._guard:
            if not self._is_active(clip_id, run):
                return
            if save is not None:
                save()
            if message is None:
                del self._runs[clip_id]
            else:
                self._runs[clip_id] = run, replace(self._status(clip_id), state="failed", message=message)


# ---------- result on disk ----------

class StoredLine(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: StrictInt
    text: str
    marks: list[StrictInt]


class StoredKeywords(BaseModel):
    """What the AI chose and the texts it saw. ``lines`` holds every checked line, also those without a keyword."""

    model_config = ConfigDict(extra="forbid")

    version: Literal[1] = RESULT_VERSION
    lines: list[StoredLine]
    hook_text: str
    hook_marks: list[StrictInt]
    checked: StrictInt
    total: StrictInt


def _read_result(path: Path) -> StoredKeywords | None:
    """The stored result; a damaged file or one of another version counts as none."""
    if not path.is_file():
        return None
    try:
        return StoredKeywords.model_validate(read_json(path))
    except ValidationError as exc:
        log.warning("Usulan kata kunci di %s tidak bisa dibaca: %d kesalahan", path, exc.error_count())
        return None


def _write_result(path: Path, result: StoredKeywords) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    atomic_write_json(path, result.model_dump())


# ---------- the work ----------

@dataclass
class _Found:
    lines: list[StoredLine] = field(default_factory=list)
    title: list[int] = field(default_factory=list)
    problem: str | None = None  # why the AI stopped before the last line

    def has_keywords(self) -> bool:
        return bool(self.title) or any(line.marks for line in self.lines)


def _ask_in_parts(
    lines: list[TextLine], title: str, client: LLMClient, may_go_on: Callable[[int], bool]
) -> _Found | None:
    """Ask part by part until the AI fails; ``None`` when the work is not wanted any more."""
    found = _Found()
    for start in range(0, len(lines), BATCH_LINES):
        if not may_go_on(start):
            return None
        part = lines[start:start + BATCH_LINES]
        try:
            answer = ask_keywords(part, title if start == 0 else None, client)
        except (LLMUnavailable, UnreadableAnswer) as exc:
            log.warning("Kata kunci berhenti di baris %d dari %d: %s", start, len(lines), exc)
            found.problem = _UNREACHABLE if isinstance(exc, LLMUnavailable) else _NOTHING_FITS
            break
        found.title += answer.title
        found.lines += [StoredLine(id=line.id, text=line.text, marks=answer.lines.get(line.id, [])) for line in part]
    return found if may_go_on(len(found.lines)) else None


def _finish_with(run: KeywordRun, found: _Found, title: str, total: int, path: Path) -> None:
    """Keep what was found. Without any keyword the result of an earlier run stays."""
    if not found.has_keywords():
        run.finish(found.problem or _NOTHING_FITS)
        return
    checked = len(found.lines)
    result = StoredKeywords(lines=found.lines, hook_text=title, hook_marks=found.title, checked=checked, total=total)
    message = _STOPPED.format(checked=checked) if found.problem else None
    run.finish(message, lambda: _write_result(path, result))


def start_search(
    jobs: KeywordJobs, engine: Engine, settings: Settings, clip_id: str, lines: list[TextLine], title: str
) -> None:
    """Let the AI of the clip's project look for keywords in the texts that are open in the editor."""
    check_line_ids(lines)
    with session_scope(engine) as session:
        clip = fetch(session, Clip, clip_id, "Klip")
        project = session.get(Project, clip.project_id) if clip.project_id else None
        moment_source = project.moment_source if project else "ollama"
        places, path = clip_places(clip, settings), keywords_path(clip, settings)
    if not any(word_key(line.text) for line in lines):
        raise err("INVALID_STATE", _NO_WORDS)

    def work(run: KeywordRun) -> None:
        def may_go_on(checked: int) -> bool:
            with session_scope(engine) as session:
                clip_is_there = session.get(Clip, clip_id) is not None
            return clip_is_there and run.advance(checked)

        try:
            found = _ask_in_parts(lines, title, _client_for(engine, settings, moment_source), may_go_on)
            if found is not None:
                _finish_with(run, found, title, len(lines), path)
        finally:
            remove_what_was_deleted(engine, settings, places)

    jobs.start(clip_id, work, len(lines))


def search_state(
    jobs: KeywordJobs, engine: Engine, settings: Settings, clip_id: str
) -> tuple[KeywordJobStatus, StoredKeywords | None]:
    """How the search is going, and the last result that can be used."""
    path = keywords_path(clips.get_clip(engine, clip_id), settings)
    return jobs.snapshot(clip_id, lambda: _read_result(path))


def cancel_search(jobs: KeywordJobs, engine: Engine, settings: Settings, clip_id: str) -> None:
    """Cancel the search that is running; when none is, throw its result away."""
    path = keywords_path(clips.get_clip(engine, clip_id), settings)
    jobs.cancel(clip_id, lambda: path.unlink(missing_ok=True))
