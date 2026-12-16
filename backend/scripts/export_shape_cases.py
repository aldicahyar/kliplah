"""Export shared shape geometry test cases to ``shared/shape_cases.json``.

Run from ``backend/``: ``uv run python scripts/export_shape_cases.py``.
"""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.core.config import REPO_DIR  # noqa: E402
from app.domain.shapes import HOLLOW_KINDS, SHAPE_DEFAULTS, SHAPE_KINDS, shape_contours  # noqa: E402
from app.pipeline.ass_v2 import _arrow_polygon  # noqa: E402


def _build_cases() -> list[dict]:
    cases: list[dict] = []
    for kind in SHAPE_KINDS:
        d = SHAPE_DEFAULTS[kind]
        sizes = [(int(d["w"]), int(d["h"])), (100, 300), (500, 40)]
        for w, h in sizes:
            contours = shape_contours(kind, w, h, hollow=False, outline_width=0)
            cases.append({
                "name": f"{kind}_{w}x{h}_solid",
                "kind": kind,
                "w": w,
                "h": h,
                "hollow": False,
                "outline_width": 0,
                "contours": [[list(cmd) for cmd in c] for c in contours],
            })
        if kind in HOLLOW_KINDS:
            for ow in (2, 20):
                for w, h in sizes:
                    contours = shape_contours(kind, w, h, hollow=True, outline_width=ow)
                    cases.append({
                        "name": f"{kind}_{w}x{h}_hollow_ow{ow}",
                        "kind": kind,
                        "w": w,
                        "h": h,
                        "hollow": True,
                        "outline_width": ow,
                        "contours": [[list(cmd) for cmd in c] for c in contours],
                    })
    return cases


def _build_legacy_arrows() -> list[dict]:
    return [
        {"height": h, "ass": _arrow_polygon(h)}
        for h in (24, 80, 100, 160, 250, 400)
    ]


def main() -> None:
    cases = _build_cases()
    legacy_arrows = _build_legacy_arrows()
    out_path = REPO_DIR / "shared" / "shape_cases.json"
    text = json.dumps({"cases": cases, "legacy_arrows": legacy_arrows}, indent=2, ensure_ascii=False) + "\n"
    tmp = out_path.with_suffix(out_path.suffix + ".tmp")
    tmp.write_text(text, encoding="utf-8", newline="\n")
    tmp.replace(out_path)
    print(f"wrote {len(cases)} cases to {out_path}")


if __name__ == "__main__":
    main()
