import json
import logging

import httpx
import pytest
from sqlmodel import Session

from app.core.config import Settings
from app.core.errors import AppError
from app.db.engine import get_engine, init_db
from app.providers.llm import (
    LLMRateLimited,
    LLMTimeout,
    LLMUnavailable,
    OllamaClient,
    OpenAICompatClient,
    TaskLLMRouter,
)
from app.services.ai_providers import build_task_router, provider_statuses
from app.services.settings_store import (
    MOMENT_SOURCES,
    get_ai_routing,
    get_app_settings,
    put_ai_routing,
)


@pytest.fixture
def session(tmp_path):
    eng = get_engine(Settings(_env_file=None, data_dir=tmp_path))
    init_db(eng)
    with Session(eng, expire_on_commit=False) as s:
        yield s


def test_settings_hides_api_keys_in_repr_and_str():
    secret_gemini = "AIza-super-secret-gemini-123"
    secret_groq = "gsk_super_secret_groq_456"
    secret_or = "sk-or-super-secret-789"
    secret_paid = "sk-paid-super-secret-000"
    cfg = Settings(
        _env_file=None,
        gemini_api_key=secret_gemini,
        groq_api_key=secret_groq,
        openrouter_api_key=secret_or,
        paid_ai_api_key=secret_paid,
    )
    rendered = f"{repr(cfg)} {str(cfg)}"
    for secret in (secret_gemini, secret_groq, secret_or, secret_paid):
        assert secret not in rendered
    assert cfg.gemini_api_key == secret_gemini
    assert cfg.groq_api_key == secret_groq
    assert cfg.openrouter_api_key == secret_or
    assert cfg.paid_ai_api_key == secret_paid


def test_openai_compat_client_success_and_request_shape():
    seen = {}
    secret = "secret-test-key-xyz"

    def handler(request: httpx.Request) -> httpx.Response:
        seen["url"] = str(request.url)
        seen["auth"] = request.headers.get("authorization")
        seen["body"] = json.loads(request.content)
        return httpx.Response(
            200,
            json={"choices": [{"message": {"content": '{"ok": true}'}}]},
        )

    client = OpenAICompatClient(
        provider_id="gemini",
        base_url="https://generativelanguage.googleapis.com/v1beta/openai/",
        api_key=secret,
        model="gemini-2.5-flash",
        transport=httpx.MockTransport(handler),
    )
    assert client.model_label == "gemini:gemini-2.5-flash"
    assert secret not in repr(client)
    assert secret not in str(client)

    out = client.complete_json("hello", {"type": "object"})
    assert out == '{"ok": true}'
    assert seen["url"] == "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions"
    assert seen["auth"] == f"Bearer {secret}"
    assert seen["body"]["model"] == "gemini-2.5-flash"
    assert seen["body"]["messages"] == [{"role": "user", "content": "hello"}]
    assert seen["body"]["temperature"] == 0.3
    assert seen["body"]["response_format"] == {"type": "json_object"}


def test_openai_compat_client_error_mapping_never_leaks_key():
    secret = "gsk_very_secret_key_999"

    def make_client(handler):
        return OpenAICompatClient(
            provider_id="groq",
            base_url="https://api.groq.com/openai/v1",
            api_key=secret,
            model="openai/gpt-oss-120b",
            max_batch_sentences=12,
            transport=httpx.MockTransport(handler),
        )

    c429 = make_client(lambda r: httpx.Response(429, json={"error": "rate limit"}))
    with pytest.raises(LLMRateLimited) as exc429:
        c429.complete_json("hi", {})
    assert isinstance(exc429.value, LLMUnavailable)
    assert secret not in str(exc429.value)
    assert "429" in str(exc429.value)

    for code in (401, 403, 404, 500, 503):
        c_err = make_client(lambda r, c=code: httpx.Response(c, text="upstream error"))
        with pytest.raises(LLMUnavailable) as exc_err:
            c_err.complete_json("hi", {})
        assert secret not in str(exc_err.value)
        assert str(code) in str(exc_err.value)

    def timeout_handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout(f"timed out with {secret}", request=request)

    c_timeout = make_client(timeout_handler)
    with pytest.raises(LLMTimeout) as exc_to:
        c_timeout.complete_json("hi", {})
    assert isinstance(exc_to.value, LLMUnavailable)
    assert secret not in str(exc_to.value)

    c_bad_json = make_client(lambda r: httpx.Response(200, text="<html>bad gateway</html>"))
    with pytest.raises(LLMUnavailable) as exc_json:
        c_bad_json.complete_json("hi", {})
    assert secret not in str(exc_json.value)


def test_task_llm_router_fallback_chain_and_last_model(caplog):
    gemini = OpenAICompatClient(
        provider_id="gemini",
        base_url="https://gemini.test/v1",
        api_key="gem-secret-1",
        model="gemini-2.5-flash",
        transport=httpx.MockTransport(lambda r: httpx.Response(429, json={"error": "quota"})),
    )
    paid = OpenAICompatClient(
        provider_id="paid",
        base_url="https://paid.test/v1",
        api_key="paid-secret-2",
        model="gpt-4o-mini",
        transport=httpx.MockTransport(lambda r: httpx.Response(503, text="unavailable")),
    )
    ollama = OllamaClient(
        "http://ollama.test",
        "qwen3:4b",
        transport=httpx.MockTransport(lambda r: httpx.Response(200, json={"response": '{"clips": []}'})),
    )

    router = TaskLLMRouter([gemini, paid, ollama])
    with caplog.at_level(logging.WARNING):
        res = router.complete_json("cari klip", {"type": "object"})

    assert res == '{"clips": []}'
    assert router.last_model == "ollama:qwen3:4b"
    assert "gem-secret-1" not in caplog.text
    assert "paid-secret-2" not in caplog.text


def test_task_llm_router_checks_should_abort_before_each_client():
    from app.worker.cancel import JobCancelled

    calls = []

    class DummyClient:
        model_label = "dummy:1"

        def complete_json(self, prompt: str, schema: dict) -> str:
            calls.append("dummy")
            raise LLMUnavailable("down")

    abort_checks = {"n": 0}

    def should_abort() -> bool:
        abort_checks["n"] += 1
        return abort_checks["n"] >= 2

    router = TaskLLMRouter([DummyClient(), DummyClient()], should_abort=should_abort)
    with pytest.raises(JobCancelled):
        router.complete_json("hi", {})
    assert calls == ["dummy"]
    assert abort_checks["n"] == 2


def test_task_llm_router_respects_groq_max_batch_sentences():
    groq = OpenAICompatClient(
        provider_id="groq",
        base_url="https://groq.test/v1",
        api_key="gsk-key",
        model="openai/gpt-oss-120b",
        max_batch_sentences=12,
        transport=httpx.MockTransport(lambda r: httpx.Response(200, json={"choices": [{"message": {"content": "{}"}}]})),
    )
    ollama = OllamaClient("http://ollama.test", "qwen3:4b")
    router = TaskLLMRouter([groq, ollama])
    assert router.max_batch_sentences == 12


def test_settings_store_moment_sources_and_ai_routing_validation(session):
    assert "api" in MOMENT_SOURCES
    assert set(get_app_settings(session).keys()) == {
        "moment_source",
        "max_clips",
        "content_type",
        "cookies_browser",
        "encode_threads",
        "range_max_height",
        "default_download_height",
        "max_upload_gb",
        "frame_mode",
        "whisper_model",
    }

    default_routing = get_ai_routing(session)
    assert default_routing == {
        "moments": ["gemini", "ollama"],
        "materials": ["groq", "gemini", "ollama"],
        "translate": ["groq", "gemini", "ollama"],
        "paid_provider_enabled": False,
    }

    # Groq is banned from moments
    with pytest.raises(AppError) as exc_groq:
        put_ai_routing(session, {"moments": ["groq", "gemini", "ollama"]})
    assert exc_groq.value.code == "VALIDATION"
    assert exc_groq.value.status == 422

    # Ollama must be last in every chain
    with pytest.raises(AppError) as exc_last:
        put_ai_routing(session, {"translate": ["groq", "ollama", "gemini"]})
    assert exc_last.value.code == "VALIDATION"
    assert exc_last.value.status == 422

    with pytest.raises(AppError) as exc_missing:
        put_ai_routing(session, {"materials": ["groq", "gemini"]})
    assert exc_missing.value.code == "VALIDATION"
    assert exc_missing.value.status == 422

    # Unknown provider rejected
    with pytest.raises(AppError) as exc_unk:
        put_ai_routing(session, {"moments": ["anthropic", "ollama"]})
    assert exc_unk.value.code == "VALIDATION"
    assert exc_unk.value.status == 422

    # Valid update persists
    updated = put_ai_routing(
        session,
        {
            "moments": ["openrouter", "gemini", "ollama"],
            "paid_provider_enabled": True,
        },
    )
    assert updated["moments"] == ["openrouter", "gemini", "ollama"]
    assert updated["paid_provider_enabled"] is True
    assert get_ai_routing(session) == updated


def test_build_task_router_inserts_paid_before_ollama_when_enabled():
    cfg = Settings(
        _env_file=None,
        gemini_api_key="gem-key",
        groq_api_key="groq-key",
        paid_ai_base_url="https://paid.example/v1",
        paid_ai_api_key="paid-key",
        paid_ai_model="gpt-4o-mini",
    )
    routing = {
        "moments": ["gemini", "ollama"],
        "materials": ["groq", "gemini", "ollama"],
        "translate": ["groq", "gemini", "ollama"],
        "paid_provider_enabled": True,
    }
    router = build_task_router("moments", cfg, routing)
    labels = [getattr(c, "model_label", getattr(c, "model", "")) for c in router.clients]
    assert labels == ["gemini:gemini-2.5-flash", "paid:gpt-4o-mini", "ollama:qwen3:4b"]

    mat_router = build_task_router("materials", cfg, routing)
    assert mat_router.max_batch_sentences == 12
    mat_labels = [getattr(c, "model_label", getattr(c, "model", "")) for c in mat_router.clients]
    assert mat_labels == [
        "groq:openai/gpt-oss-120b",
        "gemini:gemini-2.5-flash",
        "paid:gpt-4o-mini",
        "ollama:qwen3:4b",
    ]


def test_provider_statuses_never_leaks_api_keys():
    secrets = ("gem-secret-abc", "groq-secret-def", "or-secret-ghi", "paid-secret-jkl")
    cfg = Settings(
        _env_file=None,
        gemini_api_key=secrets[0],
        groq_api_key=secrets[1],
        openrouter_api_key=secrets[2],
        paid_ai_base_url="https://paid.example/v1",
        paid_ai_api_key=secrets[3],
        paid_ai_model="gpt-4o-mini",
    )
    statuses = provider_statuses(cfg)
    assert [s["id"] for s in statuses] == ["gemini", "groq", "openrouter", "paid", "ollama"]
    assert all(s["configured"] is True for s in statuses)
    serialized = json.dumps(statuses)
    for sec in secrets:
        assert sec not in serialized
    for s in statuses:
        assert "api_key" not in s
