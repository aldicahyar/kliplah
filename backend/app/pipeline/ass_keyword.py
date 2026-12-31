"""ASS events for subtitle lines with marked words (V25a): every word has one fixed place for the whole line."""
from __future__ import annotations

from dataclasses import dataclass

from app.core.models import SubtitleLine
from app.domain.canvas import Canvas
from app.domain.emphasis import highlight_family
from app.domain.shapes import _round_half_up
from app.domain.subtitle_words import tokenize_text
from app.domain.text_animation import duration
from app.domain.text_marks import keyword_phrases
from app.pipeline.ass_caption_anim import _layer1_word_events, resolve_line_animation, word_scale_tag
from app.pipeline.ass_emphasis import EmphasisLayers, _sub_event, word_font_tags
from app.pipeline.ass_original import original_text_events, original_text_rows
from app.pipeline.ass_shadow import shadow_opacity
from app.pipeline.ass_text_box import box_events
from app.pipeline.caption_layout import PlacedWord, glue_for_language, line_height
from app.pipeline.keyword_layout import KeywordLook, KeywordRow, keyword_layout, phrase_rects
from app.pipeline.subtitles import ass_color, ass_timestamp, sanitize_ass_text
from app.pipeline.text_box import BoxRect, TextRow, pad_v_ratio, text_box_rects, union_bounds

# A word timed at the very end of its line still shows for about three frames.
MIN_SHOWN_S = 0.1


def shows_keywords(line: SubtitleLine, sub_cfg: dict) -> bool:
    """True when ``line`` is drawn word by word because of its marks."""
    return sub_cfg["mode"] == "keyword" and bool(line.marks)


def keyword_animation(animation: dict) -> dict:
    """Animation used in keyword mode: a left over "active word" animation counts as none."""
    return {**animation, "mode": "none"} if animation.get("mode") == "active" else animation


def line_style(line: SubtitleLine, sub_cfg: dict) -> dict:
    """Return the subtitle style of one line: its own animation and text colour over those of the clip."""
    animation = resolve_line_animation(line, sub_cfg.get("animation") or {})
    if sub_cfg["mode"] == "keyword":
        animation = keyword_animation(animation)
    return {**sub_cfg, "animation": animation, "color": line.color or sub_cfg["color"]}


@dataclass(frozen=True)
class _Caption:
    """One line with its words placed and timed."""

    line: SubtitleLine
    cfg: dict
    look: KeywordLook
    rows: list[KeywordRow]
    marks: list[int]
    starts: list[float]
    canvas: Canvas

    @property
    def words(self) -> list[PlacedWord]:
        return [word for row in self.rows for word in row.words]

    @property
    def originals(self) -> list[TextRow]:
        """Rows of the original text, directly above the first screen row."""
        look = self.look
        # A row of the main font whose top is the top of the first screen row, however tall that is.
        row_ys = [self.rows[0].top + line_height(look.family, look.size) / 2.0] if self.rows else []
        return original_text_rows(
            self.line, row_ys, look.family, look.size, look.anchor, look.offset_y, self.canvas
        )


def _word_starts(line: SubtitleLine, count: int) -> list[float]:
    """Return when each of the ``count`` words appears.

    Times that belong to another text, or lie outside the line altogether, are replaced by an even spread.
    """
    start, end = float(line.start), float(line.end)
    starts = [float(word.start) for word in line.words]
    if len(starts) != count or all(word.start >= end or word.end <= start for word in line.words):
        starts = [start + i * (end - start) / count for i in range(count)]
    latest = max(start, end - MIN_SHOWN_S)
    return [min(latest, max(start, at)) for at in starts]


def _place_line(line: SubtitleLine, cfg: dict, family: str, language: str | None, canvas: Canvas) -> _Caption:
    # The text, not ``line.words``: marks count the words of the text.
    tokens = [sanitize_ass_text(token) for token in tokenize_text(line.text, language)]
    marks = [i for i in line.marks if i < len(tokens)]
    look = KeywordLook(
        family=family,
        size=int(cfg["size"]),
        scale=float(cfg["highlight_scale"]),
        highlight_family=highlight_family(cfg, family),
        glue=glue_for_language(language),
        anchor=cfg["position"]["anchor"],
        offset_y=int(cfg["position"]["offset_y"]),
    )
    animated = cfg["animation"]["mode"] == "word"
    starts = _word_starts(line, len(tokens)) if animated else [float(line.start)] * len(tokens)
    # A word whose letters were all removed must not make its row taller.
    rows = keyword_layout(tokens, [i for i in marks if tokens[i]], look, canvas)
    return _Caption(line, cfg, look, rows, marks, starts, canvas)


def _line_box_rects(caption: _Caption) -> list[BoxRect]:
    """Background of the whole line, as wide and tall as its screen rows; empty when it is off."""
    if not caption.cfg["box"]["enabled"]:
        return []
    box, canvas = caption.cfg["box"], caption.canvas
    padding = int(box["padding"])
    pad_v = _round_half_up(padding * pad_v_ratio())
    rects = text_box_rects(caption.originals, caption.look.family, padding, "text", canvas=canvas)
    rects += [
        BoxRect(
            x=canvas.width / 2.0 - row.width / 2.0 - padding,
            y=row.top - pad_v,
            w=row.width + 2 * padding,
            h=row.height + 2 * pad_v,
        )
        for row in caption.rows
    ]
    if rects and box.get("width", "text") == "full":
        bounds = union_bounds(rects)
        rects = [BoxRect(x=0.0, y=bounds.y, w=float(canvas.width), h=bounds.h)]
    return rects


def _phrase_boxes(caption: _Caption) -> list[tuple[tuple[int, int], list[BoxRect]]]:
    """Every keyword phrase of the line with its boxes: none when they are off or the phrase has no letters."""
    box, words = caption.cfg["highlight_box"], caption.words
    return [
        (
            phrase,
            phrase_rects(caption.rows, phrase, caption.look, int(box["padding"]))
            if box["enabled"] and any(word.text for word in words[slice(*phrase)])
            else [],
        )
        for phrase in keyword_phrases(caption.marks)
    ]


def _phrase_box_events(caption: _Caption, layer: int) -> list[str]:
    """Boxes behind the keywords; each appears with the first word of its phrase and stays until the line ends."""
    box = caption.cfg["highlight_box"]
    colors = box.get("colors") or [box["color"]]
    events: list[str] = []
    # A phrase without a box is counted too, because ``keywords_before`` of the later lines counts it.
    for n, (phrase, rects) in enumerate(_phrase_boxes(caption), start=caption.line.keywords_before):
        colored = {**box, "color": colors[n % len(colors)]}
        events.extend(
            box_events(layer, "SubBox", caption.starts[phrase[0]], float(caption.line.end), rects, colored)
        )
    return events


def _block_top(caption: _Caption) -> float:
    """Y of the highest edge of the drawn line: its first row, the original text, or a box around them."""
    boxes = [*_line_box_rects(caption), *(rect for _, rects in _phrase_boxes(caption) for rect in rects)]
    originals = [row.center_y - line_height(caption.look.family, row.size) / 2.0 for row in caption.originals]
    return min([row.top for row in caption.rows] + originals + [rect.y for rect in boxes])


def keyword_block_tops(lines: list[SubtitleLine], style: dict, canvas: Canvas) -> list[float | None]:
    """Return per line the top of the drawn text in canvas px, or ``None`` for a line without drawn keywords.

    What sits above the subtitle, such as the speaker emoji, has to make room for the taller rows.
    """
    sub_cfg, family = style["subtitle"], style["font_family"]
    return [
        _block_top(_place_line(line, line_style(line, sub_cfg), family, line.language, canvas))
        if shows_keywords(line, sub_cfg) else None
        for line in lines
    ]


def _animation_end(caption: _Caption, index: int, text: str) -> float:
    start, end = caption.starts[index], float(caption.line.end)
    next_start = caption.starts[index + 1] if index + 1 < len(caption.starts) else end
    # Only "typewriter" looks at the gap: a word is typed before the next one starts.
    length = duration("word", caption.cfg["animation"]["type"], chars=len(text), gap=max(0.0, next_start - start))
    return min(end, start + length)


def _word_events(caption: _Caption, index: int, word: PlacedWord, layer: int) -> list[str]:
    """Emit one word: its animation first, when there is one, then its resting state until the line ends."""
    cfg = caption.cfg
    marked = index in caption.marks
    on_box = marked and bool(cfg["highlight_box"]["enabled"])
    color = ass_color(cfg["highlight_color"]) if marked else None
    look_tags = ("\\bord0" if on_box else "") + word_font_tags(word.font)
    start = caption.starts[index]
    events: list[str] = []
    if cfg["animation"]["mode"] == "word":
        rest_start = _animation_end(caption, index, word.text)
        if ass_timestamp(rest_start) != ass_timestamp(start):
            has_outline = not on_box and not (cfg["box"]["enabled"] and cfg["box"].get("filled", True))
            events = _layer1_word_events(
                "word", cfg["animation"]["type"], word.text, start, rest_start, word.cx, word.cy, has_outline, color,
                word_layer=layer, base_scale=word.scale, base_shadow_opacity=shadow_opacity(cfg),
                extra_tags=look_tags,
            )
            start = rest_start
    color_tag = f"\\1c{color}&" if color else ""
    tags = f"\\an5\\pos({round(word.cx)},{round(word.cy)}){color_tag}{look_tags}{word_scale_tag(word.scale)}"
    return [*events, *_sub_event(layer, start, float(caption.line.end), tags, word.text)]


def keyword_caption_events(
    line: SubtitleLine,
    sub_cfg: dict,
    family: str,
    language: str | None,
    layers: EmphasisLayers,
    canvas: Canvas,
) -> list[str]:
    """Emit boxes and placed words for ``line``; ``sub_cfg`` is the style of the line (``line_style``)."""
    caption = _place_line(line, sub_cfg, family, language, canvas)
    start, end = float(line.start), float(line.end)
    events = box_events(layers.line_box, "SubBox", start, end, _line_box_rects(caption), sub_cfg["box"])
    events.extend(_phrase_box_events(caption, layers.word_box))
    events.extend(original_text_events(line, caption.originals, layers.text, canvas))
    for i, word in enumerate(caption.words):
        if word.text:
            events.extend(_word_events(caption, i, word, layers.text))
    return events
