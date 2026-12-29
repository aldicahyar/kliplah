"""Export places of the source label to ``shared/source_label_cases.json`` for the editor's tests (V21).

Run from ``backend/``: ``uv run python scripts/export_source_label_cases.py``.
"""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.core.config import REPO_DIR  # noqa: E402
from app.core.fs import atomic_write_text  # noqa: E402
from app.domain.canvas import CANVASES, canvas_for  # noqa: E402
from app.domain.source_label_presets import load_source_label_presets  # noqa: E402
from app.domain.style import default_style, effective_style  # noqa: E402
from app.pipeline.ass_source_label import source_label_layout  # noqa: E402

NAME = "YT: Deddy Corbuzier"


def _cases() -> list[tuple[str, str, dict, str]]:
    looks = {preset.id: preset.look for preset in load_source_label_presets()}
    return [
        *((f"otomatis {aspect}", NAME, {}, aspect) for aspect in CANVASES),
        ("nama panjang", "YT: " + "M" * 60, {}, "9:16"),
        ("nama panjang mendatar", "Sumber: " + "M" * 60, {"size": 120}, "16:9"),
        ("dijepit kanan bawah", NAME, {"x": 1.0, "y": 1.0}, "9:16"),
        ("tanpa kotak", NAME, {"x": 0.5, "y": 0.25, "box": {"enabled": False}}, "9:16"),
        ("jarak ganjil", NAME, {"box": {"padding": 9}}, "1:1"),
        ("huruf jepang", "YT: 日本チャンネル", {}, "9:16"),
        ("garis tepi", NAME, looks["garis-tepi"], "9:16"),
        ("elegan", NAME, looks["elegan"], "4:5"),
    ]


def main() -> None:
    rows = []
    for name, text, patch, aspect in _cases():
        style = effective_style(default_style(), {"source_label": patch})["source_label"]
        layout = source_label_layout(text, style, canvas_for(aspect))
        rect = {key: round(getattr(layout.rect, key), 3) for key in ("x", "y", "w", "h")}
        rows.append({"name": name, "text": text, "style": patch, "aspect": aspect,
                     "expected": {"size": layout.size, **rect}})
    path = REPO_DIR / "shared" / "source_label_cases.json"
    atomic_write_text(path, "[\n" + ",\n".join(f"  {json.dumps(r, ensure_ascii=False)}" for r in rows) + "\n]\n")
    print(f"wrote {path}")


if __name__ == "__main__":
    main()
