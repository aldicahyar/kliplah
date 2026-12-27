import pytest
from fontTools.ttLib import TTFont

from app.core.config import REPO_DIR
from app.core.errors import AppError
from app.domain.fonts import (
    FONTS_DIR,
    FONTS_PATH,
    Font,
    ass_font_spec,
    font_file,
    font_info,
    load_fonts,
    selectable_families,
)


def test_catalog_has_ten_selectable_and_four_fallback_fonts():
    assert FONTS_PATH == REPO_DIR / "shared" / "fonts.json"
    assert FONTS_DIR == REPO_DIR / "backend" / "assets" / "fonts"

    fonts = load_fonts()
    assert len(fonts) == 14
    assert all(isinstance(f, Font) for f in fonts)

    selectable = selectable_families()
    assert selectable == [
        "Montserrat ExtraBold",
        "Poppins Black",
        "Anton",
        "Bebas Neue",
        "Archivo Black",
        "Rubik Bold",
        "Bangers",
        "Lilita One",
        "DM Serif Display Italic",
        "Caveat Brush",
    ]

    fallbacks = [f for f in fonts if f.fallback]
    assert len(fallbacks) == 4
    assert {f.family for f in fallbacks} == {
        "Noto Sans KR",
        "Noto Sans JP",
        "Noto Sans SC",
        "Noto Sans Thai",
    }
    assert all(f.bold is True for f in fallbacks)
    assert {s for f in fallbacks for s in f.scripts} == {"hangul", "kana", "han", "thai"}
    assert all(f.license == "OFL-1.1" for f in fonts)

    # load_fonts returns fresh copies so callers cannot mutate cached catalog state.
    fonts[0].scripts.append("cyrillic")
    assert load_fonts()[0].scripts == ["latin"]


def test_every_catalog_file_exists_and_ass_family_matches_name_table():
    for font in load_fonts():
        path = FONTS_DIR / font.file
        assert path.is_file(), f"Missing font file: {path}"
        with TTFont(path) as tt:
            names = tt["name"].names
            name_id1 = {r.toUnicode() for r in names if r.nameID == 1}
            name_id2 = {r.toUnicode() for r in names if r.nameID == 2}
            name_id4 = {r.toUnicode() for r in names if r.nameID == 4}
        # DM Serif Display Italic uses its full font name (nameID 4) so libass picks the italic face directly.
        matches_family = name_id1 == {font.ass_family} or (
            name_id2 == {"Italic"} and name_id4 == {font.ass_family}
        )
        assert matches_family, f"{font.file} nameID 1 {name_id1!r} / 4 {name_id4!r} != {font.ass_family!r}"
        if font.bold:
            assert name_id2 == {"Bold"}, f"{font.file} nameID 2 {name_id2!r} != {{'Bold'}}"
        else:
            assert "Bold" not in name_id2, f"{font.file} unexpectedly marked Bold in nameID 2: {name_id2!r}"


def test_ass_style_uses_ass_family_and_bold_flag():
    assert ass_font_spec("Montserrat ExtraBold") == ("Montserrat ExtraBold", 0)
    assert ass_font_spec("Rubik Bold") == ("Rubik", -1)
    assert ass_font_spec("Noto Sans KR") == ("Noto Sans KR", -1)

    for font in load_fonts():
        ass_family, bold_flag = ass_font_spec(font.family)
        assert ass_family == font.ass_family
        assert bold_flag == (-1 if font.bold else 0)

    with pytest.raises(AppError) as exc:
        ass_font_spec("Comic Sans")
    assert exc.value.code == "VALIDATION"


def test_font_info_and_file_lookup_rejects_unknown():
    info = font_info("Rubik Bold")
    assert info.file == "Rubik-Bold.ttf"
    assert info.ass_family == "Rubik"
    assert info.bold is True

    assert font_file("Anton") == "Anton-Regular.ttf"
    assert font_file("Noto Sans JP") == "NotoSansJP-Bold.ttf"

    for lookup in (font_info, font_file, ass_font_spec):
        with pytest.raises(AppError) as exc:
            lookup("Inter Bold")
        assert exc.value.code == "VALIDATION"


def test_notices_list_every_bundled_font():
    notices = (REPO_DIR / "docs" / "THIRD_PARTY_NOTICES.md").read_text(encoding="utf-8")
    for font in load_fonts():
        assert font.family in notices, f"{font.family!r} missing from THIRD_PARTY_NOTICES.md"
        assert font.file in notices, f"{font.file!r} missing from THIRD_PARTY_NOTICES.md"
    assert "SIL Open Font License 1.1" in notices


def test_metrics_include_win_and_cap_height():
    import json

    metrics = json.loads((REPO_DIR / "shared" / "font_metrics.json").read_text(encoding="utf-8"))
    expected = {
        "Montserrat ExtraBold": (1109, 453, 700),
        "Anton": (2876, 674, 1760),
        "Bangers": (1401, 356, 740),
        "Lilita One": (923, 220, 701),
    }
    for family, (win_asc, win_desc, cap_h) in expected.items():
        entry = metrics[family]
        assert (entry["win_ascent"], entry["win_descent"], entry["cap_height"]) == (
            win_asc,
            win_desc,
            cap_h,
        )
