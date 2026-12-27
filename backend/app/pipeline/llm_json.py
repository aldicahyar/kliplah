"""Turning small-model output into trustworthy data, plus prompt templates."""
import json
import re
from pathlib import Path

from app.core.models import CATEGORIES
from app.providers.llm import LLMClient

RETRY_SUFFIX = "\n\nRespond with JSON only. No explanations, no markdown."
PROMPTS_DIR = Path(__file__).resolve().parents[2] / "prompts"
_FENCE = re.compile(r"^```(?:json)?\s*|\s*```$", re.MULTILINE)
_FENCE_BLOCK = re.compile(r"```(?:json)?\s*(.*?)```", re.DOTALL | re.IGNORECASE)

_CAPTION = {"type": "object", "properties": {"title": {"type": "string"}, "caption": {"type": "string"},
                                             "hashtags": {"type": "array", "items": {"type": "string"}}},
            "required": ["title", "caption", "hashtags"]}

FIND_MOMENTS_SCHEMA = {
    "type": "object",
    "properties": {"candidates": {"type": "array", "items": {
        "type": "object",
        "properties": {"start_sentence": {"type": "integer"}, "end_sentence": {"type": "integer"},
                       "score": {"type": "integer"}, "category": {"type": "string", "enum": list(CATEGORIES)},
                       "reason": {"type": "string"}, "hook": {"type": "string"}},
        "required": ["start_sentence", "end_sentence", "score", "category", "reason", "hook"]}}},
    "required": ["candidates"],
}

MATERIALS_SCHEMA = {
    "type": "object",
    "properties": {
        "hooks": {"type": "array", "items": {"type": "string"}},
        "tiktok": _CAPTION,
        "reels": _CAPTION,
        "shorts": _CAPTION,
    },
    "required": ["hooks", "tiktok", "reels", "shorts"],
}


def parse_llm_json(text: str) -> dict | None:
    if not isinstance(text, str):
        return None
    candidates = [text, _FENCE.sub("", text.strip())]
    candidates.extend(m.group(1).strip() for m in _FENCE_BLOCK.finditer(text))
    for attempt in candidates:
        try:
            v = json.loads(attempt)
            return v if isinstance(v, dict) else None
        except (json.JSONDecodeError, TypeError):
            pass
    decoder = json.JSONDecoder()
    a = text.find("{")
    if a != -1:
        try:
            v, _ = decoder.raw_decode(text, a)
            if isinstance(v, dict):
                return v
        except json.JSONDecodeError:
            pass
        b = text.rfind("}")
        if b > a:
            try:
                v = json.loads(text[a: b + 1])
                return v if isinstance(v, dict) else None
            except json.JSONDecodeError:
                return None
    return None


def coerce_candidate(raw: dict, n_sentences: int, offset: int) -> dict | None:
    try:
        s = int(raw["start_sentence"]) + offset
        e = int(raw["end_sentence"]) + offset
        score = int(float(raw.get("score", 0)))
    except (KeyError, TypeError, ValueError):
        return None
    s = min(max(s, 0), n_sentences - 1)
    e = min(max(e, 0), n_sentences - 1)
    if e < s:
        return None
    cat = raw.get("category")
    return {"start_sentence": s, "end_sentence": e, "score": min(max(score, 0), 100),
            "category": cat if cat in CATEGORIES else None,
            "reason": str(raw.get("reason") or "").strip(), "hook": str(raw.get("hook") or "").strip()}


def render_prompt(name: str, **values) -> str:
    text = (PROMPTS_DIR / f"{name}.md").read_text(encoding="utf-8")
    defaults = {"criteria": "", "focus": "", "language_note": "", "lines_field": "", "translation_note": ""}
    for k, v in {**defaults, **values}.items():
        text = text.replace("{{" + k + "}}", str(v))
    return text


def ask_json(llm: LLMClient, prompt: str, schema: dict, attempts: int) -> dict | None:
    for i in range(attempts):
        data = parse_llm_json(llm.complete_json(prompt + (RETRY_SUFFIX if i else ""), schema))
        if data is not None:
            return data
    return None


def model_name(llm: LLMClient) -> str:
    return str(getattr(llm, "model", "llm")).replace(":", "-").replace("/", "-")


def effective_model(llm: LLMClient | None) -> str:
    return str(
        getattr(llm, "last_model", None)
        or getattr(llm, "model_label", None)
        or getattr(llm, "model", None)
        or "llm"
    )
