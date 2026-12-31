import sqlite3
import threading

import pytest
from sqlalchemy import event, text
from sqlmodel import Session, create_engine, select

from app.core.config import Settings
from app.core.errors import AppError
from app.db import engine as engine_mod
from app.db.engine import DB_FILENAME, MIGRATIONS, SCHEMA_VERSION, get_engine, init_db, session_scope
from app.db.tables import Clip, Job, Project

V1_CLIP_DDL = """
CREATE TABLE clip (
    id VARCHAR NOT NULL,
    project_id VARCHAR,
    kind VARCHAR NOT NULL,
    origin VARCHAR NOT NULL,
    rank INTEGER NOT NULL,
    score INTEGER NOT NULL,
    llm_score INTEGER,
    heatmap_bonus INTEGER NOT NULL,
    category VARCHAR NOT NULL,
    reason VARCHAR NOT NULL,
    pieces JSON NOT NULL,
    layout_segments JSON NOT NULL,
    style_override JSON NOT NULL,
    style JSON,
    overlays JSON NOT NULL,
    hook_text VARCHAR NOT NULL,
    hook_options JSON NOT NULL,
    subtitles JSON NOT NULL,
    captions JSON NOT NULL,
    status VARCHAR NOT NULL,
    needs_rerender BOOLEAN NOT NULL,
    output_path VARCHAR,
    created_at DATETIME NOT NULL,
    updated_at DATETIME NOT NULL,
    PRIMARY KEY (id)
)
"""


V4_PROJECT_DDL = """
CREATE TABLE project (
    id VARCHAR NOT NULL,
    source_type VARCHAR NOT NULL,
    youtube_url VARCHAR,
    video_id VARCHAR,
    original_filename VARCHAR,
    title VARCHAR,
    channel VARCHAR,
    duration_sec FLOAT,
    has_heatmap BOOLEAN NOT NULL,
    content_type VARCHAR NOT NULL,
    ranges JSON,
    focus_prompt VARCHAR,
    source_language VARCHAR,
    target_language VARCHAR NOT NULL,
    transcript_source VARCHAR NOT NULL,
    moment_source VARCHAR NOT NULL,
    max_clips INTEGER NOT NULL,
    min_clip_sec INTEGER NOT NULL,
    max_clip_sec INTEGER NOT NULL,
    style JSON NOT NULL,
    style_template_id VARCHAR,
    facecam_box JSON,
    signals_available JSON NOT NULL,
    status VARCHAR NOT NULL,
    last_completed_stage VARCHAR,
    whisper_model VARCHAR NOT NULL,
    keep_source BOOLEAN NOT NULL,
    source_deleted_at DATETIME,
    last_activity_at DATETIME NOT NULL,
    first_opened_at DATETIME,
    created_at DATETIME NOT NULL,
    updated_at DATETIME NOT NULL,
    PRIMARY KEY (id)
)
"""

V4_JOB_DDL = """
CREATE TABLE job (
    id VARCHAR NOT NULL,
    type VARCHAR NOT NULL,
    project_id VARCHAR,
    clip_id VARCHAR,
    status VARCHAR NOT NULL,
    stage VARCHAR,
    progress FLOAT NOT NULL,
    attempts INTEGER NOT NULL,
    resume_cursor JSON,
    error_code VARCHAR,
    error_message VARCHAR,
    created_at DATETIME NOT NULL,
    started_at DATETIME,
    finished_at DATETIME,
    PRIMARY KEY (id)
)
"""


def _table_columns(engine, table: str) -> set[str]:
    with engine.connect() as conn:
        return {r[1] for r in conn.execute(text(f"PRAGMA table_info({table})"))}


def _clip_columns(engine) -> set[str]:
    return _table_columns(engine, "clip")


def _versions(engine) -> list[int]:
    with engine.connect() as conn:
        return [r[0] for r in conn.execute(text("SELECT version FROM schema_version"))]


def _make_v1_db(data_dir) -> None:
    data_dir.mkdir(parents=True, exist_ok=True)
    con = sqlite3.connect(data_dir / DB_FILENAME)
    try:
        con.execute("PRAGMA journal_mode=WAL")  # S1 databases are WAL (persistent mode)
        con.execute(V1_CLIP_DDL)
        con.execute("CREATE TABLE schema_version (version INTEGER NOT NULL)")
        con.execute("INSERT INTO schema_version (version) VALUES (1)")
        con.execute("INSERT INTO clip VALUES ('c1', NULL, 'single', 'ai', 1, 80, NULL, 5, '', '', "
                    "'[]', '[]', '{}', NULL, '[]', '', '[]', '[]', '{}', 'proposed', 0, NULL, "
                    "'2026-11-26 00:00:00', '2026-11-26 00:00:00')")
        con.commit()
    finally:
        con.close()


def _make_v2_db(data_dir) -> None:
    _make_v1_db(data_dir)
    con = sqlite3.connect(data_dir / DB_FILENAME)
    try:
        con.execute("ALTER TABLE clip ADD COLUMN signal_bonus INTEGER NOT NULL DEFAULT 0")
        con.execute("UPDATE schema_version SET version = 2")
        con.commit()
    finally:
        con.close()


def _make_v3_db(data_dir) -> None:
    _make_v2_db(data_dir)
    con = sqlite3.connect(data_dir / DB_FILENAME)
    try:
        con.execute("ALTER TABLE clip ADD COLUMN platform_uploads TEXT NOT NULL DEFAULT '{}'")
        con.execute("UPDATE schema_version SET version = 3")
        con.commit()
    finally:
        con.close()


def _make_v4_db(data_dir) -> None:
    _make_v3_db(data_dir)
    con = sqlite3.connect(data_dir / DB_FILENAME)
    try:
        con.execute("ALTER TABLE clip ADD COLUMN generated_by_model TEXT")
        con.execute(V4_PROJECT_DDL)
        con.execute(V4_JOB_DDL)
        con.execute(
            """
            INSERT INTO project (
                id, source_type, youtube_url, video_id, original_filename, title, channel, duration_sec,
                has_heatmap, content_type, ranges, focus_prompt, source_language, target_language,
                transcript_source, moment_source, max_clips, min_clip_sec, max_clip_sec, style,
                style_template_id, facecam_box, signals_available, status, last_completed_stage,
                whisper_model, keep_source, source_deleted_at, last_activity_at, first_opened_at,
                created_at, updated_at
            ) VALUES (
                'p1', 'youtube', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'dQw4w9WgXcQ', NULL,
                'Video Lama', 'Kanal Lama', 120.5, 0, 'general', NULL, NULL, NULL, 'id',
                'auto', 'claude_manual', 8, 30, 90, '{}', NULL, NULL, '{}', 'ready', 'prepare',
                'small', 0, NULL, '2026-11-26 00:00:00', NULL, '2026-11-26 00:00:00', '2026-11-26 00:00:00'
            )
            """
        )
        con.execute(
            """
            INSERT INTO job (
                id, type, project_id, clip_id, status, stage, progress, attempts, resume_cursor,
                error_code, error_message, created_at, started_at, finished_at
            ) VALUES (
                'j1', 'process', 'p1', NULL, 'succeeded', 'prepare', 1.0, 1, NULL,
                NULL, NULL, '2026-11-26 00:00:00', '2026-11-26 00:00:05', '2026-11-26 00:01:00'
            )
            """
        )
        con.execute("UPDATE schema_version SET version = 4")
        con.commit()
    finally:
        con.close()


def test_schema_version_constants():
    assert SCHEMA_VERSION == 22
    assert MIGRATIONS[2] == ["ALTER TABLE clip ADD COLUMN signal_bonus INTEGER NOT NULL DEFAULT 0"]
    assert MIGRATIONS[3] == ["ALTER TABLE clip ADD COLUMN platform_uploads TEXT NOT NULL DEFAULT '{}'"]
    assert MIGRATIONS[4] == ["ALTER TABLE clip ADD COLUMN generated_by_model TEXT"]
    assert MIGRATIONS[5] == [
        "ALTER TABLE project ADD COLUMN stage_timings TEXT",
        "ALTER TABLE job ADD COLUMN stage_started_at DATETIME",
        "ALTER TABLE job ADD COLUMN last_progress_at DATETIME",
        "ALTER TABLE job ADD COLUMN progress_detail TEXT",
    ]
    assert MIGRATIONS[6] == ["ALTER TABLE job ADD COLUMN cancel_requested_at DATETIME"]
    assert MIGRATIONS[7] == ["ALTER TABLE project ADD COLUMN archive_note TEXT"]
    assert MIGRATIONS[8] == ["ALTER TABLE project ADD COLUMN ai_report TEXT"]
    assert MIGRATIONS[9] == [
        "ALTER TABLE clip ADD COLUMN auto_layout_segments TEXT",
        "ALTER TABLE project ADD COLUMN frame_mode TEXT NOT NULL DEFAULT 'auto'",
    ]
    assert MIGRATIONS[10] == [
        "ALTER TABLE project ADD COLUMN download_max_height INTEGER",
    ]
    assert len(MIGRATIONS[11]) == 3
    assert "CREATE TABLE IF NOT EXISTS job_step" in MIGRATIONS[11][0]
    assert MIGRATIONS[11][1].startswith("CREATE INDEX IF NOT EXISTS")
    assert MIGRATIONS[11][2].startswith("CREATE INDEX IF NOT EXISTS")


def test_new_db_created_at_v5(tmp_path):
    engine = get_engine(Settings(data_dir=tmp_path))
    init_db(engine)
    assert _versions(engine) == [22]
    cols = _clip_columns(engine)
    assert "signal_bonus" in cols
    assert "platform_uploads" in cols
    assert "generated_by_model" in cols
    assert "auto_layout_segments" in cols
    assert "stage_timings" in _table_columns(engine, "project")
    assert "frame_mode" in _table_columns(engine, "project")
    assert {"stage_started_at", "last_progress_at", "progress_detail"} <= _table_columns(engine, "job")


def test_v1_db_migrates_to_v5_keeping_rows(tmp_path):
    _make_v1_db(tmp_path)
    engine = get_engine(Settings(data_dir=tmp_path))
    init_db(engine)
    assert _versions(engine) == [22]
    with engine.connect() as conn:
        row = conn.execute(
            text("SELECT id, score, heatmap_bonus, signal_bonus, platform_uploads, generated_by_model FROM clip")
        ).one()
    assert tuple(row) == ("c1", 80, 5, 0, "{}", None)
    with session_scope(engine) as s:
        clip = s.get(Clip, "c1")
        assert (clip.score, clip.heatmap_bonus, clip.signal_bonus, clip.platform_uploads, clip.generated_by_model) == (
            80, 5, 0, {}, None
        )


def test_v2_db_migrates_to_v5_keeping_rows(tmp_path):
    _make_v2_db(tmp_path)
    engine = get_engine(Settings(data_dir=tmp_path))
    init_db(engine)
    assert _versions(engine) == [22]
    with session_scope(engine) as s:
        clip = s.get(Clip, "c1")
        assert (clip.score, clip.heatmap_bonus, clip.signal_bonus, clip.platform_uploads, clip.generated_by_model) == (
            80, 5, 0, {}, None
        )


def test_v3_db_migrates_to_v5_keeping_rows(tmp_path):
    _make_v3_db(tmp_path)
    engine = get_engine(Settings(data_dir=tmp_path))
    init_db(engine)
    assert _versions(engine) == [22]
    with session_scope(engine) as s:
        clip = s.get(Clip, "c1")
        assert (clip.score, clip.heatmap_bonus, clip.signal_bonus, clip.platform_uploads, clip.generated_by_model) == (
            80, 5, 0, {}, None
        )


def test_v4_db_migrates_to_v5_keeping_rows(tmp_path):
    _make_v4_db(tmp_path)
    engine = get_engine(Settings(data_dir=tmp_path))
    init_db(engine)
    assert _versions(engine) == [22]
    assert "stage_timings" in _table_columns(engine, "project")
    assert {"stage_started_at", "last_progress_at", "progress_detail"} <= _table_columns(engine, "job")
    with session_scope(engine) as s:
        project = s.get(Project, "p1")
        assert project is not None
        assert (project.title, project.channel, project.duration_sec, project.status, project.stage_timings) == (
            "Video Lama", "Kanal Lama", 120.5, "ready", None
        )
        job = s.get(Job, "j1")
        assert job is not None
        assert (job.status, job.stage, job.progress, job.stage_started_at, job.last_progress_at, job.progress_detail) == (
            "succeeded", "prepare", 1.0, None, None, None
        )
        clip = s.get(Clip, "c1")
        assert (clip.score, clip.heatmap_bonus, clip.signal_bonus, clip.platform_uploads, clip.generated_by_model) == (
            80, 5, 0, {}, None
        )
    init_db(engine)
    assert _versions(engine) == [22]


def test_migration_is_idempotent(tmp_path):
    _make_v1_db(tmp_path)
    engine = get_engine(Settings(data_dir=tmp_path))
    init_db(engine)
    init_db(engine)
    assert _versions(engine) == [22]
    cols = _clip_columns(engine)
    assert "signal_bonus" in cols
    assert "platform_uploads" in cols
    assert "generated_by_model" in cols
    assert "stage_timings" in _table_columns(engine, "project")
    assert {"stage_started_at", "last_progress_at", "progress_detail"} <= _table_columns(engine, "job")


def test_failed_migration_rolls_back_column_and_version(tmp_path, monkeypatch):
    _make_v1_db(tmp_path)
    monkeypatch.setitem(engine_mod.MIGRATIONS, 2, [
        "ALTER TABLE clip ADD COLUMN signal_bonus INTEGER NOT NULL DEFAULT 0",
        "THIS IS NOT SQL",
    ])
    engine = get_engine(Settings(data_dir=tmp_path))
    with pytest.raises(sqlite3.OperationalError):
        init_db(engine)
    assert "signal_bonus" not in _clip_columns(engine)
    assert _versions(engine) == [1]


def test_newer_schema_version_is_rejected(tmp_path):
    engine = get_engine(Settings(data_dir=tmp_path))
    init_db(engine)
    with engine.begin() as conn:
        conn.execute(text("UPDATE schema_version SET version = :v"), {"v": SCHEMA_VERSION + 1})
    with pytest.raises(AppError) as exc:
        init_db(engine)
    assert exc.value.code == "INVALID_STATE"
    assert "versi Kliplah yang lebih baru" in exc.value.message
    assert _versions(engine) == [SCHEMA_VERSION + 1]


def test_concurrent_init_db_on_v1_both_succeed(tmp_path):
    _make_v1_db(tmp_path)
    url = f"sqlite:///{(tmp_path / DB_FILENAME).as_posix()}"
    engines = []
    for _ in range(2):  # separate engines = separate connections, like the API and worker processes
        e = create_engine(url, connect_args={"check_same_thread": False})
        event.listen(e, "connect", engine_mod._on_connect)
        engines.append(e)
    barrier = threading.Barrier(2)
    errors: list[BaseException] = []

    def run(e):
        try:
            barrier.wait()
            init_db(e)
        except BaseException as exc:  # noqa: BLE001  collected and asserted below
            errors.append(exc)

    threads = [threading.Thread(target=run, args=(e,)) for e in engines]
    for t in threads:
        t.start()
    for t in threads:
        t.join(timeout=30)
    try:
        assert errors == []
        assert _versions(engines[0]) == [22]
        cols = []
        with engines[0].connect() as conn:
            cols = [r[1] for r in conn.execute(text("PRAGMA table_info(clip)"))]
        assert cols.count("signal_bonus") == 1
        assert cols.count("platform_uploads") == 1
        assert cols.count("generated_by_model") == 1
    finally:
        for e in engines:
            e.dispose()


def test_migration_v5_to_v6_adds_cancel_requested_at(tmp_path):
    _make_v4_db(tmp_path)
    con = sqlite3.connect(tmp_path / DB_FILENAME)
    try:
        for stmt in MIGRATIONS[5]:
            con.execute(stmt)
        con.execute("UPDATE schema_version SET version = 5")
        con.commit()
    finally:
        con.close()

    engine = get_engine(Settings(data_dir=tmp_path))
    init_db(engine)
    assert _versions(engine) == [22]
    assert "cancel_requested_at" in _table_columns(engine, "job")
    init_db(engine)
    assert _versions(engine) == [22]


def test_migration_v6_to_v7_adds_archive_note_keeping_source_deleted_at(tmp_path):
    """P-21b: an existing v6 database gains `project.archive_note`; `source_deleted_at` exists since v2."""
    _make_v4_db(tmp_path)
    con = sqlite3.connect(tmp_path / DB_FILENAME)
    try:
        for v in (5, 6):
            for stmt in MIGRATIONS[v]:
                con.execute(stmt)
        con.execute("UPDATE schema_version SET version = 6")
        con.commit()
        cols = {r[1] for r in con.execute("PRAGMA table_info(project)")}
        assert "source_deleted_at" in cols and "archive_note" not in cols
    finally:
        con.close()

    engine = get_engine(Settings(data_dir=tmp_path))
    init_db(engine)
    assert _versions(engine) == [22]
    cols = _table_columns(engine, "project")
    assert "archive_note" in cols and "source_deleted_at" in cols
    init_db(engine)
    assert _versions(engine) == [22]


def test_migration_v10_to_v11_adds_job_step_table_and_indexes(tmp_path):
    """V4a: an existing v10 database gains the additive `job_step` table and its two indexes."""
    from app.db.tables import JobStep

    _make_v4_db(tmp_path)
    con = sqlite3.connect(tmp_path / DB_FILENAME)
    try:
        for v in (5, 6, 7, 8, 9, 10):
            for stmt in MIGRATIONS[v]:
                con.execute(stmt)
        con.execute("UPDATE schema_version SET version = 10")
        con.commit()
        tables = {r[0] for r in con.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        assert "job_step" not in tables
    finally:
        con.close()

    engine = get_engine(Settings(data_dir=tmp_path))
    init_db(engine)
    assert _versions(engine) == [22]
    assert JobStep.__tablename__ == "job_step"
    assert _table_columns(engine, "job_step") == {
        "id",
        "job_id",
        "project_id",
        "stage",
        "seq",
        "key",
        "label",
        "part",
        "total_parts",
        "status",
        "started_at",
        "finished_at",
        "activity",
        "detail",
    }
    with engine.connect() as conn:
        indexes = {
            r[0]
            for r in conn.execute(
                text("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='job_step'")
            )
        }
    assert {"ix_job_step_job_id", "ix_job_step_project_id"} <= indexes

    with session_scope(engine) as s:
        assert s.get(Project, "p1") is not None
        assert s.get(Job, "j1") is not None
        step = JobStep(
            job_id="j1",
            project_id="p1",
            stage="moments",
            seq=1,
            key="moments.window",
            label="Bagian 1 dari 1",
            part=1,
            total_parts=1,
            status="done",
            detail={"tokens": 42},
        )
        s.add(step)
        step_id = step.id

    with session_scope(engine) as s:
        got = s.get(JobStep, step_id)
        assert got is not None
        assert got.detail == {"tokens": 42}
        assert got.started_at.utcoffset() is not None

    init_db(engine)
    assert _versions(engine) == [22]


def test_migrate_v10_sql_statements_create_job_step_directly(tmp_path):
    """Exercise MIGRATIONS[11] directly without SQLModel create_all having run first."""
    _make_v4_db(tmp_path)
    con = sqlite3.connect(tmp_path / DB_FILENAME)
    try:
        for v in (5, 6, 7, 8, 9, 10):
            for stmt in MIGRATIONS[v]:
                con.execute(stmt)
        con.execute("UPDATE schema_version SET version = 10")
        con.commit()
        con.execute("PRAGMA foreign_keys=ON")
        with engine_mod._immediate(con):
            engine_mod._migrate(con, 10)
        tables = {r[0] for r in con.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        assert "job_step" in tables
        cols = {r[1] for r in con.execute("PRAGMA table_info(job_step)")}
        assert {
            "id", "job_id", "project_id", "stage", "seq", "key", "label",
            "part", "total_parts", "status", "started_at", "finished_at", "activity", "detail",
        } == cols
        indexes = {
            r[0] for r in con.execute("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='job_step'")
        }
        assert {"ix_job_step_job_id", "ix_job_step_project_id"} <= indexes
        assert con.execute("SELECT version FROM schema_version").fetchone()[0] == 11
    finally:
        con.close()


def test_migration_12_adds_materials_columns(tmp_path):
    """DB versi 11 dengan satu klip -> init_db -> 4 kolom baru, materials_pieces terisi, data lain utuh."""
    _make_v4_db(tmp_path)
    con = sqlite3.connect(tmp_path / DB_FILENAME)
    try:
        for v in (5, 6, 7, 8, 9, 10, 11):
            for stmt in MIGRATIONS[v]:
                con.execute(stmt)
        con.execute("UPDATE schema_version SET version = 11")
        con.execute(
            "UPDATE clip SET "
            "pieces = '[{\"project_id\": \"p\", \"start\": 1.0, \"end\": 40.0}]', "
            "hook_text = 'Hook asli' WHERE id = 'c1'"
        )
        con.commit()
    finally:
        con.close()

    engine = get_engine(Settings(data_dir=tmp_path))
    init_db(engine)

    assert SCHEMA_VERSION == 22
    assert _versions(engine) == [22]
    assert {
        "materials_status",
        "materials_error",
        "materials_pieces",
        "edited_fields",
    } <= _clip_columns(engine)

    with session_scope(engine) as s:
        clip = s.get(Clip, "c1")
        assert clip is not None
        assert clip.hook_text == "Hook asli"
        assert clip.pieces == [{"project_id": "p", "start": 1.0, "end": 40.0}]
        assert clip.materials_status == "idle"
        assert clip.materials_error is None
        assert clip.edited_fields == []
        assert clip.materials_pieces == [{"project_id": "p", "start": 1.0, "end": 40.0}]


def test_migration_adds_source_dimensions(tmp_path):
    """DB versi 12 tanpa source_width/source_height -> init_db -> kedua kolom ada dan NULL."""
    _make_v4_db(tmp_path)
    con = sqlite3.connect(tmp_path / DB_FILENAME)
    try:
        for v in range(5, 13):
            for stmt in MIGRATIONS[v]:
                con.execute(stmt)
        con.execute("UPDATE schema_version SET version = 12")
        con.commit()
    finally:
        con.close()

    engine = get_engine(Settings(data_dir=tmp_path))
    init_db(engine)

    assert SCHEMA_VERSION == 22
    assert _versions(engine) == [22]
    assert {"source_width", "source_height"} <= _table_columns(engine, "project")
    with session_scope(engine) as s:
        p = s.get(Project, "p1")
        assert p is not None
        assert p.source_width is None
        assert p.source_height is None


def test_migration_adds_asset_columns(tmp_path):
    """DB versi 13 tanpa width/height/name/hidden_at di asset -> init_db -> kolom baru ada dan NULL."""
    from app.db.tables import Asset

    _make_v4_db(tmp_path)
    con = sqlite3.connect(tmp_path / DB_FILENAME)
    try:
        for v in range(5, 14):
            for stmt in MIGRATIONS[v]:
                con.execute(stmt)
        con.execute(
            "CREATE TABLE IF NOT EXISTS asset ("
            "id VARCHAR NOT NULL PRIMARY KEY, "
            "type VARCHAR NOT NULL, "
            "path VARCHAR NOT NULL, "
            "created_at DATETIME NOT NULL)"
        )
        con.execute(
            "INSERT INTO asset (id, type, path, created_at) "
            "VALUES ('a1', 'logo', 'assets/a1.png', '2026-12-01 00:00:00')"
        )
        con.execute("UPDATE schema_version SET version = 13")
        con.commit()
    finally:
        con.close()

    engine = get_engine(Settings(data_dir=tmp_path))
    init_db(engine)

    assert SCHEMA_VERSION == 22
    assert _versions(engine) == [22]
    assert {"width", "height", "name", "hidden_at"} <= _table_columns(engine, "asset")
    with session_scope(engine) as s:
        a = s.get(Asset, "a1")
        assert a is not None
        assert (a.id, a.type, a.path, a.width, a.height, a.name, a.hidden_at) == (
            "a1", "logo", "assets/a1.png", None, None, None, None
        )


def test_migration_15_adds_effects(tmp_path):
    """DB versi 14 tanpa clip.effects -> init_db -> kolom effects ada dan bernilai []."""
    _make_v4_db(tmp_path)
    con = sqlite3.connect(tmp_path / DB_FILENAME)
    try:
        for v in range(5, 14):
            for stmt in MIGRATIONS[v]:
                con.execute(stmt)
        con.execute(
            "CREATE TABLE IF NOT EXISTS asset ("
            "id VARCHAR NOT NULL PRIMARY KEY, "
            "type VARCHAR NOT NULL, "
            "path VARCHAR NOT NULL, "
            "created_at DATETIME NOT NULL)"
        )
        for stmt in MIGRATIONS[14]:
            con.execute(stmt)
        con.execute("UPDATE schema_version SET version = 14")
        con.commit()
    finally:
        con.close()

    engine = get_engine(Settings(data_dir=tmp_path))
    init_db(engine)

    assert SCHEMA_VERSION == 22
    assert _versions(engine) == [22]
    assert "effects" in _clip_columns(engine)
    with session_scope(engine) as s:
        clip = s.get(Clip, "c1")
        assert clip is not None
        assert clip.effects == []

def test_migration_16_adds_audio_and_duration(tmp_path):
    """DB versi 15 tanpa clip.audio dan asset.duration_sec -> init_db -> keduanya ada, klip lama bernilai {}."""
    from app.db.tables import Asset

    _make_v4_db(tmp_path)
    con = sqlite3.connect(tmp_path / DB_FILENAME)
    try:
        for v in range(5, 14):
            for stmt in MIGRATIONS[v]:
                con.execute(stmt)
        con.execute(
            "CREATE TABLE IF NOT EXISTS asset ("
            "id VARCHAR NOT NULL PRIMARY KEY, "
            "type VARCHAR NOT NULL, "
            "path VARCHAR NOT NULL, "
            "created_at DATETIME NOT NULL)"
        )
        for v in (14, 15):
            for stmt in MIGRATIONS[v]:
                con.execute(stmt)
        con.execute("INSERT INTO asset (id, type, path, created_at) "
                    "VALUES ('a1', 'logo', 'assets/a1.png', '2026-12-01 00:00:00')")
        con.execute("UPDATE schema_version SET version = 15")
        con.commit()
    finally:
        con.close()

    engine = get_engine(Settings(data_dir=tmp_path))
    init_db(engine)

    assert _versions(engine) == [22]
    assert "audio" in _clip_columns(engine)
    with session_scope(engine) as s:
        clip, asset = s.get(Clip, "c1"), s.get(Asset, "a1")
        assert clip is not None and clip.audio == {}
        assert asset is not None and asset.duration_sec is None


def _rows_by_column(data_dir) -> dict[str, dict]:
    con = sqlite3.connect(data_dir / DB_FILENAME)
    con.row_factory = sqlite3.Row
    try:
        return {table: dict(con.execute(f"SELECT * FROM {table}").fetchone()) for table in ("clip", "project")}
    finally:
        con.close()


def test_v17_adds_aspect_columns(tmp_path):
    """DB versi 16 dengan project dan klip `rendered` -> init_db -> rasio 9:16, kolom lain sama persis."""
    _make_v4_db(tmp_path)
    con = sqlite3.connect(tmp_path / DB_FILENAME)
    try:
        con.execute("CREATE TABLE asset (id VARCHAR NOT NULL PRIMARY KEY, type VARCHAR NOT NULL, "
                    "path VARCHAR NOT NULL, created_at DATETIME NOT NULL)")
        for v in range(5, 17):
            for stmt in MIGRATIONS[v]:
                con.execute(stmt)
        con.execute("UPDATE clip SET project_id = 'p1', status = 'rendered', output_path = 'c1.mp4', "
                    "hook_text = 'Hook asli'")
        con.execute("UPDATE schema_version SET version = 16")
        con.commit()
    finally:
        con.close()
    before = _rows_by_column(tmp_path)

    engine = get_engine(Settings(data_dir=tmp_path))
    init_db(engine)

    assert _versions(engine) == [22]
    assert _rows_by_column(tmp_path) == {
        "clip": {**before["clip"], "aspect": "9:16", "version_of": None, "cover": None, "bumpers": None,
                 "hook_marks": "[]",
                 **dict.fromkeys(V19_CLIP_COLUMNS, 0)},
        "project": {**before["project"], "clip_aspect": "9:16", **dict.fromkeys(V19_PROJECT_COLUMNS)},
    }
    with session_scope(engine) as s:
        clip, project = s.get(Clip, "c1"), s.get(Project, "p1")
        assert clip is not None and project is not None
        assert (clip.aspect, clip.status, clip.needs_rerender) == ("9:16", "rendered", False)
        assert project.clip_aspect == "9:16"


def test_immediate_rolls_back_when_commit_fails(tmp_path):
    """A failed COMMIT (deferred foreign key) must not leave the write transaction open."""
    con = sqlite3.connect(tmp_path / "commit.db", isolation_level=None)
    try:
        con.execute("PRAGMA foreign_keys=ON")
        con.execute("CREATE TABLE parent (id INTEGER PRIMARY KEY)")
        con.execute("CREATE TABLE child (parent_id INTEGER REFERENCES parent(id) DEFERRABLE INITIALLY DEFERRED)")
        with pytest.raises(sqlite3.IntegrityError):
            with engine_mod._immediate(con):
                con.execute("INSERT INTO child VALUES (9)")
        assert not con.in_transaction
        assert con.execute("SELECT count(*) FROM child").fetchone()[0] == 0
    finally:
        con.close()


def test_v16_db_without_user_presets_gets_the_table(tmp_path):
    engine = get_engine(Settings(data_dir=tmp_path))
    init_db(engine)
    with session_scope(engine) as s:
        p = Project(id="p1")
        s.add(p)

    con = sqlite3.connect(tmp_path / DB_FILENAME)
    try:
        con.execute("DROP TABLE user_style_preset")
        con.commit()
    finally:
        con.close()

    init_db(engine)
    assert _versions(engine) == [22]
    with engine.connect() as conn:
        tables = {
            r[0]
            for r in conn.execute(text("SELECT name FROM sqlite_master WHERE type='table'"))
        }
        assert "user_style_preset" in tables
    with session_scope(engine) as s:
        assert s.get(Project, "p1") is not None


def _v17_db(tmp_path, clips: list[Clip]):
    """Build a schema-17 database holding one project and the given clips (without version_of)."""
    engine = get_engine(Settings(data_dir=tmp_path))
    init_db(engine)
    with session_scope(engine) as s:
        s.add(Project(id="p1", status="ready"))
        s.flush()
        for clip in clips:
            s.add(clip)
    con = sqlite3.connect(tmp_path / DB_FILENAME)
    try:
        cols = {r[1] for r in con.execute("PRAGMA table_info(clip)")}
        if "version_of" in cols:
            con.execute("DROP INDEX IF EXISTS ix_clip_version_of")
            con.execute("ALTER TABLE clip DROP COLUMN version_of")
        con.execute("UPDATE schema_version SET version = 17")
        con.commit()
    finally:
        con.close()
    return engine


def _links(tmp_path) -> dict[str, str | None]:
    con = sqlite3.connect(tmp_path / DB_FILENAME)
    try:
        return dict(con.execute("SELECT id, version_of FROM clip").fetchall())
    finally:
        con.close()


def _all_clip_rows(tmp_path) -> dict[str, dict]:
    con = sqlite3.connect(tmp_path / DB_FILENAME)
    con.row_factory = sqlite3.Row
    try:
        rows = {}
        for row in con.execute("SELECT * FROM clip").fetchall():
            data = dict(row)
            data.pop("version_of", None)
            rows[data["id"]] = data
        return rows
    finally:
        con.close()


def _m18_clip(cid: str, minute: int, *, aspect: str = "9:16", status: str = "ready",
              project_id: str | None = "p1", kind: str = "single",
              pieces: list[dict] | None = None, rank: int = 1) -> Clip:
    from datetime import datetime, timezone

    default_pieces = [{"project_id": "p1", "start": 10.0, "end": 40.0}]
    ts = datetime(2026, 12, 28, 10, minute, 0, tzinfo=timezone.utc)
    return Clip(
        id=cid,
        project_id=project_id,
        kind=kind,
        aspect=aspect,
        origin="ai",
        rank=rank,
        score=80,
        pieces=default_pieces if pieces is None else pieces,
        status=status,
        created_at=ts,
        updated_at=ts,
    )


def test_v18_links_the_real_case(tmp_path):
    """Kasus nyata: satu 9:16 dan empat gandaan 16:9, dua di antaranya ditolak."""
    engine = _v17_db(tmp_path, [
        _m18_clip("a", 1, aspect="9:16", status="ready"),
        _m18_clip("b", 2, aspect="16:9", status="rejected"),
        _m18_clip("c", 3, aspect="16:9", status="rejected"),
        _m18_clip("d", 4, aspect="16:9", status="ready"),
        _m18_clip("e", 5, aspect="16:9", status="ready"),
    ])
    before = _all_clip_rows(tmp_path)
    init_db(engine)
    assert _versions(engine) == [22]
    assert _links(tmp_path) == {"a": None, "b": None, "c": None, "d": "a", "e": "a"}
    assert _all_clip_rows(tmp_path) == before


def test_v18_skips_a_rejected_oldest_clip(tmp_path):
    engine = _v17_db(tmp_path, [
        _m18_clip("a", 1, aspect="9:16", status="rejected"),
        _m18_clip("b", 2, aspect="16:9", status="ready"),
        _m18_clip("c", 3, aspect="1:1", status="rendered"),
    ])
    init_db(engine)
    assert _links(tmp_path) == {"a": None, "b": None, "c": "b"}


@pytest.mark.parametrize("case, clips", [
    ("same_aspect", [
        _m18_clip("a", 1, aspect="9:16"),
        _m18_clip("b", 2, aspect="9:16"),
    ]),
    ("pieces_differ_0_01s", [
        _m18_clip("a", 1, aspect="9:16", pieces=[{"project_id": "p1", "start": 10.0, "end": 40.0}]),
        _m18_clip("b", 2, aspect="16:9", pieces=[{"project_id": "p1", "start": 10.0, "end": 40.01}]),
    ]),
    ("empty_pieces", [
        _m18_clip("a", 1, aspect="9:16", pieces=[]),
        _m18_clip("b", 2, aspect="16:9", pieces=[]),
    ]),
    ("compilations_different_pieces", [
        _m18_clip("a", 1, aspect="9:16", project_id=None, kind="compilation",
                  pieces=[{"project_id": "p1", "start": 1.0, "end": 5.0}]),
        _m18_clip("b", 2, aspect="16:9", project_id=None, kind="compilation",
                  pieces=[{"project_id": "p1", "start": 1.0, "end": 6.0}]),
    ]),
    ("single_and_compilation", [
        _m18_clip("a", 1, aspect="9:16", kind="single"),
        _m18_clip("b", 2, aspect="16:9", kind="compilation"),
    ]),
])
def test_v18_leaves_unrelated_clips_alone(tmp_path, case, clips):
    engine = _v17_db(tmp_path, clips)
    init_db(engine)
    assert _links(tmp_path) == {c.id: None for c in clips}, case


def test_v18_links_compilations(tmp_path):
    pieces = [{"project_id": "p1", "start": 10.0, "end": 40.0}]
    engine = _v17_db(tmp_path, [
        _m18_clip("a", 1, aspect="9:16", project_id=None, kind="compilation", pieces=pieces),
        _m18_clip("b", 2, aspect="1:1", project_id=None, kind="compilation", pieces=pieces),
    ])
    init_db(engine)
    assert _links(tmp_path) == {"a": None, "b": "a"}


V19_PROJECT_COLUMNS = ("source_platform", "source_name", "file_source_platform", "file_source_name")
V19_CLIP_COLUMNS = ("source_label_on", "source_credit_on")


def _all_rows(tmp_path, table: str) -> list[dict]:
    con = sqlite3.connect(tmp_path / DB_FILENAME)
    con.row_factory = sqlite3.Row
    try:
        return [dict(row) for row in con.execute(f"SELECT * FROM {table} ORDER BY id").fetchall()]
    finally:
        con.close()


def test_v19_adds_source_columns(tmp_path):
    engine = _v17_db(tmp_path, [_m18_clip("a", 1), _m18_clip("b", 2, pieces=[])])
    init_db(engine)
    con = sqlite3.connect(tmp_path / DB_FILENAME)
    try:
        con.execute("UPDATE project SET channel = 'Kanal Lama'")
        for column in V19_PROJECT_COLUMNS:
            con.execute(f"ALTER TABLE project DROP COLUMN {column}")
        for column in V19_CLIP_COLUMNS:
            con.execute(f"ALTER TABLE clip DROP COLUMN {column}")
        con.execute("UPDATE schema_version SET version = 18")
        con.commit()
    finally:
        con.close()
    projects, clips = _all_rows(tmp_path, "project"), _all_rows(tmp_path, "clip")

    init_db(engine)
    init_db(engine)

    assert _versions(engine) == [22]
    assert _all_rows(tmp_path, "project") == [{**row, **dict.fromkeys(V19_PROJECT_COLUMNS)} for row in projects]
    assert _all_rows(tmp_path, "clip") == [{**row, **dict.fromkeys(V19_CLIP_COLUMNS, 0)} for row in clips]


def test_v20_adds_an_empty_cover(tmp_path):
    engine = _v17_db(tmp_path, [_m18_clip("a", 1), _m18_clip("b", 2, pieces=[])])
    init_db(engine)
    fresh = _clip_columns(engine)
    con = sqlite3.connect(tmp_path / DB_FILENAME)
    try:
        con.execute("ALTER TABLE clip DROP COLUMN cover")
        con.execute("UPDATE schema_version SET version = 19")
        con.commit()
    finally:
        con.close()
    clips = _all_rows(tmp_path, "clip")

    init_db(engine)
    init_db(engine)

    assert _versions(engine) == [22]
    assert _clip_columns(engine) == fresh
    assert _all_rows(tmp_path, "clip") == [{**row, "cover": None} for row in clips]
    with Session(engine) as s:
        assert {clip.cover for clip in s.exec(select(Clip)).all()} == {None}


def test_migration_21_adds_bumpers(tmp_path):
    """A filled database of version 20 -> clips keep their content and have no intro or outro."""
    engine = get_engine(Settings(data_dir=tmp_path))
    init_db(engine)
    fresh = _clip_columns(engine)
    with session_scope(engine) as s:
        s.add(Clip(id="c1", origin="ai", rank=1, score=80, hook_text="Hook asli"))
    con = sqlite3.connect(tmp_path / DB_FILENAME)
    try:
        con.execute("ALTER TABLE clip DROP COLUMN bumpers")
        con.execute("UPDATE schema_version SET version = 20")
        con.commit()
    finally:
        con.close()

    init_db(engine)

    assert _versions(engine) == [22]
    assert _clip_columns(engine) == fresh
    with session_scope(engine) as s:
        clip = s.get(Clip, "c1")
        assert (clip.hook_text, clip.bumpers) == ("Hook asli", None)


def test_a_filled_version_21_gets_the_bumper_collection(tmp_path):
    """The collection is a new table, so the version stays the same and nothing else changes."""
    engine = get_engine(Settings(data_dir=tmp_path))
    init_db(engine)
    with session_scope(engine) as s:
        s.add(Clip(id="c1", origin="ai", rank=1, score=80, hook_text="Hook asli"))
    con = sqlite3.connect(tmp_path / DB_FILENAME)
    try:
        con.execute("DROP TABLE bumper_preset")
        con.commit()
    finally:
        con.close()
    clips = _all_rows(tmp_path, "clip")

    init_db(engine)

    assert _versions(engine) == [22] and _all_rows(tmp_path, "clip") == clips
    assert _all_rows(tmp_path, "bumper_preset") == []


def test_migration_22_adds_hook_marks(tmp_path):
    """A filled database of version 21 -> clips keep their content and have no marked title words."""
    engine = get_engine(Settings(data_dir=tmp_path))
    init_db(engine)
    fresh = _clip_columns(engine)
    with session_scope(engine) as s:
        s.add(Clip(id="c1", origin="ai", rank=1, score=80, hook_text="Hook asli"))
    con = sqlite3.connect(tmp_path / DB_FILENAME)
    try:
        con.execute("ALTER TABLE clip DROP COLUMN hook_marks")
        con.execute("UPDATE schema_version SET version = 21")
        con.commit()
    finally:
        con.close()

    init_db(engine)

    assert _versions(engine) == [22]
    assert _clip_columns(engine) == fresh
    with engine.connect() as conn:
        assert conn.execute(text("SELECT hook_marks FROM clip")).scalar_one() == "[]"
        column = next(r for r in conn.execute(text("PRAGMA table_info(clip)")) if r[1] == "hook_marks")
    assert (column[3], column[4]) == (1, "'[]'")  # NOT NULL DEFAULT '[]'
    with session_scope(engine) as s:
        clip = s.get(Clip, "c1")
        assert (clip.hook_text, clip.hook_marks) == ("Hook asli", [])
