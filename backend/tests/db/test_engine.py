from datetime import datetime, timezone

from sqlalchemy import text

from app.core.config import Settings
from app.db.engine import get_engine, init_db, session_scope
from app.db.tables import Clip, Job, Project

EXPECTED_TABLES = {"project", "clip", "job", "job_step", "styletemplate", "asset", "appsetting", "schema_version"}


def _engine(tmp_path):
    return get_engine(Settings(data_dir=tmp_path))


def test_init_db_creates_tables_and_schema_version(tmp_path):
    engine = _engine(tmp_path)
    init_db(engine)
    with engine.connect() as conn:
        names = {r[0] for r in conn.execute(text("SELECT name FROM sqlite_master WHERE type='table'"))}
        assert EXPECTED_TABLES <= names
        assert conn.execute(text("SELECT version FROM schema_version")).scalar_one() == 22
    assert (tmp_path / "kliplah.db").exists()


def test_wal_and_foreign_keys_enabled(tmp_path):
    engine = _engine(tmp_path)
    init_db(engine)
    with engine.connect() as conn:
        assert conn.execute(text("PRAGMA journal_mode")).scalar_one().lower() == "wal"
        assert conn.execute(text("PRAGMA foreign_keys")).scalar_one() == 1


def test_init_db_is_idempotent(tmp_path):
    engine = _engine(tmp_path)
    init_db(engine)
    init_db(engine)
    with engine.connect() as conn:
        rows = conn.execute(text("SELECT version FROM schema_version")).all()
    assert [r[0] for r in rows] == [22]


def test_json_columns_roundtrip(tmp_path):
    engine = _engine(tmp_path)
    init_db(engine)
    pieces = [{"project_id": "p", "start": 1.5, "end": 9.25}]
    captions = {"tiktok": "halo", "tags": ["a", "b"]}
    with session_scope(engine) as s:
        clip = Clip(
            origin="ai", rank=1, score=80, category="lucu", reason="r",
            pieces=pieces, layout_segments=[{"start": 0.0, "end": 7.75, "layout": "full"}],
            hook_text="hook", subtitles=[{"start": 0.0, "end": 1.0, "text": "x"}], captions=captions,
            status="proposed",
        )
        s.add(clip)
        clip_id = clip.id
    with session_scope(engine) as s:
        got = s.get(Clip, clip_id)
        assert got.pieces == pieces
        assert got.captions == captions
        assert got.style_override == {}
        assert got.overlays == []
        assert got.platform_uploads == {}
        assert got.generated_by_model is None
        assert got.project_id is None
        assert got.created_at.utcoffset() is not None  # timezone-aware UTC after reload


def test_v5_project_and_job_columns_roundtrip(tmp_path):
    engine = _engine(tmp_path)
    init_db(engine)
    t_stage = datetime(2026, 12, 3, 8, 0, 0, tzinfo=timezone.utc)
    t_prog = datetime(2026, 12, 3, 8, 1, 30, tzinfo=timezone.utc)
    timings = {"download": 12.5, "transcribe": 45.25}
    detail = {"done": 3, "total": 10, "label": "chunk 3/10"}
    with session_scope(engine) as s:
        p = Project(stage_timings=timings)
        p_empty = Project()
        s.add(p)
        s.add(p_empty)
        s.flush()
        j = Job(
            type="process",
            project_id=p.id,
            stage_started_at=t_stage,
            last_progress_at=t_prog,
            progress_detail=detail,
        )
        j_empty = Job(type="render", project_id=p_empty.id)
        s.add(j)
        s.add(j_empty)
        pid, pid_empty, jid, jid_empty = p.id, p_empty.id, j.id, j_empty.id

    with session_scope(engine) as s:
        got_p = s.get(Project, pid)
        got_p_empty = s.get(Project, pid_empty)
        got_j = s.get(Job, jid)
        got_j_empty = s.get(Job, jid_empty)
        assert got_p.stage_timings == timings
        assert got_p_empty.stage_timings is None
        assert got_j.stage_started_at == t_stage and got_j.stage_started_at.utcoffset() is not None
        assert got_j.last_progress_at == t_prog and got_j.last_progress_at.utcoffset() is not None
        assert got_j.progress_detail == detail
        assert (got_j_empty.stage_started_at, got_j_empty.last_progress_at, got_j_empty.progress_detail) == (
            None, None, None
        )


def test_get_engine_cached_per_data_dir(tmp_path):
    a = get_engine(Settings(data_dir=tmp_path / "a"))
    assert get_engine(Settings(data_dir=tmp_path / "a")) is a
    assert get_engine(Settings(data_dir=tmp_path / "b")) is not a
    assert (tmp_path / "a").is_dir()


def test_app_error_fields():
    from app.core.errors import AppError

    e = AppError("NOT_FOUND", "Proyek tidak ditemukan", status=404)
    assert (e.code, e.message, e.status, e.retryable) == ("NOT_FOUND", "Proyek tidak ditemukan", 404, False)
    assert str(e) == "Proyek tidak ditemukan"
    assert AppError("X", "m").status == 400


def test_begin_immediate_blocks_a_second_writer(tmp_path):
    import sqlite3

    import pytest

    from app.db.engine import DB_FILENAME, begin_immediate

    engine = _engine(tmp_path)
    init_db(engine)
    db_path = tmp_path / DB_FILENAME
    other = sqlite3.connect(db_path, timeout=0, isolation_level=None)
    try:
        with session_scope(engine) as s:
            begin_immediate(s)
            with pytest.raises(sqlite3.OperationalError):
                other.execute("BEGIN IMMEDIATE")
        other.execute("BEGIN IMMEDIATE")
        other.execute("ROLLBACK")
    finally:
        other.close()
