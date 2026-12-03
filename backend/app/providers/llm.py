from collections.abc import Sequence
import logging
from typing import Protocol

import httpx

logger = logging.getLogger(__name__)


class LLMUnavailable(Exception):
    """Ollama is not running, unreachable, or the model is not pulled."""


class LLMTimeout(LLMUnavailable):
    """Ollama responded too slowly and a single request exceeded its timeout."""


class LLMRateLimited(LLMUnavailable):
    """Provider returned HTTP 429 rate limit."""


class LLMClient(Protocol):
    def complete_json(self, prompt: str, schema: dict) -> str:
        """Raw model text for a prompt, constrained to a JSON schema."""
        ...


class OllamaClient:
    def __init__(self, url: str, model: str, timeout: float = 600.0,
                 transport: httpx.BaseTransport | None = None):
        self.model = model
        self._http = httpx.Client(base_url=url, timeout=timeout, transport=transport)

    @property
    def model_label(self) -> str:
        return f"ollama:{self.model}"

    def complete_json(self, prompt: str, schema: dict) -> str:
        body = {"model": self.model, "prompt": prompt, "format": schema, "stream": False, "think": False,
                "options": {"temperature": 0.3, "num_ctx": 8192}}
        try:
            r = self._http.post("/api/generate", json=body)
        except httpx.TimeoutException as e:
            raise LLMTimeout(f"Ollama melewati batas waktu respons: {e}") from e
        except httpx.TransportError as e:
            raise LLMUnavailable(f"Ollama tidak bisa dihubungi: {e}") from e
        if r.status_code == 404:
            raise LLMUnavailable(f"Model {self.model} belum diunduh (jalankan: ollama pull {self.model}).")
        if r.status_code >= 500:
            raise LLMUnavailable(f"Ollama error {r.status_code}: {r.text[:200]}")
        r.raise_for_status()
        try:
            return r.json().get("response", "")
        except ValueError:
            return ""  # treated by callers as an invalid reply and retried


class OpenAICompatClient:
    """OpenAI-compatible chat/completions client for external AI providers."""

    def __init__(
        self,
        provider_id: str,
        base_url: str,
        api_key: str,
        model: str,
        timeout: float = 60.0,
        max_batch_sentences: int | None = None,
        transport: httpx.BaseTransport | None = None,
    ):
        self.provider_id = provider_id
        self.base_url = base_url.rstrip("/")
        self._api_key = api_key
        self.model = model
        self.max_batch_sentences = max_batch_sentences
        self._http = httpx.Client(timeout=timeout, transport=transport)

    @property
    def model_label(self) -> str:
        return f"{self.provider_id}:{self.model}"

    def __repr__(self) -> str:
        return f"OpenAICompatClient(provider_id={self.provider_id!r}, model={self.model!r})"

    def complete_json(self, prompt: str, schema: dict) -> str:
        url = f"{self.base_url}/chat/completions"
        headers = {"Authorization": f"Bearer {self._api_key}"}
        body: dict[str, object] = {
            "model": self.model,
            "messages": [{"role": "user", "content": prompt}],
            "temperature": 0.3,
            "response_format": {"type": "json_object"},
        }
        try:
            r = self._http.post(url, headers=headers, json=body)
        except httpx.TimeoutException as e:
            raise LLMTimeout(f"{self.provider_id} melewati batas waktu respons.") from e
        except httpx.HTTPError as e:
            raise LLMUnavailable(f"{self.provider_id} gagal dihubungi ({type(e).__name__}).") from e

        if r.status_code == 429:
            raise LLMRateLimited(f"{self.provider_id} terkena batas laju (HTTP 429).")
        if r.status_code >= 400:
            raise LLMUnavailable(f"{self.provider_id} gagal dengan status HTTP {r.status_code}.")

        try:
            payload = r.json()
            content = payload["choices"][0]["message"]["content"]
        except (ValueError, KeyError, IndexError, TypeError) as e:
            raise LLMUnavailable(f"{self.provider_id} mengembalikan format respons tidak valid.") from e
        return content if isinstance(content, str) else ""


class TaskLLMRouter:
    """Ordered fallback router across configured LLM clients."""

    def __init__(self, clients: Sequence[LLMClient]):
        if not clients:
            raise ValueError("TaskLLMRouter requires at least one client.")
        self.clients = list(clients)
        self.last_model: str | None = None

    @property
    def model(self) -> str:
        if self.last_model:
            return self.last_model
        first = self.clients[0]
        return str(getattr(first, "model_label", None) or getattr(first, "model", "router"))

    @property
    def max_batch_sentences(self) -> int | None:
        caps = [
            cap for c in self.clients
            if (cap := getattr(c, "max_batch_sentences", None)) is not None
        ]
        return min(caps) if caps else None

    def complete_json(self, prompt: str, schema: dict) -> str:
        last_err: LLMUnavailable | None = None
        for client in self.clients:
            label = str(
                getattr(client, "model_label", None)
                or getattr(client, "provider_id", None)
                or getattr(client, "model", "llm")
            )
            try:
                out = client.complete_json(prompt, schema)
            except LLMUnavailable as exc:
                last_err = exc
                logger.warning("LLM provider %s failed (%s): %s", label, type(exc).__name__, exc)
                continue
            self.last_model = str(getattr(client, "model_label", None) or getattr(client, "model", label))
            return out
        assert last_err is not None
        raise last_err
