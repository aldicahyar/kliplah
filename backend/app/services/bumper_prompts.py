"""Prompts for a video bumper that the user has made elsewhere, kept in the clip's bumper folder (V23b)."""
from pathlib import Path

from sqlalchemy import Engine

from app.core.config import Settings
from app.db.tables import Clip
from app.domain.bumper import Position
from app.domain.render_spec import bumper_dir
from app.pipeline.bumper_prompt import video_prompt, write_video_scene
from app.providers.llm import LLMClient
from app.services.cover_texts import SceneWork, write_scene_file

FAILED = "Prompt video gagal dibuat. Coba lagi."


def prompt_path(clip: Clip, settings: Settings, position: Position) -> Path:
    return bumper_dir(clip, settings) / f"video_prompt_{position}.txt"


def stored_video_prompt(clip: Clip, settings: Settings, position: Position) -> str | None:
    """Only the scene is stored, so the prompt always names the clip's current shape."""
    path = prompt_path(clip, settings, position)
    return video_prompt(path.read_text(encoding="utf-8"), position, clip.aspect) if path.is_file() else None


def write_video_prompt(
    engine: Engine, settings: Settings, clip_id: str, position: Position, *, llm: LLMClient | None = None
) -> None:
    """Describe a shot that suits the clip (background work)."""
    write_scene_file(engine, settings, clip_id, SceneWork(
        ask=lambda words, client: write_video_scene(words, position, client),
        path_of=lambda clip: prompt_path(clip, settings, position), failure=FAILED), llm=llm)
