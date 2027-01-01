"""V20: ``compose_render_spec`` gives a 9:16 clip the same text, overlays and command inputs as fd7cd16.

The snapshot was written from fd7cd16 before any V20 code existed. Never regenerate it: a difference is a bug.
"""
import json
from dataclasses import asdict
from pathlib import Path

from app.domain.render_spec import compose_render_spec
from app.domain.style import deep_merge, default_style
from app.pipeline.render_v2 import LogoInput, build_render_command_v2
from tests.domain.test_render_spec import FakeResolver, _make_clip

SNAP_PATH = Path(__file__).resolve().parent / "snapshots" / "v20_compose.json"


class _LogoResolver(FakeResolver):
    def logo(self, style: dict) -> LogoInput:
        return LogoInput(Path("logo.png"), style["logo"]["anchor"], style["logo"]["size"], style["logo"]["opacity"])


def composed(tmp_path: Path, anchor: str) -> dict:
    word_times = [("lucu", 0.5, 1.2), ("banget", 1.2, 2.0)]
    clip = _make_clip(
        subtitles=[
            {"id": 0, "start": 0.5, "end": 2.0, "text": "lucu banget", "speaker_emoji": "\U0001f602",
             "words": [{"w": w, "start": s, "end": e} for w, s, e in word_times]},
        ],
        overlays=[
            {"id": "e1", "type": "emoji", "start": 1.0, "end": 3.0, "x": 0.4, "y": 0.3, "emoji": "\U0001f525"},
            {"id": "l1", "type": "label", "start": 1.0, "end": 3.0, "x": 0.4, "y": 0.6, "text": "Label"},
        ],
    )
    override = {
        "subtitle": {"speaker_emoji": True, "position": {"anchor": anchor, "offset_y": 300}},
        "logo": {"enabled": True, "asset_id": "a1", "anchor": "top-right", "size": 140, "opacity": 0.8},
    }
    ass_path = tmp_path / "subs.ass"
    spec = compose_render_spec(clip, deep_merge(default_style(), override), _LogoResolver(), None, ass_path=ass_path)
    command = build_render_command_v2(spec, Path("out/x.partial.mp4"))
    graph = command[command.index("-filter_complex") + 1]
    return {
        "ass": ass_path.read_text(encoding="utf-8"),
        "pngs": [{**asdict(png), "path": png.path.name, "keyframes": list(png.keyframes)} for png in spec.png_overlays],
        # V25c added LogoInput.top (default 0); assert it stays 0 for legacy clips and drop it for the pre-V25c snapshot.
        "logo": {**{k: v for k, v in asdict(spec.logo).items() if k != "top" or v != 0}, "path": spec.logo.path.name},
        # The ass filter holds the temporary folder; everything before it is stable.
        "graph": graph.split("ass=filename=")[0],
    }


def test_portrait_composition_is_unchanged(tmp_path):
    snapshot = json.loads(SNAP_PATH.read_text(encoding="utf-8"))
    assert {anchor: composed(tmp_path, anchor) for anchor in ("top", "middle", "bottom")} == snapshot
