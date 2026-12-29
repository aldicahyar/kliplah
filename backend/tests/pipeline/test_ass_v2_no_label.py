"""V21: a clip without a visible source label must render exactly as it did before the label existed.

The digests were taken at ``ca762bd``, before any V21 code.
"""
import hashlib

import pytest

from app.core.models import SubtitleLine, Word
from app.domain.clip_doc import Overlay
from app.domain.style import default_style, effective_style
from app.domain.style_presets import apply_preset, load_presets
from app.pipeline.ass_v2 import build_ass_v2


def _line(index: int, start: float, text: str) -> SubtitleLine:
    words = [Word(start=start + i * 0.4, end=start + (i + 1) * 0.4, w=word) for i, word in enumerate(text.split())]
    return SubtitleLine(id=index, start=start, end=words[-1].end, text=text, words=words)


LINES = [_line(0, 0.5, "Halo semua apa kabar"), _line(1, 3.0, "Selamat datang di sini")]
LABEL = Overlay(
    id="o1", type="label", start=1.0, end=4.0, x=0.5, y=0.4, text="Lihat ini", style={"box": {"enabled": True}},
)


def _boxed_style() -> dict:
    return effective_style(default_style(), {"subtitle": {"box": {"enabled": True}}})


def _glow_style() -> dict:
    glowing = next(p for p in load_presets() if (p.style["subtitle"]["glow"] or {}).get("enabled"))
    return apply_preset(default_style(), glowing.style)


CASES = {
    "default": (default_style, []),
    "boxed_with_label": (_boxed_style, [LABEL]),
    "glow_preset": (_glow_style, []),
}
DIGESTS = {
    "default": "edd66dc7cecb9a57a6fabc3db05f9ab611fa7b41",
    "boxed_with_label": "08f5a0c5a37612e96578ce8cc3798b04efab3c8e",
    "glow_preset": "c695e88670e99d26c7725d079985c0892def5bfe",
}


@pytest.mark.parametrize("name", CASES)
def test_document_is_unchanged_without_a_source_label(name):
    make_style, overlays = CASES[name]
    doc = build_ass_v2(LINES, "Judul pembuka", 3.0, make_style(), overlays, 12.0)
    assert hashlib.sha1(doc.encode("utf-8")).hexdigest() == DIGESTS[name]
