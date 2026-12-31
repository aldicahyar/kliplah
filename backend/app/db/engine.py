"""SQLite engine (WAL + foreign keys), schema bootstrap/migrations and session helper."""
import re
import sqlite3
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

from sqlalchemy import Engine, event
from sqlmodel import Session, SQLModel, create_engine

from app.core.config import Settings
from app.core.errors import AppError

DB_FILENAME = "kliplah.db"
SCHEMA_VERSION = 22

# Statements that bring a database from version ``v - 1`` to ``v``. Fresh databases are created
# directly at SCHEMA_VERSION by ``create_all`` and never run these.
MIGRATIONS: dict[int, list[str]] = {
    2: ["ALTER TABLE clip ADD COLUMN signal_bonus INTEGER NOT NULL DEFAULT 0"],
    3: ["ALTER TABLE clip ADD COLUMN platform_uploads TEXT NOT NULL DEFAULT '{}'"],
    4: ["ALTER TABLE clip ADD COLUMN generated_by_model TEXT"],
    5: [
        "ALTER TABLE project ADD COLUMN stage_timings TEXT",
        "ALTER TABLE job ADD COLUMN stage_started_at DATETIME",
        "ALTER TABLE job ADD COLUMN last_progress_at DATETIME",
        "ALTER TABLE job ADD COLUMN progress_detail TEXT",
    ],
    6: ["ALTER TABLE job ADD COLUMN cancel_requested_at DATETIME"],
    7: ["ALTER TABLE project ADD COLUMN archive_note TEXT"],  # P-21b; source_deleted_at exists since v2
    8: ["ALTER TABLE project ADD COLUMN ai_report TEXT"],  # V2 P-14/P-20: how the AI moment search went
    9: [
        "ALTER TABLE clip ADD COLUMN auto_layout_segments TEXT",  # V3 1a: restore auto layout
        "ALTER TABLE project ADD COLUMN frame_mode TEXT NOT NULL DEFAULT 'auto'",  # V3 R-16
    ],
    10: [
        "ALTER TABLE project ADD COLUMN download_max_height INTEGER",  # V3 R-15
    ],
    11: [
        """
        CREATE TABLE IF NOT EXISTS job_step (
            id VARCHAR NOT NULL,
            job_id VARCHAR NOT NULL,
            project_id VARCHAR NOT NULL,
            stage VARCHAR NOT NULL,
            seq INTEGER NOT NULL,
            key VARCHAR NOT NULL,
            label VARCHAR NOT NULL,
            part INTEGER,
            total_parts INTEGER,
            status VARCHAR NOT NULL,
            started_at DATETIME NOT NULL,
            finished_at DATETIME,
            activity VARCHAR,
            detail JSON,
            PRIMARY KEY (id),
            FOREIGN KEY(job_id) REFERENCES job (id),
            FOREIGN KEY(project_id) REFERENCES project (id)
        )
        """.strip(),
        "CREATE INDEX IF NOT EXISTS ix_job_step_job_id ON job_step (job_id)",
        "CREATE INDEX IF NOT EXISTS ix_job_step_project_id ON job_step (project_id)",
    ],
    12: [
        "ALTER TABLE clip ADD COLUMN materials_status TEXT NOT NULL DEFAULT 'idle'",
        "ALTER TABLE clip ADD COLUMN materials_error TEXT",
        "ALTER TABLE clip ADD COLUMN materials_pieces TEXT",
        "ALTER TABLE clip ADD COLUMN edited_fields TEXT NOT NULL DEFAULT '[]'",
        "UPDATE clip SET materials_pieces = pieces WHERE materials_pieces IS NULL",
    ],
    13: [
        "ALTER TABLE project ADD COLUMN source_width INTEGER",   # V10 R-15
        "ALTER TABLE project ADD COLUMN source_height INTEGER",  # V10 R-15
    ],
    14: [
        "ALTER TABLE asset ADD COLUMN width INTEGER",
        "ALTER TABLE asset ADD COLUMN height INTEGER",
        "ALTER TABLE asset ADD COLUMN name TEXT",
        "ALTER TABLE asset ADD COLUMN hidden_at DATETIME",
    ],
    15: [
        "ALTER TABLE clip ADD COLUMN effects TEXT NOT NULL DEFAULT '[]'",
    ],
    16: [
        "ALTER TABLE clip ADD COLUMN audio TEXT NOT NULL DEFAULT '{}'",
        "ALTER TABLE asset ADD COLUMN duration_sec FLOAT",
    ],
    17: [
        "ALTER TABLE clip ADD COLUMN aspect TEXT NOT NULL DEFAULT '9:16'",
        "ALTER TABLE project ADD COLUMN clip_aspect TEXT NOT NULL DEFAULT '9:16'",
    ],
    18: [
        "ALTER TABLE clip ADD COLUMN version_of TEXT",
        "CREATE INDEX IF NOT EXISTS ix_clip_version_of ON clip (version_of)",
        # Every clip first points at the oldest one of its moment, then those with its aspect are released (itself too).
        """
        UPDATE clip SET version_of = (
            SELECT root.id FROM clip AS root
            WHERE root.project_id IS clip.project_id AND root.kind = clip.kind AND root.pieces = clip.pieces
              AND root.status != 'rejected'
            ORDER BY root.created_at, root.rank, root.id LIMIT 1
        )
        WHERE status != 'rejected' AND pieces NOT IN ('[]', 'null')
        """.strip(),
        """
        UPDATE clip SET version_of = NULL
        WHERE version_of IS NOT NULL
          AND aspect = (SELECT root.aspect FROM clip AS root WHERE root.id = clip.version_of)
        """.strip(),
    ],
    19: [  # V21: existing clips keep the label and the credit off
        "ALTER TABLE project ADD COLUMN source_platform TEXT",
        "ALTER TABLE project ADD COLUMN source_name TEXT",
        "ALTER TABLE project ADD COLUMN file_source_platform TEXT",
        "ALTER TABLE project ADD COLUMN file_source_name TEXT",
        "ALTER TABLE clip ADD COLUMN source_label_on BOOLEAN NOT NULL DEFAULT 0",
        "ALTER TABLE clip ADD COLUMN source_credit_on BOOLEAN NOT NULL DEFAULT 0",
    ],
    20: ["ALTER TABLE clip ADD COLUMN cover TEXT"],  # V22: a clip has no cover until the user makes one
    21: ["ALTER TABLE clip ADD COLUMN bumpers TEXT"],  # V23: no intro or outro until the user adds one
    22: ["ALTER TABLE clip ADD COLUMN hook_marks TEXT NOT NULL DEFAULT '[]'"],  # V25a
}

_ADD_COLUMN = re.compile(r"ALTER TABLE (\w+) ADD COLUMN (\w+)", re.IGNORECASE)

_engines: dict[Path, Engine] = {}
_lock = threading.Lock()


def _on_connect(dbapi_conn, _record) -> None:
    cur = dbapi_conn.cursor()
    try:
        cur.execute("PRAGMA busy_timeout=5000")
        cur.execute("PRAGMA journal_mode=WAL")
        cur.execute("PRAGMA foreign_keys=ON")
    finally:
        cur.close()


def get_engine(settings: Settings) -> Engine:
    """One engine per resolved data_dir; creates the directory if missing."""
    data_dir = Path(settings.data_dir).resolve()
    with _lock:
        engine = _engines.get(data_dir)
        if engine is None:
            data_dir.mkdir(parents=True, exist_ok=True)
            engine = create_engine(f"sqlite:///{(data_dir / DB_FILENAME).as_posix()}",
                                   connect_args={"check_same_thread": False})
            event.listen(engine, "connect", _on_connect)
            _engines[data_dir] = engine
        return engine


@contextmanager
def _immediate(dbapi: sqlite3.Connection) -> Iterator[None]:
    """Real write transaction on an autocommit sqlite3 connection (DDL included).

    IMMEDIATE takes the write lock up front, so a concurrent init_db (API and worker start together)
    waits on busy_timeout instead of failing on a read->write lock upgrade.
    """
    dbapi.execute("BEGIN IMMEDIATE")
    committed = False
    try:
        yield
        dbapi.execute("COMMIT")
        committed = True
    finally:
        # Roll back on any early exit or failed COMMIT; SQLite may already have rolled back.
        if not committed and dbapi.in_transaction:
            dbapi.execute("ROLLBACK")


def _stored_version(dbapi: sqlite3.Connection) -> int | None:
    row = dbapi.execute("SELECT version FROM schema_version").fetchone()
    return None if row is None else row[0]


def _migrate(conn: sqlite3.Connection, from_version: int) -> None:
    """Apply the statements that move the schema from ``from_version`` to ``from_version + 1``.

    ``conn`` is a raw sqlite3 connection inside an open transaction (see ``_immediate``).
    ADD COLUMN statements are skipped when the column already exists, so a re-run is harmless.
    """
    to_version = from_version + 1
    for stmt in MIGRATIONS.get(to_version, []):
        m = _ADD_COLUMN.match(stmt)
        if m:
            table, column = m.groups()
            columns = {r[1] for r in conn.execute(f"PRAGMA table_info({table})")}
            if column in columns:
                continue
        conn.execute(stmt)
    conn.execute("UPDATE schema_version SET version = ?", (to_version,))


def init_db(engine: Engine) -> None:
    """Create all tables, migrate an older schema to SCHEMA_VERSION. Safe to call repeatedly and concurrently.

    pysqlite's default transaction handling autocommits DDL, so this runs on an AUTOCOMMIT connection
    with explicit BEGIN IMMEDIATE/COMMIT: one transaction for the bootstrap, then one per version.
    Each step re-reads the stored version under the lock, so a process that waited skips work already done.
    """
    import app.db.tables  # noqa: F401  registers tables on SQLModel.metadata

    with engine.connect() as conn:
        conn.execution_options(isolation_level="AUTOCOMMIT")
        dbapi = conn.connection.driver_connection
        with _immediate(dbapi):
            existing = dbapi.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name='schema_version'").fetchone() is not None
            SQLModel.metadata.create_all(conn)
            dbapi.execute("CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)")
            stored = _stored_version(dbapi)
            if stored is None:
                # Fresh database: create_all already built the current schema, so record it as-is.
                # (An existing but empty schema_version is treated as v1; guarded ALTERs keep that safe.)
                stored = 1 if existing else SCHEMA_VERSION
                dbapi.execute("INSERT INTO schema_version (version) VALUES (?)", (stored,))
        if stored > SCHEMA_VERSION:
            raise AppError("INVALID_STATE",
                           f"Database dibuat oleh versi Kliplah yang lebih baru (skema {stored}, "
                           f"aplikasi ini mendukung sampai {SCHEMA_VERSION}). Perbarui aplikasi.",
                           status=409)
        while stored < SCHEMA_VERSION:
            with _immediate(dbapi):
                stored = _stored_version(dbapi)
                if stored < SCHEMA_VERSION:
                    _migrate(dbapi, stored)
                    stored += 1


def begin_immediate(session: Session) -> None:
    """Acquire SQLite's write lock before the first SELECT in a check-then-write transaction.

    Without this, SELECTs run outside a write lock and two concurrent requests can both pass the check.
    """
    session.connection().exec_driver_sql("BEGIN IMMEDIATE")


@contextmanager
def session_scope(engine: Engine) -> Iterator[Session]:
    """Session that commits on success and rolls back on error."""
    session = Session(engine, expire_on_commit=False)
    try:
        yield session
        session.commit()
    except BaseException:
        session.rollback()
        raise
    finally:
        session.close()
