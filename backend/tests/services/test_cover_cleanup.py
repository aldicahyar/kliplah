"""V22: background work for a cover leaves nothing when its clip or project is deleted meanwhile."""
from functools import partial

import pytest
from sqlmodel import Session

from app.db.tables import Clip
from app.services import cover_materials, cover_texts
from app.services.clip_delete import delete_version
from app.services.cover_jobs import CoverJobs, start_job
from app.services.projects import delete_project
from tests.cover_world import (
    FakeLLM,
    FakeVideo,
    add_words,
    change_row,
    install_ffmpeg,
    install_video,
    suggested_texts,
)


def _once(work):
    done = []

    def run(*_args) -> None:
        if not done:
            done.append(True)
            work()

    return run


@pytest.fixture
def video(monkeypatch, engine, settings) -> FakeVideo:
    install_ffmpeg(monkeypatch)
    return install_video(monkeypatch, engine, settings)


@pytest.fixture
def deleting(request, engine, settings, video):
    """Deletes the clip or the whole project, the first time it is called."""
    if request.param == "project":
        return _once(partial(delete_project, engine, "p1", settings=settings))
    with Session(engine) as s:
        s.add(Clip(id="c0", project_id="p1", origin="ai", rank=1, score=80, status="ready"))
        s.commit()
    change_row(engine, version_of="c0")  # only versions of a clip can be deleted
    return _once(partial(delete_version, engine, "c1", settings=settings))


@pytest.fixture
def run_job(engine, settings):
    return partial(start_job, CoverJobs(runner=lambda work: work()), engine, settings, "c1")


@pytest.fixture
def leftovers(request, engine, settings, deleting):
    """What is on disk and should not be, once the clip is gone and the work is over."""
    def find() -> set[str]:
        with Session(engine) as s:
            assert s.get(Clip, "c1") is None
        root = settings.data_dir / "projects"
        allowed = {"p1", "p1/clips", "p1/source.mp4"} if "clip" in request.node.callspec.params["deleting"] else set()
        return {path.relative_to(root).as_posix() for path in root.rglob("*")} - allowed

    return find


both = pytest.mark.parametrize("deleting", ["clip", "project"], indirect=True)


@both
def test_deleted_while_the_video_is_read(video, deleting, run_job, leftovers):
    video.on_read = deleting
    run_job("frames")
    assert leftovers() == set()


@both
def test_deleted_while_the_pictures_are_made(video, deleting, run_job, leftovers, monkeypatch):
    make_base = cover_materials.ensure_base

    def ensure_base(inputs):
        deleting()
        return make_base(inputs)

    monkeypatch.setattr(cover_materials, "ensure_base", ensure_base)
    run_job("frames")
    assert leftovers() == set()


@pytest.mark.parametrize("fails", [False, True])
def test_deleted_project_leaves_no_video(engine, settings, video, run_job, monkeypatch, fails):
    def find(_picture):
        delete()
        if fails:
            raise RuntimeError("rusak")
        return ()

    delete = _once(partial(delete_project, engine, "p1", settings=settings))
    monkeypatch.setattr(video, "find", find)
    run_job("frames")
    assert not (settings.data_dir / "projects" / "p1").exists()


@both
@pytest.mark.parametrize("kind, file_name", [("texts", "texts.json"), ("image_prompt", "image_prompt.txt")])
def test_deleted_while_suggestions_are_written(
    engine, deleting, run_job, leftovers, monkeypatch, kind, file_name
):
    add_words(engine)
    answer = {"scene": "A market stall"} if kind == "image_prompt" else suggested_texts(0)
    monkeypatch.setattr(cover_texts, "_client_for", lambda *_args: FakeLLM(answer))
    for name in ("atomic_write_json", "atomic_write_text"):
        write = getattr(cover_texts, name)

        def write_after_deleting(path, content, write=write):
            assert path.name == file_name
            deleting()
            write(path, content)

        monkeypatch.setattr(cover_texts, name, write_after_deleting)
    run_job(kind)
    assert leftovers() == set()
