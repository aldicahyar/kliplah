"""Title panel shared table, balanced row breaking, height calculation, and accent rules (V25c)."""
import json
import math
from dataclasses import dataclass
from typing import Any

from app.core.config import REPO_DIR
from app.domain.canvas import REFERENCE_HEIGHT, Canvas
from app.domain.framing import even, max_even
from app.domain.subtitle_words import tokenize_text
from app.pipeline.caption_layout import glue_for_language, text_width
from app.pipeline.subtitles import sanitize_ass_text

TABLE_PATH = REPO_DIR / "shared" / "title_panel.json"
TITLE_PANEL_TABLE: dict[str, Any] = json.loads(TABLE_PATH.read_text(encoding="utf-8"))
TITLE_PANEL_LAYOUT: dict[str, Any] = TITLE_PANEL_TABLE["layout"]
TORN_POINTS: tuple[tuple[float, float], ...] = tuple((float(x), float(y)) for x, y in TITLE_PANEL_TABLE["torn_points"])
NAME_TABLE: dict[str, Any] = TITLE_PANEL_TABLE["name"]
TITLE_PANEL_LOOKS: dict[str, dict[str, Any]] = {look["id"]: look for look in TITLE_PANEL_TABLE["looks"]}

_BAND_OR_TAGS = frozenset({"band", "tags"})


@dataclass(frozen=True)
class PanelRow:
    text: str
    first_char: int
    center_y: float
    accent: bool


@dataclass(frozen=True)
class PanelLayout:
    size: int
    row_step: float
    rows: tuple[PanelRow, ...]
    height: int


def edge_depth_px(edge: str, canvas: Canvas) -> int:
    """Extra pixels a torn or slanted bottom edge dips over the top of the picture area."""
    if edge == "torn":
        base = float(TITLE_PANEL_LAYOUT["torn_depth_px"])
    elif edge == "slanted":
        base = float(TITLE_PANEL_LAYOUT["slant_depth_px"])
    else:
        return 0
    return round(base * canvas.height / REFERENCE_HEIGHT)


def _prefix_widths(tokens: list[str], family: str, size: float, glue_w: float) -> list[float]:
    prefix = [0.0]
    for tok in tokens:
        prefix.append(prefix[-1] + text_width(tok, family, size) + glue_w)
    return prefix


def _span_width(prefix: list[float], start: int, end: int, glue_w: float) -> float:
    return prefix[end] - prefix[start] - glue_w


def _best_partition(prefix: list[float], count: int, n_rows: int, glue_w: float) -> tuple[float, tuple[int, ...]]:
    """Find the ``n_rows`` split minimizing widest row, then shortest first row."""
    if n_rows == 1:
        return _span_width(prefix, 0, count, glue_w), (0, count)
    best_key: tuple[float, float, float] | None = None
    best_cuts: tuple[int, ...] = (0, count)
    if n_rows == 2:
        for i in range(1, count):
            w0 = _span_width(prefix, 0, i, glue_w)
            w1 = _span_width(prefix, i, count, glue_w)
            key = (max(w0, w1), w0, w1)
            if best_key is None or key < best_key:
                best_key, best_cuts = key, (0, i, count)
        return best_key[0] if best_key else 0.0, best_cuts
    for i in range(1, count - 1):
        w0 = _span_width(prefix, 0, i, glue_w)
        for j in range(i + 1, count):
            w1 = _span_width(prefix, i, j, glue_w)
            w2 = _span_width(prefix, j, count, glue_w)
            key = (max(w0, w1, w2), w0, w1)
            if best_key is None or key < best_key:
                best_key, best_cuts = key, (0, i, j, count)
    return best_key[0] if best_key else 0.0, best_cuts


def _pick_rows_and_size(
    tokens: list[str], family: str, base_size: int, max_width: float, glue: str
) -> tuple[list[list[str]], int]:
    max_rows = min(int(TITLE_PANEL_LAYOUT["max_rows"]), len(tokens))
    glue_w = text_width(glue, family, base_size) if glue else 0.0
    prefix = _prefix_widths(tokens, family, base_size, glue_w)
    best_cuts: tuple[int, ...] = (0, len(tokens))
    widest = 0.0
    for n_rows in range(1, max_rows + 1):
        widest, best_cuts = _best_partition(prefix, len(tokens), n_rows, glue_w)
        if widest <= max_width + 1e-9:
            break
    size = base_size
    if widest > max_width and widest > 0:
        size = max(1, math.floor(base_size * max_width / widest))
    groups = [tokens[a:b] for a, b in zip(best_cuts, best_cuts[1:])]
    return groups, size


def _panel_height(safe_top: float, pad_top: float, n_rows: int, row_step: float, pad_bottom: float) -> float:
    return safe_top + pad_top + n_rows * row_step + pad_bottom


def title_panel_layout(
    title: str,
    panel: dict[str, Any],
    canvas: Canvas,
    language: str | None,
    has_marks: bool,
) -> PanelLayout | None:
    """Compute wrapped rows, fitted font size, row step, and even panel height; ``None`` when hidden or empty."""
    if not panel.get("enabled"):
        return None
    clean = sanitize_ass_text(title).strip()
    if not clean:
        return None
    tokens = tokenize_text(clean, language)
    if not tokens:
        return None
    look = TITLE_PANEL_LOOKS[panel["look"]]
    edge = str(look["edge"])
    family = str(panel["font_family"])
    look_size = float(look["panel"]["size"])
    look_step = float(look["panel"]["row_step"])
    glue = glue_for_language(language)

    side_margin = float(TITLE_PANEL_LAYOUT["side_margin_px"])
    avail_width = max(1.0, canvas.width - 2.0 * side_margin)
    groups, size = _pick_rows_and_size(tokens, family, int(panel["size"]), avail_width, glue)
    row_step = look_step * (size / look_size)

    safe_top = canvas.height * canvas.safe_area_pct.top / 100.0
    pad_top = float(TITLE_PANEL_LAYOUT["pad_top_px"])
    pad_bottom = 0.0 if edge == "band" else float(TITLE_PANEL_LAYOUT["pad_bottom_px"])
    max_height = canvas.height * float(TITLE_PANEL_LAYOUT["max_height_pct"]) / 100.0
    raw_height = _panel_height(safe_top, pad_top, len(groups), row_step, pad_bottom)
    if raw_height > max_height:
        avail_text_h = max(1.0, max_height - safe_top - pad_top - pad_bottom)
        factor = avail_text_h / max(1.0, len(groups) * row_step)
        size = max(1, math.floor(size * factor))
        row_step = look_step * (size / look_size)
        raw_height = _panel_height(safe_top, pad_top, len(groups), row_step, pad_bottom)
    height = min(max_even(math.floor(max_height)), even(raw_height))

    rows: list[PanelRow] = []
    char_cursor = 0
    last_idx = len(groups) - 1
    start_y = safe_top + pad_top
    for idx, group in enumerate(groups):
        text = glue.join(group)
        is_last = idx == last_idx
        accent = is_last and (edge in _BAND_OR_TAGS or (not has_marks and len(groups) > 1))
        rows.append(PanelRow(text=text, first_char=char_cursor, center_y=start_y + (idx + 0.5) * row_step, accent=accent))
        char_cursor += sum(len(tok) for tok in group if tok)
    return PanelLayout(size=size, row_step=row_step, rows=tuple(rows), height=height)
