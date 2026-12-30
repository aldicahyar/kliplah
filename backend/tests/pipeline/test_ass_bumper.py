"""V23: the written parts of a card: rows, places, accent, label, and their ASS document."""
import re
from itertools import pairwise

import pytest

from app.domain.canvas import CANVASES
from app.domain.style import default_style
from app.pipeline.ass_bumper import TextArea, TextLook, TextParts, card_text, card_text_ass
from app.pipeline.caption_layout import cap_height, tail_height
from app.pipeline.text_box import BoxRect

CANVAS = CANVASES["9:16"]
AREA = TextArea(BoxRect(130, 960, 820, 560), align="center", anchor="bottom", main_h=400, rows=3)
PARTS = TextParts(main="PIKIR TIGA KALI", main_font="Anton", small="kata dokter", small_font="Rubik Bold")
LABEL = ("YT: Budi", default_style()["source_label"])


def bottom(rect: BoxRect) -> float:
    return rect.y + rect.h


def events(ass: str) -> list[str]:
    return [line for line in ass.splitlines() if line.startswith("Dialogue")]


def words(ass: str) -> list[str]:
    return [re.sub(r"\{.*?\}", "", line.split(",,", 1)[1].split(",", 4)[-1]) for line in events(ass)]


@pytest.mark.parametrize("anchor", ["top", "middle", "bottom"])
@pytest.mark.parametrize("align", ["left", "center"])
def test_everything_is_stacked_inside_the_area(anchor, align):
    area = TextArea(AREA.box, align=align, anchor=anchor, main_h=400, rows=3)
    placed = card_text(PARTS._replace(label=LABEL, logo_size=(200, 100)), area, CANVAS)
    rects = [placed.logo_box, placed.main.rect, placed.small.rect, placed.label.rect]
    assert all(above.y + above.h < below.y for above, below in zip(rects, rects[1:]))
    assert rects[0].y >= AREA.box.y - 0.01 and bottom(rects[-1]) <= bottom(AREA.box) + 0.01
    assert all(rect.x >= AREA.box.x - 0.01 and rect.x + rect.w <= AREA.box.x + AREA.box.w + 0.01 for rect in rects)
    if align == "left":
        assert {rect.x for rect in rects} == {AREA.box.x}
    if anchor == "bottom":
        assert bottom(rects[-1]) == pytest.approx(bottom(AREA.box), abs=0.01)


def test_text_rect_covers_main_and_small_text():
    placed = card_text(PARTS, AREA, CANVAS)
    assert placed.text_rect.y == placed.main.rect.y
    assert bottom(placed.text_rect) == bottom(placed.small.rect)
    assert card_text(TextParts(main="", main_font="Anton", small="", small_font="Anton"), AREA, CANVAS).text_rect is None


def test_a_long_word_is_made_small_enough():
    placed = card_text(PARTS._replace(main="W" * 40), AREA, CANVAS)
    assert placed.main.rows == ("W" * 40,) and placed.main.rect.w <= AREA.box.w


def test_up_to_the_allowed_number_of_rows():
    text = "SATU DUA TIGA EMPAT LIMA ENAM"
    narrow = TextArea(BoxRect(0, 200, 500, 900), align="left", anchor="top", main_h=900, rows=4)
    assert 3 <= len(card_text(PARTS._replace(main=text), narrow, CANVAS).main.rows) <= 4


def test_words_rise_one_after_another_and_then_stay():
    look = TextLook(accent_word=1, accent_color="#FFD21F")
    ass = card_text_ass(card_text(PARTS, AREA, CANVAS), look, CANVAS, duration=2.0, delay=0.1)
    letters = [line for line in events(ass) if r"\blur" not in line and "BumperMain" in line]
    assert [re.sub(r"\{.*?\}", "", line).rsplit(",,", 1)[1] for line in letters] == ["PIKIR", "TIGA", "KALI"]
    starts = [float(line.split(",")[1].split(":")[2]) for line in letters]
    assert starts == [0.1, 0.15, 0.2]
    assert all(r"\move(" in line and r"\fad(220,0)" in line for line in letters)
    assert [r"\1c&H001FD2FF&" in line for line in letters] == [False, True, False]
    assert "YCbCr Matrix: TV.709" in ass


@pytest.mark.parametrize("duration, latest", [(1.0, 0.6), (2.0, 0.8), (5.0, 0.8)])
def test_many_words_still_arrive_in_time(duration, latest):
    parts = PARTS._replace(main=" ".join("AB" for _ in range(13)))
    ass = card_text_ass(card_text(parts, AREA, CANVAS), TextLook(), CANVAS, duration=duration, delay=0.4)
    assert max(float(line.split(",")[1].split(":")[2]) for line in events(ass)) + 0.22 <= latest + 0.011


def test_shadow_is_optional():
    placed = card_text(PARTS, AREA, CANVAS)
    assert r"\blur" in card_text_ass(placed, TextLook(), CANVAS, duration=2.0)
    assert r"\blur" not in card_text_ass(placed, TextLook(shadow=False), CANVAS, duration=2.0)


def test_typed_codes_stay_text():
    ass = card_text_ass(card_text(PARTS._replace(main="{\\b1}A\\NB\nC", small=""), AREA, CANVAS),
                        TextLook(shadow=False), CANVAS, duration=2.0)
    shown = " ".join(re.sub(r"\{.*?\}", "", line).rsplit(",,", 1)[1] for line in events(ass))
    assert shown == "/b1A/NB C"


def test_the_label_keeps_its_own_look_without_its_place_and_time():
    style = {**default_style()["source_label"], "timing": "outro", "x": 0.9, "y": 0.9, "color": "#12AB34"}
    placed = card_text(PARTS._replace(label=("YT: Budi", style)), AREA, CANVAS)
    ass = card_text_ass(placed, TextLook(), CANVAS, duration=2.0)
    line = next(line for line in events(ass) if line.endswith("YT: Budi"))
    assert "0:00:00.00,0:00:02" in line and "34AB12" in ass


def test_nothing_written_needs_no_document():
    empty = card_text(TextParts(main="", main_font="Anton", small="", small_font="Anton"), AREA, CANVAS)
    assert card_text_ass(empty, TextLook(), CANVAS, duration=2.0) is None


def test_the_main_text_keeps_its_place_in_a_crowded_area():
    crowded = TextArea(BoxRect(96, 756, 1728, 270), align="center", anchor="bottom", main_h=170, rows=2, padding=54)
    placed = card_text(PARTS._replace(label=LABEL, logo_size=(160, 60)), crowded, CANVASES["16:9"])
    assert placed.main.rect.h >= placed.small.rect.h


def test_low_letters_stay_clear_of_the_next_row():
    parts = TextParts(main="Pikir tiga kali ya dok", main_font="Montserrat ExtraBold", small="", small_font="Anton")
    area = TextArea(BoxRect(0, 0, 900, 900), align="center", anchor="top", main_h=600, rows=3)
    block = card_text(parts, area, CANVAS).main
    assert len(block.rows) > 1
    capital = cap_height(block.family, block.size)
    assert block.pitch * capital >= capital + tail_height(block.family, block.size) - 0.01


def test_no_word_is_left_alone_when_rows_can_be_even():
    parts = TextParts(main="Pikir tiga kali ya dok", main_font="Montserrat ExtraBold", small="", small_font="Anton")
    area = TextArea(BoxRect(0, 0, 1613, 648), align="center", anchor="top", main_h=324, rows=2)
    assert card_text(parts, area, CANVASES["16:9"]).main.rows == ("Pikir tiga", "kali ya dok")


def test_a_label_without_text_beside_it_is_not_shrunk():
    parts = TextParts(main="", main_font="Anton", small="", small_font="Anton", label=LABEL, logo_size=(160, 60))
    corner = TextArea(BoxRect(96, 54, 480, 130), align="left", anchor="top", main_h=0)
    roomy = card_text(parts, AREA, CANVASES["16:9"])
    assert card_text(parts, corner, CANVASES["16:9"]).label.rect.h >= 0.9 * min(roomy.label.rect.h, 60)


ARABIC = "\u0628\u0633\u0645 \u0627\u0644\u0644\u0647"


def test_text_the_font_cannot_draw_stays_together_in_its_rows():
    """Another font draws it, with other widths, and Arabic runs the other way: only the renderer can place it."""
    for text in ("Gila \U0001F602 banget", ARABIC):
        placed = card_text(PARTS._replace(main=text, small=""), AREA, CANVAS)
        ass = card_text_ass(placed, TextLook(shadow=False), CANVAS, duration=2.0)
        assert words(ass) == list(placed.main.rows)


def test_rows_in_another_font_do_not_touch():
    area = TextArea(BoxRect(0, 0, 900, 900), align="center", anchor="top", main_h=900, rows=3)
    text = "\u3053\u308c\u306f\u672c\u5f53\u306b \u3059\u3054\u3044\u8a71 \u3067\u3059"
    placed = card_text(PARTS._replace(main=text, small=""), area, CANVAS)
    ass = card_text_ass(placed, TextLook(shadow=False), CANVAS, duration=2.0)
    middles = [float(re.search(r"\\move\([\d.]+,[\d.]+,[\d.]+,([\d.]+)", line)[1]) for line in events(ass)]
    assert len(middles) > 1 and all(b - a >= placed.main.size for a, b in pairwise(middles))
    assert middles[0] - placed.main.size / 2 >= placed.main.rect.y - 0.01
    assert bottom(placed.main.rect) <= 900


def test_the_accent_stays_on_its_word_within_a_row():
    placed = card_text(PARTS._replace(main="Gila \U0001F602 banget", small=""), AREA, CANVAS)
    ass = card_text_ass(placed, TextLook(shadow=False, accent_word=2, accent_color="#FFD21F"), CANVAS, duration=2.0)
    assert re.search(r"\{\\1c&H001FD2FF&\}banget", ass)
