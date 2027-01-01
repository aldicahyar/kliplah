"""Export shared V25c parity cases (rows, cuts, labels, corners) to ``shared/title_panel_cases.json``.

Run from ``backend/``: ``uv run python scripts/export_title_panel_cases.py``.
"""
import json
import sys
from dataclasses import asdict
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.core.config import REPO_DIR  # noqa: E402
from app.domain.canvas import CANVASES, picture_canvas  # noqa: E402
from app.domain.corner_places import CornerInput, CornerPlaces, corner_places, name_floor  # noqa: E402
from app.domain.framing import PixelRect, area_cut  # noqa: E402
from app.domain.name_label import name_label_layout, named_spans  # noqa: E402
from app.domain.person_name import PersonName  # noqa: E402
from app.domain.style import default_style  # noqa: E402
from app.domain.title_panel import TITLE_PANEL_LOOKS, title_panel_layout  # noqa: E402
from app.pipeline.text_box import BoxRect  # noqa: E402


def _round_value(value: object) -> object:
    if isinstance(value, float):
        return round(value, 6)
    if isinstance(value, dict):
        return {k: _round_value(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [_round_value(v) for v in value]
    return value


def _build_rows() -> list[dict]:
    cases = [
        ("krem-merah", "9:16", "Kenapa dokter susah komunikasi?", "id", False, {}),
        ("krem-merah", "9:16", "Halo dunia", "id", False, {}),
        ("dua-pita", "9:16", "Halo dunia", "id", False, {}),
        ("label-tempel", "9:16", "Kenapa dokter susah komunikasi?", "id", True, {}),
        ("kertas-sobek", "1:1", "Kenapa dokter susah komunikasi?", "id", False, {}),
        ("kuning-komik", "16:9", "Cara sederhana mengatur waktu supaya kerja lebih fokus lagi", "id", False, {}),
        ("stabilo", "4:5", "Ini judul yang sangat panjang sekali untuk menguji batas tinggi tiga puluh persen", "id", False, {}),
        ("koran", "21:9", "Judul sangat panjang untuk menguji penyusutan huruf di rasio sangat lebar sekali", "id", False, {}),
        ("hitam-lime", "2.39:1", "Judul singkat di layar bioskop", "id", False, {}),
        ("hitam-oranye", "3:4", "W" * 60, "id", False, {}),
        ("biru-siaran", "4:3", "成功するための大切な習慣", "ja", False, {}),
    ]
    out: list[dict] = []
    for look_id, aspect, title, language, has_marks, overrides in cases:
        look = TITLE_PANEL_LOOKS[look_id]
        panel = {"enabled": True, "look": look_id, **look["panel"], **overrides}
        layout = title_panel_layout(title, panel, CANVASES[aspect], language, has_marks)
        out.append({
            "aspect": aspect,
            "title": title,
            "language": language,
            "has_marks": has_marks,
            "panel": panel,
            "expected": _round_value(asdict(layout)) if layout is not None else None,
        })
    return out


def _build_cuts() -> list[dict]:
    cases = [
        ((608, 1080, 656, 0), (1920, 1080, 0, 0), 1080, 1506),
        ((1080, 1920, 0, 0), (1080, 1920, 0, 0), 1080, 1506),
        ((608, 1080, 0, 0), (1920, 1080, 0, 0), 1080, 1506),
        ((200, 300, 1100, 50), (400, 300, 1000, 50), 1080, 500),
        ((1080, 608, 0, 437), (1080, 1920, 0, 0), 1920, 756),
        ((1920, 822, 0, 86), (1920, 1080, 0, 0), 2520, 756),
    ]
    return [
        {
            "window": {"w": w[0], "h": w[1], "x": w[2], "y": w[3]},
            "bounds": {"w": b[0], "h": b[1], "x": b[2], "y": b[3]},
            "out_w": ow,
            "out_h": oh,
            "expected": asdict(area_cut(PixelRect(*w), PixelRect(*b), ow, oh)),
        }
        for w, b, ow, oh in cases
    ]


def _build_labels() -> list[dict]:
    base = default_style()["name_label"]
    cases = [
        ("Budi Santoso", "Dokter anak", {**base}, (0, 414, 1080, 1506), 0.0),
        ("Rina", "", {**base, "look": "hitam-lime", "background": "#C6FF3D", "color": "#0C0D0F"}, (0, 0, 1080, 1080), 0.0),
        ("Tamu Panjang Sekali Namanya Tidak Habis", "Peran yang cukup panjang untuk diuji", {**base, "look": "hitam-oranye", "background": None, "color": "#FFFFFF", "accent": "#FF7A1A"}, (0, 200, 960, 880), 300.0),
        ("Budi", "Host", {**base, "x": 0.95, "y": 0.95}, (0, 400, 1080, 760), 0.0),
        ("Sari", "Narasumber", {**base, "x": 0.25, "y": 0.4}, (960, 200, 960, 880), 0.0),
    ]
    out: list[dict] = []
    for name, role, style, region, min_y in cases:
        layout = name_label_layout(PersonName(name=name, role=role), style, BoxRect(*region), min_y)
        out.append({
            "person": {"name": name, "role": role},
            "style": style,
            "region": {"x": region[0], "y": region[1], "w": region[2], "h": region[3]},
            "min_y": min_y,
            "expected": _round_value(asdict(layout)),
        })
    return out


def _build_corners() -> list[dict]:
    cases = [
        ("9:16", 0, False, 500.0, (240.0, 60.0), "top-left", 120.0),
        ("9:16", 414, True, None, (240.0, 60.0), "top-right", 120.0),
        ("9:16", 0, True, 400.0, (240.0, 60.0), "top-left", 120.0),
        ("16:9", 300, False, None, (240.0, 60.0), "top-left", 100.0),
        ("1:1", 280, True, None, None, "top-left", 80.0),
        ("4:5", 0, True, None, (200.0, 50.0), None, 0.0),
        ("3:4", 350, True, None, (220.0, 54.0), "top-center", 90.0),
        ("21:9", 260, True, None, (260.0, 56.0), "top-right", 80.0),
        ("2.39:1", 0, True, 300.0, None, "top-left", 90.0),
        ("4:3", 300, True, None, (220.0, 54.0), None, 0.0),
    ]
    out: list[dict] = []
    for aspect, panel_h, has_names, title_bottom, src_size, logo_anchor, logo_h in cases:
        res = corner_places(CornerInput(
            canvas=CANVASES[aspect],
            panel_height=panel_h,
            has_names=has_names,
            title_bottom=title_bottom,
            source_size=src_size,
            logo_anchor=logo_anchor,
            logo_height=logo_h,
        ))
        out.append({
            "aspect": aspect,
            "panel_height": panel_h,
            "has_names": has_names,
            "title_bottom": title_bottom,
            "source_size": list(src_size) if src_size is not None else None,
            "logo_anchor": logo_anchor,
            "logo_height": logo_h,
            "expected": _round_value(asdict(res)),
        })
    return out


def _build_name_floors() -> list[dict]:
    """Labels next to, touching, and under the automatic source label."""
    cases = [
        ((786.0, 489.0), (240.0, 60.0), [(54.0, 489.0, 400.0, 130.0)]),
        ((786.0, 489.0), (240.0, 60.0), [(54.0, 489.0, 400.0, 130.0), (54.0, 489.0, 900.0, 130.0)]),
        ((786.0, 489.0), (240.0, 60.0), [(54.0, 489.0, 720.0, 130.0)]),
        ((786.0, 700.0), (240.0, 60.0), [(54.0, 489.0, 900.0, 130.0)]),
        ((786.0, 489.0), (240.0, 60.0), []),
        (None, None, [(54.0, 489.0, 900.0, 130.0)]),
    ]
    return [
        {
            "source": list(source) if source is not None else None,
            "source_size": list(size) if size is not None else None,
            "first_name_min_y": 489.0,
            "labels": [{"x": x, "y": y, "w": w, "h": h} for x, y, w, h in labels],
            "expected": name_floor(CornerPlaces(414, source, 489.0), size, [BoxRect(*label) for label in labels]),
        }
        for source, size, labels in cases
    ]


def _build_spans() -> list[dict]:
    canvas = CANVASES["9:16"]
    area = picture_canvas(canvas, 400)
    segs = [
        {"start": 0.0, "end": 3.0, "layout": "face_crop", "person": {"name": "Budi", "role": "Host"}},
        {"start": 3.0, "end": 6.0, "layout": "fit_blur", "person": {"name": "Budi", "role": "Host"}},
        {
            "start": 6.0,
            "end": 10.0,
            "layout": "people_split",
            "params": {
                "people": [
                    {"x": 0.25, "y": 0.5, "zoom": 1.5, "name": "Budi", "role": "Host"},
                    {"x": 0.75, "y": 0.5, "zoom": 1.5, "name": "Rina"},
                ]
            },
        },
    ]
    spans = named_spans(segs, canvas, area)
    return [
        {
            "aspect": "9:16",
            "panel_height": 400,
            "segments": segs,
            "expected": [
                {
                    "start": span.start,
                    "end": span.end,
                    "person": span.person.model_dump(),
                    "region": _round_value(asdict(span.region)),
                    "is_first": span.is_first,
                }
                for span in spans
            ],
        }
    ]


def main() -> None:
    payload = {
        "rows": _build_rows(),
        "cuts": _build_cuts(),
        "labels": _build_labels(),
        "corners": _build_corners(),
        "name_floors": _build_name_floors(),
        "spans": _build_spans(),
    }
    path = REPO_DIR / "shared" / "title_panel_cases.json"
    text = json.dumps(payload, indent=2, ensure_ascii=False) + "\n"
    tmp = path.with_suffix(".json.tmp")
    tmp.write_text(text, encoding="utf-8", newline="\n")
    tmp.replace(path)
    print(f"wrote {path}")


if __name__ == "__main__":
    main()
