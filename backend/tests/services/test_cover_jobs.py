"""V22: background work for a cover, kept in memory."""
import threading

import pytest

from app.core.errors import AppError
from app.services.cover_jobs import CoverJobs, JobStatus

IDLE = JobStatus("idle", None)
RUNNING = JobStatus("running", None)


@pytest.fixture
def waiting():
    """Jobs that wait until the test runs them."""
    return []


@pytest.fixture
def jobs(waiting):
    return CoverJobs(runner=waiting.append)


def test_running_until_the_work_is_done(jobs, waiting):
    done = []
    assert jobs.status("frames", "c1") == IDLE
    jobs.start("frames", "c1", lambda: done.append(1), "Gagal.")
    assert jobs.status("frames", "c1") == RUNNING and done == []
    waiting.pop()()
    assert jobs.status("frames", "c1") == IDLE and done == [1]


def test_same_work_is_not_started_twice(jobs, waiting):
    for _ in range(2):
        jobs.start("frames", "c1", lambda: None, "Gagal.")
    assert len(waiting) == 1
    jobs.start("texts", "c1", lambda: None, "Gagal.")
    jobs.start("frames", "c2", lambda: None, "Gagal.")
    assert len(waiting) == 3


def test_messages_when_it_fails(jobs, waiting, caplog):
    def known():
        raise AppError("INVALID_STATE", "Video sumber sudah dihapus")

    def unknown():
        raise ValueError("rincian teknis")

    jobs.start("frames", "c1", known, "Gagal.")
    jobs.start("texts", "c1", unknown, "Gagal mencari teks.")
    for work in waiting:
        work()
    assert jobs.status("frames", "c1") == JobStatus("failed", "Video sumber sudah dihapus")
    assert jobs.status("texts", "c1") == JobStatus("failed", "Gagal mencari teks.")
    assert "rincian teknis" in caplog.text and "c1" in caplog.text


def test_trying_again_clears_the_failure(jobs, waiting):
    def fail():
        raise ValueError

    jobs.start("frames", "c1", fail, "Gagal.")
    waiting.pop()()
    jobs.start("frames", "c1", lambda: None, "Gagal.")
    assert jobs.status("frames", "c1") == RUNNING
    waiting.pop()()
    assert jobs.status("frames", "c1") == IDLE


def _run_two(kind_of_second: str) -> list[str]:
    """Start two jobs in threads; the first ends only after the second was started."""
    threads, order, release = [], [], threading.Event()

    def runner(work):
        threads.append(threading.Thread(target=work))
        threads[-1].start()

    def first():
        order.append("first starts")
        release.wait(10)
        order.append("first ends")

    def second():
        order.append("second")
        release.set()

    jobs = CoverJobs(runner=runner)
    jobs.start("frames", "c1", first, "Gagal.")
    jobs.start(kind_of_second, "c2", second, "Gagal.")
    assert jobs.status(kind_of_second, "c2").state in ("running", "idle")
    if kind_of_second in ("frames", "camera_shots"):
        release.set()
    for thread in threads:
        thread.join(10)
    return order


def test_searches_for_frames_wait_for_each_other():
    assert _run_two("frames") == ["first starts", "first ends", "second"]


def test_searches_for_frames_and_cameras_take_turns():
    assert _run_two("camera_shots") == ["first starts", "first ends", "second"]


def test_other_work_does_not_wait_for_a_search():
    assert _run_two("texts") == ["first starts", "second", "first ends"]


def test_default_runner_uses_a_thread():
    done = threading.Event()
    CoverJobs().start("frames", "c1", done.set, "Gagal.")
    assert done.wait(10)
