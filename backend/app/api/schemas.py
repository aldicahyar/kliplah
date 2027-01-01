"""Pydantic response schemas for OpenAPI generation and route type safety."""
from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, StrictInt, computed_field, field_validator

from app.api.schemas_source import SourceInfoOut
from app.domain.clip_audio import ClipAudio, normalize_audio
from app.domain.bumper import Bumpers, BumperState, bumper_state
from app.domain.cover import CoverSpec, CoverState, cover_state
from app.domain.source_label import source_info
from app.domain.text_marks import TextMark
from app.pipeline.ingest import resolution_class


class ErrorDetailOut(BaseModel):
    code: str
    message: str


class ErrorEnvelopeOut(BaseModel):
    error: ErrorDetailOut


ERROR_RESPONSES: dict[int | str, dict[str, Any]] = {
    400: {"model": ErrorEnvelopeOut},
    404: {"model": ErrorEnvelopeOut},
    409: {"model": ErrorEnvelopeOut},
    422: {"model": ErrorEnvelopeOut},
    500: {"model": ErrorEnvelopeOut},
}


class JobOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    type: str
    project_id: str | None
    clip_id: str | None
    status: str
    stage: str | None
    progress: float
    attempts: int
    resume_cursor: dict[str, Any] | None
    error_code: str | None
    error_message: str | None
    created_at: datetime
    started_at: datetime | None
    stage_started_at: datetime | None
    last_progress_at: datetime | None
    progress_detail: dict[str, Any] | None
    cancel_requested_at: datetime | None = None
    finished_at: datetime | None


class ProjectErrorOut(BaseModel):
    code: str
    message: str


class ClipCountsOut(BaseModel):
    proposed: int
    ready: int
    approved: int
    rendering: int
    rendered: int
    render_failed: int
    rejected: int


class CurrentStepOut(BaseModel):
    stage: str
    label: str
    activity: str | None = None
    part: int | None = None
    total_parts: int | None = None
    eta_sec: float | None = None
    last_update_at: datetime
    tokens: int | None = None
    tok_per_sec: float | None = None


class JobStepOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    job_id: str
    project_id: str
    stage: str
    seq: int
    key: str
    label: str
    part: int | None = None
    total_parts: int | None = None
    status: str
    started_at: datetime
    finished_at: datetime | None = None
    activity: str | None = None
    detail: dict[str, Any] | None = None


class StageStepsOut(BaseModel):
    job_id: str
    steps: list[JobStepOut]
    eta_sec: float | None = None


class ProjectStepsOut(BaseModel):
    stages: dict[str, StageStepsOut]


class ProjectOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    source_type: str
    youtube_url: str | None
    video_id: str | None
    original_filename: str | None
    title: str | None
    channel: str | None
    duration_sec: float | None
    has_heatmap: bool
    content_type: str
    ranges: list[list[float]] | None
    focus_prompt: str | None
    source_language: str | None
    target_language: str
    transcript_source: str
    moment_source: str
    max_clips: int
    min_clip_sec: int
    max_clip_sec: int
    style: dict[str, Any]
    style_template_id: str | None
    facecam_box: dict[str, float] | None
    signals_available: dict[str, Any]
    status: str
    last_completed_stage: str | None
    stage_timings: dict[str, float] | None
    whisper_model: str
    frame_mode: str = "auto"
    clip_aspect: str
    download_max_height: int | None = None
    source_width: int | None = None
    source_height: int | None = None
    source_platform: str | None = Field(default=None, exclude=True)
    source_name: str | None = Field(default=None, exclude=True)
    file_source_platform: str | None = Field(default=None, exclude=True)
    file_source_name: str | None = Field(default=None, exclude=True)

    @computed_field
    @property
    def source(self) -> SourceInfoOut:
        return SourceInfoOut.model_validate(source_info(self))

    @computed_field
    @property
    def source_resolution_class(self) -> int | None:
        if self.source_height is None or self.source_height <= 0:
            return None
        return resolution_class(self.source_width, self.source_height)
    keep_source: bool
    source_deleted_at: datetime | None
    archive_note: dict[str, Any] | None = None
    ai_report: dict[str, Any] | None = None
    last_activity_at: datetime
    first_opened_at: datetime | None
    created_at: datetime
    updated_at: datetime


class ProjectSummaryOut(ProjectOut):
    active_job: JobOut | None
    last_error: ProjectErrorOut | None
    clip_counts: ClipCountsOut
    current_step: CurrentStepOut | None = None


class ProjectCreatedOut(BaseModel):
    project: ProjectOut
    job: JobOut


class ProjectCancelOut(BaseModel):
    project: ProjectOut
    state: Literal["cancelled", "cancelling"]


class ClipBoundsPatchIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    min_clip_sec: StrictInt = Field(ge=1, le=600)  # 10 minutes: far above any short-video platform limit
    max_clip_sec: StrictInt = Field(ge=1, le=600)


class BurnedSubtitlesOut(BaseModel):
    detected: bool
    band_top: float | None
    band_bottom: float | None
    frames_checked: int
    frames_with_text: int
    subtitle_offset_y: int
    suggested_offset_y: int
    overlaps_current: bool


class ApplyFrameModeOut(BaseModel):
    project: ProjectOut
    updated: int
    skipped: int


class ReanalyzeMomentsOut(BaseModel):
    project: ProjectOut
    job: JobOut
    replaceable_clip_count: int


class ProjectRangeOut(BaseModel):
    index: int
    start: float
    end: float


class ProjectDetailOut(BaseModel):
    project: ProjectOut
    active_job: JobOut | None
    ranges: list[ProjectRangeOut]


class ProbeSubtitlePlanOut(BaseModel):
    source: str
    language: str | None
    needs_translation: bool | None


class StageRateOut(BaseModel):
    stage: str
    group: str
    model: str | None = None
    sec_per_min: float
    fixed_sec: float
    samples: int
    source: str
    per_height: int | None = None


class ProbeEstimateOut(BaseModel):
    process_minutes: int
    breakdown: dict[str, int]
    disk_gb: float
    basis: list[StageRateOut] = Field(default_factory=list)


class ProbeResolutionOut(BaseModel):
    height: int
    label: str
    estimated_bytes: int | None = None
    disk_gb: float
    process_minutes: int
    breakdown: dict[str, int]
    basis: list[StageRateOut] = Field(default_factory=list)
    disk_warning: str | None = None


class ProbeOut(BaseModel):
    model_config = ConfigDict(extra="allow")

    title: str
    channel: str | None
    description: str | None = None
    duration: float
    chapters: list[dict[str, Any]]
    has_heatmap: bool
    heatmap_ranges: list[dict[str, Any]] = Field(default_factory=list)
    subtitles: dict[str, list[str]]
    has_live_chat: bool
    transcript_source_auto: str
    source_language_hint: str | None
    subtitle_plan: ProbeSubtitlePlanOut
    translation_engine: str
    estimate: ProbeEstimateOut
    estimated_download_bytes: int | None = None
    resolution_options: list[ProbeResolutionOut] = Field(default_factory=list)
    default_download_height: int = 1080
    warnings: list[str]


FocusSource = Literal[
    "transkrip_manual",
    "transkrip_otomatis",
    "transkrip_terjemahan_youtube",
    "bab",
    "deskripsi",
    "judul",
    "kosong",
]


class SuggestFocusOut(BaseModel):
    suggestions: list[str]
    source: FocusSource
    needs_translation: bool
    language: str | None = None


class SuggestFocusTranslateOut(BaseModel):
    suggestions: list[str]
    translated: bool


class LocalProbeOut(BaseModel):
    filename: str
    title: str
    duration: float
    width: int | None = None
    height: int | None = None
    has_audio: bool
    chapters: list[dict[str, Any]] = Field(default_factory=list)
    upload_token: str | None = None
    ram_warning: str | None = None


class MomentsPartOut(BaseModel):
    part: int
    of: int
    filename: str
    text: str


class MomentsImportOut(BaseModel):
    model_config = ConfigDict(extra="allow")

    imported: list[int]
    missing: list[int]


class TranslationImportOut(BaseModel):
    merged: int
    refreshed: list[str]
    skipped: list[str]


class ClipGroupMemberOut(BaseModel):
    id: str
    aspect: str
    status: str


class ClipGroupOut(BaseModel):
    primary_id: str
    members: list[ClipGroupMemberOut]


class BumperStatesOut(BaseModel):
    intro: BumperState
    outro: BumperState


class ClipOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    project_id: str | None
    kind: str
    aspect: str
    origin: str
    rank: int
    score: int
    llm_score: int | None
    heatmap_bonus: int
    signal_bonus: int
    category: str
    reason: str
    pieces: list[dict[str, Any]]
    layout_segments: list[dict[str, Any]]
    auto_layout_segments: list[dict[str, Any]] | None = None
    style_override: dict[str, Any]
    style: dict[str, Any] | None
    overlays: list[dict[str, Any]]
    effects: list[dict[str, Any]] = Field(default_factory=list)
    audio: ClipAudio = Field(default_factory=ClipAudio)
    hook_text: str
    hook_marks: list[TextMark]
    hook_options: list[str]
    subtitles: list[dict[str, Any]]
    captions: dict[str, Any]
    platform_uploads: dict[str, Any] = Field(default_factory=dict)
    status: str
    needs_rerender: bool
    output_path: str | None
    generated_by_model: str | None = None
    materials_status: str = "idle"
    materials_error: str | None = None
    materials_pieces: list[dict[str, Any]] | None = None
    edited_fields: list[str] = Field(default_factory=list)
    source_label_on: bool
    source_credit_on: bool
    cover: CoverSpec | None
    bumpers: Bumpers | None
    group: ClipGroupOut
    created_at: datetime
    updated_at: datetime

    @field_validator("audio", mode="before")
    @classmethod
    def _complete_audio(cls, value: dict[str, Any] | ClipAudio | None) -> dict[str, Any] | ClipAudio:
        return value if isinstance(value, ClipAudio) else normalize_audio(value)

    @computed_field
    @property
    def materials_stale(self) -> bool:
        return self.materials_pieces is not None and self.materials_pieces != self.pieces

    @computed_field
    @property
    def cover_state(self) -> CoverState:
        return cover_state(self.cover, self.pieces)

    @computed_field
    @property
    def bumper_states(self) -> BumperStatesOut:
        bumpers = self.bumpers or Bumpers()
        return BumperStatesOut(
            intro=bumper_state(bumpers.intro, self.pieces), outro=bumper_state(bumpers.outro, self.pieces))


class QuietPartOut(BaseModel):
    start: float
    end: float


class VoiceLoudnessOut(BaseModel):
    lufs: float | None  # None: no audio track, or silent
    gain_db: float
    quiet: list[QuietPartOut]  # seconds of the clip where its own sound is quiet


class ActiveRenderJobOut(BaseModel):
    id: str
    status: str
    progress: float
    error_code: str | None = None
    error_message: str | None = None
    started_at: datetime | None = None
    last_progress_at: datetime | None = None


class ClipWithStyleOut(ClipOut):
    source: SourceInfoOut | None
    effective_style: dict[str, Any]
    active_render_job: ActiveRenderJobOut | None = None


class ClipPreviewOut(BaseModel):
    state: Literal["running", "ready", "failed", "cancelled"]
    key: str
    window_start: float
    window_end: float
    url: str | None = None
    progress: float | None = None
    message: str | None = None


class ClipPreviewStatusOut(BaseModel):
    state: Literal["running", "ready", "failed", "cancelled"]
    progress: float
    message: str | None = None


class BulkActionOut(BaseModel):
    ok: list[str]
    errors: dict[str, str]


class StyleTemplateOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    name: str
    is_default: bool
    style: dict[str, Any]
    created_at: datetime
    updated_at: datetime


class HealthOut(BaseModel):
    ffmpeg: bool
    ffmpeg_has_libass: bool
    ollama: bool
    ollama_model: bool
    whisper_model: str = "large-v3-turbo"
    whisper_model_cached: bool
    disk_free_gb: float
    ram_free_gb: float | None = None
    ram_required_gb: float | None = None
    ram_warning: str | None = None
    data_dir: str
    db: bool


class StyleSchemaOut(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    schema_doc: dict[str, Any] = Field(alias="schema")
    default: dict[str, Any]


class ProfileItemOut(BaseModel):
    key: str
    label: str
    min_sec: int
    max_sec: int
    default_layouts: list[str]
    criteria: list[str]
    signals: list[str]


class LanguageItemOut(BaseModel):
    code: str
    name_id: str
    name_en: str
    whisper: bool


class LanguagesOut(BaseModel):
    languages: list[LanguageItemOut]
    low_confidence_prob: float


class SettingsOut(BaseModel):
    model_config = ConfigDict(extra="allow")

    moment_source: str
    max_clips: int
    content_type: str
    cookies_browser: str
    encode_threads: int
    range_max_height: int
    default_download_height: int = 1080
    max_upload_gb: int = 8
    frame_mode: str = "auto"
    whisper_model: str = "large-v3-turbo"


class FontItemOut(BaseModel):
    model_config = ConfigDict(extra="allow")

    family: str
    ass_family: str
    bold: bool
    file: str
    license: str
    scripts: list[str]
    fallback: bool
    file_url: str
    ass_em_scale: float


class FontsOut(BaseModel):
    fonts: list[FontItemOut]


class EmojiItemOut(BaseModel):
    model_config = ConfigDict(extra="allow")

    emoji: str
    codepoints: str
    file: str
    file_url: str
    group: str


class EmojiListOut(BaseModel):
    emoji: list[EmojiItemOut]


class SfxItemOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    label: str
    duration_sec: float
    file_url: str
    author: str
    license: str


class SfxListOut(BaseModel):
    sfx: list[SfxItemOut]


class StylePresetOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    name: str
    description: str
    style: dict[str, Any]


class StylePresetsOut(BaseModel):
    presets: list[StylePresetOut]


class AssetOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    type: str
    url: str
    width: int | None = None
    height: int | None = None
    name: str | None = None
    duration_sec: float | None = None
    hidden: bool = False
    created_at: datetime | None = None


class AssetListOut(BaseModel):
    assets: list[AssetOut]


class FacecamDetectOut(BaseModel):
    facecam_box: dict[str, float] | None


class RerenderAllOut(BaseModel):
    queued: list[str]


class PlatformUploadStateOut(BaseModel):
    uploaded: bool
    uploaded_at: str | None = None


class PlatformUploadsOut(BaseModel):
    tiktok: PlatformUploadStateOut
    reels: PlatformUploadStateOut
    shorts: PlatformUploadStateOut


class ClipCrossItemOut(ClipOut):
    source: SourceInfoOut | None
    duration_sec: float
    project_title: str | None = None
    project_content_type: str | None = None
    platform_uploads: PlatformUploadsOut
    active_render_job: ActiveRenderJobOut | None = None


class ClipCrossListOut(BaseModel):
    items: list[ClipCrossItemOut]
    total: int
    total_pages: int
    page: int
    page_size: int
    status_counts: ClipCountsOut


class BulkClipsIn(BaseModel):
    ids: list[str]
    action: Literal["ready", "approve", "reject", "restore", "render"]


class DuplicateClipIn(BaseModel):
    aspect: str


class PlatformUploadPatchIn(BaseModel):
    platform: Literal["tiktok", "reels", "shorts"]
    uploaded: bool
    uploaded_at: str | None = None


class RejectBelowIn(BaseModel):
    min_score: int = Field(ge=0, le=100)
    project_id: str | None = None


class RejectBelowOut(BaseModel):
    rejected_count: int
    skipped_count: int


class CancelRenderOut(BaseModel):
    cancelled: bool


class RenderQueueStatusOut(BaseModel):
    paused: bool
    queued_count: int
    running_count: int
    ready_count: int
    running_clip_id: str | None = None
    avg_render_sec: float | None = None
    sample_count: int
    fallback_min_sec: int = 14
    fallback_max_sec: int = 70


class AiProviderStatusOut(BaseModel):
    id: Literal["gemini", "groq", "openrouter", "paid", "ollama"]
    label: str
    configured: bool
    model: str
    free_tier_note: str


class AiRoutingOut(BaseModel):
    moments: list[str]
    materials: list[str]
    translate: list[str]


class AiProvidersOut(BaseModel):
    providers: list[AiProviderStatusOut]
    routing: AiRoutingOut
    paid_provider_enabled: bool


class AiRoutingIn(BaseModel):
    moments: list[str] | None = None
    materials: list[str] | None = None
    translate: list[str] | None = None
    paid_provider_enabled: bool | None = None


class PlatformLimitEntryOut(BaseModel):
    max_sec: int
    estimated: bool
    note: str


class PlatformLimitEntryIn(BaseModel):
    max_sec: StrictInt = Field(ge=1)
    estimated: bool = False
    note: str = ""


class PlatformLimitsOut(BaseModel):
    tiktok: PlatformLimitEntryOut
    reels: PlatformLimitEntryOut
    shorts: PlatformLimitEntryOut


class PlatformLimitsIn(BaseModel):
    tiktok: PlatformLimitEntryIn | None = None
    reels: PlatformLimitEntryIn | None = None
    shorts: PlatformLimitEntryIn | None = None


# ---------- storage (P-21) ----------

class StorageUsageOut(BaseModel):
    source: int
    proxy: int
    audio: int
    clips: int
    other: int
    total: int


class StorageClipScoreOut(BaseModel):
    status: str
    score: int


class StorageProjectOut(BaseModel):
    id: str
    title: str
    status: str
    source_type: str
    youtube_url: str | None
    original_filename: str | None
    usage: StorageUsageOut
    last_used_at: datetime
    clip_counts: dict[str, int]
    clip_scores: list[StorageClipScoreOut]
    unrendered_count: int
    archive_note: dict[str, Any] | None


class StorageOrphanOut(BaseModel):
    path_name: str
    kind: Literal["projects", "uploads"]
    bytes: int
    modified_at: datetime


class StorageModelsOut(BaseModel):
    ollama: int | None
    whisper: int | None
    face: int | None


class StorageLimitsOut(BaseModel):
    data_max_gb: int
    disk_min_free_gb: int
    archive_after_days: int


class StorageLimitsIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    data_max_gb: StrictInt | None = None
    disk_min_free_gb: StrictInt | None = None
    archive_after_days: StrictInt | None = None


class StorageReportOut(BaseModel):
    data_total_bytes: int
    models: StorageModelsOut
    disk_free_bytes: int
    disk_total_bytes: int
    projects: list[StorageProjectOut]
    orphans: list[StorageOrphanOut]
    limits: StorageLimitsOut
    warnings: list[str]
    archive_suggestions: list[str]


class StorageSummaryOut(BaseModel):
    data_total_bytes: int
    disk_free_bytes: int
    warnings: list[str]


class CleanupOrphansIn(BaseModel):
    names: list[str]


class CleanupFailureOut(BaseModel):
    name: str
    reason: str


class CleanupOut(BaseModel):
    removed: list[str]
    failed: list[CleanupFailureOut]
    freed_bytes: int


class ArchiveOut(BaseModel):
    project: ProjectOut
    freed_bytes: int
    failed: list[str]


class RestoreEstimateOut(BaseModel):
    estimated_download_bytes: int | None
    disk_warning: str | None


class RestoreOut(BaseModel):
    project: ProjectOut
    job: JobOut


class RestoreCancelOut(BaseModel):
    project: ProjectOut
    state: Literal["cancelled", "cancelling"]


class StageRatesOut(BaseModel):
    rates: list[StageRateOut]
    app_whisper_model: str
    app_moment_source: str
    app_max_clips: int


class ActivityActiveOut(BaseModel):
    id: str
    title: str | None = None
    status: str
    stage: str | None = None
    progress: float = 0.0
    progress_detail: dict[str, Any] | None = None
    started_at: datetime | None = None


class ActivityRecentOut(BaseModel):
    id: str
    title: str | None = None
    status: str
    updated_at: datetime


class ActivityOut(BaseModel):
    active: list[ActivityActiveOut]
    recent: list[ActivityRecentOut]


class UserStylePresetOut(BaseModel):
    id: str
    name: str
    style: dict[str, Any] | None
    problem: str | None
    created_at: datetime
    updated_at: datetime


class UserStylePresetsOut(BaseModel):
    presets: list[UserStylePresetOut]


class PersonNameOut(BaseModel):
    name: str
    role: str = ""


class PersonNamesOut(BaseModel):
    names: list[PersonNameOut]
