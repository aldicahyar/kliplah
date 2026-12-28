"""Storing the output aspect of clips and projects (V20a Task 2)."""
import copy

import pytest
from sqlmodel import Session

from app.core.errors import AppError
from app.db.tables import Clip, Project, StyleTemplate
from app.domain.canvas import CANVASES
from app.domain.style import default_style
from app.services.clips import PATCHABLE, create_manual, get_clip, patch_clip
from app.services.compilations import create_compilation
from app.services.projects import create_project

VIDEO_URL = "https://www.youtube.com/watch?v=dQw4w9WgXcQ"


@pytest.fixture
def clip(make_clip) -> Clip:
    """A clip as the pre-V20 app stored it: complete layout params, own style, hook text."""
    segment = {"start": 0.0, "end": 12.0, "layout": "face_crop", "params": {"x": 0.4, "zoom": 1.2},
               "piece_index": 0, "user_override": False}
    return make_clip(hook_text="lama", layout_segments=[segment],
                     style_override={"subtitle": {"position": {"offset_y": 500}}})


@pytest.fixture
def rendered_clip(engine, clip) -> Clip:
    with Session(engine, expire_on_commit=False) as s:
        row = s.get(Clip, clip.id)
        row.status = "rendered"
        s.add(row)
        s.commit()
    return row


@pytest.fixture
def project_16_9(engine, ready_project) -> Project:
    project, _ = ready_project
    with Session(engine, expire_on_commit=False) as s:
        row = s.get(Project, project.id)
        row.clip_aspect = "16:9"
        s.add(row)
        s.commit()
    return row


def test_patch_aspect_marks_rendered_clip(engine, rendered_clip):
    clip = patch_clip(engine, rendered_clip.id, {"aspect": "16:9"})
    assert (clip.aspect, clip.needs_rerender) == ("16:9", True)
    assert clip.layout_segments == rendered_clip.layout_segments
    assert clip.style_override == rendered_clip.style_override


def test_patch_aspect_there_and_back_restores_everything(engine, clip):
    before = {f: copy.deepcopy(getattr(clip, f)) for f in PATCHABLE}
    assert before["aspect"] == "9:16"
    for aspect in CANVASES:
        assert patch_clip(engine, clip.id, {"aspect": aspect}).aspect == aspect
    after = patch_clip(engine, clip.id, {"aspect": before["aspect"]})
    assert {f: getattr(after, f) for f in PATCHABLE} == before


@pytest.mark.parametrize("aspect", ["2:1", "", None, 9])
def test_patch_unknown_aspect_changes_nothing(engine, clip, aspect):
    with pytest.raises(AppError) as exc:
        patch_clip(engine, clip.id, {"aspect": aspect, "hook_text": "baru"})
    assert (exc.value.code, exc.value.status) == ("VALIDATION", 422)
    stored = get_clip(engine, clip.id)
    assert (stored.hook_text, stored.aspect) == ("lama", "9:16")


def test_saving_old_clip_unchanged_is_a_no_op(engine, rendered_clip):
    doc = {f: copy.deepcopy(getattr(rendered_clip, f)) for f in ("layout_segments", "style_override", "aspect")}
    clip = patch_clip(engine, rendered_clip.id, doc)
    assert (clip.needs_rerender, clip.updated_at) == (False, rendered_clip.updated_at)
    assert clip.layout_segments == doc["layout_segments"]


def test_manual_clip_uses_project_aspect(engine, settings, project_16_9):
    assert create_manual(engine, project_16_9.id, 1.0, 9.0, settings=settings).aspect == "16:9"


def test_new_compilation_is_portrait_whatever_its_sources(engine, settings, project_16_9):
    with Session(engine, expire_on_commit=False) as s:
        template = StyleTemplate(name="Uji", style=default_style())
        s.add(template)
        s.commit()
    pieces = [{"project_id": project_16_9.id, "start": start, "end": start + 6.0} for start in (0.0, 12.0)]
    clip = create_compilation(engine, pieces, style_template_id=template.id, settings=settings)
    assert clip.aspect == "9:16"


def test_create_project_stores_aspect(engine, settings):
    assert create_project(engine, url=VIDEO_URL, clip_aspect="4:5", settings=settings).clip_aspect == "4:5"
    assert create_project(engine, url=VIDEO_URL, settings=settings).clip_aspect == "9:16"
