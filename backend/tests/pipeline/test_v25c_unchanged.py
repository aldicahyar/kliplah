"""Guard: clips without V25c title panel or person names keep exact render commands and subs.ass.

``tests/fixtures/v25c_unchanged.json`` was written once from ``f8dc7b9`` before any V25c code existed and is never
regenerated. Any difference in any aspect is a regression.
"""
import json
from dataclasses import replace
from pathlib import Path

import pytest

from app.core.models import SubtitleLine, Word
from app.domain.canvas import CANVASES, Canvas, style_for_canvas
from app.domain.style import default_style, effective_style
from app.pipeline.ass_v2 import build_ass_v2
from app.pipeline.render_v2 import PreviewWindow, RenderSpec, build_render_command_v2
from tests.pipeline.test_v20_portrait_snapshot import _full_spec

FIXTURE_PATH = Path(__file__).resolve().parent.parent / "fixtures" / "v25c_unchanged.json"
OUT_PARTIAL = Path("out/final.partial.mp4")
PREVIEW_WIN = PreviewWindow(2.0, 10.0)
CLIP_DURATION_S = 20.0
HOOK_TEXT = "Kenapa dokter susah komunikasi?"
SUBTITLES = [
    SubtitleLine(
        id=0,
        start=0.2,
        end=2.0,
        text="halo semua apa kabar",
        words=[
            Word(w="halo", start=0.2, end=0.6),
            Word(w="semua", start=0.6, end=1.0),
            Word(w="apa", start=1.0, end=1.4),
            Word(w="kabar", start=1.4, end=2.0),
        ],
    ),
    SubtitleLine(
        id=1,
        start=2.2,
        end=4.0,
        text="ini contoh subtitel",
        words=[
            Word(w="ini", start=2.2, end=2.8),
            Word(w="contoh", start=2.8, end=3.4),
            Word(w="subtitel", start=3.4, end=4.0),
        ],
    ),
]


def _case_outputs(canvas: Canvas) -> dict[str, object]:
    spec: RenderSpec = replace(_full_spec(), canvas=canvas)
    style = style_for_canvas(effective_style(default_style(), {}), canvas)
    ass_text = build_ass_v2(
        SUBTITLES,
        HOOK_TEXT,
        3.0,
        style,
        [],
        CLIP_DURATION_S,
        canvas=canvas,
        source_label_text="Sumber: Contoh Channel",
    )
    return {
        "full_cmd": build_render_command_v2(spec, OUT_PARTIAL),
        "preview_cmd": build_render_command_v2(spec, OUT_PARTIAL, window=PREVIEW_WIN),
        "ass": ass_text.splitlines(),
    }


@pytest.mark.parametrize("aspect", list(CANVASES))
def test_render_command_and_ass_unchanged_without_panel_or_names(aspect: str) -> None:
    expected = json.loads(FIXTURE_PATH.read_text(encoding="utf-8"))
    assert _case_outputs(CANVASES[aspect]) == expected[aspect]
