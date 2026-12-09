import os
from functools import lru_cache
from pathlib import Path

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict

BACKEND_DIR = Path(__file__).resolve().parents[2]
REPO_DIR = BACKEND_DIR.parent
RANGE_MAX_HEIGHTS = (480, 720, 1080)
DEFAULT_RANGE_MAX_HEIGHT = 720
DOWNLOAD_HEIGHTS = (720, 1080, 1440, 2160)
DEFAULT_DOWNLOAD_HEIGHT = 1080


def cpu_count() -> int:
    return max(1, os.cpu_count() or 1)


def default_encode_threads() -> int:
    return max(1, cpu_count() - 2)


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=BACKEND_DIR / ".env", extra="ignore")

    data_dir: Path = Path("./data")
    whisper_model: str = "small"
    ollama_url: str = "http://localhost:11434"
    ollama_model: str = "qwen3:4b"
    max_video_height: int = 1080
    default_moment_source: str = "claude_manual"
    api_host: str = "127.0.0.1"
    api_port: int = 8000

    # Optional external AI providers (one key per provider in backend/.env only)
    gemini_api_key: str | None = Field(default=None, repr=False)
    gemini_model: str = "gemini-2.5-flash"
    gemini_base_url: str = "https://generativelanguage.googleapis.com/v1beta/openai"

    groq_api_key: str | None = Field(default=None, repr=False)
    groq_model: str = "openai/gpt-oss-120b"
    groq_base_url: str = "https://api.groq.com/openai/v1"

    openrouter_api_key: str | None = Field(default=None, repr=False)
    openrouter_model: str = "openrouter/free"
    openrouter_base_url: str = "https://openrouter.ai/api/v1"

    paid_ai_base_url: str | None = None
    paid_ai_api_key: str | None = Field(default=None, repr=False)
    paid_ai_model: str | None = None
    paid_ai_name: str = "Berbayar Opsional"


@lru_cache
def get_settings() -> Settings:
    return Settings()
