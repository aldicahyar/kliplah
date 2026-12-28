"""V20: every text path of the ASS builder follows the output canvas, not a fixed 1080x1920 frame."""
import re

import pytest

from app.core.models import SubtitleLine, Word
from app.domain.canvas import CANVASES, DEFAULT_CANVAS, Canvas, style_for_canvas
from app.domain.clip_doc import Overlay
from app.domain.shapes import SHAPE_KINDS
from app.domain.style import deep_merge, default_style
from app.pipeline.ass_v2 import build_ass_v2
from app.pipeline.caption_layout import text_width
from tests.pipeline.ass_helpers import (
    dialogues,
    drawing_bounds,
    drawing_size,
    events_at,
    plain_text,
    play_res,
    position,
    positions,
    row_count,
    shift_positions,
    style_fields,
)

WIDE = CANVASES["16:9"]
FAMILY = "Montserrat ExtraBold"
SIZE = 104
ORIGINAL_SIZE = 75
CLIP_DURATION = 6.0
all_canvases = pytest.mark.parametrize("canvas", list(CANVASES.values()), ids=list(CANVASES))

BOX = {"box": {"enabled": True}}
FULL_BOX = {"box": {"enabled": True, "width": "full"}}
WORD = {"animation": {"mode": "word", "type": "rise"}}
ACTIVE = {"animation": {"mode": "active", "type": "bounce"}}
SCALED = {"mode": "highlight_word", "highlight_scale": 1.4}
SECOND_FONT = {**SCALED, "highlight_font": "Bangers"}
WORD_BOX = {"mode": "highlight_word", "highlight_box": {"enabled": True}}

# One entry per path through the builder.
SUBTITLE_MODES: dict[str, dict] = {
    "plain": {},
    "highlight": {"mode": "highlight_word"},
    "box": BOX,
    "box_highlight": {**BOX, "mode": "highlight_word"},
    "word": WORD,
    "word_static": {"animation": {"mode": "word", "type": "pop"}},
    "word_typewriter": {"animation": {"mode": "word", "type": "typewriter"}},
    "word_box": {**WORD, **BOX},
    "active": ACTIVE,
    "active_sweep": {"animation": {"mode": "active", "type": "sweep"}},
    "active_box": {**ACTIVE, **BOX},
    "emphasis_scale": SCALED,
    "emphasis_font": SECOND_FONT,
    "emphasis_font_word_box": {**SECOND_FONT, **WORD_BOX},
    "emphasis_word_box": WORD_BOX,
    "emphasis_line_box": {**SECOND_FONT, **BOX},
    "emphasis_active": {**SECOND_FONT, **ACTIVE},
    "glow_shadow": {"glow": {"enabled": True}, "shadow": {"enabled": True, "softness": 8}},
    "glow_shadow_word": {**WORD, "glow": {"enabled": True}, "shadow": {"enabled": True, "softness": 8}},
    "glow_shadow_emphasis": {**SECOND_FONT, "glow": {"enabled": True}, "shadow": {"enabled": True, "softness": 8}},
}
HOOK_MODES: dict[str, dict] = {
    "plain": {},
    "box": BOX,
    "animated": {"animation": {"in": "rise", "out": "fade"}},
    "animated_box": {**BOX, "animation": {"in": "rise", "out": "slide_left"}},
    "glow_shadow": {"glow": {"enabled": True}, "shadow": {"enabled": True, "softness": 6}},
    "glow_shadow_animated": {
        "animation": {"in": "rise", "out": "fade"},
        "glow": {"enabled": True},
        "shadow": {"enabled": True, "softness": 6},
    },
}
LABEL_BOX = {"enabled": True, "color": "#112233", "opacity": 0.7, "padding": 14, "radius": 10}
IN_OUT = {"in": "pop", "out": "fade"}
SHAPE = {"w": 300, "h": 40, "fill": "#FFD400", "outline_color": "#FFFFFF", "outline_width": 4}


def _line(text: str = "satu dua tiga", original: str | None = None) -> SubtitleLine:
    """Timed words from 0.5 s on, 0.4 s each, then half a second without any active word."""
    tokens = text.split()
    words = [Word(w=w, start=round(0.5 + i * 0.4, 3), end=round(0.9 + i * 0.4, 3)) for i, w in enumerate(tokens)]
    return SubtitleLine(id=1, start=0.5, end=words[-1].end + 0.5, text=text, words=words, original=original)


def _build(
    canvas: Canvas,
    *,
    subtitle: dict | None = None,
    hook: dict | None = None,
    line: SubtitleLine | None = None,
    hook_text: str = "",
    overlays: list[Overlay] | None = None,
) -> str:
    """Build a script the way a render does: offsets are converted once, before the builder."""
    style = deep_merge(default_style(), {"subtitle": subtitle or {}, "hook": hook or {}})
    return _build_raw(canvas, style_for_canvas(style, canvas), line, hook_text, overlays)


def _build_raw(
    canvas: Canvas, style: dict, line: SubtitleLine | None, hook_text: str = "", overlays: list[Overlay] | None = None
) -> str:
    lines = [line] if line else []
    return build_ass_v2(lines, hook_text, 3.0, style, overlays or [], CLIP_DURATION, language="id", canvas=canvas)


def _overlay(kind: str, style: dict, **fields: object) -> Overlay:
    return Overlay.model_validate(
        {"id": "o1", "type": kind, "start": 0.5, "end": 4.0, "x": 0.25, "y": 0.75, "style": style, **fields}
    )


# --- Header, margins, centers -------------------------------------------------------------------------------------


@all_canvases
def test_header_and_center(canvas):
    ass = _build(canvas, subtitle=BOX, hook=BOX, line=_line(), hook_text="Halo dunia")
    assert play_res(ass) == (canvas.width, canvas.height)
    rows = [row for name in ("Sub", "SubBox", "Hook", "HookBox") for row in dialogues(ass, name)]
    assert len(rows) == 4
    assert {position(row)[0] for row in rows} == {canvas.center_x}


@pytest.mark.parametrize("aspect, subtitle_margin, hook_margin", [("9:16", 420, 260), ("16:9", 236, 146)])
def test_margins_follow_height_and_are_converted_once(aspect, subtitle_margin, hook_margin):
    ass = _build(CANVASES[aspect], line=_line(), hook_text="Halo")
    assert style_fields(ass, "Sub")[-2] == str(subtitle_margin)
    assert style_fields(ass, "Hook")[-2] == str(hook_margin)


# --- Same layout, moved with the canvas ---------------------------------------------------------------------------


def _assert_moved_with_canvas(style: dict, anchor: str, line: SubtitleLine | None, hook_text: str = "") -> None:
    """Text that wraps the same on both canvases only moves: with the center, and down to the anchored edge."""
    portrait = _build_raw(DEFAULT_CANVAS, style, line, hook_text)
    wide = _build_raw(WIDE, style, line, hook_text)
    dx = WIDE.center_x - DEFAULT_CANVAS.center_x
    dy = {
        "top": 0,
        "middle": WIDE.center_y - DEFAULT_CANVAS.center_y,
        "bottom": WIDE.height - DEFAULT_CANVAS.height,
    }[anchor]
    expected = shift_positions(portrait, dx, dy)
    assert wide.splitlines()[4:] == expected.splitlines()[4:]


def _anchored(region: str, cfg: dict, anchor: str) -> dict:
    return deep_merge(default_style(), {region: {**cfg, "position": {"anchor": anchor, "offset_y": 200}}})


@pytest.mark.parametrize("original", [None, "one two"], ids=["single", "bilingual"])
@pytest.mark.parametrize("anchor", ["top", "middle", "bottom"])
@pytest.mark.parametrize("mode", list(SUBTITLE_MODES))
def test_subtitle_moves_with_canvas(mode, anchor, original):
    style = _anchored("subtitle", SUBTITLE_MODES[mode], anchor)
    _assert_moved_with_canvas(style, anchor, _line(original=original))


@pytest.mark.parametrize("anchor", ["top", "middle", "bottom"])
def test_original_without_translation_moves_with_canvas(anchor):
    line = SubtitleLine(id=1, start=0.5, end=2.0, text="", words=[], original="one two")
    _assert_moved_with_canvas(_anchored("subtitle", BOX, anchor), anchor, line)


@pytest.mark.parametrize("anchor", ["top", "middle", "bottom"])
@pytest.mark.parametrize("mode", list(HOOK_MODES))
def test_hook_moves_with_canvas(mode, anchor):
    _assert_moved_with_canvas(_anchored("hook", HOOK_MODES[mode], anchor), anchor, None, "Halo dunia")


@all_canvases
@pytest.mark.parametrize("anchor, offset", [("top", 260), ("middle", -120), ("bottom", 420)])
def test_every_mode_stays_on_canvas(canvas, anchor, offset):
    place = {"position": {"anchor": anchor, "offset_y": offset}}
    for mode, cfg in SUBTITLE_MODES.items():
        ass = _build(canvas, subtitle={**cfg, **place}, line=_line("halo dunia", original="hello"))
        rows = [ln.split(",", 9) for ln in ass.splitlines() if ln.startswith("Dialogue: ")]
        assert rows, mode
        points = [point for row in rows for point in positions(row)]
        assert all(0 <= x <= canvas.width and 0 <= y <= canvas.height for x, y in points), mode


@all_canvases
@pytest.mark.parametrize("region", ["Sub", "Hook"])
def test_glow_and_shadow_copies_sit_on_their_text(canvas, region):
    ass = _build(
        canvas,
        subtitle=SUBTITLE_MODES["glow_shadow_word"],
        hook=HOOK_MODES["glow_shadow_animated"],
        line=_line(),
        hook_text="Halo dunia",
    )
    text_points = [positions(row) for row in dialogues(ass, region)]
    assert any(text_points)
    for copy in ("Shade", "Glow"):
        assert [positions(row) for row in dialogues(ass, f"{region}{copy}")] == text_points


# --- Line breaking ------------------------------------------------------------------------------------------------

LONG_TEXT = "satu kalimat panjang yang butuh dua baris di layar tegak"


def _first_rows(ass: str, style_name: str) -> int:
    return row_count(dialogues(ass, style_name)[0])


@pytest.mark.parametrize(
    "cfg",
    [BOX, {**BOX, "mode": "highlight_word"}, WORD, {**WORD, **BOX}, ACTIVE, {**ACTIVE, **BOX}],
    ids=["box", "box_highlight", "word", "word_box", "active", "active_box"],
)
def test_wide_canvas_breaks_lines_later(cfg):
    def base_rows(canvas: Canvas) -> int:
        return max(row_count(row) for row in dialogues(_build(canvas, subtitle=cfg, line=_line(LONG_TEXT)), "Sub"))

    assert text_width(LONG_TEXT, FAMILY, SIZE) > WIDE.caption_max_width
    assert (base_rows(WIDE), base_rows(DEFAULT_CANVAS)) == (2, 3)


@pytest.mark.parametrize("cfg", [SCALED, SECOND_FONT, {**SECOND_FONT, **BOX}], ids=["scale", "font", "line_box"])
def test_wide_canvas_breaks_emphasised_lines_later(cfg):
    line = _line(LONG_TEXT)

    def resting_rows(canvas: Canvas) -> int:
        # The last half second has no active word, so the whole caption is one event.
        [row] = events_at(_build(canvas, subtitle=cfg, line=line), "Sub", line.end - 0.1)
        return row_count(row)

    assert (resting_rows(WIDE), resting_rows(DEFAULT_CANVAS)) == (2, 3)


@pytest.mark.parametrize(
    "cfg", [BOX, {**WORD, **BOX}, {**ACTIVE, **BOX}, SECOND_FONT, {**SECOND_FONT, **BOX}],
    ids=["box", "word_box", "active_box", "emphasis", "emphasis_line_box"],
)
def test_wide_canvas_breaks_original_text_later(cfg):
    original = "one long sentence that needs two rows on a phone"

    def original_rows(canvas: Canvas) -> int:
        ass = _build(canvas, subtitle=cfg, line=_line("satu dua", original=original))
        return sum(f"\\fs{ORIGINAL_SIZE}}}" in row[9] for row in dialogues(ass, "Sub"))

    assert DEFAULT_CANVAS.caption_max_width < text_width(original, FAMILY, ORIGINAL_SIZE)
    assert original_rows(WIDE) < original_rows(DEFAULT_CANVAS)


@pytest.mark.parametrize("mode", list(HOOK_MODES))
def test_hook_wraps_by_canvas_width(mode):
    def hook_rows(canvas: Canvas) -> int:
        return _first_rows(_build(canvas, hook=HOOK_MODES[mode], hook_text="kata " * 12), "Hook")

    # 18 characters per row at 9:16, 34 at 16:9.
    assert (hook_rows(WIDE), hook_rows(DEFAULT_CANVAS)) == (2, 4)


@pytest.mark.parametrize("animation", [None, IN_OUT], ids=["static", "animated"])
def test_boxed_label_wraps_by_canvas_width(animation):
    label = _overlay("label", {"box": LABEL_BOX, **({"animation": animation} if animation else {})}, text=LONG_TEXT)

    def label_rows(canvas: Canvas) -> int:
        return _first_rows(_build(canvas, overlays=[label]), "Label")

    assert (label_rows(WIDE), label_rows(DEFAULT_CANVAS)) == (1, 2)


# --- Room for the active word -------------------------------------------------------------------------------------

# Fits one row at 9:16, but leaves no room there for a word grown to 150 percent.
TIGHT_ROW = "makan siang bersama teman"


@pytest.mark.parametrize("extra", [{}, {"highlight_font": "Archivo Black"}], ids=["same_font", "second_font"])
def test_active_word_grows_fully_where_there_is_room(extra):
    cfg = {"mode": "highlight_word", "highlight_scale": 1.5, "size": 90, **extra}

    def active_scale(canvas: Canvas) -> int:
        active = next(
            row for row in events_at(_build(canvas, subtitle=cfg, line=_line(TIGHT_ROW)), "Sub", 1.5)
            if plain_text(row) == "bersama"
        )
        match = re.search(r"\\fscx(\d+)", active[9])
        return int(match[1]) if match else 100

    assert active_scale(DEFAULT_CANVAS) < active_scale(WIDE) == 150


@pytest.mark.parametrize("canvas", [DEFAULT_CANVAS, WIDE], ids=["9:16", "16:9"])
def test_active_word_shrinks_only_to_the_canvas_width(canvas):
    tokens = ["bersama"]
    while text_width(" ".join([*tokens, "di"]), FAMILY, SIZE) <= canvas.caption_max_width:
        tokens.append("di")
    row = " ".join(tokens)
    room = canvas.caption_max_width - text_width(row, FAMILY, SIZE)
    fitting = 1.0 + room / text_width("bersama", FAMILY, SIZE)
    assert 1.0 < fitting < 1.6

    ass = _build(canvas, subtitle={"mode": "highlight_word", "highlight_scale": 1.6}, line=_line(row))
    active = next(ev for ev in events_at(ass, "Sub", 0.7) if plain_text(ev) == "bersama")
    assert f"\\fscx{int(fitting * 100)}\\" in active[9]


def test_line_box_leaves_room_for_the_full_active_word():
    size, padding = 90, 20
    cfg = {"mode": "highlight_word", "highlight_scale": 1.5, "size": size, "box": {"enabled": True, "padding": padding}}
    [box] = dialogues(_build(WIDE, subtitle=cfg, line=_line(TIGHT_ROW)), "SubBox")
    widest_word = max(text_width(word, FAMILY, size) for word in TIGHT_ROW.split())
    expected = text_width(TIGHT_ROW, FAMILY, size) + 0.5 * widest_word + 2 * padding
    assert expected > DEFAULT_CANVAS.caption_max_width + 2 * padding
    assert drawing_size(box)[0] == pytest.approx(expected, abs=1)


# --- Full-width boxes ---------------------------------------------------------------------------------------------


@all_canvases
@pytest.mark.parametrize("original", [None, "one two"], ids=["single", "bilingual"])
@pytest.mark.parametrize("cfg", [{}, WORD, ACTIVE, SECOND_FONT], ids=["static", "word", "active", "emphasis"])
def test_full_width_box_spans_canvas(canvas, cfg, original):
    ass = _build(canvas, subtitle={**cfg, **FULL_BOX}, line=_line(original=original))
    [box] = dialogues(ass, "SubBox")
    assert drawing_bounds(box)[::2] == (0, canvas.width)


@all_canvases
@pytest.mark.parametrize("animation", [{}, {"animation": IN_OUT}], ids=["static", "animated"])
def test_full_width_hook_box_spans_canvas(canvas, animation):
    boxes = dialogues(_build(canvas, hook={**FULL_BOX, **animation}, hook_text="Halo dunia"), "HookBox")
    assert boxes
    assert {drawing_bounds(box)[::2] for box in boxes} == {(0, canvas.width)}


# --- Overlays -----------------------------------------------------------------------------------------------------


# (overlay type, its style, the ASS styles of the events it must produce)
OVERLAY_CASES: dict[str, tuple[str, dict, tuple[str, ...]]] = {
    "arrow": ("arrow", {}, ("Arrow",)),
    **{
        f"{name}{suffix}": (kind, {**style, **animation}, event_styles)
        for suffix, animation in (("", {}), ("_animated", {"animation": IN_OUT}))
        for name, kind, style, event_styles in (
            ("label", "label", {"box": {"enabled": False}}, ("Label",)),
            ("label_box", "label", {"box": LABEL_BOX}, ("LabelBox", "Label")),
            *((f"shape_{shape}", "shape", {**SHAPE, "shape": shape}, ("Shape",)) for shape in SHAPE_KINDS),
        )
    },
}


@all_canvases
@pytest.mark.parametrize("case", list(OVERLAY_CASES))
def test_overlay_positions_are_fractions(canvas, case):
    kind, style, event_styles = OVERLAY_CASES[case]
    ass = _build(canvas, overlays=[_overlay(kind, style, text="Halo")])
    for name in event_styles:
        points = {point for row in dialogues(ass, name) for point in positions(row)}
        assert points == {(round(0.25 * canvas.width), round(0.75 * canvas.height))}, name


def test_overlay_pixel_sizes_do_not_scale():
    shape = _overlay("shape", {**SHAPE, "shape": "rect"})
    label = _overlay("label", {"box": LABEL_BOX}, text="Halo")
    sizes = [
        [drawing_size(dialogues(_build(canvas, overlays=[shape, label]), name)[0]) for name in ("Shape", "LabelBox")]
        for canvas in CANVASES.values()
    ]
    assert all(size == sizes[0] for size in sizes)
