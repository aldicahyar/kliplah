"""AI provider status reporting and TaskLLMRouter construction."""
from collections.abc import Callable
from typing import Any

from app.core.config import Settings
from app.core.errors import AppError
from app.providers.llm import LLMClient, OllamaClient, OpenAICompatClient, TaskLLMRouter
from app.services.settings_store import AI_ROUTING_TASKS, default_ai_routing


def _is_nonempty(val: str | None) -> bool:
    return bool(val and val.strip())


def _is_paid_configured(settings: Settings) -> bool:
    return (
        _is_nonempty(settings.paid_ai_base_url)
        and _is_nonempty(settings.paid_ai_api_key)
        and _is_nonempty(settings.paid_ai_model)
    )


def provider_statuses(settings: Settings) -> list[dict[str, Any]]:
    """Return safe, key-free status metadata for all supported AI providers."""
    return [
        {
            "id": "gemini",
            "label": "Gemini",
            "configured": _is_nonempty(settings.gemini_api_key),
            "model": settings.gemini_model,
            "free_tier_note": "Gratis (AI Studio API key, cocok untuk moments & teks panjang).",
        },
        {
            "id": "groq",
            "label": "Groq",
            "configured": _is_nonempty(settings.groq_api_key),
            "model": settings.groq_model,
            "free_tier_note": "Gratis (8K TPM / 200K TPD; dibatasi maks 12 kalimat/batch; tidak untuk moments).",
        },
        {
            "id": "openrouter",
            "label": "OpenRouter",
            "configured": _is_nonempty(settings.openrouter_api_key),
            "model": settings.openrouter_model,
            "free_tier_note": "Gratis via model openrouter/free.",
        },
        {
            "id": "paid",
            "label": settings.paid_ai_name or "Berbayar Opsional",
            "configured": _is_paid_configured(settings),
            "model": settings.paid_ai_model or "",
            "free_tier_note": "Provider OpenAI-compatible berbayar opsional (sebelum fallback Ollama).",
        },
        {
            "id": "ollama",
            "label": "Ollama (Lokal)",
            "configured": True,
            "model": settings.ollama_model,
            "free_tier_note": "Lokal tanpa batas kuota (fallback terakhir).",
        },
    ]


def _build_provider_client(provider_id: str, settings: Settings, ollama_client: LLMClient | None) -> LLMClient | None:
    if provider_id == "gemini":
        if not _is_nonempty(settings.gemini_api_key):
            return None
        return OpenAICompatClient(
            provider_id="gemini",
            base_url=settings.gemini_base_url,
            api_key=settings.gemini_api_key or "",
            model=settings.gemini_model,
        )
    if provider_id == "groq":
        if not _is_nonempty(settings.groq_api_key):
            return None
        return OpenAICompatClient(
            provider_id="groq",
            base_url=settings.groq_base_url,
            api_key=settings.groq_api_key or "",
            model=settings.groq_model,
            max_batch_sentences=12,
        )
    if provider_id == "openrouter":
        if not _is_nonempty(settings.openrouter_api_key):
            return None
        return OpenAICompatClient(
            provider_id="openrouter",
            base_url=settings.openrouter_base_url,
            api_key=settings.openrouter_api_key or "",
            model=settings.openrouter_model,
        )
    if provider_id == "paid":
        if not _is_paid_configured(settings):
            return None
        return OpenAICompatClient(
            provider_id="paid",
            base_url=settings.paid_ai_base_url or "",
            api_key=settings.paid_ai_api_key or "",
            model=settings.paid_ai_model or "",
        )
    if provider_id == "ollama":
        return ollama_client if ollama_client is not None else OllamaClient(settings.ollama_url, settings.ollama_model)
    raise AppError("VALIDATION", f"Provider tidak dikenal: {provider_id}.", status=422)


def build_task_router(
    task: str,
    settings: Settings,
    routing: dict[str, Any] | None = None,
    *,
    ollama_client: LLMClient | None = None,
    should_abort: Callable[[], bool] | None = None,
) -> TaskLLMRouter:
    """Build an ordered TaskLLMRouter for the requested task."""
    if task not in AI_ROUTING_TASKS:
        raise AppError("VALIDATION", f"Task AI tidak dikenal: {task}.", status=422)

    effective = routing if routing is not None else default_ai_routing()
    chain = list(effective.get(task, default_ai_routing()[task]))
    paid_enabled = bool(effective.get("paid_provider_enabled", False))

    if paid_enabled and _is_paid_configured(settings) and "paid" not in chain:
        if "ollama" in chain:
            idx = chain.index("ollama")
            chain.insert(idx, "paid")
        else:
            chain.append("paid")

    clients: list[LLMClient] = []
    for pid in chain:
        if pid == "paid" and not paid_enabled:
            continue
        if pid == "ollama":
            continue
        client = _build_provider_client(pid, settings, ollama_client)
        if client is not None:
            clients.append(client)

    # Always keep Ollama as the final fallback
    ollama = _build_provider_client("ollama", settings, ollama_client)
    assert ollama is not None
    clients.append(ollama)
    return TaskLLMRouter(clients, should_abort=should_abort)
