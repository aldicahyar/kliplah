"""Shared data shapes for the pipeline."""
from typing import Literal

from pydantic import BaseModel

from app.domain.style import CaptionAnimation


class Word(BaseModel):
    w: str
    start: float
    end: float
    approx: bool = False  # True when timing is interpolated (subtitle without per-word times)
    prob: float | None = None


class Sentence(BaseModel):
    i: int
    start: float
    end: float
    text: str
    word_range: tuple[int, int]  # half-open [a, b)


class Transcript(BaseModel):
    language: str
    duration: float
    words: list[Word]
    sentences: list[Sentence]


class HeatPoint(BaseModel):
    start: float
    end: float
    value: float


class VideoMeta(BaseModel):
    source_type: Literal["youtube", "upload"]
    project_id: str
    title: str
    channel: str | None = None
    duration: float
    video_id: str | None = None
    heatmap: list[HeatPoint] = []
    ranges: list[dict] = []  # {"index": int, "start": float, "end": float, "file": str}
    chapters: list[dict] = []  # {"start", "end", "title"}
    subtitles: dict = {}  # {"manual": [lang...], "auto": [lang...]}
    has_live_chat: bool = False
    transcript_source: str | None = None  # source actually used
    language: str | None = None  # hint from yt-dlp info["language"], normalized
    source_language: str | None = None  # transcript language actually used
    estimated_bytes: int | None = None
    resolution_options: list[dict] = []  # V3 R-15: [{"height", "label", "estimated_bytes"}]
    description: str | None = None  # V3 R-14: truncated video description for focus suggestions
    file_source_platform: str | None = None  # V21: where an uploaded file came from, read from its tags
    file_source_name: str | None = None


class Window(BaseModel):
    index: int
    start_sentence: int
    end_sentence: int  # inclusive


CATEGORIES = ("hook", "emotional_peak", "hot_take", "revelation", "conflict",
              "quotable", "story_peak", "practical_value")


class Candidate(BaseModel):
    start_sentence: int
    end_sentence: int
    start: float
    end: float
    llm_score: int | None
    category: str | None
    reason: str
    hook: str
    heatmap_bonus: int = 0
    signal_bonus: int = 0
    score: int = 0
    no_ai: bool = False
    generated_by_model: str | None = None


class PlatformCaption(BaseModel):
    title: str
    caption: str
    hashtags: list[str]


class Materials(BaseModel):
    hook: str
    hook_options: list[str] = []
    tiktok: PlatformCaption
    reels: PlatformCaption
    shorts: PlatformCaption


class SubtitleLine(BaseModel):
    id: int
    start: float
    end: float
    text: str
    words: list[Word]
    edited: bool = False
    original: str | None = None
    animation: CaptionAnimation | None = None
    language: str | None = None  # language of ``text``; None = unknown
    marks: list[int] = []  # V25a: keyword positions in ``text``
    color: str | None = None
    keywords_before: int = 0  # keywords in earlier lines; picks the rotating box colour


class ReframeSegment(BaseModel):
    start: float
    end: float
    mode: Literal["track", "wide", "general"]
    x: float
    zoom: float = 1.0
    user_override: bool = False


class ClipPlan(BaseModel):
    id: str
    rank: int
    candidate: Candidate
    materials: Materials
    subtitles: list[SubtitleLine]
    reframe_segments: list[ReframeSegment]
    layout: Literal["face_crop", "fit_blur"]
    caption_preset: Literal["klasik", "sorot_kata"] = "klasik"
    hook_duration_sec: float = 3.0
