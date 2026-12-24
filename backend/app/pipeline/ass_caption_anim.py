"""ASS v2 animated caption builder (V15a)."""
from __future__ import annotations

import json
from functools import lru_cache

from app.core.config import REPO_DIR
from app.core.models import SubtitleLine
from app.domain.text_animation import duration, state_at
from app.pipeline.ass_shadow import (
    ass_alpha,
    edge_alpha_tags,
    shadow_opacity,
    text_alpha_tag,
    typewriter_body,
)
from app.pipeline.caption_layout import (
    CAPTION_MAX_WIDTH,
    balance_break_lines,
    break_lines,
    effective_words,
    glue_for_language,
    line_height as _line_height,
    row_center_ys,
    text_width,
)
from app.pipeline.subtitles import ORIGINAL_FONT_SCALE, ass_color, ass_timestamp, sanitize_ass_text

PLAY_RES_X = 1080
PLAY_RES_Y = 1920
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
) -> list[list[tuple[float, float]]]:
    """Return ``(cx, cy)`` canvas center coordinates for every word in ``lines_of_words``."""
    n_lines = len(lines_of_words)
    if n_lines == 0:
        return []
    cys = row_center_ys(n_lines, family, size, anchor, offset_y)
    out: list[list[tuple[float, float]]] = []
    for r, row in enumerate(lines_of_words):
        cy = cys[r]
        row_text = glue.join(row)
        row_w = text_width(row_text, family, size)
        left_x = (PLAY_RES_X / 2.0) - (row_w / 2.0)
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
    elif blur == 0.0:
        parts.append("\\blur0")
    if abs(rotate) > 1e-2:
        parts.append(f"\\frz{rotate:.2f}")
    return "".join(parts)


def word_scale_tag(scale: float) -> str:
    """Return the size tag of a scaled word; an unscaled word keeps the size of its style."""
    pct = round(scale * 100)
    return "" if pct == 100 else f"\\fscx{pct}\\fscy{pct}"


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
    dur_sec = t_end - t_start
    dur_ms = max(1, round(dur_sec * 1000))
    # A filled box already hides the outline through its style; any visible outline must fade with the glyphs.
    outline_opacity = 1.0 if has_outline else 0.0
    hl_tag = (f"\\1c{highlight_ass}&" if highlight_ass else "") + extra_tags

    if anim_type == "typewriter":
        body = typewriter_body(word_text, dur_ms, base_shadow_opacity)
        return [
            f"Dialogue: {word_layer},{ass_timestamp(t_start)},{ass_timestamp(t_end)},Sub,,0,0,0,,"
            f"{{\\an5\\pos({_fmt_pos(cx)},{_fmt_pos(cy)}){hl_tag}}}{body}"
        ]

    spec = _anim_table()[kind][anim_type]
    kfs = spec.get("keyframes") or []
    has_move = any("dx" in kf or "dy" in kf for kf in kfs)

    if not has_move:
        s0 = state_at(kind, anim_type, 0.0, gap=dur_sec)
        init_tags = _state_tags(
            s0.scale * base_scale, s0.opacity, s0.blur, s0.rotate, outline_opacity,
            base_shadow_opacity=base_shadow_opacity,
        )
        t_blocks: list[str] = []
        # Build piecewise \t blocks at keyframe boundaries
        ats = sorted({float(kf["at"]) for kf in kfs})
        if len(ats) < 2:
            ats = [0.0, 1.0]
        for a0, a1 in zip(ats, ats[1:]):
            ms0 = round(a0 * dur_ms)
            ms1 = max(ms0 + 1, round(a1 * dur_ms))
            st_end = state_at(kind, anim_type, a1 * dur_sec * 0.9999, gap=dur_sec)
            if a1 >= 1.0 and kind != "out":
                st_end = state_at(kind, anim_type, dur_sec, gap=dur_sec)
            seg_tags: list[str] = []
            if any("scale" in kf for kf in kfs):
                pct = round(st_end.scale * base_scale * 100)
                seg_tags.append(f"\\fscx{pct}\\fscy{pct}")
            if any("opacity" in kf for kf in kfs):
                seg_tags.append(f"\\1a{ass_alpha(st_end.opacity)}")
                seg_tags.append(edge_alpha_tags(st_end.opacity, outline_opacity, base_shadow_opacity))
            if any("blur" in kf for kf in kfs):
                seg_tags.append(f"\\blur{st_end.blur:.1f}")
            if any("rotate" in kf for kf in kfs):
                seg_tags.append(f"\\frz{st_end.rotate:.2f}")
            if seg_tags:
                t_blocks.append(f"\\t({ms0},{ms1},{''.join(seg_tags)})")
        return [
            f"Dialogue: {word_layer},{ass_timestamp(t_start)},{ass_timestamp(t_end)},Sub,,0,0,0,,"
            f"{{\\an5\\pos({_fmt_pos(cx)},{_fmt_pos(cy)}){hl_tag}{init_tags}{''.join(t_blocks)}}}{word_text}"
        ]

    # Motion animation: split into smooth sub-intervals with \move
    scale_tag = word_scale_tag(base_scale)
    steps = max(4, len(kfs))
    events: list[str] = []
    for s_idx in range(steps):
        u0 = s_idx / steps
        u1 = (s_idx + 1) / steps
        sub_t0 = t_start + u0 * dur_sec
        sub_t1 = t_end if s_idx == steps - 1 else t_start + u1 * dur_sec
        sub_ms = max(1, round((sub_t1 - sub_t0) * 1000))
        st0 = state_at(kind, anim_type, u0 * dur_sec, gap=dur_sec)
        st1 = state_at(kind, anim_type, (u1 * dur_sec * 0.9999) if s_idx < steps - 1 else dur_sec, gap=dur_sec)
        x0, y0 = round(cx + st0.dx), round(cy + st0.dy)
        x1, y1 = round(cx + st1.dx), round(cy + st1.dy)
        alpha0 = f"\\1a{ass_alpha(st0.opacity)}{edge_alpha_tags(st0.opacity, outline_opacity, base_shadow_opacity)}"
        alpha1 = f"\\1a{ass_alpha(st1.opacity)}{edge_alpha_tags(st1.opacity, outline_opacity, base_shadow_opacity)}"
        alpha_tag = f"{alpha0}\\t(0,{sub_ms},{alpha1})" if alpha0 != alpha1 else alpha0
        events.append(
            f"Dialogue: {word_layer},{ass_timestamp(sub_t0)},{ass_timestamp(sub_t1)},Sub,,0,0,0,,"
            f"{{\\an5\\move({x0},{y0},{x1},{y1}){hl_tag}{scale_tag}{alpha_tag}}}{word_text}"
        )
    return events


def animated_caption_events(
    line: SubtitleLine,
    anim: dict,
    sub_cfg: dict,
    family: str,
    ass_family: str,
    ass_bold: int,
    highlight_ass: str | None,
    prefix: str,
    language: str | None,
    *,
    box_layer: int | None = None,
    text_layer: int = 0,
    word_layer: int = 1,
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
    primary_ass = ass_color(sub_cfg["color"])
    glue = glue_for_language(language)

    if box_enabled:
        line_words = balance_break_lines(toks, family, size, CAPTION_MAX_WIDTH, glue)
        breaks: list[list[int]] = []
        cursor = 0
        for row in line_words:
            breaks.append(list(range(cursor, cursor + len(row))))
            cursor += len(row)
    else:
        breaks = break_lines(toks, family, size, CAPTION_MAX_WIDTH, glue)
        line_words = [[toks[i] for i in row] for row in breaks]

    boxes = word_boxes(line_words, family, size, anchor, offset_y, glue)
    centers: list[tuple[float, float]] = [pt for row in boxes for pt in row]
    row_ys = row_center_ys(len(line_words), family, size, anchor, offset_y)

    events: list[str] = []
    word_events: list[str] = []
    base_events: list[str] = []

    # Static bilingual original line above main text
    orig_text = sanitize_ass_text(line.original).strip() if line.original else ""
    orig_size = max(1, round(size * ORIGINAL_FONT_SCALE))
    orig_cy: float | None = None
    if orig_text and boxes:
        if box_enabled:
            lh_main = _line_height(family, size)
            lh_orig = _line_height(family, orig_size)
            orig_cy = row_ys[0] - lh_main / 2.0 - lh_orig / 2.0
            base_events.append(
                f"Dialogue: {text_layer},{ass_timestamp(line.start)},{ass_timestamp(line.end)},Sub,,0,0,0,,"
                f"{{\\an5\\pos({PLAY_RES_X // 2},{round(orig_cy)})\\fs{orig_size}}}{orig_text}"
            )
        else:
            top_y = boxes[0][0][1] - _line_height(family, size) * 0.65
            events.append(
                f"Dialogue: {text_layer},{ass_timestamp(line.start)},{ass_timestamp(line.end)},Sub,,0,0,0,,"
                f"{{\\an2\\pos({PLAY_RES_X // 2},{round(top_y)})\\fs{orig_size}}}{orig_text}"
            )

    if box_enabled and box_layer is not None:
        from app.pipeline.ass_text_box import box_events
        from app.pipeline.text_box import TextRow, text_box_rects

        box_rows: list[TextRow] = []
        if orig_text and orig_cy is not None:
            box_rows.append(TextRow(text=orig_text, size=orig_size, center_y=orig_cy))
        for r_idx, row in enumerate(line_words):
            box_rows.append(TextRow(text=glue.join(row), size=size, center_y=row_ys[r_idx]))
        box_cfg = sub_cfg["box"]
        rects = text_box_rects(box_rows, family, int(box_cfg["padding"]), box_cfg.get("width", "text"))
        events.extend(box_events(box_layer, "SubBox", float(line.start), float(line.end), rects, box_cfg))

    base_shadow_opacity = shadow_opacity(sub_cfg)
    hide_tag = "\\alpha&HFF&"
    show_tag = text_alpha_tag("&H00&", 1.0, base_shadow_opacity)
    dim_tag = text_alpha_tag(ass_alpha(DIM_OPACITY), DIM_OPACITY, base_shadow_opacity)
    if box_enabled and row_ys:
        mid_cy = (row_ys[0] + row_ys[-1]) / 2.0
        base_prefix = f"{{\\q2\\an5\\pos({PLAY_RES_X // 2},{round(mid_cy)})}}"
    else:
        base_prefix = f"{{\\q2}}{prefix}" if prefix else "{\\q2}"

    n = len(words)
    w_starts = [max(float(line.start), float(w.start)) for w in words]
    w_ends = [
        min(float(line.end), w_starts[i + 1] if i + 1 < n else float(line.end))
        for i in range(n)
    ]

    # Compute animation windows per word
    anim_ends: list[float] = []
    for i in range(n):
        gap = max(0.0, w_ends[i] - w_starts[i])
        if mode == "word":
            d = duration("word", anim_type, chars=len(toks[i]), gap=gap if anim_type == "typewriter" else None)
            anim_ends.append(min(float(line.end), w_starts[i] + d))
        else:
            d = duration("active", anim_type, gap=gap)
            anim_ends.append(min(float(line.end), w_starts[i] + d))

    # Emit animated word events for non-sweep/non-dim animations
    if not (mode == "active" and anim_type in ("sweep", "dim")):
        for i in range(n):
            hl_for_word = highlight_ass if highlight_ass else None
            word_events.extend(
                _layer1_word_events(
                    mode,
                    anim_type,
                    toks[i],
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

    # Collect all state-change timestamps in [line.start, line.end] for base line events
    cuts = {float(line.start), float(line.end)}
    for i in range(n):
        cuts.add(w_starts[i])
        cuts.add(w_ends[i])
        cuts.add(anim_ends[i])
    sorted_cuts = sorted(t for t in cuts if float(line.start) - 1e-6 <= t <= float(line.end) + 1e-6)

    sweep_hl = highlight_ass or ass_color(sub_cfg["highlight_color"])

    for t0, t1 in zip(sorted_cuts, sorted_cuts[1:]):
        if t1 - t0 <= 1e-4:
            continue
        mid = (t0 + t1) / 2.0
        row_strs: list[str] = []
        for row in breaks:
            parts: list[str] = []
            for idx in row:
                tok = toks[idx]
                is_spoken = w_starts[idx] <= mid < w_ends[idx]
                is_animating = w_starts[idx] <= mid < anim_ends[idx]

                if mode == "word":
                    if mid < w_starts[idx] or is_animating:
                        parts.append(f"{{{hide_tag}}}{tok}{{{show_tag}}}")
                    elif highlight_ass and is_spoken:
                        parts.append(f"{{\\1c{highlight_ass}&}}{tok}{{\\1c{primary_ass}&}}")
                    else:
                        parts.append(tok)
                else:  # active
                    if anim_type == "sweep":
                        if is_spoken:
                            cs = max(1, round((w_ends[idx] - w_starts[idx]) * 100))
                            parts.append(
                                f"{{\\1c{sweep_hl}&\\2c{primary_ass}&\\kf{cs}}}{tok}{{\\1c{primary_ass}&\\2c{primary_ass}&}}"
                            )
                        else:
                            parts.append(tok)
                    elif anim_type == "dim":
                        if is_spoken:
                            if highlight_ass:
                                parts.append(f"{{\\1c{highlight_ass}&}}{tok}{{\\1c{primary_ass}&}}")
                            else:
                                parts.append(tok)
                        else:
                            parts.append(f"{{{dim_tag}}}{tok}{{{show_tag}}}")
                    else:
                        if is_animating:
                            parts.append(f"{{{hide_tag}}}{tok}{{{show_tag}}}")
                        elif highlight_ass and is_spoken:
                            parts.append(f"{{\\1c{highlight_ass}&}}{tok}{{\\1c{primary_ass}&}}")
                        else:
                            parts.append(tok)
            row_strs.append(glue.join(parts))
        body = "\\N".join(row_strs)
        base_events.append(
            f"Dialogue: {text_layer},{ass_timestamp(t0)},{ass_timestamp(t1)},Sub,,0,0,0,,{base_prefix}{body}"
        )

    if text_layer == word_layer:
        # libass draws later events of one layer on top: base rows first keeps popping words above their neighbors.
        return [*events, *base_events, *word_events]
    return [*events, *word_events, *base_events]
