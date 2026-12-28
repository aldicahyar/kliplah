"""Smaller original-language rows above the main rows of a bilingual caption."""
from __future__ import annotations

from app.core.models import SubtitleLine
from app.domain.canvas import Canvas
from app.pipeline.caption_layout import (
    balance_break_lines,
    line_height,
    row_center_ys,
)
from app.pipeline.subtitles import ORIGINAL_FONT_SCALE, ass_timestamp, sanitize_ass_text
from app.pipeline.text_box import TextRow


def original_text_rows(
    line: SubtitleLine,
    main_row_ys: list[float],
    family: str,
    main_size: int,
    anchor: str,
    offset_y: int,
    canvas: Canvas,
) -> list[TextRow]:
    """Wrap and place the original text; a long one grows upwards, away from the main rows."""
    text = sanitize_ass_text(line.original).strip() if line.original else ""
    if not text:
        return []
    size = max(1, round(main_size * ORIGINAL_FONT_SCALE))
    row_height = line_height(family, size)
    if main_row_ys:
        lowest_y = main_row_ys[0] - line_height(family, main_size) / 2.0 - row_height / 2.0
    else:
        lowest_y = row_center_ys(1, family, size, anchor, offset_y, canvas)[0]
    # The language of the original is not known here, so it only wraps at spaces, as libass does.
    rows = balance_break_lines(text.split(), family, size, canvas.caption_max_width, " ")
    return [
        TextRow(" ".join(row), size, lowest_y - (len(rows) - 1 - i) * row_height) for i, row in enumerate(rows)
    ]


def original_text_events(line: SubtitleLine, rows: list[TextRow], layer: int, canvas: Canvas) -> list[str]:
    """Emit one static event per row for the whole duration of ``line``."""
    return [
        f"Dialogue: {layer},{ass_timestamp(line.start)},{ass_timestamp(line.end)},Sub,,0,0,0,,"
        f"{{\\an5\\pos({canvas.center_x},{round(row.center_y)})\\fs{row.size}}}{row.text}"
        for row in rows
    ]
