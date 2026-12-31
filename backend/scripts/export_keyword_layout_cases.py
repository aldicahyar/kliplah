"""Export places of marked words to ``shared/keyword_layout_cases.json`` for the editor's tests (V25a).

Run from ``backend/``: ``uv run python scripts/export_keyword_layout_cases.py``.
"""
import json
import sys
from dataclasses import asdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.core.config import REPO_DIR  # noqa: E402
from app.core.fs import atomic_write_text  # noqa: E402
from app.domain.canvas import canvas_for  # noqa: E402
from app.domain.text_marks import keyword_phrases  # noqa: E402
from app.pipeline.caption_layout import PlacedWord  # noqa: E402
from app.pipeline.keyword_layout import (  # noqa: E402
    KeywordLook,
    KeywordRow,
    keyword_layout,
    phrase_rects,
)

DECIMALS = 4
PADDING = 20
BASE_LOOK = {
    "family": "Montserrat ExtraBold", "size": 88, "scale": 1.5, "highlight_family": None,
    "glue": " ", "anchor": "bottom", "offset_y": 420,
}
SECOND = {"highlight_family": "DM Serif Display Italic", "size": 64, "scale": 2.0}
SHORT = "ini rahasia kita".split()
LONG = "kata biasa lalu ada rahasia besar di sini".split()


def _cases() -> list[tuple[str, list[str], list[int], dict, str]]:
    """Return ``(name, tokens, marks, look changes, aspect)`` rows."""
    return [
        ("no tokens", [], [], {}, "9:16"),
        ("no marks", LONG, [], {}, "9:16"),
        ("no marks, equal widths", "abc de cab ed bca de abc ed cba de bac ed".split(), [], {}, "9:16"),
        ("plain word too wide", ["a", "W" * 30, "b"], [], {}, "9:16"),
        ("main font, one row", SHORT, [1], {"size": 64}, "9:16"),
        ("main font, two rows", LONG, [4], {}, "9:16"),
        ("second font, one row", SHORT, [1], SECOND, "9:16"),
        *((f"second font, {anchor}", LONG, [4, 5], {**SECOND, "anchor": anchor, "offset_y": 160}, "9:16")
          for anchor in ("top", "middle", "bottom")),
        ("second font, wide canvas", LONG, [1, 4], {**SECOND, "size": 120, "offset_y": 90}, "16:9"),
        ("tall font with line gap", LONG, [4], {"family": "Poppins Black", "highlight_family": "Anton"}, "9:16"),
        ("missing glyph uses main font", ["kunci", "한국"], [0, 1], SECOND, "9:16"),
        ("long keyword shrinks", ["transformasi"], [0], {"size": 104, "scale": 2.4}, "9:16"),
        ("shrunk below one", ["ini", "W" * 20, "itu"], [1], {}, "9:16"),
        ("smallest scale", ["W" * 400], [0], {}, "9:16"),
        ("phrase over two rows", ["transformasi", "digital"], [0, 1], {"scale": 2.0}, "9:16"),
        ("phrase over two rows, two scales", "ini soal pertanggungjawaban uang".split(), [2, 3],
         {"scale": 2.4}, "9:16"),
        ("phrases at both edges", LONG, [0, 1, 7], {}, "9:16"),
        ("no glue", list("今日は新しい秘密を話します"), [5, 6],
         {"family": "Noto Sans JP", "glue": "", "scale": 1.6}, "9:16"),
    ]


def _rounded(values: dict[str, float]) -> dict[str, float]:
    return {key: round(value, DECIMALS) for key, value in values.items()}


def _word_json(word: PlacedWord) -> dict:
    numbers = _rounded({"cx": word.cx, "cy": word.cy, "width": word.width, "scale": word.scale})
    return {"text": word.text, **numbers, "font": asdict(word.font) if word.font else None}


def _row_json(row: KeywordRow) -> dict:
    numbers = _rounded({"top": row.top, "height": row.height, "baseline": row.baseline, "width": row.width})
    return {"first": row.first, **numbers, "words": [_word_json(word) for word in row.words]}


def _case_json(name: str, tokens: list[str], marks: list[int], changes: dict, aspect: str) -> dict:
    look = KeywordLook(**{**BASE_LOOK, **changes})
    canvas = canvas_for(aspect)
    rows = keyword_layout(tokens, marks, look, canvas)
    rects = [
        {
            "phrase": list(phrase),
            "rects": [_rounded(asdict(rect)) for rect in phrase_rects(rows, phrase, look, PADDING)],
        }
        for phrase in keyword_phrases(marks)
    ]
    return {
        "name": name, "tokens": tokens, "marks": marks, "look": asdict(look), "aspect": aspect,
        "canvas": {"width": canvas.width, "height": canvas.height}, "padding": PADDING,
        "expected": {"rows": [_row_json(row) for row in rows], "phrase_rects": rects},
    }


def main() -> None:
    cases = [_case_json(*case) for case in _cases()]
    path = REPO_DIR / "shared" / "keyword_layout_cases.json"
    lines = ",\n".join(f"  {json.dumps(case, ensure_ascii=False)}" for case in cases)
    atomic_write_text(path, f'{{"cases": [\n{lines}\n]}}\n')
    print(f"wrote {path}")


if __name__ == "__main__":
    main()
