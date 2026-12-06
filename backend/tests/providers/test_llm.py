import json
import time

import httpx
import pytest

from app.providers.llm import LLMOutOfMemory, LLMTimeout, LLMUnavailable, OllamaClient
from app.worker.cancel import JobCancelled


def test_ollama_unavailable_raises():
    c = OllamaClient("http://127.0.0.1:9", "qwen3:4b", timeout=0.5)
    with pytest.raises(LLMUnavailable):
        c.complete_json("hi", {"type": "object"})


def test_ollama_request_body_and_response():
    seen = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["url"] = str(request.url)
        seen["body"] = json.loads(request.content)
        lines = "\n".join([
            json.dumps({"response": '{"ok":', "done": False}),
            json.dumps({"response": " true}", "done": True}),
        ])
        return httpx.Response(200, content=lines.encode("utf-8"))

    schema = {"type": "object"}
    c = OllamaClient("http://ollama", "qwen3:4b", transport=httpx.MockTransport(handler))
    assert c.complete_json("halo", schema) == '{"ok": true}'
    b = seen["body"]
    assert seen["url"] == "http://ollama/api/generate"
    assert b["model"] == "qwen3:4b" and b["prompt"] == "halo" and b["format"] == schema
    assert b["stream"] is True and b["think"] is False
    assert b["options"] == {"temperature": 0.3, "num_ctx": 8192}


def test_ollama_missing_model_is_unavailable():
    c = OllamaClient("http://ollama", "nope:1b",
                     transport=httpx.MockTransport(lambda r: httpx.Response(404, json={"error": "model not found"})))
    with pytest.raises(LLMUnavailable):
        c.complete_json("x", {})


def test_ollama_server_error_is_unavailable():
    # review I6: "model requires more system memory" comes back as HTTP 500
    c = OllamaClient("http://ollama", "qwen3:8b",
                     transport=httpx.MockTransport(lambda r: httpx.Response(500, json={"error": "requires more system memory"})),
                     sleep=lambda sec: None)
    with pytest.raises(LLMUnavailable) as e:
        c.complete_json("x", {})
    assert "memori" in str(e.value)


def test_ollama_non_json_body_returns_empty_text():
    c = OllamaClient("http://ollama", "qwen3:4b",
                     transport=httpx.MockTransport(lambda r: httpx.Response(200, text="<html>proxy</html>")))
    assert c.complete_json("x", {}) == ""


def test_ollama_timeout_raises_llm_timeout():
    def timeout_handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("timed out", request=request)

    c = OllamaClient("http://ollama", "qwen3:4b", transport=httpx.MockTransport(timeout_handler))
    with pytest.raises(LLMTimeout) as exc:
        c.complete_json("x", {})
    assert isinstance(exc.value, LLMUnavailable)


def test_ollama_stream_aborts_on_third_chunk_under_one_second():
    chunks = [
        json.dumps({"response": '{"a":', "done": False}).encode("utf-8") + b"\n",
        json.dumps({"response": " 1,", "done": False}).encode("utf-8") + b"\n",
        json.dumps({"response": ' "b":', "done": False}).encode("utf-8") + b"\n",
        json.dumps({"response": " 2,", "done": False}).encode("utf-8") + b"\n",
        json.dumps({"response": ' "c": 3}', "done": True}).encode("utf-8") + b"\n",
    ]
    state = {"yielded": 0, "closed": False}

    class SlowStream(httpx.SyncByteStream):
        def __iter__(self):
            for chunk in chunks:
                time.sleep(0.05)
                state["yielded"] += 1
                yield chunk

        def close(self):
            state["closed"] = True

    c = OllamaClient(
        "http://ollama",
        "qwen3:4b",
        transport=httpx.MockTransport(lambda r: httpx.Response(200, stream=SlowStream())),
    )

    t0 = time.monotonic()
    with pytest.raises(JobCancelled):
        c.complete_json("x", {}, should_abort=lambda: state["yielded"] >= 3)
    elapsed = time.monotonic() - t0

    assert elapsed < 1.0
    assert state["closed"] is True
    assert state["yielded"] == 3


def test_ollama_stream_aborts_while_waiting_for_first_chunk():
    import threading

    closed = threading.Event()
    calls = {"n": 0}

    class StalledStream(httpx.SyncByteStream):
        def __iter__(self):
            # Simulate CPU prefill stall until close() unblocks it
            closed.wait(timeout=5.0)
            return
            yield b""

        def close(self):
            closed.set()

    c = OllamaClient(
        "http://ollama",
        "qwen3:4b",
        transport=httpx.MockTransport(lambda r: httpx.Response(200, stream=StalledStream())),
    )

    def abort_on_second_poll() -> bool:
        calls["n"] += 1
        return calls["n"] >= 2

    t0 = time.monotonic()
    with pytest.raises(JobCancelled):
        c.complete_json("x", {}, should_abort=abort_on_second_poll)
    elapsed = time.monotonic() - t0

    assert closed.is_set()
    assert elapsed < 1.5


def test_ollama_client_remains_usable_after_watchdog_timeout():
    calls = {"n": 0}

    def handler(request: httpx.Request) -> httpx.Response:
        calls["n"] += 1
        if calls["n"] == 1:
            time.sleep(2.5)
        lines = "\n".join([
            json.dumps({"response": '{"ok":', "done": False}),
            json.dumps({"response": " true}", "done": True}),
        ])
        return httpx.Response(200, content=lines.encode("utf-8"))

    c = OllamaClient(
        "http://ollama",
        "qwen3:4b",
        timeout=1.0,
        transport=httpx.MockTransport(handler),
    )

    with pytest.raises(LLMTimeout):
        c.complete_json("first", {}, should_abort=lambda: False)

    assert c.complete_json("second", {}, should_abort=lambda: False) == '{"ok": true}'


# --- V2 P-20: Ollama out-of-memory is transient: wait, retry, then retry with a smaller context -------------

OOM_BODY = {"error": "llama runner process has terminated: out-of-memory: failed to allocate buffer for kv cache"}


def _ok_stream(text: str = '{"ok": true}') -> httpx.Response:
    return httpx.Response(200, content=json.dumps({"response": text, "done": True}).encode("utf-8"))


def test_ollama_oom_twice_then_success_waits_and_returns_text():
    calls: list[int] = []
    sleeps: list[float] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(json.loads(request.content)["options"]["num_ctx"])
        return httpx.Response(500, json=OOM_BODY) if len(calls) <= 2 else _ok_stream()

    c = OllamaClient("http://ollama", "qwen3:4b", transport=httpx.MockTransport(handler), sleep=sleeps.append)
    assert c.complete_json("x", {}) == '{"ok": true}'
    assert calls == [8192, 8192, 8192]
    assert sleeps == [20, 40]


def test_ollama_oom_after_waits_retries_with_num_ctx_4096_and_keeps_it():
    calls: list[int] = []

    def handler(request: httpx.Request) -> httpx.Response:
        ctx = json.loads(request.content)["options"]["num_ctx"]
        calls.append(ctx)
        return _ok_stream() if ctx == 4096 else httpx.Response(500, json=OOM_BODY)

    c = OllamaClient("http://ollama", "qwen3:4b", transport=httpx.MockTransport(handler), sleep=lambda s: None)
    assert c.complete_json("x", {}) == '{"ok": true}'
    assert calls == [8192, 8192, 8192, 8192, 4096]
    c.complete_json("y", {})
    assert calls[-1] == 4096  # the smaller context sticks for the rest of the job


def test_ollama_oom_always_raises_out_of_memory():
    c = OllamaClient("http://ollama", "qwen3:4b",
                     transport=httpx.MockTransport(lambda r: httpx.Response(500, json=OOM_BODY)),
                     sleep=lambda s: None)
    with pytest.raises(LLMOutOfMemory) as e:
        c.complete_json("x", {})
    assert isinstance(e.value, LLMUnavailable)
    assert "memori" in str(e.value)


def test_ollama_other_500_is_not_retried():
    calls: list[int] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(1)
        return httpx.Response(500, json={"error": "unexpected EOF"})

    c = OllamaClient("http://ollama", "qwen3:4b", transport=httpx.MockTransport(handler), sleep=lambda s: None)
    with pytest.raises(LLMUnavailable) as e:
        c.complete_json("x", {})
    assert not isinstance(e.value, LLMOutOfMemory)
    assert len(calls) == 1


def test_ollama_oom_wait_stops_when_job_is_cancelled():
    flag = {"abort": False}

    def handler(request: httpx.Request) -> httpx.Response:
        flag["abort"] = True  # the user cancels while Ollama is out of memory
        return httpx.Response(500, json=OOM_BODY)

    c = OllamaClient("http://ollama", "qwen3:4b", transport=httpx.MockTransport(handler),
                     should_abort=lambda: flag["abort"])
    t0 = time.monotonic()
    with pytest.raises(JobCancelled):
        c.complete_json("x", {})
    assert time.monotonic() - t0 < 3


def test_stream_listener_receives_cumulative_token_counts():
    lines = "\n".join([
        json.dumps({"response": "a"}),
        json.dumps({"response": ""}),
        json.dumps({"response": "b", "done": True}),
    ])
    c = OllamaClient(
        "http://ollama",
        "qwen3:4b",
        transport=httpx.MockTransport(lambda r: httpx.Response(200, content=lines.encode("utf-8"))),
    )
    seen: list[int] = []
    c.stream_listener = seen.append

    result = c.complete_json("x", {})

    assert result == "ab"
    assert seen == [1, 2]


def test_stream_listener_errors_do_not_break_completion():
    lines = "\n".join([
        json.dumps({"response": "a"}),
        json.dumps({"response": ""}),
        json.dumps({"response": "b", "done": True}),
    ])
    c = OllamaClient(
        "http://ollama",
        "qwen3:4b",
        transport=httpx.MockTransport(lambda r: httpx.Response(200, content=lines.encode("utf-8"))),
    )

    def broken_listener(_count: int) -> None:
        raise RuntimeError("boom")

    c.stream_listener = broken_listener

    assert c.complete_json("x", {}) == "ab"

