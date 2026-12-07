"""P-21: a process job whose project was deleted while it ran must not leave (or recreate) `projects/<id>`."""
from pathlib import Path

import pytest
from sqlalchemy import delete
from sqlmodel import Session, select

from app.core.config import Settings
from app.db.engine import get_engine, init_db
from app.db.tables import Job, JobStep, Project
from app.worker.cancel import JobCancelled
from app.worker.process import ProcessDeps, run_process_job


@pytest.fixture
def settings(tmp_path):
    return Settings(_env_file=None, data_dir=tmp_path)


@pytest.fixture
def engine(settings):
    eng = get_engine(settings)
    init_db(eng)
    return eng


def _setup(engine) -> tuple[str, str]:
    with Session(engine, expire_on_commit=False) as s:
        p = Project(youtube_url="https://youtu.be/dQw4w9WgXcQ")
        s.add(p)
        s.commit()
        j = Job(type="process", project_id=p.id, status="running")
        s.add(j)
        s.commit()
        return p.id, j.id


def _delete_rows(engine, project_id: str) -> None:
    """What `delete_project` leaves behind once the job is no longer `running`: no job_step, job, or project row."""
    with Session(engine) as s:
        s.exec(delete(JobStep).where(JobStep.project_id == project_id).execution_options(synchronize_session=False))
        s.flush()
        for job in s.exec(select(Job).where(Job.project_id == project_id)).all():
            s.delete(job)
        s.flush()
        s.delete(s.get(Project, project_id))
        s.commit()


@pytest.mark.parametrize("error", [JobCancelled("Dibatalkan pengguna"), RuntimeError("unduhan gagal")])
def test_worker_does_not_recreate_deleted_project_folder(engine, settings, error):
    pid, jid = _setup(engine)
    folder = Path(settings.data_dir) / "projects" / pid

    def ingest(project, s):
        # a download still writing after the user deleted the project
        _delete_rows(engine, pid)
        folder.mkdir(parents=True, exist_ok=True)
        (folder / "source.f616.mp4.part").write_bytes(b"x" * 10)
        raise error

    assert run_process_job(engine, jid, ProcessDeps(settings=settings, ingest=ingest)) == "done"
    assert not folder.exists()
    with Session(engine) as s:
        assert s.get(Project, pid) is None


def test_worker_keeps_folder_of_existing_project_on_cancel(engine, settings):
    pid, jid = _setup(engine)
    folder = Path(settings.data_dir) / "projects" / pid

    def ingest(project, s):
        (folder / "source.f616.mp4.part").write_bytes(b"x" * 10)
        raise JobCancelled("Dibatalkan pengguna")

    assert run_process_job(engine, jid, ProcessDeps(settings=settings, ingest=ingest)) == "done"
    assert (folder / "source.f616.mp4.part").exists()  # kept so the download can resume
    with Session(engine) as s:
        assert s.get(Project, pid).status == "cancelled"
