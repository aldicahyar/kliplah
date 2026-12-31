"""V22: size, line breaks, place and ASS lines of the text on a cover."""
import math
import re

import pytest

from app.domain.canvas import CANVASES
from app.domain.cover import ClassicCoverSpec, CoverFace, cover_crop
from app.domain.style import default_style, effective_style
from app.pipeline.ass_cover import CoverZone, cover_ass, cover_text, cover_zone, covers_face, fit_rows
from app.pipeline.caption_layout import text_width
from app.pipeline.text_box import BoxRect

PORTRAIT, WIDE = CANVASES["9:16"], CANVASES["16:9"]
LAYOUTS = ("bawah", "atas", "bawah_kecil_atas")
FRAME = {"kind": "frame", "project_id": "p", "source_t": 1.0}


def cover(text: str = "PIKIR TIGA KALI", **values) -> ClassicCoverSpec:
    return ClassicCoverSpec.model_validate({"base": FRAME, "text": text, **values})


def look(**patch) -> dict:
    return effective_style(default_style(), {"source_label": patch})["source_label"]


def boxes(layout) -> dict[str, BoxRect]:
    found = {"main": layout.main, "small": layout.small, "label": layout.label}
    rects = {name: block.rect for name, block in found.items() if block is not None}
    return rects if layout.logo_box is None else {**rects, "logo": layout.logo_box}


def assert_apart_and_inside(rects: dict[str, BoxRect], zone: CoverZone) -> None:
    for rect in rects.values():
        assert rect.w > 0 and rect.h > 0
        assert rect.x >= zone.x - 0.5 and rect.x + rect.w <= zone.x + zone.w + 0.5
        assert rect.y >= zone.y - 0.5 and rect.y + rect.h <= zone.y + zone.h + 0.5
    ordered = sorted(rects.values(), key=lambda rect: rect.y)
    assert all(upper.y + upper.h <= lower.y + 0.5 for upper, lower in zip(ordered, ordered[1:]))


def test_zone_of_portrait_and_wide():
    assert cover_zone(PORTRAIT) == CoverZone(140, 240, 800, 1440, 800, 384, "center")
    wide = cover_zone(WIDE)
    assert (wide.x, wide.w, wide.align) == (96, 1728, "left")
    assert math.isclose(wide.text_w, 1036.8) and math.isclose(wide.max_text_h, 0.34 * 1080)
    square = cover_zone(CANVASES["1:1"])
    assert (square.x, square.w, square.text_w, square.align) == (54, 972, 972, "center")
    assert math.isclose(square.y, 75.6) and math.isclose(square.max_text_h, 216)


@pytest.mark.parametrize("aspect", list(CANVASES))
@pytest.mark.parametrize("layout", LAYOUTS)
@pytest.mark.parametrize("label, logo", [
    (("YT: Budi", look()), (200, 80)),
    (("M" * 60, look(size=80, box={"enabled": True, "padding": 40})), (600, 600)),
    (("Nama", look(size=200, box={"enabled": True, "padding": 60})), (1080, 1080)),
])
def test_all_blocks_stay_in_the_zone(aspect, layout, label, logo):
    canvas = CANVASES[aspect]
    spec = cover(layout=layout, small_text=("huruf panjang yang tetap muat, " * 2)[:50])
    rects = boxes(cover_text(spec, canvas, label, logo))
    assert set(rects) == {"main", "small", "label", "logo"}
    assert_apart_and_inside(rects, cover_zone(canvas))


@pytest.mark.parametrize("text", ["今日は大事な話をします", "วันนี้มีเรื่องสำคัญ", "gajah pergi jauh"])
@pytest.mark.parametrize("aspect", ["9:16", "16:9"])
def test_other_scripts_and_tails_stay_in_the_zone(text, aspect):
    canvas = CANVASES[aspect]
    layout = cover_text(cover(text, small_text=text, uppercase=False), canvas, None, None)
    assert_apart_and_inside(boxes(layout), cover_zone(canvas))
    assert "CoverMain" in cover_ass(cover(text, uppercase=False), layout, canvas)


def test_best_split_wins():
    main = cover_text(cover(), PORTRAIT, None, None).main
    assert main.rows == ("PIKIR", "TIGA KALI")
    assert max(text_width(row, "Anton", main.size) for row in main.rows) <= 800
    single = cover_text(cover("OK"), PORTRAIT, None, None).main
    assert single.rows == ("OK",)
    assert 0.95 * 384 <= single.rect.h <= 384


def test_one_row_wins_a_tie():
    """With room for the largest allowed size either way, a second row adds nothing."""
    assert fit_rows("AB CD", "Anton", 5000, 5000, 64) == (("AB CD",), 64)


def test_long_word_stays_in_zone():
    main = cover_text(cover("M" * 40), PORTRAIT, None, None).main
    assert main.rows == ("M" * 40,)
    assert text_width(main.rows[0], "Anton", main.size) <= 800


def test_only_the_main_text_is_uppercase():
    layout = cover_text(cover("pikir dulu", small_text="cerita asli"), PORTRAIT, None, None)
    assert " ".join(layout.main.rows) == "PIKIR DULU"
    assert layout.small.rows == ("cerita asli",)
    plain = cover_text(cover("pikir dulu", uppercase=False), PORTRAIT, None, None)
    assert " ".join(plain.main.rows) == "pikir dulu"


def test_small_text_keeps_its_limits():
    small = cover_text(cover(small_text="ok"), PORTRAIT, None, None).small
    assert small.size == 64
    crowded = cover_text(cover(small_text="M" * 24 + " " + "M" * 25), PORTRAIT, None, None).small
    assert crowded.size < 64 and crowded.rect.h <= 192


@pytest.mark.parametrize("layout, order", [
    ("bawah", ["label", "logo", "main", "small"]),
    ("atas", ["main", "small", "label", "logo"]),
    ("bawah_kecil_atas", ["small", "label", "logo", "main"]),
])
def test_order_and_sides(layout, order):
    rects = boxes(cover_text(cover(layout=layout, small_text="ep. 12"), PORTRAIT, ("YT: Budi", look()), (200, 80)))
    zone = cover_zone(PORTRAIT)
    assert sorted(rects, key=lambda name: rects[name].y) == order
    assert math.isclose(rects[order[0]].y, zone.y, abs_tol=0.5)
    last = rects[order[-1]]
    assert math.isclose(last.y + last.h, zone.y + zone.h, abs_tol=0.5)
    assert math.isclose(rects["label"].x, zone.x, abs_tol=0.5)
    assert math.isclose(rects["logo"].x + rects["logo"].w, zone.x + zone.w, abs_tol=0.5)


def test_wide_text_is_left_aligned():
    layout = cover_text(cover(small_text="ep. 12"), WIDE, None, None)
    assert layout.main.rect.x == layout.small.rect.x == 96
    assert r"\an4\pos(96," in cover_ass(cover(small_text="ep. 12"), layout, WIDE)


def test_empty_text_has_no_block():
    layout = cover_text(cover(""), PORTRAIT, None, None)
    assert (layout.main, layout.small, layout.label, layout.logo_box) == (None, None, None, None)
    only_small = cover_text(cover("", small_text="ep. 12"), PORTRAIT, None, None)
    assert only_small.main is None and only_small.small is not None
    assert not covers_face(only_small, cover_crop(cover().base, 1080, 1920, PORTRAIT),
                           CoverFace(x0=0, y0=0, x1=1, y1=1), (1080, 1920), PORTRAIT)
    assert "Dialogue" not in cover_ass(cover(""), layout, PORTRAIT)


def _events(document: str, style: str) -> list[str]:
    return [line for line in document.splitlines() if line.startswith("Dialogue") and f",{style}," in line]


@pytest.mark.parametrize("raw", [r"{\b1}HALO\NDUNIA", "{\\pos(0,0)}HALO\r\nDUNIA"])
def test_text_cannot_inject_ass_tags(raw):
    # Built without validation, so the line break reaches the ASS code too.
    spec = cover().model_copy(update={"text": raw, "small_text": raw})
    document = cover_ass(spec, cover_text(spec, PORTRAIT, None, None), PORTRAIT)
    events = [line for line in document.splitlines() if line.startswith("Dialogue")]
    assert len(events) >= 4
    assert "\\b1" not in document and "\\N" not in document and "pos(0,0)}" not in document
    assert all(re.fullmatch(r"\{[^{}]*\}[^{}\\]*", line.split(",,0,0,0,,", 1)[1]) for line in events)


def _accented(document: str) -> list[str]:
    return re.findall(r"\\1c&H0055CCFF&\}([^{]*)\{", document)


@pytest.mark.parametrize("index, expected", [(0, ["PIKIR"]), (1, ["TIGA"]), (2, ["KALI"]), (9, []), (None, [])])
def test_accent_colors_one_word(index, expected):
    spec = cover(accent_color="#FFCC55", accent_word=index)
    assert _accented(cover_ass(spec, cover_text(spec, PORTRAIT, None, None), PORTRAIT)) == expected


def test_accent_needs_a_color():
    spec = cover(accent_word=1)
    assert "\\1c" not in "\n".join(
        line for line in cover_ass(spec, cover_text(spec, PORTRAIT, None, None), PORTRAIT).splitlines()
        if "\\blur" not in line)


def test_text_has_no_outline_and_a_soft_shadow():
    spec = cover(small_text="ep. 12")
    document = cover_ass(spec, cover_text(spec, PORTRAIT, ("YT: Budi", look()), None), PORTRAIT)
    styles = [line.split(",") for line in document.splitlines() if line.startswith("Style: Cover")]
    assert len(styles) == 2 and {columns[16] for columns in styles} == {"0"}
    shadows = [line for line in document.splitlines() if "\\blur18" in line]
    assert len(shadows) == 3 and all(line.startswith("Dialogue: 0,") for line in shadows)


@pytest.mark.parametrize("changes", [
    {"timing": "custom", "start": 5.0, "end": 8.0}, {"timing": "end"}, {"animation": {"in": "typewriter", "out": "fade"}},
    {"x": 0.9, "y": 0.9},
])
def test_label_is_whole_and_still(changes):
    def document(style: dict) -> str:
        spec = cover()
        return cover_ass(spec, cover_text(spec, PORTRAIT, ("YT: Budi", style), None), PORTRAIT)

    assert document(look(**changes)) == document(look())
    (event,) = _events(document(look(**changes)), "SourceLabel")
    assert event.startswith("Dialogue: ") and ",0:00:00.00," in event and event.endswith("}YT: Budi")


@pytest.mark.parametrize("layout, crop, face_y, expected", [
    ("atas", {}, (0.12, 0.30), True),
    ("bawah", {}, (0.12, 0.30), False),
    ("bawah", {}, (0.38, 0.48), False),
    ("bawah", {"zoom": 2.0, "focus_y": 0.0}, (0.38, 0.48), True),  # the same face, moved down by the zoom
    ("bawah", {"zoom": 2.0, "focus_y": 1.0}, (0.38, 0.48), False),
    ("atas", {}, (0.32, 0.60), False),  # only touches it: less than a tenth of the face
])
def test_face_warning(layout, crop, face_y, expected):
    spec = ClassicCoverSpec.model_validate({"base": {**FRAME, **crop}, "text": "PIKIR TIGA KALI", "layout": layout})
    placed = cover_text(spec, PORTRAIT, None, None)
    window = cover_crop(spec.base, 1080, 1920, PORTRAIT)
    face = CoverFace(x0=0.35, y0=face_y[0], x1=0.65, y1=face_y[1])
    assert covers_face(placed, window, face, (1080, 1920), PORTRAIT) is expected
    assert not covers_face(placed, window, None, (1080, 1920), PORTRAIT)
