"""Each subtitle line is split by the language of the text it shows, not by one language per clip."""
import copy
import json
import re
from pathlib import Path

import pytest
from sqlmodel import Session

from app.core.config import REPO_DIR, Settings
from app.db.engine import get_engine, init_db
from app.db.tables import Clip, Project
from app.domain.caption_language import CaptionLanguages, shown_language, text_language
from app.domain.clip_doc import SubtitleLineV2, _m1_line
from app.domain.render_spec import compose_render_spec
from app.domain.style import default_style
from app.pipeline.caption_layout import effective_words
from app.pipeline.render_v2 import PieceInput, SecondaryInput

CASES = json.loads((REPO_DIR / "shared" / "caption_language_cases.json").read_text(encoding="utf-8"))["line_cases"]


@pytest.mark.parametrize("case", CASES, ids=lambda c: c["name"])
def test_line_language_cases(case):
    languages = CaptionLanguages(source=case["source"], target=case["target"])
    line = SubtitleLineV2.model_validate({"id": 1, "start": 0.0, "end": 1.0, **case["line"]})
    assert text_language(line.source, languages) == case["text_language"]
    assert shown_language(line.source, line.text_original, case["mode"], languages) == case["shown_language"]

    render_line = _m1_line(line, uppercase=False, language_mode=case["mode"], languages=languages)
    assert render_line.language == case["shown_language"]
    assert [w.text for w in effective_words(render_line, render_line.language)] == case["shown_tokens"]


class _FakeResolver:
    def piece(self, project_id: str, start: float, end: float) -> PieceInput:
        return PieceInput(path=Path("source.mp4"), start=start, end=end, width=1920, height=1080, has_audio=True)

    def secondary(self, project_id: str, start: float) -> SecondaryInput:
        raise AssertionError("captions need no secondary source")

    def facecam_box(self, project_id: str) -> dict | None:
        return None


def _words(tokens: list[str], approx: bool) -> list[dict]:
    return [{"w": w, "start": i * 0.5, "end": (i + 1) * 0.5, "approx": approx} for i, w in enumerate(tokens)]


def _caption_ass(tmp_path, line: dict, mode: str, animation: str) -> str:
    settings = Settings(_env_file=None, data_dir=tmp_path)
    engine = get_engine(settings)
    init_db(engine)
    style = copy.deepcopy(default_style())
    style["subtitle"].update(
        mode="highlight_word", uppercase=False, language_mode=mode, animation={"mode": animation, "type": "pop"}
    )
    with Session(engine) as session:
        project = Project(youtube_url="https://youtu.be/dQw4w9WgXcQ", source_language="ja", target_language="id")
        session.add(project)
        session.commit()
        clip = Clip(
            project_id=project.id,
            pieces=[{"project_id": project.id, "start": 0.0, "end": 2.0}],
            layout_segments=[{"start": 0.0, "end": 2.0, "layout": "fit_blur", "params": {}}],
            subtitles=[{"id": 1, "start": 0.0, "end": 1.5, **line}],
        )
        spec = compose_render_spec(clip, style, _FakeResolver(), settings, session=session)
    return spec.ass_path.read_text(encoding="utf-8")


def _base_texts(ass: str) -> set[str]:
    rows = [row.split(",,")[-1] for row in ass.splitlines() if row.startswith("Dialogue: 0") and ",Sub," in row]
    return {re.sub(r"\{[^}]*\}", "", row) for row in rows}


TRANSLATED = {"source": "translated", "text": "Rahasia sukses", "words": _words(["Rahasia", "sukses"], True)}
UNTRANSLATED = {"source": "whisper", "text": "成功の秘密", "words": _words(["成功", "の", "秘密"], False)}


@pytest.mark.parametrize("animation", ["none", "word"])
@pytest.mark.parametrize(
    ("line", "mode", "expected"),
    [
        ({**TRANSLATED, "text_original": "成功の秘密"}, "target", "Rahasia sukses"),
        ({**TRANSLATED, "text_original": "成功の秘密"}, "original", "成功の秘密"),
        ({**TRANSLATED, "text_original": None}, "original", "Rahasia sukses"),
        ({**TRANSLATED, "text_original": None}, "bilingual", "Rahasia sukses"),
        (UNTRANSLATED, "target", "成功の秘密"),
        (UNTRANSLATED, "bilingual", "成功の秘密"),
    ],
)
def test_rendered_ass_keeps_caption_spacing(tmp_path, line, mode, animation, expected):
    assert _base_texts(_caption_ass(tmp_path, line, mode, animation)) == {expected}
