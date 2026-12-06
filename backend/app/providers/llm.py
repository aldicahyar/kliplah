from collections.abc import Callable, Sequence
import json
import logging
import threading
import time
from typing import Protocol

import httpx

from app.worker.cancel import JobCancelled

logger = logging.getLogger(__name__)


class LLMUnavailable(Exception):
    """Ollama is not running, unreachable, or the model is not pulled."""


class LLMTimeout(LLMUnavailable):
    """Ollama responded too slowly and a single request exceeded its timeout."""


class LLMRateLimited(LLMUnavailable):
    """Provider returned HTTP 429 rate limit."""


class LLMOutOfMemory(LLMUnavailable):
    """Ollama could not load the model: the machine ran out of memory (V2 P-20)."""


OOM_MARKERS = ("out-of-memory", "out of memory", "system memory", "failed to allocate")
OOM_RETRY_DELAYS = (20.0, 40.0, 80.0)
OOM_FALLBACK_NUM_CTX = 4096
DEFAULT_NUM_CTX = 8192


def _is_oom(text: str) -> bool:
    low = text.lower()
    return any(m in low for m in OOM_MARKERS)


class LLMClient(Protocol):
    def complete_json(self, prompt: str, schema: dict) -> str:
        """Raw model text for a prompt, constrained to a JSON schema."""
        ...


class OllamaClient:
    def __init__(self, url: str, model: str, timeout: float = 600.0,
                 transport: httpx.BaseTransport | None = None,
                 should_abort: Callable[[], bool] | None = None,
                 sleep: Callable[[float], None] | None = None,
                 oom_retry_delays: Sequence[float] = OOM_RETRY_DELAYS):
        self.model = model
        self.num_ctx = DEFAULT_NUM_CTX
        self._sleep = sleep
        self._oom_retry_delays = tuple(oom_retry_delays)
        self._url = url
        self._timeout = timeout
        self._transport = transport
        self._should_abort = should_abort
        self._http = httpx.Client(base_url=url, timeout=timeout, transport=transport)
        self.stream_listener: Callable[[int], None] | None = None

    @property
    def model_label(self) -> str:
        return f"ollama:{self.model}"

    def _wait(self, sec: float, abort_fn: Callable[[], bool] | None) -> None:
        """Sleep `sec`, waking early (JobCancelled) when the job is cancelled."""
        if self._sleep is not None:
            self._sleep(sec)
            if abort_fn is not None and abort_fn():
                raise JobCancelled("Dibatalkan pengguna")
            return
        end = time.monotonic() + sec
        while True:
            if abort_fn is not None and abort_fn():
                raise JobCancelled("Dibatalkan pengguna")
            left = end - time.monotonic()
            if left <= 0:
                return
            time.sleep(min(0.5, left))

    def complete_json(self, prompt: str, schema: dict, *,
                      should_abort: Callable[[], bool] | None = None) -> str:
        """Model text; an out-of-memory load is retried after waits, then once with a smaller context."""
        abort_fn = should_abort if should_abort is not None else self._should_abort
        delays = list(self._oom_retry_delays)
        while True:
            try:
                return self._complete_once(prompt, schema, abort_fn)
            except LLMOutOfMemory as e:
                if delays:
                    delay = delays.pop(0)
                    logger.warning("Ollama kehabisan memori; coba lagi dalam %.0f dtk (num_ctx %d).",
                                   delay, self.num_ctx)
                    self._wait(delay, abort_fn)
                    continue
                if self.num_ctx > OOM_FALLBACK_NUM_CTX:
                    logger.warning("Ollama tetap kehabisan memori; coba lagi dengan num_ctx %d.", OOM_FALLBACK_NUM_CTX)
                    self.num_ctx = OOM_FALLBACK_NUM_CTX
                    continue
                raise LLMOutOfMemory(
                    f"Ollama kehabisan memori saat memuat {self.model} (sudah dicoba ulang dan dengan konteks "
                    f"{OOM_FALLBACK_NUM_CTX}). Tutup aplikasi lain lalu cari momen ulang."
                ) from e

    def _complete_once(self, prompt: str, schema: dict, abort_fn: Callable[[], bool] | None) -> str:
        if abort_fn is not None and abort_fn():
            raise JobCancelled("Dibatalkan pengguna")

        body = {"model": self.model, "prompt": prompt, "format": schema, "stream": True, "think": False,
                "options": {"temperature": 0.3, "num_ctx": self.num_ctx}}
        deadline = (time.monotonic() + self._timeout) if self._timeout is not None else None
        aborted = threading.Event()
        timed_out = threading.Event()
        stop_watch = threading.Event()
        resp_ref: list[httpx.Response | None] = [None]
        parts: list[str] = []
        token_count = 0

        def _close_active() -> None:
            r_cur = resp_ref[0]
            if r_cur is not None:
                try:
                    r_cur.close()
                except Exception:
                    pass
            try:
                self._http.close()
            except Exception:
                pass

        watch_thread: threading.Thread | None = None
        if abort_fn is not None:
            def _watch() -> None:
                while not stop_watch.wait(0.4):
                    if abort_fn():
                        aborted.set()
                        _close_active()
                        return
                    if deadline is not None and time.monotonic() > deadline:
                        timed_out.set()
                        _close_active()
                        return

            watch_thread = threading.Thread(target=_watch, daemon=True)
            watch_thread.start()

        try:
            with self._http.stream("POST", "/api/generate", json=body) as r:
                resp_ref[0] = r
                if aborted.is_set() or (abort_fn is not None and abort_fn()):
                    aborted.set()
                    raise JobCancelled("Dibatalkan pengguna")
                if r.status_code == 404:
                    raise LLMUnavailable(f"Model {self.model} belum diunduh (jalankan: ollama pull {self.model}).")
                if r.status_code >= 500:
                    r.read()
                    if _is_oom(r.text):
                        raise LLMOutOfMemory(f"Ollama kehabisan memori (HTTP {r.status_code}): {r.text[:200]}")
                    raise LLMUnavailable(f"Ollama error {r.status_code}: {r.text[:200]}")
                r.raise_for_status()

                for line in r.iter_lines():
                    if aborted.is_set() or (abort_fn is not None and abort_fn()):
                        aborted.set()
                        break
                    if timed_out.is_set() or (deadline is not None and time.monotonic() > deadline):
                        timed_out.set()
                        break
                    if not line.strip():
                        continue
                    try:
                        chunk = json.loads(line)
                    except ValueError:
                        return ""  # treated by callers as an invalid reply and retried
                    if isinstance(chunk, dict):
                        part = chunk.get("response", "")
                        if isinstance(part, str):
                            parts.append(part)
                            if part:
                                token_count += 1
                                if self.stream_listener is not None:
                                    try:
                                        self.stream_listener(token_count)
                                    except Exception as exc:
                                        logger.debug("stream_listener gagal: %s", exc)
                        if chunk.get("done"):
                            break
        except JobCancelled:
            raise
        except httpx.TimeoutException as e:
            if aborted.is_set():
                raise JobCancelled("Dibatalkan pengguna") from e
            raise LLMTimeout(f"Ollama melewati batas waktu respons: {e}") from e
        except httpx.TransportError as e:
            if aborted.is_set():
                raise JobCancelled("Dibatalkan pengguna") from e
            if timed_out.is_set():
                raise LLMTimeout(f"Ollama melewati batas waktu respons: {e}") from e
            raise LLMUnavailable(f"Ollama tidak bisa dihubungi: {e}") from e
        except httpx.StreamClosed as e:
            if aborted.is_set():
                raise JobCancelled("Dibatalkan pengguna") from e
            if timed_out.is_set():
                raise LLMTimeout("Ollama melewati batas waktu respons.") from e
            raise LLMUnavailable(f"Aliran respons Ollama terputus: {e}") from e
        finally:
            stop_watch.set()
            if watch_thread is not None:
                watch_thread.join(timeout=1.0)
            if self._http.is_closed:
                self._http = httpx.Client(
                    base_url=self._url,
                    timeout=self._timeout,
                    transport=self._transport,
                )

        if aborted.is_set():
            raise JobCancelled("Dibatalkan pengguna")
        if timed_out.is_set():
            raise LLMTimeout("Ollama melewati batas waktu respons.")
        return "".join(parts)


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

    def __init__(self, clients: Sequence[LLMClient], *, should_abort: Callable[[], bool] | None = None):
        if not clients:
            raise ValueError("TaskLLMRouter requires at least one client.")
        self.clients = list(clients)
        self._should_abort = should_abort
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
            if self._should_abort is not None and self._should_abort():
                raise JobCancelled("Dibatalkan pengguna")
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
