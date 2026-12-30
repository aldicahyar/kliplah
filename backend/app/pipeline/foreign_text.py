"""Text that a font cannot draw itself (V23): emoji, Arabic, Japanese. The renderer borrows another font for it, whose
sizes are not in our tables, so its rows get generous room and are left to the renderer as a whole."""
import math
from collections.abc import Iterator

from app.pipeline.caption_layout import font_metrics, text_width

_BORROWED_WIDTH = 1.05  # of the ASS size: the widest emoji, and more than any letter


def needs_other_font(text: str, family: str) -> bool:
    known = font_metrics(family)["advances"]
    return any(str(ord(char)) not in known for char in text if not char.isspace())


def _width(text: str, family: str) -> float:
    """At size 1; never less than what is really drawn."""
    known = font_metrics(family)["advances"]
    return sum(text_width(char, family, 1) if char.isspace() or str(ord(char)) in known else _BORROWED_WIDTH
               for char in text)


def fit_foreign_rows(
    splits: Iterator[tuple[str, ...]], family: str, max_w: float, max_h: float, max_size: int | None
) -> tuple[tuple[str, ...], int, float]:
    """The split with the largest letters, their size, and the width they need. Every row is one size high."""
    limit = math.inf if max_size is None else max_size

    def measured(rows: tuple[str, ...]) -> tuple[int, float]:
        width = max(_width(row, family) for row in rows)
        return max(1, math.floor(min(max_w / width, max_h / len(rows), limit))), width

    rows, (size, width) = max(((rows, measured(rows)) for rows in splits), key=lambda found: found[1][0])
    return rows, size, width * size
