import re
import subprocess
from pathlib import Path

import numpy as np
import pytest
from PIL import Image

from app.core.errors import AppError
from app.core.models import SubtitleLine, Word
from app.domain.clip_doc import Overlay
from app.domain.fonts import FONTS_DIR
from app.domain.style import deep_merge, default_style
from app.pipeline.ass_v2 import build_ass_v2
from app.pipeline.render import escape_filter_path
from app.pipeline.subtitles import ass_color, build_ass, load_presets
from app.pipeline.words import text_width


def _m1_like_style(mode: str = "line") -> dict:
    return deep_merge(
        default_style(),
        {
            "subtitle": {
                "mode": mode,
                "size": 72,
                "outline_width": 6,
                "position": {"anchor": "bottom", "offset_y": 420},
            },
            "hook": {
                "size": 84,
                "outline_width": 7,
                "duration": 3.0,
                "position": {"anchor": "top", "offset_y": 260},
            },
        },
    )


def _style_line(ass_text: str, name: str) -> list[str]:
    prefix = f"Style: {name},"
    matches = [line for line in ass_text.splitlines() if line.startswith(prefix)]
    assert len(matches) == 1, f"Expected 1 Style line for {name}, got {len(matches)}: {matches}"
    return matches[0][len("Style: ") :].split(",")


def _dialogues(ass_text: str, style_name: str | None = None) -> list[str]:
    out = [line for line in ass_text.splitlines() if line.startswith("Dialogue: ")]
    if style_name is None:
        return out
    return [line for line in out if line.split(",", 9)[3] == style_name]


@pytest.mark.parametrize("mode,m1_preset", [("line", "klasik"), ("highlight_word", "sorot_kata")])
def test_default_style_ass_matches_m1_bytes(mode: str, m1_preset: str):
    lines = [
        SubtitleLine(
            id=1,
            start=0.2,
            end=1.4,
            text="halo semua apa kabar",
            words=[
                Word(w="halo", start=0.2, end=0.5),
                Word(w="semua", start=0.5, end=0.8),
                Word(w="apa", start=0.8, end=1.0),
                Word(w="kabar", start=1.0, end=1.4),
            ],
        ),
        SubtitleLine(
            id=2,
            start=1.6,
            end=2.4,
            text="baik sekali",
            edited=True,
            words=[Word(w="baik", start=1.6, end=1.9), Word(w="sekali", start=1.9, end=2.4)],
        ),
        SubtitleLine(
            id=3,
            start=2.5,
            end=3.5,
            text="terjemahan baris",
            words=[],
            original="translated source {tag} \\N",
        ),
    ]
    hook = "Gaji dua digit tapi tetap bokek terus?"
    style = _m1_like_style(mode)
    m1_ass = build_ass(lines, hook, 3.0, m1_preset, load_presets())
    v2_ass = build_ass_v2(lines, hook, 3.0, style, [], 15.0)
    assert v2_ass == m1_ass


def test_font_family_comes_from_style():
    anton_style = deep_merge(default_style(), {"font_family": "Anton"})
    anton_ass = build_ass_v2([], "Hook", 3.0, anton_style, [], 10.0)
    assert _style_line(anton_ass, "Hook")[1] == "Anton"
    assert _style_line(anton_ass, "Hook")[7] == "0"
    assert _style_line(anton_ass, "Sub")[1] == "Anton"
    assert _style_line(anton_ass, "Sub")[7] == "0"

    rubik_style = deep_merge(default_style(), {"font_family": "Rubik Bold"})
    rubik_ass = build_ass_v2([], "Hook", 3.0, rubik_style, [], 10.0)
    assert _style_line(rubik_ass, "Hook")[1] == "Rubik"
    assert _style_line(rubik_ass, "Hook")[7] == "-1"
    assert _style_line(rubik_ass, "Sub")[1] == "Rubik"
    assert _style_line(rubik_ass, "Sub")[7] == "-1"

    bad_style = deep_merge(default_style(), {"font_family": "Comic Sans"})
    with pytest.raises(AppError) as exc:
        build_ass_v2([], "Hook", 3.0, bad_style, [], 10.0)
    assert exc.value.code == "VALIDATION"


def test_box_enabled_uses_borderstyle_3_with_alpha():
    style = deep_merge(
        default_style(),
        {
            "subtitle": {
                "outline_color": "#000000",
                "outline_width": 8,
                "box": {"enabled": True, "color": "#112233", "opacity": 0.6, "padding": 20, "radius": 18},
            },
            "hook": {
                "outline_color": "#000000",
                "outline_width": 7,
                "box": {"enabled": True, "color": "#000000", "opacity": 0.6, "padding": 16, "radius": 12},
            },
        },
    )
    ass = build_ass_v2([], "Hook", 3.0, style, [], 10.0)
    sub_fields = _style_line(ass, "Sub")
    # ASS fields: 5=OutlineColour, 15=BorderStyle, 16=Outline, 17=Shadow
    assert sub_fields[15] == "3"
    assert sub_fields[5] == "&H66332211"
    assert sub_fields[16] == "20"
    assert sub_fields[17] == "0"

    hook_fields = _style_line(ass, "Hook")
    assert hook_fields[15] == "3"
    assert hook_fields[5] == "&H66000000"
    assert hook_fields[16] == "16"
    assert hook_fields[17] == "0"

    # Boundary opacities: 1.0 -> &H00, 0.0 -> &HFF
    opaque_style = deep_merge(default_style(), {"subtitle": {"box": {"enabled": True, "color": "#FFFFFF", "opacity": 1.0}}})
    assert _style_line(build_ass_v2([], "", 3.0, opaque_style, [], 5.0), "Sub")[5] == "&H00FFFFFF"
    clear_style = deep_merge(default_style(), {"subtitle": {"box": {"enabled": True, "color": "#FFFFFF", "opacity": 0.0}}})
    assert _style_line(build_ass_v2([], "", 3.0, clear_style, [], 5.0), "Sub")[5] == "&HFFFFFFFF"


def test_box_disabled_keeps_outline():
    style = deep_merge(
        default_style(),
        {
            "subtitle": {
                "outline_color": "#123456",
                "outline_width": 9,
                "box": {"enabled": False, "color": "#FF0000", "opacity": 0.8, "padding": 24, "radius": 10},
            },
            "hook": {
                "outline_color": "#654321",
                "outline_width": 5,
                "box": {"enabled": False, "color": "#00FF00", "opacity": 0.5, "padding": 12, "radius": 8},
            },
        },
    )
    ass = build_ass_v2([], "Hook", 3.0, style, [], 10.0)
    sub_fields = _style_line(ass, "Sub")
    assert sub_fields[15] == "1"
    assert sub_fields[5] == ass_color("#123456")
    assert sub_fields[16] == "9"
    assert sub_fields[17] == "0"

    hook_fields = _style_line(ass, "Hook")
    assert hook_fields[15] == "1"
    assert hook_fields[5] == ass_color("#654321")
    assert hook_fields[16] == "5"
    assert hook_fields[17] == "0"


def test_anchor_top_middle_bottom_alignment_and_margins():
    line = SubtitleLine(
        id=1,
        start=0.5,
        end=2.0,
        text="halo dunia",
        words=[Word(w="halo", start=0.5, end=1.0), Word(w="dunia", start=1.0, end=2.0)],
    )

    # Top and bottom anchors
    top_bot_style = deep_merge(
        default_style(),
        {
            "subtitle": {"position": {"anchor": "top", "offset_y": 180}},
            "hook": {"position": {"anchor": "bottom", "offset_y": 310}},
        },
    )
    ass_tb = build_ass_v2([line], "Hook", 3.0, top_bot_style, [], 10.0)
    # 18=Alignment, 21=MarginV
    assert _style_line(ass_tb, "Sub")[18] == "8"
    assert _style_line(ass_tb, "Sub")[21] == "180"
    assert _style_line(ass_tb, "Hook")[18] == "2"
    assert _style_line(ass_tb, "Hook")[21] == "310"
    assert "\\pos(" not in "\n".join(_dialogues(ass_tb))

    # Middle anchor with positive and negative offset_y, plus highlight_word mode
    mid_style = deep_merge(
        default_style(),
        {
            "subtitle": {"mode": "highlight_word", "position": {"anchor": "middle", "offset_y": -120}},
            "hook": {"position": {"anchor": "middle", "offset_y": 40}},
        },
    )
    ass_mid = build_ass_v2([line], "Hook tengah", 3.0, mid_style, [], 10.0)
    assert _style_line(ass_mid, "Sub")[18] == "5"
    assert _style_line(ass_mid, "Sub")[21] == "0"
    assert _style_line(ass_mid, "Hook")[18] == "5"
    assert _style_line(ass_mid, "Hook")[21] == "0"

    hook_events = _dialogues(ass_mid, "Hook")
    assert len(hook_events) == 1
    assert hook_events[0].split(",", 9)[9].startswith(r"{\pos(540,1000)}")

    sub_events = _dialogues(ass_mid, "Sub")
    assert len(sub_events) == 2
    assert all(ev.split(",", 9)[9].startswith(r"{\pos(540,840)}") for ev in sub_events)


def test_hook_full_duration_spans_clip():
    style = deep_merge(default_style(), {"hook": {"duration": "full"}})
    ass = build_ass_v2([], "Judul permanen", 3.0, style, [], 18.75)
    hooks = _dialogues(ass, "Hook")
    assert len(hooks) == 1
    assert ",0:00:00.00,0:00:18.75,Hook," in hooks[0]


def test_hook_disabled_emits_no_hook_dialogue():
    style = deep_merge(default_style(), {"hook": {"enabled": False}})
    ass = build_ass_v2([], "Hook seharusnya tidak muncul", 3.0, style, [], 10.0)
    assert _dialogues(ass, "Hook") == []


def test_subtitle_disabled_emits_no_sub_dialogue():
    style = deep_merge(default_style(), {"subtitle": {"enabled": False}})
    line = SubtitleLine(id=1, start=0.5, end=1.5, text="tersembunyi", words=[])
    ass = build_ass_v2([line], "Hook", 3.0, style, [], 10.0)
    assert _dialogues(ass, "Sub") == []


def test_label_overlay_text_is_sanitized():
    ov = Overlay(
        id="lbl1",
        type="label",
        start=1.0,
        end=3.0,
        x=0.5,
        y=0.5,
        rotation=0.0,
        text="bahaya {\\an1} \\N {c} \n teks}",
    )
    ass = build_ass_v2([], "", 3.0, default_style(), [ov], 10.0)
    labels = _dialogues(ass, "Label")
    assert len(labels) == 1
    payload = labels[0].split(",", 9)[9]
    assert payload.startswith(r"{\an5\pos(540,960)\frz0}")
    text_part = payload[len(r"{\an5\pos(540,960)\frz0}") :]
    assert "{" not in text_part and "}" not in text_part
    assert r"\N" not in text_part
    assert r"\an1" not in text_part
    assert text_part == "bahaya /an1 /N c   teks"


def test_label_overlay_position_rotation_and_time():
    ov = Overlay(
        id="lbl1",
        type="label",
        start=1.5,
        end=4.25,
        x=0.25,
        y=0.75,
        rotation=15.0,
        text="Penting!",
    )
    ass = build_ass_v2([], "", 3.0, default_style(), [ov], 10.0)
    label_style = _style_line(ass, "Label")
    assert label_style[2] == "56"
    assert label_style[3] == "&H00FFFFFF"
    assert label_style[5] == "&H66000000"
    assert label_style[15] == "3"
    assert label_style[16] == "16"
    assert label_style[17] == "0"
    assert label_style[18] == "5"

    labels = _dialogues(ass, "Label")
    assert len(labels) == 1
    assert ",0:00:01.50,0:00:04.25,Label," in labels[0]
    assert labels[0].split(",", 9)[9] == r"{\an5\pos(270,1440)\frz15}Penting!"


def test_label_overlay_custom_style_overrides():
    ov = Overlay(
        id="lbl2",
        type="label",
        start=0.5,
        end=2.0,
        x=0.5,
        y=0.3,
        rotation=-10.0,
        text="Kustom",
        style={"size": 72, "color": "#FFE14D", "box": {"color": "#102030", "opacity": 0.8, "padding": 24}},
    )
    ass = build_ass_v2([], "", 3.0, default_style(), [ov], 10.0)
    payload = _dialogues(ass, "Label")[0].split(",", 9)[9]
    assert r"\an5\pos(540,576)\frz-10" in payload
    assert r"\fs72" in payload
    assert r"\c&H004DE1FF&" in payload
    assert r"\3c&H00302010&" in payload
    assert r"\3a&H33&" in payload
    assert r"\bord24" in payload
    assert payload.endswith("}Kustom")

    # Box disabled on label + blank label skipped + invalid style rejected
    no_box = Overlay(id="lbl3", type="label", start=0.0, end=1.0, x=0.5, y=0.5, text="Polos", style={"box": {"enabled": False}})
    ass_nobox = build_ass_v2([], "", 3.0, default_style(), [no_box], 5.0)
    assert r"\3a&HFF&\bord0" in _dialogues(ass_nobox, "Label")[0]

    blank_lbl = Overlay(id="lbl4", type="label", start=0.0, end=1.0, x=0.5, y=0.5, text="   {  }  \n ")
    ass_blank = build_ass_v2([], "", 3.0, default_style(), [blank_lbl], 5.0)
    assert "Style: Label," not in ass_blank and _dialogues(ass_blank, "Label") == []

    bad_lbl = Overlay(id="lbl5", type="label", start=0.0, end=1.0, x=0.5, y=0.5, text="x", style={"size": 0})
    with pytest.raises(AppError) as exc:
        build_ass_v2([], "", 3.0, default_style(), [bad_lbl], 5.0)
    assert exc.value.code == "VALIDATION"


def _parse_ass_polygon(drawing: str) -> list[tuple[int, int]]:
    tokens = drawing.split()
    coords: list[tuple[int, int]] = []
    i = 0
    while i < len(tokens):
        if tokens[i] in ("m", "l"):
            i += 1
            continue
        x = int(tokens[i])
        y = int(tokens[i + 1])
        coords.append((x, y))
        i += 2
    return coords


def test_arrow_overlay_emits_vector_drawing():
    ov_default = Overlay(id="arr1", type="arrow", start=2.0, end=5.0, x=0.5, y=0.4, rotation=-30.0)
    ov_custom = Overlay(
        id="arr2",
        type="arrow",
        start=5.5,
        end=7.0,
        x=0.2,
        y=0.6,
        rotation=0.0,
        style={"size": 200, "color": "#00FF00"},
    )
    ass = build_ass_v2([], "", 3.0, default_style(), [ov_default, ov_custom], 10.0)

    arrow_style = _style_line(ass, "Arrow")
    assert arrow_style[3] == "&H003B3BFF"  # #FF3B3B in BBGGRR
    assert arrow_style[5] == "&H00FFFFFF"  # #FFFFFF outline
    assert arrow_style[15] == "1"

    arrows = _dialogues(ass, "Arrow")
    assert len(arrows) == 2
    assert ",0:00:02.00,0:00:05.00,Arrow," in arrows[0]
    p0 = arrows[0].split(",", 9)[9]
    assert p0.startswith(r"{\an5\pos(540,768)\frz-30")
    assert r"\p1}" in p0 and p0.endswith(r"{\p0}")

    m0 = re.search(r"\\p1\}(.+)\{\\p0\}$", p0)
    assert m0 is not None
    pts0 = _parse_ass_polygon(m0.group(1))
    assert len(pts0) >= 6
    assert all(x >= 0 and y >= 0 for x, y in pts0)
    assert max(y for _, y in pts0) - min(y for _, y in pts0) == 160
    max_x = max(x for x, _ in pts0)
    tip_ys = [y for x, y in pts0 if x == max_x]
    assert tip_ys == [80]  # tip points toward +x at vertical center

    p1 = arrows[1].split(",", 9)[9]
    assert r"\c&H0000FF00&" in p1
    m1 = re.search(r"\\p1\}(.+)\{\\p0\}$", p1)
    assert m1 is not None
    pts1 = _parse_ass_polygon(m1.group(1))
    assert all(x >= 0 and y >= 0 for x, y in pts1)
    assert max(y for _, y in pts1) - min(y for _, y in pts1) == 200


def test_emoji_overlay_is_skipped_in_ass():
    emoji_ov = Overlay(id="em1", type="emoji", start=1.0, end=3.0, x=0.5, y=0.5, emoji="🔥")
    ass = build_ass_v2([], "Hook", 3.0, default_style(), [emoji_ov], 10.0)
    assert "Style: Label," not in ass
    assert "Style: Arrow," not in ass
    assert _dialogues(ass, "Label") == []
    assert _dialogues(ass, "Arrow") == []
    assert "🔥" not in ass


def test_long_hook_wraps_within_canvas():
    hook_60 = "Satu dua tiga empat lima enam tujuh delapan sembilan sepuluh!"
    assert len(hook_60) >= 60
    ass = build_ass_v2([], hook_60, 3.0, default_style(), [], 10.0)
    hooks = _dialogues(ass, "Hook")
    assert len(hooks) == 1
    wrapped_lines = hooks[0].split(",", 9)[9].split("\\N")
    assert len(wrapped_lines) >= 3
    assert all(text_width(line) <= 18 for line in wrapped_lines)

    # Larger hook size (> 96) scales max width down proportionally
    big_style = deep_merge(default_style(), {"hook": {"size": 192}})
    ass_big = build_ass_v2([], hook_60, 3.0, big_style, [], 10.0)
    big_lines = _dialogues(ass_big, "Hook")[0].split(",", 9)[9].split("\\N")
    assert all(text_width(line) <= 9 for line in big_lines)


def test_bilingual_original_line_still_above_translation():
    style = deep_merge(default_style(), {"subtitle": {"size": 104, "position": {"anchor": "middle", "offset_y": 50}}})
    line = SubtitleLine(
        id=1,
        start=0.5,
        end=2.0,
        text="halo semua",
        words=[Word(w="halo", start=0.5, end=1.0), Word(w="semua", start=1.0, end=2.0)],
        original="hello everyone",
    )
    ass = build_ass_v2([line], "", 3.0, style, [], 10.0)
    subs = _dialogues(ass, "Sub")
    assert len(subs) == 1
    payload = subs[0].split(",", 9)[9]
    assert payload == r"{\pos(540,1010)}{\fs75}hello everyone{\r}\Nhalo semua"


def test_highlight_word_respects_no_space_language():
    style = deep_merge(default_style(), {"subtitle": {"mode": "highlight_word"}})
    line = SubtitleLine(
        id=1,
        start=0.0,
        end=1.2,
        text="これはテスト",
        words=[
            Word(w="これ", start=0.0, end=0.4),
            Word(w="は", start=0.4, end=0.7),
            Word(w="テスト", start=0.7, end=1.2),
        ],
    )
    ass_ja = build_ass_v2([line], "", 3.0, style, [], 5.0, language="ja")
    subs_ja = _dialogues(ass_ja, "Sub")
    assert len(subs_ja) == 3
    assert subs_ja[1].split(",", 9)[9] == r"これ{\c&H004DE1FF&}は{\r}テスト"

    ass_ko = build_ass_v2(
        [SubtitleLine(id=1, start=0.0, end=1.0, text="안녕 하세요", words=[Word(w="안녕", start=0.0, end=0.5), Word(w="하세요", start=0.5, end=1.0)])],
        "",
        3.0,
        style,
        [],
        5.0,
        language="ko",
    )
    assert _dialogues(ass_ko, "Sub")[0].split(",", 9)[9] == r"{\c&H004DE1FF&}안녕{\r} 하세요"


@pytest.mark.slow
def test_cjk_text_renders_glyphs_not_boxes(tmp_path: Path):
    samples = [
        ("hangul", "안녕하세요"),
        ("kana", "あいうえお"),
        ("han", "你好世界"),
        ("thai", "สวัสดีครับ"),
    ]
    lines = [
        SubtitleLine(id=i + 1, start=float(i), end=float(i + 1), text=text, words=[])
        for i, (_, text) in enumerate(samples)
    ]
    style = deep_merge(
        default_style(),
        {
            "font_family": "Montserrat ExtraBold",
            "subtitle": {
                "size": 112,
                "color": "#FFFFFF",
                "outline_color": "#000000",
                "outline_width": 0,
                "position": {"anchor": "middle", "offset_y": 0},
            },
            "hook": {"enabled": False},
        },
    )
    ass_path = tmp_path / "cjk_thai.ass"
    ass_path.write_text(build_ass_v2(lines, "", 3.0, style, [], 4.0), encoding="utf-8")

    frame_pattern = tmp_path / "frame_%d.png"
    cmd = [
        "ffmpeg",
        "-v",
        "verbose",
        "-y",
        "-f",
        "lavfi",
        "-i",
        "color=c=black:s=1080x1920:r=1:d=4",
        "-vf",
        f"ass=filename={escape_filter_path(ass_path)}:fontsdir={escape_filter_path(FONTS_DIR)}",
        str(frame_pattern),
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True, check=True, timeout=60)
    assert "No font found" not in proc.stderr
    for font_filename in ("NotoSansKR-Bold.ttf", "NotoSansJP-Bold.ttf", "NotoSansSC-Bold.ttf", "NotoSansThai-Bold.ttf"):
        assert font_filename in proc.stderr

    for idx, (script_name, _) in enumerate(samples, start=1):
        img = np.array(Image.open(tmp_path / f"frame_{idx}.png").convert("L"))
        assert img.shape == (1920, 1080)
        # Glyphs must paint bright white pixels in the center subtitle band
        mask = img > 128
        lit_pixels = int(mask.sum())
        assert lit_pixels > 2500, f"{script_name}: expected rendered glyphs, got only {lit_pixels} bright pixels"

        # Tofu / missing-glyph boxes have uniform column heights (rectangles); real glyphs vary across x columns.
        col_sums = mask.sum(axis=0)
        active_cols = col_sums[col_sums > 0]
        assert len(np.unique(active_cols)) >= 25, f"{script_name}: column profile looks like uniform tofu boxes"


def test_hook_no_animation_unchanged():
    ass_none = build_ass_v2([], "Hook Uji", 3.0, default_style(), [], 10.0)
    ev = _dialogues(ass_none, "Hook")
    assert len(ev) == 1
    assert "\\an5\\pos(" not in ev[0]
    assert "\\t(" not in ev[0]


def test_hook_in_rise_out_fade_tags():
    style = deep_merge(default_style(), {"hook": {"animation": {"in": "rise", "out": "fade"}}})
    ass = build_ass_v2([], "Hook Uji", 3.0, style, [], 10.0)
    ev = _dialogues(ass, "Hook")
    assert len(ev) >= 2
    assert any("\\move(" in line for line in ev)
    assert any("\\t(" in line and "\\1a&HFF&" in line for line in ev)
    # Total span remains 0.00 -> 3.00
    assert ev[0].startswith("Dialogue: 1,0:00:00.00,")
    assert ",0:00:03.00,Hook," in ev[-1]


def test_hook_center_matches_measured_box():
    for anchor, offset_y in [("top", 260), ("bottom", 300)]:
        style = deep_merge(
            default_style(),
            {
                "hook": {
                    "position": {"anchor": anchor, "offset_y": offset_y},
                    "animation": {"in": "pop", "out": "none"},
                }
            },
        )
        ass = build_ass_v2([], "Baris satu\nBaris dua", 3.0, style, [], 10.0)
        ev = _dialogues(ass, "Hook")
        assert len(ev) == 1
        assert "\\an5\\pos(540," in ev[0]


def test_label_in_pop_keeps_rotation():
    ov = Overlay(
        id="l1",
        type="label",
        start=1.0,
        end=4.0,
        x=0.5,
        y=0.3,
        rotation=12.5,
        text="Label",
        style={"animation": {"in": "pop", "out": "none"}},
    )
    ass = build_ass_v2([], "", 0.0, default_style(), [ov], 10.0)
    ev = _dialogues(ass, "Label")
    assert len(ev) == 1
    assert "\\frz12.5" in ev[0]
    assert "\\fscx" in ev[0]


def test_short_label_fits_in_out():
    ov = Overlay(
        id="l1",
        type="label",
        start=1.0,
        end=1.3,
        x=0.5,
        y=0.3,
        text="Kilat",
        style={"animation": {"in": "bounce", "out": "zoom"}},
    )
    ass = build_ass_v2([], "", 0.0, default_style(), [ov], 5.0)
    ev = _dialogues(ass, "Label")
    assert len(ev) >= 2
    for line in ev:
        parts = line.split(",", 9)
        assert parts[1] < parts[2]
        for m in re.finditer(r"\\t\((\d+),(\d+),", line):
            t0, t1 = int(m.group(1)), int(m.group(2))
            assert t0 <= t1 <= 300


def test_arrow_ignores_animation():
    ov = Overlay(
        id="a1",
        type="arrow",
        start=0.5,
        end=2.5,
        x=0.4,
        y=0.5,
        rotation=30.0,
        style={"animation": {"in": "pop", "out": "fade"}},
    )
    ass = build_ass_v2([], "", 0.0, default_style(), [ov], 5.0)
    ev = _dialogues(ass, "Arrow")
    assert len(ev) == 1
    assert "\\t(" not in ev[0]
    assert "\\fscx" not in ev[0]


@pytest.mark.slow
def test_hook_pop_render_center(tmp_path: Path):
    hook_text = "Ini Hook Uji"
    static_style = default_style()
    anim_style = deep_merge(default_style(), {"hook": {"animation": {"in": "pop", "out": "none"}}})

    static_ass = tmp_path / "hook_static.ass"
    anim_ass = tmp_path / "hook_anim.ass"
    static_ass.write_text(build_ass_v2([], hook_text, 2.0, static_style, [], 3.0), encoding="utf-8")
    anim_ass.write_text(build_ass_v2([], hook_text, 2.0, anim_style, [], 3.0), encoding="utf-8")

    def render_com(ass_path: Path, name: str) -> tuple[float, float]:
        out_png = tmp_path / f"{name}.png"
        cmd = [
            "ffmpeg",
            "-y",
            "-f",
            "lavfi",
            "-i",
            "color=c=black:s=1080x1920:r=10:d=2",
            "-ss",
            "0.5",
            "-vf",
            f"ass=filename={escape_filter_path(ass_path)}:fontsdir={escape_filter_path(FONTS_DIR)}",
            "-frames:v",
            "1",
            str(out_png),
        ]
        subprocess.run(cmd, check=True, capture_output=True, timeout=60)
        img = np.array(Image.open(out_png).convert("L"))
        ys, xs = np.nonzero(img > 80)
        return float(xs.mean()), float(ys.mean())

    sx, sy = render_com(static_ass, "static")
    ax, ay = render_com(anim_ass, "anim")
    assert abs(ax - sx) <= 4.0
    assert abs(ay - sy) <= 4.0


def test_hook_box_alpha_kept_during_animation():
    style = deep_merge(
        default_style(),
        {
            "hook": {
                "box": {"enabled": True, "color": "#000000", "opacity": 0.6},
                "animation": {"in": "pop", "out": "none"},
            }
        },
    )
    ass = build_ass_v2([], "Hook Kotak", 3.0, style, [], 5.0)
    ev = _dialogues(ass, "Hook")
    assert len(ev) == 1
    assert "\\alpha&H00&" not in ev[0]
    assert "\\3a&H66&" in ev[0]


def test_label_box_alpha_kept_during_animation():
    ov = Overlay(
        id="l1",
        type="label",
        start=0.0,
        end=3.0,
        x=0.5,
        y=0.3,
        text="Label Kotak",
        style={"box": {"enabled": True, "opacity": 0.6}, "animation": {"in": "pop", "out": "none"}},
    )
    ass = build_ass_v2([], "", 0.0, default_style(), [ov], 5.0)
    ev = _dialogues(ass, "Label")
    assert len(ev) == 1
    assert "\\alpha&H00&" not in ev[0]
    assert "\\3a&H66&" in ev[0]


@pytest.mark.slow
def test_hook_box_opacity_render(tmp_path: Path):
    hook_text = "Kotak Hook"
    static_style = deep_merge(
        default_style(),
        {"hook": {"box": {"enabled": True, "color": "#000000", "opacity": 0.6}}},
    )
    anim_style = deep_merge(
        static_style,
        {"hook": {"animation": {"in": "pop", "out": "none"}}},
    )

    static_ass = tmp_path / "box_static.ass"
    anim_ass = tmp_path / "box_anim.ass"
    static_ass.write_text(build_ass_v2([], hook_text, 2.0, static_style, [], 3.0), encoding="utf-8")
    anim_ass.write_text(build_ass_v2([], hook_text, 2.0, anim_style, [], 3.0), encoding="utf-8")

    def render_frame(ass_path: Path, name: str) -> np.ndarray:
        out_png = tmp_path / f"{name}.png"
        cmd = [
            "ffmpeg",
            "-y",
            "-f",
            "lavfi",
            "-i",
            "color=c=0x808080:s=1080x1920:r=10:d=2",
            "-ss",
            "0.5",
            "-vf",
            f"ass=filename={escape_filter_path(ass_path)}:fontsdir={escape_filter_path(FONTS_DIR)}",
            "-frames:v",
            "1",
            str(out_png),
        ]
        subprocess.run(cmd, check=True, capture_output=True, timeout=60)
        return np.array(Image.open(out_png).convert("L"))

    s_img = render_frame(static_ass, "static")
    a_img = render_frame(anim_ass, "anim")
    # Sample box region just above the hook text (hook offset_y=260, padding=16)
    # Gray background is 128; 60% black box over 128 is ~51.
    s_box = s_img[252:265, 420:660]
    a_box = a_img[252:265, 420:660]
    assert int(s_box.min()) < 70
    assert abs(float(a_box.mean()) - float(s_box.mean())) <= 3.0
