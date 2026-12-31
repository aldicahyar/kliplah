"""Text colours of subtitle lines and marked title words, set on ASS events that are already built (V25a)."""
from __future__ import annotations

import re
from collections.abc import Sequence
from itertools import accumulate

from app.domain.text_marks import mark_char_ranges
from app.pipeline.subtitles import ass_color, sanitize_ass_text, validate_hex

_RESET_TAG_RE = re.compile(r"\\r[^\\}]*")
_TEXT_PART_RE = re.compile(r"\{[^}]*\}|\\N|.")  # a tag block, a line break, or one character


def tint_line_events(events: list[str], color: str) -> list[str]:
    """Draw the ordinary text of the ``Sub`` events in ``color``.

    The tag goes first, so every colour an event sets itself (spoken word, keyword) still wins. ``\\r`` returns to the
    colour of the style, so the tag is repeated after it. Call this before the glow and shadow copies are made: they
    drop fill colours.
    """
    tag = f"\\1c{ass_color(color)}&"

    def tinted(event: str) -> str:
        fields = event.split(",", 9)
        if fields[3] != "Sub":
            return event
        # Escaped text holds no backslash but ``\N``, so ``\r`` is always a tag here.
        text = _RESET_TAG_RE.sub(lambda reset: reset[0] + tag, fields[9])
        fields[9] = f"{{{tag}{text[1:]}" if text.startswith("{") else f"{{{tag}}}{text}"
        return ",".join(fields)

    return [tinted(event) for event in events]


def title_char_ranges(title: str, marks: list[dict], language: str | None) -> list[tuple[int, int]]:
    """Ranges of the marked words in the letters, without spaces, that are drawn for ``title``.

    Marks count the words of the title as typed. ASS drops braces, and with them maybe a whole word, so the ranges are
    taken from the typed title and then moved back by the letters dropped before them.
    """
    is_drawn = [bool(sanitize_ass_text(ch).strip()) for ch in title if not ch.isspace()]
    drawn_before = list(accumulate(is_drawn, initial=0))
    ranges = mark_char_ranges(title, [mark["i"] for mark in marks], language)
    return [(drawn_before[start], drawn_before[end]) for start, end in ranges]


def _colored_text(text: str, marked: set[int], mark_tag: str, base_tag: str) -> str:
    """``text`` of an event with a colour tag wherever its letters enter or leave ``marked``."""
    out: list[str] = []
    at, is_marked = 0, False
    for part in _TEXT_PART_RE.findall(text):
        if len(part) == 1 and not part.isspace():
            if (at in marked) != is_marked:
                is_marked = not is_marked
                out.append(mark_tag if is_marked else base_tag)
            at += 1
        out.append(part)
    return "".join(out)


def color_marked_chars(
    events: list[str], region_style: str, ranges: Sequence[tuple[int, int]], mark_color: str, base_color: str
) -> list[str]:
    """Draw the letters in ``ranges`` of every ``region_style`` event in ``mark_color`` and the rest in ``base_color``.

    Letters are counted without spaces, tags, and line breaks, so wrapping does not move the colour. Only ``\\1c`` is
    added, which leaves the alpha of letters that are still being typed or faded alone.
    """
    marked = {at for start, end in ranges for at in range(start, end)}
    mark_tag, base_tag = (f"{{\\1c{ass_color(color)}&}}" for color in (mark_color, base_color))

    def colored(event: str) -> str:
        fields = event.split(",", 9)
        if fields[3] != region_style:
            return event
        fields[9] = _colored_text(fields[9], marked, mark_tag, base_tag)
        return ",".join(fields)

    return [colored(event) for event in events]


def color_title_events(events: list[str], ranges: Sequence[tuple[int, int]], hook_cfg: dict) -> list[str]:
    """Title events with the letters in ``ranges`` in the second colour; unchanged when that colour is off."""
    if not ranges or not hook_cfg.get("mark_color"):
        return events
    mark_color = validate_hex(hook_cfg["mark_color"], "Hook.mark_color")
    return color_marked_chars(events, "Hook", ranges, mark_color, hook_cfg["color"])
