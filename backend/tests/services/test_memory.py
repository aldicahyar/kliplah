from app.core.config import Settings
from app.services import memory


def test_turbo_ram_estimate():
    assert memory.estimate_whisper_ram_gb("large-v3-turbo") == 2.0


def test_required_ram_uses_given_model():
    settings = Settings(_env_file=None, ollama_model="qwen3:0.6b", whisper_model="small")
    # Default uses settings.whisper_model ("small" -> 1.0) vs qwen3:0.6b (2.0) -> let's use smaller or check turbo
    assert memory.required_ram_gb(settings, "large-v3-turbo") >= 2.0
    settings_tiny_llm = Settings(_env_file=None, ollama_model="tiny:0.5b", whisper_model="small")
    assert memory.required_ram_gb(settings_tiny_llm) == 2.0
    assert memory.required_ram_gb(settings_tiny_llm, "medium") == 2.5
