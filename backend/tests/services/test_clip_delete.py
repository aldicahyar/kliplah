"""Tests for deleting clip versions and cancelling queued renders (V20d-1)."""
import logging
import os
from datetime import datetime, timedelta, timezone

import pytest
from sqlmodel import Session, select

from app.core.errors import AppError
from app.db.tables import Clip, Job
from app.domain.render_spec import clip_output_dir
from app.services.clip_delete import cancel_render, delete_version
from app.services.clip_duplicate import duplicate_clip
from app.services.clips import get_clip
from app.worker import queue

RENDERING_MSG = "Versi ini sedang dirender. Tunggu sampai selesai, lalu hapus lagi."


def _write_clip_files(clip: Clip, settings) -> None:
    folder = clip_output_dir(clip, settings)
    (folder / "preview").mkdir(parents=True, exist_ok=True)
    for rel in ("thumb.jpg", "final.mp4", "captions.txt", "preview/abc.mp4"):
        (folder / rel).write_bytes(b"data")


@pytest.fixture
def version(engine, settings, make_clip) -> Clip:
    primary = make_clip(status="ready", aspect="9:16")
    _write_clip_files(primary, settings)
    v = duplicate_clip(engine, primary.id, "16:9", settings=settings)
    _write_clip_files(v, settings)
    return v


def test_delete_removes_row_and_folder_and_keeps_job_history(engine, settings, version):
    other = duplicate_clip(engine, version.version_of, "1:1", settings=settings)
    _write_clip_files(other, settings)
    with Session(engine) as s:
        s.add(Job(id="j_ok", type="render", project_id=version.project_id, clip_id=version.id, status="succeeded"))
        s.add(Job(id="j_q", type="render", project_id=version.project_id, clip_id=version.id, status="queued"))
        s.commit()

    delete_version(engine, version.id, settings=settings)

    with Session(engine) as s:
        assert s.get(Clip, version.id) is None
        assert s.get(Clip, version.version_of) is not None
        assert s.get(Clip, other.id) is not None
        jobs = [s.get(Job, jid) for jid in ("j_ok", "j_q")]
    assert [(j.status, j.clip_id) for j in jobs] == [("succeeded", None), ("cancelled", None)]
    assert jobs[1].finished_at is not None
    assert not clip_output_dir(version, settings).exists()
    assert (clip_output_dir(get_clip(engine, version.version_of), settings) / "final.mp4").exists()
    assert (clip_output_dir(other, settings) / "final.mp4").exists()


def test_delete_primary_refused(engine, settings, version):
    with pytest.raises(AppError) as exc:
        delete_version(engine, version.version_of, settings=settings)
    assert (exc.value.code, exc.value.message) == (
        "INVALID_STATE",
        "Klip utama tidak bisa dihapus. Pakai Tolak.",
    )
    assert get_clip(engine, version.version_of) is not None
    assert clip_output_dir(get_clip(engine, version.version_of), settings).exists()


def test_delete_refused_while_rendering(engine, settings, version):
    with Session(engine) as s:
        row = s.get(Clip, version.id)
        row.status = "rendering"
        s.add(row)
        s.commit()
    with pytest.raises(AppError) as exc:
        delete_version(engine, version.id, settings=settings)
    assert (exc.value.code, exc.value.message) == ("INVALID_STATE", RENDERING_MSG)
    assert get_clip(engine, version.id).status == "rendering"
    assert clip_output_dir(version, settings).exists()


def test_delete_refused_while_a_worker_has_the_job(engine, settings, version):
    with Session(engine) as s:
        s.add(Job(id="j_run", type="render", project_id=version.project_id, clip_id=version.id, status="running"))
        s.commit()
    with pytest.raises(AppError) as exc:
        delete_version(engine, version.id, settings=settings)
    assert (exc.value.code, exc.value.message) == ("INVALID_STATE", RENDERING_MSG)
    assert get_clip(engine, version.id).status == "ready"
    assert clip_output_dir(version, settings).exists()
    with Session(engine) as s:
        assert s.get(Job, "j_run").status == "running"


def test_delete_twice(engine, settings, version):
    delete_version(engine, version.id, settings=settings)
    with pytest.raises(AppError) as exc:
        delete_version(engine, version.id, settings=settings)
    assert (exc.value.code, exc.value.status) == ("NOT_FOUND", 404)
    assert get_clip(engine, version.version_of) is not None


def test_locked_file_is_logged_and_row_is_gone(engine, settings, version, monkeypatch, caplog):
    real_unlink = os.unlink

    def fail_final(path, *args, **kwargs):
        if str(path).endswith("final.mp4"):
            raise PermissionError("locked")
        return real_unlink(path, *args, **kwargs)

    monkeypatch.setattr(os, "unlink", fail_final)
    with caplog.at_level(logging.WARNING, logger="app.services.clip_delete"):
        delete_version(engine, version.id, settings=settings)

    with Session(engine) as s:
        assert s.get(Clip, version.id) is None
    assert "final.mp4" in caplog.text


@pytest.mark.parametrize("status", ["ready", "approved", "rendered", "render_failed"])
def test_cancel_render_cancels_queued_and_keeps_clip_status(engine, version, status):
    with Session(engine) as s:
        row = s.get(Clip, version.id)
        row.status = status
        s.add(row)
        s.add(Job(id="j_q", type="render", project_id=version.project_id, clip_id=version.id, status="queued"))
        s.commit()

    assert cancel_render(engine, version.id) is True
    assert get_clip(engine, version.id).status == status
    with Session(engine) as s:
        job = s.get(Job, "j_q")
        assert job.status == "cancelled" and job.finished_at is not None
        assert queue.claim_next(s) is None


def test_cancel_render_returns_false_without_queued_job(engine, version):
    assert cancel_render(engine, version.id) is False
    assert get_clip(engine, version.id).status == "ready"


def test_cancel_render_cancels_backed_off_retry_job(engine, version):
    future = (datetime.now(timezone.utc) + timedelta(minutes=5)).isoformat()
    with Session(engine) as s:
        s.add(Job(
            id="j_retry",
            type="render",
            project_id=version.project_id,
            clip_id=version.id,
            status="queued",
            resume_cursor={"not_before": future},
        ))
        s.commit()
    assert cancel_render(engine, version.id) is True
    with Session(engine) as s:
        assert s.get(Job, "j_retry").status == "cancelled"
        assert queue.claim_next(s) is None


def test_cancel_render_refused_while_running_or_rendering(engine, version):
    with Session(engine) as s:
        s.add(Job(id="j_run", type="render", project_id=version.project_id, clip_id=version.id, status="running"))
        s.commit()
    with pytest.raises(AppError) as exc:
        cancel_render(engine, version.id)
    assert (exc.value.code, exc.value.message) == ("INVALID_STATE", RENDERING_MSG)

    with Session(engine) as s:
        s.get(Job, "j_run").status = "succeeded"
        s.get(Clip, version.id).status = "rendering"
        s.commit()
    with pytest.raises(AppError) as exc2:
        cancel_render(engine, version.id)
    assert (exc2.value.code, exc2.value.message) == ("INVALID_STATE", RENDERING_MSG)
