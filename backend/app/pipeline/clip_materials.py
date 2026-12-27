"""Hooks and platform captions for a chosen clip: from the LLM, a checkpoint, an external reply, or defaults."""
import json
import logging
import re
from functools import lru_cache
from pathlib import Path

from pydantic import ValidationError

from app.core.fs import atomic_write_json, read_json
from app.core.models import Candidate, Materials, PlatformCaption, Transcript
from app.core.steps import StepHandle
from app.pipeline.llm_json import MATERIALS_SCHEMA, ask_json, effective_model, model_name, render_prompt
from app.providers.llm import LLMClient, LLMUnavailable

log = logging.getLogger(__name__)

PROFANITY_PATH = Path(__file__).resolve().parents[1] / "data" / "profanity_id_en.json"
FALLBACK_MODEL = "fallback:no_ai"


def span_text(t: Transcript, s: int, e: int) -> str:
    return " ".join(x.text for x in t.sentences[s: e + 1])


def load_profanity_words(path: Path = PROFANITY_PATH) -> list[str]:
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    words = data if isinstance(data, list) else data.get("words", [])
    return [str(w).strip().lower() for w in words if str(w).strip()]


@lru_cache(maxsize=8)
def _profanity_regex(words: tuple[str, ...]) -> re.Pattern[str]:
    escaped = "|".join(re.escape(w) for w in sorted(words, key=len, reverse=True))
    return re.compile(rf"\b({escaped})\b", re.IGNORECASE)


def censor_profanity(text: str, words: list[str] | None = None) -> str:
    """Replace whole-word profanity with first letter + '*' (e.g., 'fuck' -> 'f***')."""
    if not text:
        return text
    vocab = tuple(w.lower() for w in (load_profanity_words() if words is None else words) if w)
    if not vocab:
        return text
    return _profanity_regex(vocab).sub(lambda m: m.group(0)[0] + "*" * (len(m.group(0)) - 1), text)


def normalize_hooks(raw: list) -> list[str]:
    """Keep up to 3 distinct, non-empty, censored hooks trimmed to at most 8 words each."""
    if not isinstance(raw, list):
        return []
    out: list[str] = []
    seen: set[str] = set()
    for item in raw:
        if not isinstance(item, str):
            continue
        words = item.split()[:8]
        if not words:
            continue
        cleaned = censor_profanity(" ".join(words))
        key = cleaned.casefold()
        if key in seen:
            continue
        seen.add(key)
        out.append(cleaned)
        if len(out) == 3:
            break
    return out


def _extract_hook_options(data: dict, fallback: str = "") -> list[str]:
    """Read normalized `hooks` array when non-empty, else fall back to legacy `hook` or `fallback`."""
    raw_hooks = data.get("hooks") if isinstance(data, dict) else None
    opts = normalize_hooks(raw_hooks) if isinstance(raw_hooks, list) else []
    if not opts:
        legacy = data.get("hook") if isinstance(data, dict) else None
        candidate = legacy if isinstance(legacy, str) and legacy.strip() else fallback
        if candidate:
            opts = normalize_hooks([candidate])
    return opts


def _default_materials(t: Transcript, c: Candidate) -> Materials:
    hook = censor_profanity(" ".join(span_text(t, c.start_sentence, c.end_sentence).split()[:8]).rstrip(".,"))
    empty = PlatformCaption(title="", caption="", hashtags=[])
    return Materials(hook=hook, hook_options=[hook] if hook else [], tiktok=empty, reels=empty, shorts=empty)


def generate_materials_from_text(clip_text: str, llm: LLMClient) -> Materials | None:
    """Ask `llm` for hook alternatives and platform captions for `clip_text`, or None if invalid."""
    prompt = render_prompt("write_materials", clip_text_json=json.dumps(clip_text, ensure_ascii=False))
    data = ask_json(llm, prompt, MATERIALS_SCHEMA, attempts=2)
    if data is None:
        return None
    opts = _extract_hook_options(data)
    if not opts:
        log.warning("materials JSON did not match schema; using defaults")
        return None
    try:
        caps = {p: PlatformCaption.model_validate(data.get(p)) for p in ("tiktok", "reels", "shorts")}
    except ValidationError:
        log.warning("materials JSON did not match schema; using defaults")
        return None
    return Materials(hook=opts[0], hook_options=opts, **caps)


def _llm_materials(c: Candidate, t: Transcript, llm: LLMClient) -> Materials | None:
    """Materials from the LLM, or None when it never produced valid ones."""
    return generate_materials_from_text(span_text(t, c.start_sentence, c.end_sentence), llm)


def write_materials(c: Candidate, t: Transcript, llm: LLMClient) -> Materials:
    return _llm_materials(c, t, llm) or _default_materials(t, c)


def external_clip_materials(t: Transcript, c: Candidate, r: dict) -> tuple[Candidate, Materials]:
    default = _default_materials(t, c)
    caps = {}
    for p in ("tiktok", "reels", "shorts"):
        try:
            caps[p] = PlatformCaption.model_validate(r.get(p))
        except ValidationError:
            caps[p] = default.tiktok
    opts = _extract_hook_options(r, fallback=c.hook or default.hook)
    hook = opts[0] if opts else ""
    return c.model_copy(update={"hook": hook}), Materials(hook=hook, hook_options=opts, **caps)


def _load_or_generate_clip_materials(
    c: Candidate,
    t: Transcript,
    mat_llm: LLMClient,
    checkpoint_dir: Path,
) -> tuple[Materials, str | None, str]:
    ck = checkpoint_dir / f"materials_{model_name(mat_llm)}_{c.start_sentence}_{c.end_sentence}.json"
    cached = read_json(ck)
    if cached is not None:
        m = Materials.model_validate(cached)
        m = m.model_copy(update={
            "hook": censor_profanity(m.hook),
            "hook_options": normalize_hooks(m.hook_options) if m.hook_options else [],
        })
        return m, effective_model(mat_llm), "cached"
    try:
        m = _llm_materials(c, t, mat_llm)
    except LLMUnavailable:
        m = None
    if m is None:
        # Not cached so a later run retries the LLM.
        return _default_materials(t, c), None, "fallback"
    atomic_write_json(ck, m.model_dump())
    return m, effective_model(mat_llm), "done"


def build_clip_materials(
    c: Candidate,
    t: Transcript,
    mat_llm: LLMClient,
    checkpoint_dir: Path,
    llm_ok: bool,
    moments_model: str,
    mat_h: StepHandle,
) -> tuple[Candidate, Materials]:
    if c.no_ai or not llm_ok:
        mat_h.end("done", fallback=True)
        return c.model_copy(update={"generated_by_model": FALLBACK_MODEL}), _default_materials(t, c)
    m, mat_model, status = _load_or_generate_clip_materials(c, t, mat_llm, checkpoint_dir)
    gen_model = moments_model if mat_model is None or mat_model == moments_model else f"{moments_model} / {mat_model}"
    clean_hook = censor_profanity(m.hook or c.hook)
    hook_options = m.hook_options or ([clean_hook] if clean_hook else [])
    if clean_hook != m.hook or hook_options != m.hook_options:
        m = m.model_copy(update={"hook": clean_hook, "hook_options": hook_options})
    if status == "fallback":
        mat_h.end("done", fallback=True)
    else:
        mat_h.end(status)
    return c.model_copy(update={"hook": clean_hook, "generated_by_model": gen_model}), m
