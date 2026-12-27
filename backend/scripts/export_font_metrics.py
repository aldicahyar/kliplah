"""Export bundled font metrics (hhea, units_per_em, glyph advances) to ``shared/font_metrics.json``.

Run from ``backend/``: ``uv run python scripts/export_font_metrics.py``.
"""
import json
import math
import sys
from pathlib import Path

from fontTools.pens.boundsPen import BoundsPen
from fontTools.ttLib import TTFont

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.core.config import REPO_DIR  # noqa: E402
from app.domain.fonts import FONTS_DIR, load_fonts  # noqa: E402

CODEPOINT_RANGES = (
    (0x0020, 0x024F),
    (0x2000, 0x206F),
    (0x20A0, 0x20CF),
)


def _cap_height(tt: TTFont, cmap: dict[int, str]) -> int:
    glyph_name = cmap.get(ord("H"))
    if not glyph_name:
        return 0
    glyph_set = tt.getGlyphSet()
    pen = BoundsPen(glyph_set)
    glyph_set[glyph_name].draw(pen)
    if pen.bounds is None:
        return 0
    # Round half up so Python and exported JSON stay consistent.
    return math.floor(float(pen.bounds[3]) + 0.5)


def compute_font_metrics() -> dict:
    """Compute font metrics dict for all fonts in ``shared/fonts.json``."""
    out: dict[str, dict] = {}
    for font in load_fonts():
        tt = TTFont(FONTS_DIR / font.file)
        try:
            cmap = tt.getBestCmap() or {}
            hmtx = tt["hmtx"].metrics
            hhea = tt["hhea"]
            os2 = tt["OS/2"]
            head = tt["head"]
            advances: dict[str, int] = {}
            for lo, hi in CODEPOINT_RANGES:
                for cp in range(lo, hi + 1):
                    glyph = cmap.get(cp)
                    if glyph and glyph in hmtx:
                        advances[str(cp)] = int(hmtx[glyph][0])
            out[font.family] = {
                "units_per_em": int(head.unitsPerEm),
                "ascender": int(hhea.ascender),
                "descender": int(hhea.descender),
                "line_gap": int(hhea.lineGap),
                "win_ascent": int(os2.usWinAscent),
                "win_descent": int(os2.usWinDescent),
                "cap_height": _cap_height(tt, cmap),
                "ass_em_scale": float(font.ass_em_scale),
                "advances": advances,
            }
        finally:
            tt.close()
    return out


def main() -> None:
    shared = REPO_DIR / "shared"
    shared.mkdir(parents=True, exist_ok=True)
    path = shared / "font_metrics.json"
    text = json.dumps(compute_font_metrics(), indent=2, ensure_ascii=False) + "\n"
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(text, encoding="utf-8", newline="\n")
    tmp.replace(path)
    print(f"wrote {path}")


if __name__ == "__main__":
    main()
