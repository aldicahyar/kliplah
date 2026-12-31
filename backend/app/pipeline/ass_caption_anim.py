"""ASS v2 animated caption builder (V15a)."""
from __future__ import annotations

import json
import math
from dataclasses import dataclass
from functools import lru_cache

from app.core.config import REPO_DIR
from app.core.models import SubtitleLine
from app.domain.canvas import DEFAULT_CANVAS, Canvas
from app.domain.text_animation import duration, state_at
from app.pipeline.ass_original import original_text_events, original_text_rows
from app.pipeline.ass_shadow import (
    ass_alpha,
    edge_alpha_tags,
    shadow_opacity,
    text_alpha_tag,
    typewriter_body,
)
from app.pipeline.caption_layout import (
    balance_break_lines,
    break_lines,
    effective_words,
    glue_for_language,
    line_height as _line_height,
    row_center_ys,
    text_width,
)
from app.pipeline.subtitles import ORIGINAL_FONT_SCALE, ass_color, ass_timestamp, sanitize_ass_text
from app.pipeline.text_box import animated_original_offset_rows

# Words that are not being spoken, in the "dim" animation.
DIM_OPACITY = 0.45
ANIMATIONS_PATH = REPO_DIR / "shared" / "text_animations.json"


@lru_cache
def _anim_table() -> dict:
    return json.loads(ANIMATIONS_PATH.read_text(encoding="utf-8"))


def resolve_line_animation(line: SubtitleLine, clip_anim: dict) -> dict:
    """Return effective animation dict ``{mode, type}`` for ``line``."""
    if line.animation is not None:
        return {"mode": line.animation.mode, "type": line.animation.type}
    return {
        "mode": clip_anim.get("mode", "none"),
        "type": clip_anim.get("type", "pop"),
    }


def word_boxes(
    lines_of_words: list[list[str]],
    family: str,
    size: int,
    anchor: str,
    offset_y: int,
    glue: str,
    canvas: Canvas = DEFAULT_CANVAS,
) -> list[list[tuple[float, float]]]:
    """Return ``(cx, cy)`` canvas center coordinates for every word in ``lines_of_words``."""
    n_lines = len(lines_of_words)
    if n_lines == 0:
        return []
    cys = row_center_ys(n_lines, family, size, anchor, offset_y, canvas)
    out: list[list[tuple[float, float]]] = []
    for r, row in enumerate(lines_of_words):
        cy = cys[r]
        row_text = glue.join(row)
        row_w = text_width(row_text, family, size)
        left_x = (canvas.width / 2.0) - (row_w / 2.0)
        row_boxes: list[tuple[float, float]] = []
        for j, word in enumerate(row):
            prefix = glue.join(row[:j]) + (glue if j > 0 else "")
            wx = left_x + text_width(prefix, family, size) + text_width(word, family, size) / 2.0
            row_boxes.append((wx, cy))
        out.append(row_boxes)
    return out


def _fmt_pos(v: float) -> str:
    return str(round(v))


def _state_tags(
    scale: float,
    opacity: float,
    blur: float,
    rotate: float,
    base_box_opacity: float = 1.0,
    base_fill_opacity: float = 1.0,
    base_shadow_opacity: float | None = None,
) -> str:
    parts: list[str] = []
    if abs(scale - 1.0) > 1e-3:
        pct = round(scale * 100)
        parts.append(f"\\fscx{pct}\\fscy{pct}")
    else:
        parts.append("\\fscx100\\fscy100")
    parts.append(f"\\1a{ass_alpha(base_fill_opacity * opacity)}")
    parts.append(edge_alpha_tags(opacity, base_box_opacity, base_shadow_opacity))
    if blur > 0.05:
        parts.append(f"\\blur{blur:.1f}")
    elif math.isclose(blur, 0.0, abs_tol=1e-9):
        parts.append("\\blur0")
    if abs(rotate) > 1e-2:
        parts.append(f"\\frz{rotate:.2f}")
    return "".join(parts)


def word_scale_tag(scale: float) -> str:
    """Return the size tag of a scaled word; an unscaled word keeps the size of its style."""
    pct = round(scale * 100)
    return "" if pct == 100 else f"\\fscx{pct}\\fscy{pct}"


@dataclass(frozen=True)
class _WordEventStyle:
    word_layer: int
    base_scale: float
    outline_opacity: float
    base_shadow_opacity: float | None
    hl_tag: str


@dataclass(frozen=True)
class _BaseWordTags:
    primary_ass: str
    highlight_ass: str | None
    sweep_hl: str
    hide_tag: str
    show_tag: str
    dim_tag: str


def _segment_transform_tags(
    st_end,
    kfs: list[dict],
    event_style: _WordEventStyle,
) -> list[str]:
    seg_tags: list[str] = []
    if any("scale" in kf for kf in kfs):
        pct = round(st_end.scale * event_style.base_scale * 100)
        seg_tags.append(f"\\fscx{pct}\\fscy{pct}")
    if any("opacity" in kf for kf in kfs):
        seg_tags.append(f"\\1a{ass_alpha(st_end.opacity)}")
        seg_tags.append(
            edge_alpha_tags(st_end.opacity, event_style.outline_opacity, event_style.base_shadow_opacity)
        )
    if any("blur" in kf for kf in kfs):
        seg_tags.append(f"\\blur{st_end.blur:.1f}")
    if any("rotate" in kf for kf in kfs):
        seg_tags.append(f"\\frz{st_end.rotate:.2f}")
    return seg_tags


def _static_word_event(
    kind: str,
    anim_type: str,
    word_text: str,
    t_start: float,
    t_end: float,
    cx: float,
    cy: float,
    kfs: list[dict],
    event_style: _WordEventStyle,
) -> list[str]:
    dur_sec = t_end - t_start
    dur_ms = max(1, round(dur_sec * 1000))
    s0 = state_at(kind, anim_type, 0.0, gap=dur_sec)
    init_tags = _state_tags(
        s0.scale * event_style.base_scale,
        s0.opacity,
        s0.blur,
        s0.rotate,
        event_style.outline_opacity,
        base_shadow_opacity=event_style.base_shadow_opacity,
    )
    ats = sorted({float(kf["at"]) for kf in kfs})
    if len(ats) < 2:
        ats = [0.0, 1.0]
    t_blocks: list[str] = []
    for a0, a1 in zip(ats, ats[1:]):
        ms0 = round(a0 * dur_ms)
        ms1 = max(ms0 + 1, round(a1 * dur_ms))
        eval_t = dur_sec if (a1 >= 1.0 and kind != "out") else a1 * dur_sec * 0.9999
        st_end = state_at(kind, anim_type, eval_t, gap=dur_sec)
        seg_tags = _segment_transform_tags(st_end, kfs, event_style)
        if seg_tags:
            t_blocks.append(f"\\t({ms0},{ms1},{''.join(seg_tags)})")
    return [
        f"Dialogue: {event_style.word_layer},{ass_timestamp(t_start)},{ass_timestamp(t_end)},Sub,,0,0,0,,"
        f"{{\\an5\\pos({_fmt_pos(cx)},{_fmt_pos(cy)}){event_style.hl_tag}{init_tags}{''.join(t_blocks)}}}{word_text}"
    ]


def _motion_word_events(
    kind: str,
    anim_type: str,
    word_text: str,
    t_start: float,
    t_end: float,
    cx: float,
    cy: float,
    kfs: list[dict],
    event_style: _WordEventStyle,
) -> list[str]:
    dur_sec = t_end - t_start
    scale_tag = word_scale_tag(event_style.base_scale)
    steps = max(4, len(kfs))
    events: list[str] = []
    for s_idx in range(steps):
        u0 = s_idx / steps
        u1 = (s_idx + 1) / steps
        sub_t0 = t_start + u0 * dur_sec
        sub_t1 = t_end if s_idx == steps - 1 else t_start + u1 * dur_sec
        sub_ms = max(1, round((sub_t1 - sub_t0) * 1000))
        st0 = state_at(kind, anim_type, u0 * dur_sec, gap=dur_sec)
        eval_t1 = (u1 * dur_sec * 0.9999) if s_idx < steps - 1 else dur_sec
        st1 = state_at(kind, anim_type, eval_t1, gap=dur_sec)
        x0, y0 = round(cx + st0.dx), round(cy + st0.dy)
        x1, y1 = round(cx + st1.dx), round(cy + st1.dy)
        alpha0 = (
            f"\\1a{ass_alpha(st0.opacity)}"
            f"{edge_alpha_tags(st0.opacity, event_style.outline_opacity, event_style.base_shadow_opacity)}"
        )
        alpha1 = (
            f"\\1a{ass_alpha(st1.opacity)}"
            f"{edge_alpha_tags(st1.opacity, event_style.outline_opacity, event_style.base_shadow_opacity)}"
        )
        alpha_tag = f"{alpha0}\\t(0,{sub_ms},{alpha1})" if alpha0 != alpha1 else alpha0
        events.append(
            f"Dialogue: {event_style.word_layer},{ass_timestamp(sub_t0)},{ass_timestamp(sub_t1)},Sub,,0,0,0,,"
            f"{{\\an5\\move({x0},{y0},{x1},{y1}){event_style.hl_tag}{scale_tag}{alpha_tag}}}{word_text}"
        )
    return events


def _layer1_word_events(
    kind: str,
    anim_type: str,
    word_text: str,
    t_start: float,
    t_end: float,
    cx: float,
    cy: float,
    has_outline: bool,
    highlight_ass: str | None,
    *,
    word_layer: int = 1,
    base_scale: float = 1.0,
    base_shadow_opacity: float | None = None,
    extra_tags: str = "",
) -> list[str]:
    """Emit one word while it animates; ``base_scale`` multiplies the scale of the animation."""
    if t_end <= t_start + 1e-4:
        return []
    dur_ms = max(1, round((t_end - t_start) * 1000))
    # A filled box already hides the outline through its style; any visible outline must fade with the glyphs.
    event_style = _WordEventStyle(
        word_layer=word_layer,
        base_scale=base_scale,
        outline_opacity=1.0 if has_outline else 0.0,
        base_shadow_opacity=base_shadow_opacity,
        hl_tag=(f"\\1c{highlight_ass}&" if highlight_ass else "") + extra_tags,
    )
    if anim_type == "typewriter":
        body = typewriter_body(word_text, dur_ms, base_shadow_opacity)
        return [
            f"Dialogue: {word_layer},{ass_timestamp(t_start)},{ass_timestamp(t_end)},Sub,,0,0,0,,"
            f"{{\\an5\\pos({_fmt_pos(cx)},{_fmt_pos(cy)}){event_style.hl_tag}{word_scale_tag(base_scale)}}}{body}"
        ]
    kfs = _anim_table()[kind][anim_type].get("keyframes") or []
    if any("dx" in kf or "dy" in kf for kf in kfs):
        return _motion_word_events(kind, anim_type, word_text, t_start, t_end, cx, cy, kfs, event_style)
    return _static_word_event(kind, anim_type, word_text, t_start, t_end, cx, cy, kfs, event_style)


def _break_caption_words(
    toks: list[str],
    family: str,
    size: int,
    box_enabled: bool,
    glue: str,
    canvas: Canvas,
) -> tuple[list[list[int]], list[list[str]]]:
    if not box_enabled:
        breaks = break_lines(toks, family, size, canvas.caption_max_width, glue)
        return breaks, [[toks[i] for i in row] for row in breaks]
    line_words = balance_break_lines(toks, family, size, canvas.caption_max_width, glue)
    breaks: list[list[int]] = []
    cursor = 0
    for row in line_words:
        breaks.append(list(range(cursor, cursor + len(row))))
        cursor += len(row)
    return breaks, line_words


def _emit_original_and_box(
    line: SubtitleLine,
    line_words: list[list[str]],
    row_ys: list[float],
    boxes: list[list[tuple[float, float]]],
    sub_cfg: dict,
    family: str,
    glue: str,
    box_layer: int | None,
    text_layer: int,
    canvas: Canvas,
) -> tuple[list[str], list[str]]:
    events: list[str] = []
    base_events: list[str] = []
    size = int(sub_cfg["size"])
    anchor = sub_cfg["position"]["anchor"]
    offset_y = int(sub_cfg["position"]["offset_y"])
    box_enabled = bool(sub_cfg["box"]["enabled"])

    if not box_enabled:
        orig_text = sanitize_ass_text(line.original).strip() if line.original else ""
        if orig_text:
            orig_size = max(1, round(size * ORIGINAL_FONT_SCALE))
            top_y = boxes[0][0][1] - _line_height(family, size) * animated_original_offset_rows()
            events.append(
                f"Dialogue: {text_layer},{ass_timestamp(line.start)},{ass_timestamp(line.end)},Sub,,0,0,0,,"
                f"{{\\an2\\pos({canvas.center_x},{round(top_y)})\\fs{orig_size}}}{orig_text}"
            )
        return events, base_events

    originals = original_text_rows(line, row_ys, family, size, anchor, offset_y, canvas)
    base_events.extend(original_text_events(line, originals, text_layer, canvas))
    if box_layer is not None:
        from app.pipeline.ass_text_box import box_events
        from app.pipeline.text_box import TextRow, text_box_rects

        box_rows = list(originals)
        for r_idx, row in enumerate(line_words):
            box_rows.append(TextRow(text=glue.join(row), size=size, center_y=row_ys[r_idx]))
        box_cfg = sub_cfg["box"]
        rects = text_box_rects(
            box_rows, family, int(box_cfg["padding"]), box_cfg.get("width", "text"), canvas=canvas
        )
        events.extend(box_events(box_layer, "SubBox", float(line.start), float(line.end), rects, box_cfg))
    return events, base_events


def _word_timing_windows(
    line: SubtitleLine,
    words: list,
    toks: list[str],
    mode: str,
    anim_type: str,
) -> tuple[list[float], list[float], list[float]]:
    n = len(words)
    line_start = float(line.start)
    line_end = float(line.end)
    w_starts = [max(line_start, float(w.start)) for w in words]
    w_ends = [min(line_end, w_starts[i + 1] if i + 1 < n else line_end) for i in range(n)]
    anim_ends: list[float] = []
    for i in range(n):
        gap = max(0.0, w_ends[i] - w_starts[i])
        if mode == "word":
            d = duration("word", anim_type, chars=len(toks[i]), gap=gap if anim_type == "typewriter" else None)
        else:
            d = duration("active", anim_type, gap=gap)
        anim_ends.append(min(line_end, w_starts[i] + d))
    return w_starts, w_ends, anim_ends


def _format_active_word(
    tok: str,
    anim_type: str,
    is_spoken: bool,
    is_animating: bool,
    w_dur: float,
    tags: _BaseWordTags,
) -> str:
    if anim_type == "sweep":
        if not is_spoken:
            return tok
        cs = max(1, round(w_dur * 100))
        return (
            f"{{\\1c{tags.sweep_hl}&\\2c{tags.primary_ass}&\\kf{cs}}}{tok}"
            f"{{\\1c{tags.primary_ass}&\\2c{tags.primary_ass}&}}"
        )
    if anim_type == "dim":
        if not is_spoken:
            return f"{{{tags.dim_tag}}}{tok}{{{tags.show_tag}}}"
        if tags.highlight_ass:
            return f"{{\\1c{tags.highlight_ass}&}}{tok}{{\\1c{tags.primary_ass}&}}"
        return tok
    if is_animating:
        return f"{{{tags.hide_tag}}}{tok}{{{tags.show_tag}}}"
    if tags.highlight_ass and is_spoken:
        return f"{{\\1c{tags.highlight_ass}&}}{tok}{{\\1c{tags.primary_ass}&}}"
    return tok


def _format_base_word(
    tok: str,
    mode: str,
    anim_type: str,
    mid: float,
    window: tuple[float, float, float],
    tags: _BaseWordTags,
) -> str:
    w_start, w_end, anim_end = window
    is_spoken = w_start <= mid < w_end
    is_animating = w_start <= mid < anim_end
    if mode != "word":
        return _format_active_word(tok, anim_type, is_spoken, is_animating, w_end - w_start, tags)
    if mid < w_start or is_animating:
        return f"{{{tags.hide_tag}}}{tok}{{{tags.show_tag}}}"
    if tags.highlight_ass and is_spoken:
        return f"{{\\1c{tags.highlight_ass}&}}{tok}{{\\1c{tags.primary_ass}&}}"
    return tok


def _build_base_caption_events(
    line: SubtitleLine,
    breaks: list[list[int]],
    toks: list[str],
    timings: tuple[list[float], list[float], list[float]],
    mode: str,
    anim_type: str,
    glue: str,
    text_layer: int,
    base_prefix: str,
    tags: _BaseWordTags,
) -> list[str]:
    w_starts, w_ends, anim_ends = timings
    line_start = float(line.start)
    line_end = float(line.end)
    cuts = {line_start, line_end}
    for i in range(len(toks)):
        cuts.update((w_starts[i], w_ends[i], anim_ends[i]))
    sorted_cuts = sorted(t for t in cuts if line_start - 1e-6 <= t <= line_end + 1e-6)

    out: list[str] = []
    for t0, t1 in zip(sorted_cuts, sorted_cuts[1:]):
        if t1 - t0 <= 1e-4:
            continue
        mid = (t0 + t1) / 2.0
        row_strs = [
            glue.join(
                _format_base_word(toks[idx], mode, anim_type, mid, (w_starts[idx], w_ends[idx], anim_ends[idx]), tags)
                for idx in row
            )
            for row in breaks
        ]
        body = "\\N".join(row_strs)
        out.append(f"Dialogue: {text_layer},{ass_timestamp(t0)},{ass_timestamp(t1)},Sub,,0,0,0,,{base_prefix}{body}")
    return out


def _base_caption_prefix(box_enabled: bool, row_ys: list[float], prefix: str, canvas: Canvas) -> str:
    if box_enabled and row_ys:
        mid_cy = (row_ys[0] + row_ys[-1]) / 2.0
        return f"{{\\q2\\an5\\pos({canvas.center_x},{round(mid_cy)})}}"
    return f"{{\\q2}}{prefix}" if prefix else "{\\q2}"


def _emit_animated_word_events(
    mode: str,
    anim_type: str,
    toks: list[str],
    timings: tuple[list[float], list[float], list[float]],
    centers: list[tuple[float, float]],
    has_outline: bool,
    highlight_ass: str | None,
    word_layer: int,
    base_shadow_opacity: float | None,
) -> list[str]:
    if mode == "active" and anim_type in ("sweep", "dim"):
        return []
    w_starts, _w_ends, anim_ends = timings
    hl_for_word = highlight_ass or None
    events: list[str] = []
    for i, tok in enumerate(toks):
        events.extend(
            _layer1_word_events(
                mode,
                anim_type,
                tok,
                w_starts[i],
                anim_ends[i],
                centers[i][0],
                centers[i][1],
                has_outline,
                hl_for_word,
                word_layer=word_layer,
                base_shadow_opacity=base_shadow_opacity,
            )
        )
    return events


def animated_caption_events(
    line: SubtitleLine,
    anim: dict,
    sub_cfg: dict,
    family: str,
    highlight_ass: str | None,
    prefix: str,
    language: str | None,
    *,
    box_layer: int | None = None,
    text_layer: int = 0,
    word_layer: int = 1,
    canvas: Canvas = DEFAULT_CANVAS,
) -> list[str]:
    """Generate box (when enabled), base line, and per-word animated events for ``line``."""
    mode = anim.get("mode", "none")
    anim_type = anim.get("type", "pop")
    words = effective_words(line, language)
    toks = [sanitize_ass_text(w.text) for w in words]
    if not toks:
        return [
            f"Dialogue: {text_layer},{ass_timestamp(line.start)},{ass_timestamp(line.end)},Sub,,0,0,0,,"
            f"{prefix}{sanitize_ass_text(line.text)}"
        ]

    size = int(sub_cfg["size"])
    anchor = sub_cfg["position"]["anchor"]
    offset_y = int(sub_cfg["position"]["offset_y"])
    box_enabled = bool(sub_cfg["box"]["enabled"])
    has_outline = not (box_enabled and sub_cfg["box"].get("filled", True))
    glue = glue_for_language(language)

    breaks, line_words = _break_caption_words(toks, family, size, box_enabled, glue, canvas)
    boxes = word_boxes(line_words, family, size, anchor, offset_y, glue, canvas)
    centers: list[tuple[float, float]] = [pt for row in boxes for pt in row]
    row_ys = row_center_ys(len(line_words), family, size, anchor, offset_y, canvas)

    events, base_events = _emit_original_and_box(
        line, line_words, row_ys, boxes, sub_cfg, family, glue, box_layer, text_layer, canvas
    )
    base_shadow_opacity = shadow_opacity(sub_cfg)
    base_prefix = _base_caption_prefix(box_enabled, row_ys, prefix, canvas)
    timings = _word_timing_windows(line, words, toks, mode, anim_type)
    word_events = _emit_animated_word_events(
        mode, anim_type, toks, timings, centers, has_outline, highlight_ass, word_layer, base_shadow_opacity
    )

    tags = _BaseWordTags(
        primary_ass=ass_color(sub_cfg["color"]),
        highlight_ass=highlight_ass,
        sweep_hl=highlight_ass or ass_color(sub_cfg["highlight_color"]),
        hide_tag="\\alpha&HFF&",
        show_tag=text_alpha_tag("&H00&", 1.0, base_shadow_opacity),
        dim_tag=text_alpha_tag(ass_alpha(DIM_OPACITY), DIM_OPACITY, base_shadow_opacity),
    )
    base_events.extend(
        _build_base_caption_events(
            line, breaks, toks, timings, mode, anim_type, glue, text_layer, base_prefix, tags
        )
    )
    if text_layer == word_layer:
        # libass draws later events of one layer on top: base rows first keeps popping words above their neighbors.
        return [*events, *base_events, *word_events]
    return [*events, *word_events, *base_events]
