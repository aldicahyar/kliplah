"""SQLModel tables (schema version 2). Table names are SQLModel defaults (lowercase class name)."""
import uuid
from datetime import datetime, timezone

from sqlalchemy import JSON, Column, DateTime, TypeDecorator, UniqueConstraint
from sqlmodel import Field, SQLModel


def _uuid() -> str:
    return uuid.uuid4().hex


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


class UTCDateTime(TypeDecorator):
    """Stores UTC as naive in SQLite, always returns timezone-aware UTC datetimes."""
    impl = DateTime
    cache_ok = True

    def process_bind_param(self, value, dialect):
        if value is not None and value.tzinfo is not None:
            value = value.astimezone(timezone.utc).replace(tzinfo=None)
        return value

    def process_result_value(self, value, dialect):
        if value is not None and value.tzinfo is None:
            value = value.replace(tzinfo=timezone.utc)
        return value


def _json(nullable: bool = True) -> Column:
    return Column(JSON, nullable=nullable)


def _ts():
    return Field(default_factory=utcnow, sa_type=UTCDateTime)


def _ts_opt():
    return Field(default=None, sa_type=UTCDateTime)


_PROJECT_ID_FK = "project.id"


class Project(SQLModel, table=True):
    id: str = Field(default_factory=_uuid, primary_key=True)
    source_type: str = "youtube"  # youtube|upload
    youtube_url: str | None = None
    video_id: str | None = None
    original_filename: str | None = None
    title: str | None = None
    channel: str | None = None
    duration_sec: float | None = None
    has_heatmap: bool = False
    content_type: str = "general"
    ranges: list | None = Field(default=None, sa_column=_json())
    focus_prompt: str | None = None
    source_language: str | None = None
    target_language: str = "id"
    transcript_source: str = "auto"
    moment_source: str = "claude_manual"
    max_clips: int = 8
    min_clip_sec: int = 30
    max_clip_sec: int = 90
    style: dict = Field(default_factory=dict, sa_column=_json(nullable=False))
    style_template_id: str | None = None
    facecam_box: dict | None = Field(default=None, sa_column=_json())
    signals_available: dict = Field(default_factory=dict, sa_column=_json(nullable=False))
    status: str = Field(default="queued", index=True)  # queued|processing|awaiting_moments|ready|failed|cancelled|archived|restoring
    last_completed_stage: str | None = None
    stage_timings: dict | None = Field(default=None, sa_column=_json())
    whisper_model: str = "small"
    frame_mode: str = "auto"  # V3 R-16: auto|full|face
    clip_aspect: str = "9:16"  # V20: aspect new clips start with, id from shared/canvas_aspects.json
    download_max_height: int | None = None  # V3 R-15: 720|1080|1440|2160
    source_width: int | None = None  # V10 R-15: actual probed width of first source video
    source_height: int | None = None  # V10 R-15: actual probed height of first source video
    source_platform: str | None = None  # V21: typed by the user, id from shared/source_label.json
    source_name: str | None = None  # V21: typed by the user; None = use the automatic name
    file_source_platform: str | None = None  # V21: read from the uploaded file
    file_source_name: str | None = None
    keep_source: bool = False
    source_deleted_at: datetime | None = _ts_opt()
    archive_note: dict | None = Field(default=None, sa_column=_json())  # P-21b: what archiving removed
    ai_report: dict | None = Field(default=None, sa_column=_json())  # V2 P-14/P-20: AnalysisReport.to_dict()
    last_activity_at: datetime = _ts()
    first_opened_at: datetime | None = _ts_opt()
    created_at: datetime = _ts()
    updated_at: datetime = _ts()


class Clip(SQLModel, table=True):
    id: str = Field(default_factory=_uuid, primary_key=True)
    # Nullable for compilation clips not tied to a single project.
    project_id: str | None = Field(default=None, foreign_key=_PROJECT_ID_FK, index=True)
    kind: str = "single"
    aspect: str = "9:16"  # V20: output aspect, id from shared/canvas_aspects.json
    # No FK so deleting a project keeps its existing clip deletion order.
    version_of: str | None = Field(default=None, index=True)
    source_label_on: bool = False  # V21: draw the source label on the video
    source_credit_on: bool = False  # V21: add the credit line to captions
    cover: dict | None = Field(default=None, sa_column=_json())  # V22: ``CoverSpec``; None = no cover
    bumpers: dict | None = Field(default=None, sa_column=_json())  # V23: ``Bumpers``; None = no intro and no outro
    origin: str  # ai|manual|fallback|m1
    rank: int
    score: int
    llm_score: int | None = None
    heatmap_bonus: int = 0
    signal_bonus: int = 0
    category: str = ""
    reason: str = ""
    pieces: list = Field(default_factory=list, sa_column=_json(nullable=False))
    layout_segments: list = Field(default_factory=list, sa_column=_json(nullable=False))
    auto_layout_segments: list | None = Field(default=None, sa_column=_json())  # V3 1a: saved auto reframe segments before override
    style_override: dict = Field(default_factory=dict, sa_column=_json(nullable=False))
    style: dict | None = Field(default=None, sa_column=_json())
    overlays: list = Field(default_factory=list, sa_column=_json(nullable=False))
    effects: list = Field(default_factory=list, sa_column=_json(nullable=False))
    audio: dict = Field(default_factory=dict, sa_column=_json(nullable=False))
    hook_text: str = ""
    hook_marks: list = Field(default_factory=list, sa_column=_json(nullable=False))  # V25a: marked title words
    hook_options: list = Field(default_factory=list, sa_column=_json(nullable=False))
    subtitles: list = Field(default_factory=list, sa_column=_json(nullable=False))
    captions: dict = Field(default_factory=dict, sa_column=_json(nullable=False))
    platform_uploads: dict = Field(default_factory=dict, sa_column=_json(nullable=False))
    status: str = Field(default="proposed", index=True)  # proposed|ready|approved|rejected|rendering|rendered|render_failed
    needs_rerender: bool = False
    output_path: str | None = None
    generated_by_model: str | None = None
    materials_status: str = "idle"
    materials_error: str | None = None
    materials_pieces: list | None = Field(default=None, sa_column=_json())
    edited_fields: list = Field(default_factory=list, sa_column=_json(nullable=False))
    created_at: datetime = _ts()
    updated_at: datetime = _ts()


class Job(SQLModel, table=True):
    id: str = Field(default_factory=_uuid, primary_key=True)
    type: str  # process|render
    project_id: str | None = Field(default=None, foreign_key=_PROJECT_ID_FK, index=True)
    clip_id: str | None = Field(default=None, foreign_key="clip.id", index=True)
    status: str = Field(default="queued", index=True)  # queued|running|succeeded|failed|cancelled
    stage: str | None = None
    progress: float = 0
    attempts: int = 0
    resume_cursor: dict | None = Field(default=None, sa_column=_json())
    error_code: str | None = None
    error_message: str | None = None
    created_at: datetime = _ts()
    started_at: datetime | None = _ts_opt()
    stage_started_at: datetime | None = _ts_opt()
    last_progress_at: datetime | None = _ts_opt()
    progress_detail: dict | None = Field(default=None, sa_column=_json())
    cancel_requested_at: datetime | None = _ts_opt()
    finished_at: datetime | None = _ts_opt()


class JobStep(SQLModel, table=True):
    __tablename__ = "job_step"

    id: str = Field(default_factory=_uuid, primary_key=True)
    job_id: str = Field(foreign_key="job.id", index=True)
    project_id: str = Field(foreign_key=_PROJECT_ID_FK, index=True)
    stage: str
    seq: int
    key: str
    label: str
    part: int | None = None
    total_parts: int | None = None
    status: str = "running"  # running|done|failed|retried|cached|skipped|cancelled|interrupted
    started_at: datetime = _ts()
    finished_at: datetime | None = _ts_opt()
    activity: str | None = None
    detail: dict | None = Field(default=None, sa_column=_json())


class StyleTemplate(SQLModel, table=True):
    id: str = Field(default_factory=_uuid, primary_key=True)
    name: str = Field(unique=True)
    is_default: bool = False
    style: dict = Field(default_factory=dict, sa_column=_json(nullable=False))
    created_at: datetime = _ts()
    updated_at: datetime = _ts()


class UserStylePreset(SQLModel, table=True):
    __tablename__ = "user_style_preset"

    id: str = Field(default_factory=_uuid, primary_key=True)
    name: str
    name_key: str = Field(unique=True)
    style: dict = Field(default_factory=dict, sa_column=_json(nullable=False))
    created_at: datetime = _ts()
    updated_at: datetime = _ts()


class BumperPreset(SQLModel, table=True):
    """V23b: an intro or outro in the user's collection; ``spec`` is a ``SavedBumper``."""

    __tablename__ = "bumper_preset"
    __table_args__ = (UniqueConstraint("position", "name_key"),)

    id: str = Field(default_factory=_uuid, primary_key=True)
    name: str
    name_key: str
    position: str  # intro|outro
    spec: dict = Field(default_factory=dict, sa_column=_json(nullable=False))
    created_at: datetime = _ts()
    updated_at: datetime = _ts()


class Asset(SQLModel, table=True):
    id: str = Field(default_factory=_uuid, primary_key=True)
    type: str = "logo"
    path: str
    width: int | None = None
    height: int | None = None
    name: str | None = None
    duration_sec: float | None = None
    hidden_at: datetime | None = _ts_opt()
    created_at: datetime = _ts()


class AppSetting(SQLModel, table=True):
    key: str = Field(primary_key=True)
    value: dict = Field(default_factory=dict, sa_column=_json(nullable=False))
