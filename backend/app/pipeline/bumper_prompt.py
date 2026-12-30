"""The prompt for an intro or outro video that is made elsewhere (V23b): the AI describes only the scene."""
from app.domain.bumper import Position
from app.pipeline.cover_texts import write_scene
from app.providers.llm import LLMClient

_RULES = (
    "One continuous shot, 3 to 5 seconds. No text, letters, logos or watermarks. "
    "No people, faces or recognizable persons."
)
_MOVEMENT: dict[Position, str] = {
    "intro": "Starts with clear movement in the first second.",
    "outro": "Calm movement that slows down at the end.",
}
_PART: dict[Position, tuple[str, str]] = {
    "intro": ("opening", "It should make people curious about the clip that follows."),
    "outro": ("ending", "It should feel like a calm end after the clip."),
}


def write_video_scene(clip_text: str, position: Position, llm: LLMClient) -> str | None:
    """A description of the shot, or ``None`` when the AI gives no usable one."""
    part, role = _PART[position]
    return write_scene(clip_text, llm, "write_bumper_video", part=part, role=role)


def video_prompt(scene: str, position: Position, aspect: str) -> str:
    """``scene`` with the rules every video must follow; these never depend on the AI."""
    return f"{' '.join(scene.split()).rstrip('.')}. {_RULES} Aspect ratio {aspect}. {_MOVEMENT[position]}"
