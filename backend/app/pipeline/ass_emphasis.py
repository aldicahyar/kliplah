"""ASS events for captions whose active word is larger or sits on a highlight box (V19b)."""
from __future__ import annotations

from dataclasses import dataclass

from app.core.models import SubtitleLine
from app.domain.text_animation import duration
from app.pipeline.ass_caption_anim import _layer1_word_events, word_scale_tag
from app.pipeline.ass_shadow import shadow_opacity
from app.pipeline.ass_text_box import box_events, original_text_row
from app.pipeline.caption_layout import (
    CANVAS_WIDTH,
    CAPTION_MAX_WIDTH,
    PlacedWord,
    TimedWord,
    active_word_layout,
    balance_break_lines,
    effective_words,
    glue_for_language,
    line_height,
    row_center_ys,
    widest_active_row,
)
from app.pipeline.subtitles import ass_color, ass_timestamp, sanitize_ass_text
from app.pipeline.text_box import BoxRect, TextRow, text_box_rects

CENTER_X = CANVAS_WIDTH // 2


@dataclass(frozen=True)
class EmphasisLayers:
    line_box: int
    word_box: int
    text: int


@dataclass(frozen=True)
class _Caption:
    """One caption line, wrapped, with the style values its events share."""

    line: SubtitleLine
    cfg: dict
    family: str
    glue: str
    rows: list[list[str]]
    words: list[TimedWord]

    @property
    def size(self) -> int:
        return int(self.cfg["size"])

    @property
    def scale(self) -> float:
        return float(self.cfg["highlight_scale"])

    @property
    def row_ys(self) -> list[float]:
        position = self.cfg["position"]
        return row_center_ys(len(self.rows), self.family, self.size, position["anchor"], int(position["offset_y"]))

    @property
    def originals(self) -> list[TextRow]:
        """Rows of the original text; a long one grows upwards, away from the main rows."""
        text = sanitize_ass_text(self.line.original).strip() if self.line.original else ""
        if not text:
            return []
        position = self.cfg["position"]
        last = original_text_row(
            text, self.row_ys, self.family, self.size, position["anchor"], int(position["offset_y"])
        )
        # The language of the original is not known here, so it only wraps at spaces, as libass does.
        rows = balance_break_lines(text.split(), self.family, int(last.size), CAPTION_MAX_WIDTH, " ")
        row_height = line_height(self.family, int(last.size))
        return [
            TextRow(" ".join(row), last.size, last.center_y - (len(rows) - 1 - i) * row_height)
            for i, row in enumerate(rows)
        ]

    def placed(self, word_index: int) -> list[PlacedWord]:
        """Return every word in reading order, placed while ``word_index`` is active."""
        row_index, index = 0, word_index
        while index >= len(self.rows[row_index]):
            index -= len(self.rows[row_index])
            row_index += 1
        position = self.cfg["position"]
        layout = active_word_layout(
            self.rows, self.family, self.size, position["anchor"], int(position["offset_y"]), self.glue,
            (row_index, index), self.scale,
        )
        return [word for row in layout for word in row]


def _sub_event(layer: int, start: float, end: float, tags: str, text: str) -> list[str]:
    t0, t1 = ass_timestamp(start), ass_timestamp(end)
    # Shorter than one ASS time step: libass would never show it.
    return [] if t0 == t1 else [f"Dialogue: {layer},{t0},{t1},Sub,,0,0,0,,{{{tags}}}{text}"]


def _active_intervals(words: list[TimedWord], line: SubtitleLine) -> list[tuple[float, float]]:
    """Return when each word is spoken: a pause before the next word belongs to no word."""
    out: list[tuple[float, float]] = []
    for i, word in enumerate(words):
        next_start = words[i + 1].start if i + 1 < len(words) else float(line.end)
        out.append((max(float(line.start), word.start), min(word.end, next_start, float(line.end))))
    return out


def _line_box_events(caption: _Caption, layer: int) -> list[str]:
    """One background box for the whole line, wide enough for the largest active word of each row."""
    cfg = caption.cfg
    box = cfg["box"]
    text_rows = [
        TextRow(caption.glue.join(row), caption.size, y) for row, y in zip(caption.rows, caption.row_ys, strict=True)
    ]
    width_mode = box.get("width", "text")
    padding = int(box["padding"])
    rects = text_box_rects(text_rows, caption.family, padding, width_mode)
    if width_mode == "text":
        widths = [
            widest_active_row(row, caption.family, caption.size, caption.glue, caption.scale) + 2 * padding
            for row in caption.rows
        ]
        rects = [
            BoxRect(x=CENTER_X - w / 2.0, y=rect.y, w=w, h=rect.h) for rect, w in zip(rects, widths, strict=True)
        ]
    originals = caption.originals
    if originals and width_mode == "full":
        rects = text_box_rects([*originals, *text_rows], caption.family, padding, width_mode)
    elif originals:
        rects = [*text_box_rects(originals, caption.family, padding, width_mode), *rects]
    return box_events(layer, "SubBox", float(caption.line.start), float(caption.line.end), rects, box)


def _word_box_events(caption: _Caption, word: PlacedWord, start: float, end: float, layer: int) -> list[str]:
    box = caption.cfg["highlight_box"]
    row = TextRow(word.text, caption.size * word.scale, word.cy)
    rects = text_box_rects([row], caption.family, int(box["padding"]), "text", center_x=word.cx)
    return box_events(layer, "SubBox", start, end, rects, box)


def _active_word_events(
    caption: _Caption, word: PlacedWord, start: float, end: float, layer: int
) -> list[str]:
    """Emit the spoken word: its animation first, when there is one, then its resting state."""
    cfg = caption.cfg
    highlight = ass_color(cfg["highlight_color"])
    animation = cfg["animation"]
    # Like the text on a filled line box, the word on a highlight box is drawn without its outline: a dark
    # word with a dark outline would close up into a blob.
    on_box = bool(cfg["highlight_box"]["enabled"])
    outline_tag = "\\bord0" if on_box else ""
    events: list[str] = []
    rest_start = start
    if animation["mode"] == "active":
        rest_start = min(end, start + duration("active", animation["type"], gap=end - start))
        has_outline = not on_box and not (cfg["box"]["enabled"] and cfg["box"].get("filled", True))
        events = _layer1_word_events(
            "active", animation["type"], word.text, start, rest_start, word.cx, word.cy, has_outline, highlight,
            word_layer=layer, base_scale=word.scale, base_shadow_opacity=shadow_opacity(cfg),
            extra_tags=outline_tag,
        )
    tags = f"\\an5\\pos({round(word.cx)},{round(word.cy)})\\1c{highlight}&{outline_tag}{word_scale_tag(word.scale)}"
    return [*events, *_sub_event(layer, rest_start, end, tags, word.text)]


def emphasis_caption_events(
    line: SubtitleLine,
    sub_cfg: dict,
    family: str,
    language: str | None,
    layers: EmphasisLayers,
) -> list[str]:
    """Emit boxes and explicitly placed words for ``line``; ``sub_cfg`` carries the animation of the line."""
    words = effective_words(line, language)
    glue = glue_for_language(language)
    tokens = [sanitize_ass_text(word.text) for word in words]
    rows = balance_break_lines(tokens, family, int(sub_cfg["size"]), CAPTION_MAX_WIDTH, glue)
    caption = _Caption(line, sub_cfg, family, glue, rows, words)

    events: list[str] = []
    if sub_cfg["box"]["enabled"]:
        events.extend(_line_box_events(caption, layers.line_box))
    for original in caption.originals:
        tags = f"\\an5\\pos({CENTER_X},{round(original.center_y)})\\fs{original.size}"
        events.extend(_sub_event(layers.text, float(line.start), float(line.end), tags, original.text))
    if not rows:
        return events

    row_ys = caption.row_ys
    plain_tags = f"\\q2\\an5\\pos({CENTER_X},{round((row_ys[0] + row_ys[-1]) / 2.0)})"
    plain_text = "\\N".join(glue.join(row) for row in rows)
    cursor = float(line.start)
    for i, (word_start, end) in enumerate(_active_intervals(words, line)):
        start = max(cursor, word_start)
        if ass_timestamp(start) == ass_timestamp(end) or end <= start:
            continue
        events.extend(_sub_event(layers.text, cursor, start, plain_tags, plain_text))
        placed = caption.placed(i)
        if sub_cfg["highlight_box"]["enabled"]:
            events.extend(_word_box_events(caption, placed[i], start, end, layers.word_box))
        for j, word in enumerate(placed):
            if j != i:
                tags = f"\\an5\\pos({round(word.cx)},{round(word.cy)})"
                events.extend(_sub_event(layers.text, start, end, tags, word.text))
        # Last, so a word that pops or grows stays above its neighbours.
        events.extend(_active_word_events(caption, placed[i], start, end, layers.text))
        cursor = end
    events.extend(_sub_event(layers.text, cursor, float(line.end), plain_tags, plain_text))
    return events
