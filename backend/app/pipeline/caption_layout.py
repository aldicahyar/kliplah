"""Shared font metrics, word timing normalization, and line breaking (V15a)."""
from __future__ import annotations

import json
from dataclasses import dataclass
from functools import lru_cache

from app.core.config import REPO_DIR
from app.core.models import SubtitleLine
from app.domain.subtitle_words import tokenize_text
from app.pipeline.words import NO_SPACE_LANGUAGES, _base_language, _is_wide_codepoint

METRICS_PATH = REPO_DIR / "shared" / "font_metrics.json"
CAPTION_MAX_WIDTH = 1080.0 - 2 * 60.0


@lru_cache
def _load_metrics() -> dict[str, dict]:
    return json.loads(METRICS_PATH.read_text(encoding="utf-8"))


def font_metrics(family: str) -> dict:
    """Return exported metrics dict for ``family``, falling back to Montserrat ExtraBold if unknown."""
    metrics = _load_metrics()
    return metrics.get(family) or metrics["Montserrat ExtraBold"]


@dataclass(frozen=True)
class TimedWord:
    text: str
    start: float
    end: float


def glue_for_language(language: str | None) -> str:
    """Return word separator for ``language`` (empty for CJK/Thai, space otherwise)."""
    return "" if _base_language(language) in NO_SPACE_LANGUAGES else " "


def effective_words(line: SubtitleLine, language: str | None = None) -> list[TimedWord]:
    """Return timed words for ``line``, spreading evenly across ``[start, end]`` when per-word timings are absent."""
    if line.words and not line.edited:
        return [TimedWord(text=w.w, start=float(w.start), end=float(w.end)) for w in line.words]
    tokens = tokenize_text(line.text, language)
    if not tokens:
        return []
    n = len(tokens)
    start = float(line.start)
    end = float(line.end)
    step = (end - start) / n
    return [
        TimedWord(
            text=tok,
            start=start + i * step,
            end=end if i == n - 1 else start + (i + 1) * step,
        )
        for i, tok in enumerate(tokens)
    ]


def _char_advance(ch: str, advances: dict[str, int], units_per_em: int) -> int:
    cp = ord(ch)
    adv = advances.get(str(cp))
    if adv is not None:
        return adv
    if _is_wide_codepoint(cp) or cp >= 0x1F000:
        return units_per_em
    return round(0.55 * units_per_em)


def text_width(text: str, family: str, size: int | float) -> float:
    """Return measured pixel width on the 1080x1920 canvas for ``text`` at ASS ``size``.

    Scale is ``(size / units_per_em) * ass_em_scale``, matching libass's ``Fontsize``
    scaling where ``ass_em_scale = units_per_em / (ascender - descender)``.
    """
    m = font_metrics(family)
    upm = int(m["units_per_em"])
    advances = m["advances"]
    scale = (float(size) / upm) * float(m["ass_em_scale"])
    total = sum(_char_advance(ch, advances, upm) for ch in text)
    return total * scale


def line_height(family: str, size: int | float) -> float:
    """Return single-row line height on the 1080x1920 canvas for ``family`` at ASS ``size``."""
    m = font_metrics(family)
    asc = float(m["ascender"])
    desc = float(m["descender"])
    gap = float(m["line_gap"])
    span = asc - desc
    if span <= 0:
        return float(size)
    return float(size) * (span + gap) / span


def break_lines(
    words: list[str],
    family: str,
    size: int | float,
    max_width: float = CAPTION_MAX_WIDTH,
    glue: str = " ",
) -> list[list[int]]:
    """Greedily pack word indices into lines whose measured width <= ``max_width``."""
    if not words:
        return []
    lines: list[list[int]] = []
    cur: list[int] = []
    cur_text = ""
    for i, w in enumerate(words):
        cand = w if not cur else cur_text + glue + w
        if cur and text_width(cand, family, size) > max_width:
            lines.append(cur)
            cur = [i]
            cur_text = w
        else:
            cur.append(i)
            cur_text = cand
    if cur:
        lines.append(cur)
    return lines


def balance_break_lines(
    tokens: list[str],
    family: str,
    size: int | float,
    max_width: float = CAPTION_MAX_WIDTH,
    glue: str = " ",
) -> list[list[str]]:
    """Wrap ``tokens`` greedily, then shift trailing tokens down to balance lines like libass ``WrapStyle: 0``."""
    if not tokens:
        return []
    rows = [[tokens[i] for i in row] for row in break_lines(tokens, family, size, max_width, glue)]
    changed = True
    while changed:
        changed = False
        for i in range(len(rows) - 1, 0, -1):
            while len(rows[i - 1]) > 1:
                cand_bot = [rows[i - 1][-1], *rows[i]]
                cand_top = rows[i - 1][:-1]
                w_bot = text_width(glue.join(cand_bot), family, size)
                w_top = text_width(glue.join(cand_top), family, size)
                if w_bot <= w_top and w_bot <= max_width:
                    rows[i - 1] = cand_top
                    rows[i] = cand_bot
                    changed = True
                else:
                    break
    return rows
