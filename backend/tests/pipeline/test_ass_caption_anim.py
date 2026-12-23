"""Tests for animated ASS caption generation (V15a)."""
import json
import shutil
import subprocess

import numpy as np
import pytest

from app.core.config import REPO_DIR
from app.core.models import SubtitleLine, Word
from app.domain.clip_doc import Overlay
from app.domain.style import CaptionAnimation, default_style, effective_style
from app.pipeline.ass_caption_anim import (
    animated_caption_events,
    resolve_line_animation,
    word_boxes,
)
from app.pipeline.ass_v2 import build_ass_v2

SNAPSHOTS_PATH = REPO_DIR / "backend" / "tests" / "pipeline" / "snapshots" / "v15a_no_anim_ass.json"


def _sample_lines() -> list[SubtitleLine]:
    return [
        SubtitleLine(
            id=1,
            start=0.5,
            end=2.0,
            text="halo semua apa kabar",
            words=[
                Word(w="halo", start=0.5, end=0.8),
                Word(w="semua", start=0.8, end=1.2),
                Word(w="apa", start=1.2, end=1.5),
                Word(w="kabar", start=1.5, end=2.0),
            ],
        ),
        SubtitleLine(
            id=2,
            start=2.2,
            end=3.5,
            text="baik sekali",
            edited=True,
            words=[],
            original="very good",
        ),
    ]


def test_no_animation_byte_identical():
    snaps = json.loads(SNAPSHOTS_PATH.read_text(encoding="utf-8"))
    lines = _sample_lines()
    default_ass = build_ass_v2(lines[:1], "Hook", 3.0, default_style(), [], 10.0, language="id")
    # Unboxed default output must remain byte-identical to pre-V19a snapshot.
    assert default_ass == snaps["default_line"]

    boxed_ass = build_ass_v2(
        lines[:1],
        "Hook",
        3.0,
        effective_style(
            default_style(),
            {
                "subtitle": {
                    "mode": "highlight_word",
                    "box": {"enabled": True, "color": "#112233", "opacity": 0.7},
                    "position": {"anchor": "middle", "offset_y": 100},
                }
            },
        ),
        [],
        10.0,
        language="id",
    )
    assert "Style: SubBox," in boxed_ass
    sub_style = next(ln for ln in boxed_ass.splitlines() if ln.startswith("Style: Sub,"))
    assert sub_style.split(",")[15] == "1"

    # The label is boxed by default, so only its own lines may differ from the snapshot (vector box since V19a).
    arrow = Overlay(id="a1", type="arrow", start=0.5, end=2.5, x=0.3, y=0.6, rotation=45.0)
    bilingual_style = effective_style(
        default_style(),
        {"subtitle": {"position": {"anchor": "top", "offset_y": 200}, "language_mode": "bilingual"}},
    )
    bilingual_ass = build_ass_v2(lines, "Hook", 3.0, bilingual_style, [arrow], 10.0, language="id")
    snap_without_label = [
        ln
        for ln in snaps["bilingual_top_with_overlays"].splitlines()
        if not ln.startswith("Style: Label,") and ",Label," not in ln
    ]
    assert bilingual_ass == "\n".join(snap_without_label) + "\n"
    assert sum(1 for l in boxed_ass.splitlines() if ",SubBox," in l) == 1
    assert sum(1 for l in boxed_ass.splitlines() if ",Sub," in l) == 4


def test_line_override_beats_clip_and_null_follows_clip():
    clip_anim = {"mode": "word", "type": "pop"}
    line_null = SubtitleLine(id=1, start=0.0, end=1.0, text="satu dua", words=[])
    line_override = SubtitleLine(
        id=2,
        start=1.0,
        end=2.0,
        text="tiga empat",
        words=[],
        animation=CaptionAnimation(mode="active", type="zoom"),
    )
    assert resolve_line_animation(line_null, clip_anim) == {"mode": "word", "type": "pop"}
    assert resolve_line_animation(line_override, clip_anim) == {"mode": "active", "type": "zoom"}


def test_word_mode_hidden_before_start():
    line = _sample_lines()[0]
    style = effective_style(default_style(), {"subtitle": {"animation": {"mode": "word", "type": "pop"}}})
    ass = build_ass_v2([line], "", 0.0, style, [], 5.0, language="id")
    # Interval before word[1].start (0:00:00.50 -> 0:00:00.70 and 0:00:00.70 -> 0:00:00.80) hides word 2 ("semua") with \alpha&HFF&
    base_lines = [l for l in ass.splitlines() if l.startswith("Dialogue: 0,0:00:00.70,0:00:00.80,Sub,")]
    assert len(base_lines) == 1
    assert "\\alpha&HFF&" in base_lines[0]

    # When box is enabled, the vector box lives on layer 1 so text on layer 2 uses \alpha&HFF& cleanly.
    style_box = effective_style(
        default_style(),
        {"subtitle": {"animation": {"mode": "word", "type": "pop"}, "box": {"enabled": True}}},
    )
    ass_box = build_ass_v2([line], "", 0.0, style_box, [], 5.0, language="id")
    base_box = [l for l in ass_box.splitlines() if l.startswith("Dialogue: 2,0:00:00.70,0:00:00.80,Sub,")]
    assert len(base_box) == 1
    assert "\\alpha&HFF&" in base_box[0]
    assert sum(1 for l in ass_box.splitlines() if l.startswith("Dialogue: 1,") and ",SubBox," in l) == 1


def test_active_sweep_uses_kf():
    line = _sample_lines()[0]
    style = effective_style(
        default_style(),
        {"subtitle": {"animation": {"mode": "active", "type": "sweep"}}},
    )
    ass = build_ass_v2([line], "", 0.0, style, [], 5.0, language="id")
    assert "\\kf30" in ass or "\\kf40" in ass


def test_explicit_breaks_and_q2():
    line = SubtitleLine(
        id=1,
        start=0.0,
        end=3.0,
        text="ini adalah kalimat yang sangat panjang sekali untuk dua baris",
        edited=True,
        words=[],
        animation=CaptionAnimation(mode="word", type="pop"),
    )
    ass = build_ass_v2([line], "", 0.0, default_style(), [], 5.0, language="id")
    sub_events = [l for l in ass.splitlines() if l.startswith("Dialogue:") and ",Sub," in l]
    assert any("\\q2" in ev and "\\N" in ev for ev in sub_events)


def test_word_boxes_multiline():
    boxes = word_boxes(
        [["halo", "halo"], ["halo", "halo"]],
        "Montserrat ExtraBold",
        104,
        "bottom",
        420,
        " ",
    )
    assert len(boxes) == 2
    assert boxes[1][0][1] > boxes[0][0][1]
    # Symmetric words on a line should be symmetric around x=540
    assert abs((boxes[0][0][0] + boxes[0][1][0]) / 2.0 - 540.0) < 1.0


def test_bilingual_original_static():
    line = SubtitleLine(
        id=1,
        start=0.5,
        end=2.0,
        text="halo semua",
        words=[],
        edited=True,
        original="hello all",
        animation=CaptionAnimation(mode="word", type="pop"),
    )
    style = effective_style(default_style(), {"subtitle": {"language_mode": "bilingual"}})
    ass = build_ass_v2([line], "", 0.0, style, [], 5.0, language="id")
    orig_lines = [l for l in ass.splitlines() if "hello all" in l]
    assert len(orig_lines) == 1
    assert "\\t(" not in orig_lines[0]
    assert "\\fscx" not in orig_lines[0]


def test_sanitized_special_chars():
    line = SubtitleLine(
        id=1,
        start=0.0,
        end=1.0,
        text="{a}\\b",
        words=[],
        edited=True,
        animation=CaptionAnimation(mode="word", type="pop"),
    )
    ass = build_ass_v2([line], "", 0.0, default_style(), [], 2.0, language="id")
    sub_events = [l for l in ass.splitlines() if ",Sub," in l]
    assert any("a/b" in ev for ev in sub_events)


def test_active_truncated_by_next_word():
    line = SubtitleLine(
        id=1,
        start=0.0,
        end=0.5,
        text="satu dua",
        words=[
            Word(w="satu", start=0.0, end=0.08),
            Word(w="dua", start=0.08, end=0.5),
        ],
        animation=CaptionAnimation(mode="active", type="pop"),
    )
    ass = build_ass_v2([line], "", 0.0, default_style(), [], 1.0, language="id")
    # Word 1 ("satu") overlay event must end at 0:00:00.08 (not 0.20)
    layer1 = [l for l in ass.splitlines() if l.startswith("Dialogue: 1,") and "satu" in l]
    assert len(layer1) == 1
    assert ",0:00:00.00,0:00:00.08," in layer1[0]


@pytest.mark.slow
def test_word_anim_render_frames(tmp_path):
    if shutil.which("ffmpeg") is None:
        pytest.skip("ffmpeg not installed")
    line = SubtitleLine(
        id=1,
        start=0.2,
        end=2.0,
        text="satu dua",
        words=[
            Word(w="satu", start=0.2, end=0.9),
            Word(w="dua", start=0.9, end=2.0),
        ],
        animation=CaptionAnimation(mode="word", type="pop"),
    )
    style = effective_style(default_style(), {"subtitle": {"animation": {"mode": "word", "type": "pop"}}})
    ass_text = build_ass_v2([line], "", 0.0, style, [], 2.5, language="id")
    ass_path = tmp_path / "test.ass"
    ass_path.write_text(ass_text, encoding="utf-8")

    # Also render a static version at t=1.5 to compare word 1 and word 2 centers
    static_style = effective_style(default_style(), {"subtitle": {"animation": {"mode": "none", "type": "pop"}}})
    static_ass = build_ass_v2([line], "", 0.0, static_style, [], 2.5, language="id")
    static_path = tmp_path / "static.ass"
    static_path.write_text(static_ass, encoding="utf-8")

    fonts_dir = REPO_DIR / "backend" / "assets" / "fonts"

    def render_frame(ass_file, t_sec, out_name):
        out_png = tmp_path / out_name
        ass_escaped = str(ass_file).replace("\\", "/").replace(":", "\\:")
        fonts_escaped = str(fonts_dir).replace("\\", "/").replace(":", "\\:")
        cmd = [
            "ffmpeg",
            "-y",
            "-f",
            "lavfi",
            "-i",
            "color=c=black:s=1080x1920:d=2.5:r=30",
            "-ss",
            f"{t_sec:.3f}",
            "-vf",
            f"ass='{ass_escaped}':fontsdir='{fonts_escaped}'",
            "-frames:v",
            "1",
            "-f",
            "rawvideo",
            "-pix_fmt",
            "gray",
            str(out_png),
        ]
        subprocess.run(cmd, check=True, capture_output=True)
        return np.frombuffer(out_png.read_bytes(), dtype=np.uint8).reshape((1920, 1080))

    f_before = render_frame(ass_path, 0.70, "before.raw")
    f_mid = render_frame(ass_path, 1.00, "mid.raw")
    f_after = render_frame(ass_path, 1.50, "after.raw")
    f_static = render_frame(static_path, 1.50, "static.raw")

    boxes = word_boxes([["satu", "dua"]], "Montserrat ExtraBold", 104, "bottom", 420, " ")[0]
    w1_cx, w1_cy = int(round(boxes[0][0])), int(round(boxes[0][1]))
    w2_cx, w2_cy = int(round(boxes[1][0])), int(round(boxes[1][1]))

    # Bounding boxes around word 1 ("satu") and word 2 ("dua") without overlapping the space/other word
    y0, y1 = max(0, w1_cy - 60), min(1920, w1_cy + 60)
    w1_box = (slice(y0, y1), slice(max(0, w1_cx - 75), min(1080, w1_cx + 75)))
    w2_box = (slice(y0, y1), slice(max(0, w2_cx - 70), min(1080, w2_cx + 70)))

    # (a) Before word[1].start (t=0.70): no bright pixels in word 2 box
    assert int((f_before[w2_box] > 80).sum()) == 0

    # (b) After duration (t=1.50): bright pixels in word 2 box
    assert int((f_after[w2_box] > 80).sum()) > 100

    # (c) Word 1 does not shift while word 2 animates (t=1.00 vs static)
    diff = np.abs(f_mid[w1_box].astype(np.int16) - f_static[w1_box].astype(np.int16))
    changed_frac = float((diff > 25).sum()) / float(diff.size)
    assert changed_frac < 0.02

    # (d) Center of mass of word 2 in final frame is <= 4 px from word_boxes
    ys, xs = np.nonzero(f_after[w2_box] > 80)
    com_x = float(xs.mean()) + w2_box[1].start
    com_y = float(ys.mean()) + w2_box[0].start
    assert abs(com_x - w2_cx) <= 4.0
    assert abs(com_y - w2_cy) <= 4.0
