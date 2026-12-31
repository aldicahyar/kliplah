"""V25a: keywords picked by the AI in the background, and everything that can get in its way."""
import json
import re
import threading
from functools import partial

import pytest
from sqlmodel import Session

from app.core.errors import AppError
from app.db.tables import Clip, Project
from app.domain.keyword_rules import TextLine
from app.domain.render_spec import keywords_path
from app.domain.style import default_style
from app.providers.llm import LLMUnavailable
from app.services import keyword_jobs
from app.services.clip_delete import delete_version
from app.services.keyword_jobs import KeywordJobs, KeywordJobStatus, cancel_search, search_state, start_search
from app.services.projects import delete_project

IDLE = KeywordJobStatus("idle")
UNREACHABLE = "AI tidak bisa dihubungi. Kata kunci yang sekarang tidak berubah."
NOTHING_FITS = "AI belum menemukan kata kunci yang cocok."
FAILED = "Pencarian kata kunci gagal. Kata kunci yang sekarang tidak berubah."
TITLE = "Harga beras"


def _lines(count: int, word: str = "beras") -> list[TextLine]:
    return [TextLine(100 + n, f"harga {word}", "id") for n in range(count)]


class FakeAI:
    """Chooses ``word`` from the first line of every part; ``before[n]`` runs, or is raised, at the n-th question."""

    def __init__(self, word: str = "beras") -> None:
        self.word, self.prompts, self.before = word, [], {}

    def complete_json(self, prompt, _schema):
        self.prompts.append(prompt)
        step = self.before.get(len(self.prompts))
        if isinstance(step, Exception):
            raise step
        if step is not None:
            step()
        return json.dumps({"k": [f"1|{self.word}"], "title": "beras"})


@pytest.fixture
def ai(monkeypatch) -> FakeAI:
    fake = FakeAI()
    monkeypatch.setattr(keyword_jobs, "_client_for", lambda *_args: fake)
    return fake


@pytest.fixture(autouse=True)
def rows(engine):
    with Session(engine) as s:
        s.add(Project(id="p1", status="ready", moment_source="api", style=default_style()))
        s.commit()
        s.add(Clip(id="c0", project_id="p1", origin="ai", rank=1, score=80, status="ready"))
        s.commit()
        for clip_id in ("c1", "c2"):  # only versions of a clip can be deleted
            s.add(Clip(id=clip_id, project_id="p1", origin="ai", rank=1, score=80, status="ready", version_of="c0",
                       hook_text="Judul", subtitles=[{"id": 1, "start": 0.0, "end": 1.0, "text": "kopi"}]))
        s.commit()


@pytest.fixture
def waiting():
    """Work that waits until the test runs it."""
    return []


@pytest.fixture
def jobs(waiting):
    return KeywordJobs(runner=waiting.append)


@pytest.fixture
def start(jobs, engine, settings):
    def run(lines: list[TextLine], clip_id: str = "c1", title: str = TITLE) -> None:
        start_search(jobs, engine, settings, clip_id, lines, title)

    return run


@pytest.fixture
def search(start, waiting):
    """Start a search and run it to its end."""
    def run(lines: list[TextLine], clip_id: str = "c1", title: str = TITLE) -> None:
        start(lines, clip_id, title)
        waiting.pop()()

    return run


@pytest.fixture
def state(jobs, engine, settings):
    return partial(search_state, jobs, engine, settings)


@pytest.fixture
def cancel(jobs, engine, settings):
    return partial(cancel_search, jobs, engine, settings)


@pytest.fixture
def path(engine, settings):
    with Session(engine) as s:
        return keywords_path(s.get(Clip, "c1"), settings)


def _row(engine) -> dict:
    with Session(engine) as s:
        return s.get(Clip, "c1").model_dump()


def test_three_parts_with_progress_and_the_clip_untouched(ai, engine, start, state, waiting, monkeypatch):
    before, seen = _row(engine), []

    def look() -> None:
        status, result = state("c1")
        seen.append((status.state, status.checked, status.total, result))

    ai.before = {1: look, 2: look, 3: look}
    write = keyword_jobs._write_result
    start(_lines(45))
    assert state("c1") == (KeywordJobStatus("running", 0, 45), None)
    monkeypatch.setattr(keyword_jobs, "_write_result", lambda path, result: (seen.append(result.checked),
                                                                          write(path, result)))
    waiting.pop()()
    assert seen == [("running", 0, 45, None), ("running", 20, 45, None), ("running", 40, 45, None), 45]
    status, result = state("c1")
    assert status == IDLE
    assert (result.checked, result.total, result.hook_text, result.hook_marks) == (45, 45, TITLE, [1])
    assert [line.id for line in result.lines] == [100 + n for n in range(45)]
    assert {line.id for line in result.lines if line.marks == [1]} == {100, 120, 140}
    assert ['"title"' in prompt for prompt in ai.prompts] == [True, False, False]
    assert _row(engine) == before


def test_the_ai_of_the_project_is_used(search, engine, settings, monkeypatch):
    asked = []
    monkeypatch.setattr(keyword_jobs, "_client_for", lambda *args: asked.append(args) or FakeAI())
    search(_lines(1))
    assert asked == [(engine, settings, "api")]


@pytest.mark.parametrize("problem", [LLMUnavailable("mati"), None])
def test_stopped_in_the_middle_keeps_what_is_done(ai, search, state, problem, monkeypatch):
    if problem is None:
        ask = ai.complete_json
        monkeypatch.setattr(ai, "complete_json", lambda *args: "rusak" if len(ai.prompts) == 2 else ask(*args))
    else:
        ai.before = {3: problem}
    search(_lines(45))
    status, result = state("c1")
    message = "AI berhenti di tengah. Usulan dari 40 baris tetap bisa dipakai."
    assert status == KeywordJobStatus("failed", 40, 45, message)
    assert (result.checked, result.total, len(result.lines)) == (40, 45, 40)


def test_an_unreachable_ai_leaves_the_old_result(ai, search, state, caplog):
    search(_lines(3))
    old = state("c1")[1]
    ai.before = {2: LLMUnavailable("rincian penyedia")}
    search(_lines(5))
    assert state("c1") == (KeywordJobStatus("failed", 0, 5, UNREACHABLE), old)
    assert "rincian penyedia" in caplog.text


def test_nothing_that_fits_leaves_the_old_result(ai, search, state):
    search(_lines(3))
    old = state("c1")[1]
    ai.word = "karangan"
    search(_lines(5), title="Kopi")
    assert state("c1") == (KeywordJobStatus("failed", 5, 5, NOTHING_FITS), old)


def test_an_unknown_error_is_logged_and_not_shown(ai, search, state, caplog):
    ai.before = {1: RuntimeError("rincian teknis")}
    search(_lines(1))
    assert state("c1") == (KeywordJobStatus("failed", 0, 1, FAILED), None)
    assert "rincian teknis" in caplog.text and "c1" in caplog.text


def test_a_result_that_cannot_be_written_is_a_failure(ai, search, state, monkeypatch):
    def full(*_args):
        raise OSError("disk penuh")

    monkeypatch.setattr(keyword_jobs, "atomic_write_json", full)
    search(_lines(1))
    assert state("c1") == (KeywordJobStatus("failed", 1, 1, FAILED), None)


def test_trying_again_clears_the_failure(ai, start, search, state, waiting):
    ai.before = {1: LLMUnavailable("mati")}
    search(_lines(1))
    start(_lines(2))
    assert state("c1")[0] == KeywordJobStatus("running", 0, 2)
    waiting.pop()()
    assert state("c1")[0] == IDLE


def test_starting_twice_is_one_run(ai, start, waiting):
    start(_lines(1))
    start(_lines(2))
    assert len(waiting) == 1


# ---------- cancelling ----------

def test_cancelled_after_the_first_part(ai, search, state, cancel):
    search(_lines(3))
    old = state("c1")[1]
    ai.before = {2: lambda: cancel("c1")}
    search(_lines(45))
    assert len(ai.prompts) == 2
    assert state("c1") == (IDLE, old)


def test_cancelled_during_the_last_part(ai, search, state, cancel, path):
    ai.before = {1: lambda: cancel("c1")}
    search(_lines(3))
    assert state("c1") == (IDLE, None) and not path.exists()


def test_cancelled_while_it_waits_for_its_turn(ai, start, state, cancel, waiting):
    start(_lines(3))
    cancel("c1")
    assert state("c1") == (IDLE, None)
    waiting.pop()()
    assert ai.prompts == [] and state("c1") == (IDLE, None)


def test_a_cancelled_run_never_touches_the_next_one(ai, start, state, cancel, waiting):
    def cancel_and_start_again() -> None:
        cancel("c1")
        start(_lines(2, "kopi"))

    ai.before = {1: cancel_and_start_again}
    start(_lines(45))
    waiting.pop(0)()
    assert state("c1") == (KeywordJobStatus("running", 0, 2), None)
    ai.word = "kopi"
    waiting.pop(0)()
    status, result = state("c1")
    assert status == IDLE and [line.text for line in result.lines] == ["harga kopi"] * 2


def test_a_failing_cancelled_run_never_touches_the_next_one(ai, start, state, cancel, waiting):
    def fail_after_a_new_start() -> None:
        cancel("c1")
        start(_lines(2))
        raise RuntimeError("putus")

    ai.before = {1: fail_after_a_new_start}
    start(_lines(45))
    waiting.pop(0)()
    assert state("c1")[0] == KeywordJobStatus("running", 0, 2)


def test_delete_while_the_result_is_written_removes_it(ai, search, state, cancel, path, monkeypatch):
    """The answer to DELETE waits for the file, which is then thrown away like any finished result."""
    write, deleting = keyword_jobs.atomic_write_json, threading.Thread(target=cancel, args=("c1",))

    def write_while_deleting(*args) -> None:
        deleting.start()
        write(*args)
        assert path.exists()

    monkeypatch.setattr(keyword_jobs, "atomic_write_json", write_while_deleting)
    search(_lines(3))
    deleting.join(10)
    assert not deleting.is_alive()
    assert state("c1") == (IDLE, None) and not path.exists()


def test_without_a_run_the_result_and_the_failure_are_thrown_away(ai, search, state, cancel, path):
    ai.before = {2: LLMUnavailable("mati")}
    search(_lines(21))
    assert state("c1")[0].state == "failed" and path.exists()
    cancel("c1")
    assert state("c1") == (IDLE, None) and not path.exists()
    cancel("c1")  # nothing left to throw away


# ---------- turns ----------

def test_two_clips_take_turns(ai, engine, settings):
    threads, first_asks, release = [], threading.Event(), threading.Event()

    def runner(work) -> None:
        threads.append(threading.Thread(target=work, daemon=True))
        threads[-1].start()

    def hold() -> None:
        first_asks.set()
        assert release.wait(10)

    ai.before = {1: hold}
    jobs = KeywordJobs(runner=runner)
    start_search(jobs, engine, settings, "c1", _lines(21), TITLE)
    assert first_asks.wait(10)
    start_search(jobs, engine, settings, "c2", _lines(1, "kopi"), TITLE)
    assert jobs.status("c2") == KeywordJobStatus("running", 0, 1)
    assert len(ai.prompts) == 1
    release.set()
    for thread in threads:
        thread.join(10)
    assert [bool(re.search("kopi", prompt)) for prompt in ai.prompts] == [False, False, True]
    assert jobs.status("c1") == jobs.status("c2") == IDLE


def test_the_default_runner_never_keeps_the_app_open():
    daemon, done = [], threading.Event()

    def work(_run) -> None:
        daemon.append(threading.current_thread().daemon)
        done.set()

    KeywordJobs().start("c1", work)
    assert done.wait(10) and daemon == [True]


# ---------- deleted meanwhile ----------

@pytest.fixture
def delete(request, engine, settings):
    return {"clip": partial(delete_version, engine, "c1", settings=settings),
            "project": partial(delete_project, engine, "p1", settings=settings)}[request.param]


both = pytest.mark.parametrize("delete", ["clip", "project"], indirect=True)


@both
def test_deleted_while_the_ai_works(ai, jobs, search, delete, path):
    ai.before = {1: delete}
    search(_lines(45))
    assert len(ai.prompts) == 1
    assert jobs.status("c1") == IDLE and not path.parent.exists()


@both
def test_deleted_just_before_the_result_is_written(ai, jobs, search, delete, path, monkeypatch):
    write = keyword_jobs._write_result

    def write_after_deleting(*args) -> None:
        delete()
        write(*args)
        assert path.exists()

    monkeypatch.setattr(keyword_jobs, "_write_result", write_after_deleting)
    search(_lines(1))
    assert jobs.status("c1") == IDLE and not path.parent.exists()


# ---------- on disk ----------

def test_after_a_restart_nothing_runs_and_the_result_is_there(ai, search, state, start, engine, settings):
    search(_lines(3))
    result = state("c1")[1]
    start(_lines(45))
    assert search_state(KeywordJobs(), engine, settings, "c1") == (IDLE, result)


@pytest.mark.parametrize("content", ["{", "null", "[]", "{}", "\udcff"])
def test_a_damaged_file_counts_as_none(ai, search, state, path, content, caplog):
    path.parent.mkdir(parents=True)
    path.write_bytes(content.encode("utf-8", "surrogateescape"))
    assert state("c1") == (IDLE, None)
    assert "keywords.json" in caplog.text
    search(_lines(1))
    assert state("c1")[1].checked == 1


def test_a_file_of_another_version_counts_as_none(ai, search, state, path):
    search(_lines(1))
    stored = json.loads(path.read_text(encoding="utf-8"))
    path.write_text(json.dumps({**stored, "version": 2}), encoding="utf-8")
    assert state("c1") == (IDLE, None)


# ---------- refused ----------

@pytest.mark.parametrize("lines", [[], [TextLine(1, " ", "id"), TextLine(2, "...", "id")]])
def test_no_words_is_refused(jobs, start, waiting, lines):
    with pytest.raises(AppError) as refused:
        start(lines)
    assert (refused.value.code, refused.value.status) == ("INVALID_STATE", 409)
    assert refused.value.message == "Klip ini belum punya teks untuk diolah AI."
    assert waiting == [] and jobs.status("c1") == IDLE


def test_two_lines_with_one_id_are_refused(start, waiting):
    with pytest.raises(AppError, match="Id baris tidak boleh sama."):
        start(_lines(1) * 2)
    assert waiting == []
