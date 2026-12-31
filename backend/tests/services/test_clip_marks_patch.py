"""V25a: saving word marks and line colors, and what happens to them when text or pieces change."""
import copy

import pytest
from sqlmodel import Session

from app.core.errors import AppError
from app.db.tables import Clip, Project
from app.services.clips import get_clip, patch_clip

USER = [{"i": 1, "by": "user"}]


def _lines(clip: Clip, **first) -> list[dict]:
    lines = copy.deepcopy(clip.subtitles)
    lines[0].update(first)
    return lines


def _set_languages(engine, clip: Clip, source: str, target: str) -> None:
    with Session(engine) as s:
        project = s.get(Project, clip.project_id)
        project.source_language, project.target_language = source, target
        s.add(project)
        s.commit()


@pytest.mark.parametrize("look", [{"marks": USER}, {"color": "#FF7AC6"}])
def test_a_look_is_saved_without_counting_as_edited_text(engine, settings, make_clip, look):
    clip = make_clip(status="rendered")
    saved = patch_clip(engine, clip.id, {"subtitles": _lines(clip, edited=True, **look)}, settings=settings)
    assert {key: saved.subtitles[0][key] for key in look} == look
    assert saved.needs_rerender is True
    assert "subtitles" not in saved.edited_fields
    assert [line["edited"] for line in saved.subtitles] == [line["edited"] for line in clip.subtitles]


def test_coloring_one_part_of_a_preset_split_is_not_an_edit(engine, settings, make_clip):
    clip = make_clip()
    parts = [{**line, "split_group": 5} for line in clip.subtitles[:2]]
    parts[1]["end"] = max(parts[1]["end"], parts[0]["end"])
    with Session(engine) as s:
        row = s.get(Clip, clip.id)
        row.subtitles = parts
        s.add(row)
        s.commit()
    colored = [{**parts[0], "color": "#FF7AC6"}, parts[1]]
    saved = patch_clip(engine, clip.id, {"subtitles": colored}, settings=settings)
    assert saved.subtitles[0]["color"] == "#FF7AC6"
    assert "subtitles" not in saved.edited_fields
    assert not any(line["edited"] for line in saved.subtitles)


def test_marks_can_be_taken_away(engine, settings, make_clip):
    clip = make_clip()
    marked = patch_clip(engine, clip.id, {"subtitles": _lines(clip, marks=USER, color="#FF7AC6")}, settings=settings)
    cleared = patch_clip(engine, clip.id, {"subtitles": _lines(marked, marks=[], color=None)}, settings=settings)
    assert "marks" not in cleared.subtitles[0] and "color" not in cleared.subtitles[0]


def test_line_mark_outside_the_text_is_refused(engine, settings, make_clip):
    clip = make_clip()
    lines = _lines(clip, text="dua kata", marks=[{"i": 2, "by": "user"}])
    with pytest.raises(AppError) as exc:
        patch_clip(engine, clip.id, {"subtitles": lines}, settings=settings)
    assert (exc.value.code, exc.value.status) == ("VALIDATION", 422)
    assert exc.value.message == f"Tanda kata kunci di baris {lines[0]['id']} menunjuk kata yang tidak ada."
    assert get_clip(engine, clip.id).subtitles == clip.subtitles


def test_title_mark_outside_the_text_is_refused(engine, settings, make_clip):
    clip = make_clip(hook_text="dua kata")
    with pytest.raises(AppError) as exc:
        patch_clip(engine, clip.id, {"hook_marks": [{"i": 2, "by": "user"}]}, settings=settings)
    assert (exc.value.status, exc.value.message) == (422, "Tanda kata kunci di judul menunjuk kata yang tidak ada.")


@pytest.mark.parametrize("raw", [None, "x", {}, [{"i": -1}], [{"i": 0}, {"i": 0}], [{"i": 0, "by": "ai"}]])
def test_bad_title_marks_are_refused(engine, settings, make_clip, raw):
    clip = make_clip(hook_text="dua kata")
    with pytest.raises(AppError) as exc:
        patch_clip(engine, clip.id, {"hook_marks": raw}, settings=settings)
    assert exc.value.status == 422 and "hook_marks" in exc.value.message
    assert get_clip(engine, clip.id).hook_marks == []


def test_title_marks_are_saved_and_need_a_render(engine, settings, make_clip):
    clip = make_clip(status="rendered", hook_text="rugi dua miliar")
    saved = patch_clip(engine, clip.id, {"hook_marks": [{"i": 2}, {"i": 1, "by": "user"}]}, settings=settings)
    assert saved.hook_marks == [{"i": 1, "by": "user"}, {"i": 2, "by": "auto"}]
    assert saved.needs_rerender is True
    assert saved.edited_fields == []


def test_title_marks_follow_a_new_title(engine, settings, make_clip):
    """The clip list sends only the title."""
    clip = make_clip(hook_text="aku punya dua miliar", hook_marks=[{"i": 1, "by": "auto"}, {"i": 3, "by": "user"}])
    moved = patch_clip(engine, clip.id, {"hook_text": "  dua   miliar lagi "}, settings=settings)
    assert (moved.hook_text, moved.hook_marks) == ("  dua   miliar lagi ", [{"i": 1, "by": "user"}])
    assert patch_clip(engine, clip.id, {"hook_text": " "}, settings=settings).hook_marks == []


def test_title_and_marks_sent_together_belong_together(engine, settings, make_clip):
    clip = make_clip(hook_text="aku punya dua miliar", hook_marks=[{"i": 3, "by": "user"}])
    both = {"hook_text": "dua miliar", "hook_marks": [{"i": 0, "by": "user"}]}
    assert patch_clip(engine, clip.id, both, settings=settings).hook_marks == both["hook_marks"]
    with pytest.raises(AppError):
        patch_clip(engine, clip.id, {"hook_text": "satu", "hook_marks": USER}, settings=settings)


def test_title_words_follow_the_language_of_the_first_line(engine, settings, make_clip):
    clip = make_clip(hook_text="東京都")
    last = [{"i": 2, "by": "user"}]
    _set_languages(engine, clip, "ja", "ja")
    assert patch_clip(engine, clip.id, {"hook_marks": last}, settings=settings).hook_marks == last
    _set_languages(engine, clip, "id", "id")
    with pytest.raises(AppError):
        patch_clip(engine, clip.id, {"hook_marks": [{"i": 1, "by": "user"}]}, settings=settings)


def test_title_marks_survive_a_new_first_line_in_another_language(engine, settings, make_clip):
    clip = make_clip(hook_text="dua miliar", hook_marks=[{"i": 4, "by": "user"}])
    _set_languages(engine, clip, "ja", "id")
    lines = _lines(clip, source="translated")
    assert patch_clip(engine, clip.id, {"subtitles": lines}, settings=settings).hook_marks == USER


def test_title_marks_wait_while_there_are_no_subtitles(engine, settings, make_clip):
    clip = make_clip(hook_text="東京都", hook_marks=USER)
    _set_languages(engine, clip, "ja", "ja")
    emptied = patch_clip(engine, clip.id, {"subtitles": []}, settings=settings)
    assert (emptied.subtitles, emptied.hook_marks) == ([], USER)
    same = {"hook_text": "東京都", "hook_marks": USER}
    assert patch_clip(engine, clip.id, same, settings=settings).hook_marks == USER
    assert patch_clip(engine, clip.id, {"subtitles": clip.subtitles}, settings=settings).hook_marks == USER


def test_some_of_the_waiting_title_marks_can_be_taken_away(engine, settings, make_clip):
    clip = make_clip(hook_text="東京都", hook_marks=[{"i": 1, "by": "auto"}, {"i": 2, "by": "auto"}])
    _set_languages(engine, clip, "ja", "ja")
    patch_clip(engine, clip.id, {"subtitles": []}, settings=settings)
    assert patch_clip(engine, clip.id, {"hook_marks": USER}, settings=settings).hook_marks == USER
    with pytest.raises(AppError):
        patch_clip(engine, clip.id, {"hook_marks": [*USER, {"i": 2, "by": "user"}]}, settings=settings)
    assert patch_clip(engine, clip.id, {"hook_marks": []}, settings=settings).hook_marks == []


@pytest.mark.parametrize("patches, expected", [
    ([{"subtitles": []}, {"hook_text": "大阪"}], []),
    ([{"subtitles": [], "hook_text": "大阪"}], [0]),
    ([{"subtitles": []}, {"hook_text": "新東京都", "subtitles": "old"}], [2]),
])
def test_a_new_title_without_subtitles_has_no_mark_behind_its_words(engine, settings, make_clip, patches, expected):
    clip = make_clip(hook_text="東京都", hook_marks=USER)
    _set_languages(engine, clip, "ja", "ja")
    for patch in patches:
        sent = {**patch, "subtitles": clip.subtitles} if patch.get("subtitles") == "old" else patch
        saved = patch_clip(engine, clip.id, sent, settings=settings)
    assert [mark["i"] for mark in saved.hook_marks] == expected


def test_trimming_and_moving_the_clip_keeps_marks_and_colors(engine, settings, make_clip):
    clip = make_clip()
    lines = [{**line, "marks": [{"i": 0, "by": "user"}], "color": "#FF7AC6"} for line in clip.subtitles]
    patch_clip(engine, clip.id, {"subtitles": lines}, settings=settings)
    piece = clip.pieces[0]
    saved = patch_clip(engine, clip.id, {"pieces": [{**piece, "start": 9.0, "end": 21.0}]}, settings=settings)
    kept = [line for line in saved.subtitles if "marks" in line]
    old_texts = [line["text"] for line in clip.subtitles]
    assert kept and all(line["color"] == "#FF7AC6" and line["marks"] == lines[0]["marks"] for line in kept)
    assert [line["text"] for line in kept] == old_texts[:len(kept)]
    assert len(kept) < len(saved.subtitles)  # the newly covered part has fresh lines without a look
