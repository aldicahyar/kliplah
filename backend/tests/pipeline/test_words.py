import unicodedata

import pytest

from app.pipeline.subtitles import _wrap
from app.pipeline.words import NO_SPACE_LANGUAGES, char_width, join_words, text_width, wrap_text


def _s1_wrap_reference(text: str, max_chars: int) -> str:
    out, line = [], ""
    for word in text.split():
        if line and len(line) + 1 + len(word) > max_chars:
            out.append(line)
            line = word
        else:
            line = f"{line} {word}".strip()
    if line:
        out.append(line)
    return "\\N".join(out)


def test_no_space_languages_constant():
    assert NO_SPACE_LANGUAGES == frozenset({"ja", "zh", "th"})


def test_join_words_without_spaces_for_japanese_chinese_thai():
    assert join_words(["これ", "は", "テスト", "です"], "ja") == "これはテストです"
    assert join_words(["你", "好", "世", "界"], "zh") == "你好世界"
    assert join_words(["สวัสดี", "ครับ", "ทุก", "คน"], "th") == "สวัสดีครับทุกคน"
    # Regional/script subtags and whitespace/empty tokens are normalized safely
    assert join_words(["你", "", "  ", " 好 "], "zh-CN") == "你好"
    assert join_words(["これ", "は"], "ja_JP") == "これは"
    assert join_words(["これ", "は"], "ja-orig") == "これは"
    assert join_words(["สวัสดี", "ครับ"], "  TH-th  ") == "สวัสดีครับ"


def test_join_words_keeps_spaces_for_korean_and_latin():
    assert join_words(["안녕", "하세요", "여러분"], "ko") == "안녕 하세요 여러분"
    assert join_words(["안녕", "하세요"], "ko-KR") == "안녕 하세요"
    assert join_words(["halo", "semua", "apa", "kabar"], "id") == "halo semua apa kabar"
    assert join_words(["hello", "world"], "en") == "hello world"
    assert join_words(["halo", "", "  ", " dunia "], None) == "halo dunia"
    assert join_words(["satu", "dua"], "") == "satu dua"
    assert join_words([], "ja") == ""
    assert join_words(["   ", ""], "en") == ""


@pytest.mark.parametrize(
    "sentence",
    [
        "",
        "   ",
        "Hook singkat",
        "Ini delapan belas!",
        "Gaji dua digit tapi tetap bokek terus?",
        "Tiga kesalahan fatal saat negosiasi gaji pertama",
        "Kenapa bisnis kecil sering kehabisan kas di bulan ketiga?",
        "Jangan   pernah   tanda   tangan   kontrak   ini",
        "Satu dua tiga empat lima enam tujuh delapan sembilan sepuluh",
        "Tips hemat Rp100rb per hari untuk pemula!",
    ],
)
def test_wrap_text_latin_identical_to_s1(sentence: str):
    expected = _s1_wrap_reference(sentence, 18)
    assert wrap_text(sentence, 18, sep="\\N") == expected
    assert _wrap(sentence, 18) == expected


def test_cjk_text_without_spaces_wraps_by_width():
    jp_24 = "あいうえおかきくけこさしすせそたちつてとなにぬね"
    assert len(jp_24) == 24
    wrapped_24 = wrap_text(jp_24, 18)
    lines_24 = wrapped_24.split("\n")
    assert len(lines_24) == 3
    assert all(text_width(line) <= 18 for line in lines_24)
    assert "".join(lines_24) == jp_24

    jp_30 = "あいうえおかきくけこさしすせそたちつてとなにぬねのはひふへほ"
    assert len(jp_30) == 30
    wrapped_30 = wrap_text(jp_30, 18)
    lines_30 = wrapped_30.split("\n")
    assert len(lines_30) == 4
    assert all(text_width(line) <= 18 for line in lines_30)
    assert "".join(lines_30) == jp_30

    # Chinese Han + Korean Hangul + Halfwidth Katakana also count as width 2
    zh_text = "今天天气真好我们一起去散步吧"  # 14 chars -> width 28 -> 2 lines at max_width=18
    zh_lines = wrap_text(zh_text, 18).split("\n")
    assert len(zh_lines) == 2
    assert all(text_width(line) <= 18 for line in zh_lines)

    ko_text = "안녕하세요 여러분 반갑습니다 오늘도 화이팅"
    ko_lines = wrap_text(ko_text, 18).split("\n")
    assert all(text_width(line) <= 18 for line in ko_lines)
    assert " ".join(ko_lines) == ko_text

    assert char_width("ｱ") == 2  # halfwidth katakana
    assert char_width("ㄱ") == 2  # Hangul compatibility jamo
    assert char_width("가") == 2  # Hangul syllable
    assert char_width("漢") == 2  # Han
    assert char_width("a") == 1


def test_wrap_text_emoji_and_zero_width_joiners():
    assert char_width("🔥") == 2
    assert char_width("\u200d") == 0
    assert char_width("\ufe0f") == 0
    assert char_width("\ufe0e") == 0

    # Variation selector stays attached to preceding emoji
    heart_fire = "🔥\u2764\ufe0f✨🚀"
    lines = wrap_text(heart_fire, 4).split("\n")
    assert lines == ["🔥\u2764\ufe0f", "✨🚀"]
    assert all(text_width(line) <= 4 for line in lines)

    # ZWJ sequence never breaks leaving a leading ZWJ at start of next line
    family = "👨\u200d👩\u200d👧"
    fam_lines = wrap_text(family, 4).split("\n")
    assert all(not line.startswith("\u200d") for line in fam_lines)
    assert all(text_width(line) <= 4 for line in fam_lines)
    assert "".join(fam_lines) == family


def test_wrap_text_prefers_space_breaks_before_hard_splitting_long_tokens():
    mixed = "Hello あいうえおかきくけこ world"
    lines = wrap_text(mixed, 18).split("\n")
    assert lines == ["Hello", "あいうえおかきくけ", "こ world"]
    assert all(text_width(line) <= 18 for line in lines)


def test_wrap_text_keeps_combining_marks_attached():
    # Thai combining vowels/tone marks (Mn), NFD kana voiced marks (Mn), and keycap (Me) are width 0
    assert char_width("\u0e35") == 0
    assert char_width("\u0e49") == 0
    assert char_width("\u3099") == 0
    assert char_width("\u20e3") == 0
    assert text_width("วิธี") == 2

    # Hard-wrapping spaceless Thai never splits a combining vowel/tone mark from its base consonant
    thai = "วิธีที่ง่ายที่สุดสำหรับผู้เริ่มต้นธุรกิจ"
    for max_w in (4, 6, 18):
        lines = wrap_text(thai, max_w).split("\n")
        assert all(line and unicodedata.category(line[0]) not in ("Mn", "Me") for line in lines)
        assert all(text_width(line) <= max_w for line in lines)
        assert "".join(lines) == thai

    # Explicit boundary cases: "วิธี" has base width 2 (1 per Thai syllable), so max_width=2 fits one word per line
    # and max_width=1 splits cleanly between syllables without detaching combining marks
    assert wrap_text("วิธีวิธี", 2).split("\n") == ["วิธี", "วิธี"]
    assert wrap_text("วิธีวิธี", 1).split("\n") == ["วิ", "ธี", "วิ", "ธี"]

    # NFD Japanese voiced marks stay attached to their base kana and do not add width
    nfd_kana = "か\u3099き\u3099く\u3099け\u3099こ\u3099"
    assert text_width(nfd_kana) == 10
    assert wrap_text(nfd_kana, 4).split("\n") == ["か\u3099き\u3099", "く\u3099け\u3099", "こ\u3099"]

    # Enclosing mark U+20E3 (Me) stays attached to its base keycap
    assert wrap_text("1\ufe0f\u20e32\ufe0f\u20e3", 1).split("\n") == ["1\ufe0f\u20e3", "2\ufe0f\u20e3"]
