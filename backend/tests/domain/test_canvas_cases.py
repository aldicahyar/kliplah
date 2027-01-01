"""V20: shared/canvas_cases.json is what the backend computes today (the editor tests against the same file)."""
import json

import pytest

from app.domain.canvas import CANVASES
from scripts.export_canvas_cases import OUT_PATH, build_cases, picture_placement

STORED = json.loads(OUT_PATH.read_text(encoding="utf-8")) if OUT_PATH.is_file() else {}


def test_stored_cases_are_current():
    fresh = json.loads(json.dumps(build_cases()))
    assert list(STORED) == list(fresh)
    for group, cases in fresh.items():
        assert STORED[group] == cases, f"{group}: jalankan scripts/export_canvas_cases.py"


@pytest.mark.parametrize("group", ["offset_y", "hook_max_chars", "framing", "zoom_window", "sticker_center", "people_split"])
def test_aspects_are_covered(group):
    aspects = {case["aspect"] for case in STORED[group]}
    assert aspects == ({"1:1", "16:9", "2.39:1"} if group in ("zoom_window", "sticker_center") else set(CANVASES))


def test_portrait_cases_cover_the_old_fallback_to_blur():
    kinds = {case["expected"]["kind"] for case in STORED["framing"]
             if case["aspect"] == "9:16" and case["layout"] == "face_crop"}
    assert kinds == {"crop", "fit"}


@pytest.mark.parametrize("aspect, layout, params, src, expected", [
    # Crop: 1920x822 at (0, 86) is stretched to 2520x1080, so the picture hangs over the top by 86 * 1080/822.
    ("21:9", "face_crop", {}, (1920, 1080),
     {"kind": "crop", "x": 0.0, "y": -112.992701, "w": 2520.0, "h": 1418.978102}),
    ("4:5", "fit_solid", {}, (1920, 1080), {"kind": "fit", "x": 0.0, "y": 169.0, "w": 1080.0, "h": 608.0}),
    # 9:16 keeps the overlay expression (H-h)/2-288 and lets ffmpeg pick the height.
    ("9:16", "fit_solid", {}, (1920, 1080), {"kind": "fit", "x": 0.0, "y": 368.0, "w": 1080.0, "h": 608.0}),
    # 540 wide at 4:3 is 405 px: ffmpeg rounds the tie up to 406, Python's round() would give 404.
    ("9:16", "fit_blur", {"scale": 0.5}, (1440, 1080),
     {"kind": "fit", "x": 270.0, "y": 757.0, "w": 540.0, "h": 406.0}),
    ("9:16", "face_crop", {"zoom": 1.7}, (600, 1920),
     {"kind": "fit", "x": 0.0, "y": -768.0, "w": 1080.0, "h": 3456.0}),
])
def test_picture_placement(aspect, layout, params, src, expected):
    assert picture_placement(CANVASES[aspect], layout, params, *src) == expected


def test_split_cases_cover_two_and_three_people_from_every_source():
    cases = STORED["people_split"]
    assert len(cases) == len(CANVASES) * 3 * 2
    assert {len(case["people"]) for case in cases} == {2, 3}
    for case in cases:
        canvas = CANVASES[case["aspect"]]
        assert sum(w * h for _, _, w, h in (row["part"] for row in case["expected"])) == canvas.width * canvas.height
