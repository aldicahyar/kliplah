"""Export bundled font metrics (hhea, units_per_em, glyph advances) to ``shared/font_metrics.json``.

Run from ``backend/``: ``uv run python scripts/export_font_metrics.py``.
"""
import json
import sys
from pathlib import Path

from fontTools.ttLib import TTFont

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.core.config import REPO_DIR  # noqa: E402
from app.domain.fonts import FONTS_DIR, load_fonts  # noqa: E402

CODEPOINT_RANGES = (
    (0x0020, 0x024F),
    (0x2000, 0x206F),
    (0x20A0, 0x20CF),
)


def compute_font_metrics() -> dict:
    """Compute font metrics dict for all fonts in ``shared/fonts.json``."""
    out: dict[str, dict] = {}
    for font in load_fonts():
        tt = TTFont(FONTS_DIR / font.file)
        try:
            cmap = tt.getBestCmap() or {}
            hmtx = tt["hmtx"].metrics
            hhea = tt["hhea"]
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
