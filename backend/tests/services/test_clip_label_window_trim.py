"""A custom label window belongs to a moment of the footage, so it moves along when the clip is trimmed."""
import pytest

from app.domain.style import effective_style
from app.services import clips, styles

CLIP_START, CLIP_END = 12.0, 24.0


def _clip_with_window(engine, settings, make_clip, start: float, end: float):
    clip = make_clip(CLIP_START, CLIP_END)
    label = {"timing": "custom", "start": start, "end": end, "color": "#FFD21F"}
    return clips.patch_clip(engine, clip.id, {"style_override": {"source_label": label}}, settings=settings)


def _pieces(project, *ranges: tuple[float, float]) -> dict:
    return {"pieces": [{"project_id": project.id, "start": start, "end": end} for start, end in ranges]}


def _window(clip) -> tuple:
    label = clip.style_override["source_label"]
    return label["timing"], label["start"], label["end"]


@pytest.mark.parametrize("ranges, expected", [
    ([(16.0, 24.0)], (2.0, 6.0)),  # 4 s off the front
    ([(10.0, 24.0)], (8.0, 12.0)),  # 2 s added to the front
    ([(12.0, 23.0)], (6.0, 10.0)),  # the end is cut behind the window
    ([(12.0, 20.0)], (6.0, 8.0)),  # the end is cut inside the window
    ([(12.0, 14.0), (16.0, 24.0)], (4.0, 8.0)),  # 2 s cut out of the middle, before the window
])
def test_custom_window_follows_its_footage(engine, settings, ready_project, make_clip, ranges, expected):
    project, _ = ready_project
    clip = _clip_with_window(engine, settings, make_clip, 6.0, 10.0)
    out = clips.patch_clip(engine, clip.id, _pieces(project, *ranges), settings=settings)
    assert _window(out) == ("custom", *(pytest.approx(value) for value in expected))
    assert out.style_override["source_label"]["color"] == "#FFD21F"


@pytest.mark.parametrize("project_timing", ["full", "end"])
def test_label_shows_all_along_when_its_footage_is_gone(engine, settings, ready_project, make_clip, project_timing):
    project, _ = ready_project
    styles.set_project_style(engine, project.id, {"source_label": {"timing": project_timing}})
    clip = _clip_with_window(engine, settings, make_clip, 1.0, 3.0)
    out = clips.patch_clip(engine, clip.id, _pieces(project, (16.0, 24.0)), settings=settings)
    base = clips.get_clip(engine, clip.id)
    label = effective_style({"source_label": {"timing": project_timing}}, base.style_override)["source_label"]
    assert (label["timing"], label["start"], label["end"]) == ("full", None, None)
    assert out.style_override["source_label"]["color"] == "#FFD21F"


def test_window_sent_with_the_trim_is_taken_as_it_is(engine, settings, ready_project, make_clip):
    project, _ = ready_project
    clip = _clip_with_window(engine, settings, make_clip, 6.0, 10.0)
    label = {"timing": "custom", "start": 1.0, "end": 2.0}
    patch = {**_pieces(project, (16.0, 24.0)), "style_override": {"source_label": label}}
    assert _window(clips.patch_clip(engine, clip.id, patch, settings=settings)) == ("custom", 1.0, 2.0)


def test_built_in_window_is_left_alone_by_a_trim(engine, settings, ready_project, make_clip):
    project, _ = ready_project
    clip = make_clip(CLIP_START, CLIP_END)
    override = {"source_label": {"timing": "end"}}
    clips.patch_clip(engine, clip.id, {"style_override": override}, settings=settings)
    out = clips.patch_clip(engine, clip.id, _pieces(project, (16.0, 24.0)), settings=settings)
    assert out.style_override == override
