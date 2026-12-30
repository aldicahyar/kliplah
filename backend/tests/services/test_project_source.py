"""V21: correcting a project's source name, and what that does to its clips."""
from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import event
from sqlmodel import Session

from app.core.errors import AppError
from app.db.tables import Clip, Project
from app.domain.cover import normalize_cover
from app.domain.source_label import source_info
from app.domain.style import default_style
from app.services.clip_duplicate import duplicate_clip
from app.services.clips import create_manual, get_clip, patch_clip
from app.services.project_source import MAX_LISTED_NAMES, list_source_names
from app.services.projects import get_project, update_project
from app.services.styles import save_clip_as_template, set_project_style

NOW = datetime(2026, 12, 29, tzinfo=timezone.utc)


def _add(engine, *rows) -> None:
    with Session(engine) as s:
        s.add_all(rows)
        s.commit()


@pytest.fixture
def youtube(engine) -> str:
    _add(engine, Project(id="yt", channel="Kanal", status="ready", style=default_style()))
    return "yt"


def _stored(engine, project_id: str) -> tuple[str | None, str | None]:
    project, _ = get_project(engine, project_id)
    return project.source_platform, project.source_name


def test_name_and_platform_are_corrected_apart(engine, youtube):
    update_project(engine, youtube, {"source_name": " Ani \n Budi "})
    assert _stored(engine, youtube) == (None, "Ani Budi")
    update_project(engine, youtube, {"source_platform": "tiktok"})
    assert _stored(engine, youtube) == ("tiktok", "Ani Budi")
    update_project(engine, youtube, {"source_name": "Kanal"})
    assert _stored(engine, youtube) == ("tiktok", None)
    update_project(engine, youtube, {"source_platform": "youtube"})
    assert _stored(engine, youtube) == (None, None)


@pytest.mark.parametrize("empty", [None, "", "  "])
def test_clearing_the_name_clears_the_platform(engine, youtube, empty):
    update_project(engine, youtube, {"source_name": "@x", "source_platform": "tiktok"})
    update_project(engine, youtube, {"source_name": empty})
    assert _stored(engine, youtube) == (None, None)
    assert source_info(get_project(engine, youtube)[0]).label_text == "YT: Kanal"


def test_a_platform_sent_along_with_an_empty_name_is_kept(engine, youtube):
    update_project(engine, youtube, {"source_name": None, "source_platform": "tiktok"})
    assert _stored(engine, youtube) == ("tiktok", None)


@pytest.mark.parametrize("patch", [
    {"source_name": 5}, {"source_platform": ["tiktok"]}, {"source_platform": "x"}, {"source_name": "a" * 61}])
def test_bad_values(engine, youtube, patch):
    with pytest.raises(AppError) as exc:
        update_project(engine, youtube, patch)
    assert (exc.value.code, exc.value.status) == ("VALIDATION", 422)
    assert _stored(engine, youtube) == (None, None)


def _clip(clip_id: str, project_id: str, **fields) -> Clip:
    values = {"status": "rendered", "source_label_on": True, "origin": "ai", "rank": 1, "score": 70, **fields}
    return Clip(id=clip_id, project_id=project_id, **values)


def _marked(engine) -> set[str]:
    return {cid for cid in ("shown", "version", "off", "ready", "other") if get_clip(engine, cid).needs_rerender}


@pytest.fixture
def five_clips(engine, youtube) -> None:
    _add(engine, Project(id="p2", channel="Lain", status="ready", style=default_style()))
    _add(engine, _clip("shown", youtube), _clip("version", youtube, version_of="shown", aspect="16:9"),
         _clip("off", youtube, source_label_on=False), _clip("ready", youtube, status="ready"), _clip("other", "p2"))


@pytest.mark.parametrize("patch", [{"source_name": "Ani"}, {"source_platform": "lainnya"}])
def test_rename_marks_only_affected_clips(engine, youtube, five_clips, patch):
    update_project(engine, youtube, patch)
    assert _marked(engine) == {"shown", "version"}


def test_saving_the_same_name_changes_nothing(engine, youtube, five_clips):
    update_project(engine, youtube, {"source_name": "Kanal", "source_platform": "youtube"})
    assert _marked(engine) == set()


def test_rename_is_one_transaction(engine, youtube):
    with pytest.raises(AppError):
        update_project(engine, youtube, {"source_name": "A", "content_type": "salah"})
    assert _stored(engine, youtube) == (None, None)


def test_list_source_names(engine):
    def project(age: int, **fields) -> Project:
        return Project(updated_at=NOW - timedelta(hours=age), **fields)

    _add(engine,
         project(3, channel="Lama"),
         project(1, channel="Budi"),
         project(2, channel="BUDI"),
         project(0, source_type="upload", source_name="Budi", source_platform="tiktok"),
         project(0, source_type="upload", file_source_name="Hanya Saran"),
         project(0, source_type="upload"))
    assert [(n["platform"], n["name"], n["label_text"]) for n in list_source_names(engine)] == [
        ("tiktok", "Budi", "TikTok: Budi"), ("youtube", "Budi", "YT: Budi"), ("youtube", "Lama", "YT: Lama")]


def test_list_is_short_and_uses_one_query(engine):
    _add(engine, *(Project(channel=f"Kanal {i}") for i in range(25)))
    queries: list[str] = []
    event.listen(engine, "before_cursor_execute", lambda c, cur, statement, *rest: queries.append(statement))
    assert len(list_source_names(engine)) == MAX_LISTED_NAMES == 20
    assert len([q for q in queries if q.startswith("SELECT")]) == 1


def test_switches_on_a_clip(engine, settings, make_clip):
    clip = make_clip(status="rendered")
    assert patch_clip(engine, clip.id, {"source_credit_on": True}, settings=settings).needs_rerender is False
    changed = patch_clip(engine, clip.id, {"source_label_on": True}, settings=settings)
    assert (changed.source_label_on, changed.source_credit_on, changed.needs_rerender) == (True, True, True)


@pytest.mark.parametrize("key", ["source_label_on", "source_credit_on"])
@pytest.mark.parametrize("value", ["ya", 1, None])
def test_switches_must_be_booleans(engine, settings, make_clip, key, value):
    with pytest.raises(AppError) as exc:
        patch_clip(engine, make_clip().id, {key: value}, settings=settings)
    assert (exc.value.status, exc.value.message) == (422, f"Data '{key}' harus bernilai true atau false.")


def test_new_manual_clip_starts_with_both_on(engine, settings, ready_project):
    clip = create_manual(engine, ready_project[0].id, 30.0, 45.0, settings=settings)
    assert (clip.source_label_on, clip.source_credit_on) == (True, True)


def test_duplicate_keeps_the_switches_and_the_look(engine, settings, make_clip):
    look = {"source_label": {"color": "#123456", "timing": "end"}}
    clip = make_clip(source_label_on=True, source_credit_on=False, style_override=look)
    copy_ = duplicate_clip(engine, clip.id, "16:9", settings=settings)
    assert (copy_.source_label_on, copy_.source_credit_on, copy_.style_override) == (True, False, look)


def test_templates_never_switch_the_label(engine, make_clip):
    shown, old = make_clip(source_label_on=True, source_credit_on=True), make_clip(rank=2)
    template = save_clip_as_template(engine, shown.id, "Dengan label")
    set_project_style(engine, old.project_id, template.style)
    after = get_clip(engine, old.id)
    assert (after.source_label_on, after.source_credit_on) == (False, False)


@pytest.mark.parametrize("label_on, look, flagged", [
    (False, {"source_label": {"color": "#FF0000"}}, False),
    (True, {"source_label": {"color": "#FF0000"}}, True),
    (False, {"source_label": {"color": "#FF0000"}, "hook": {"color": "#FF0000"}}, True),
])
def test_look_of_a_label_that_is_not_drawn_needs_no_rerender(engine, settings, youtube, label_on, look, flagged):
    piece = {"project_id": youtube, "start": 0.0, "end": 6.0}
    layout = [{"start": 0.0, "end": 6.0, "layout": "fit_blur"}]
    _add(engine, *(_clip(cid, youtube, source_label_on=label_on, pieces=[piece], layout_segments=layout)
                   for cid in ("own", "shared")))
    assert patch_clip(engine, "own", {"style_override": look}, settings=settings).needs_rerender is flagged
    set_project_style(engine, youtube, look)
    assert get_clip(engine, "shared").needs_rerender is flagged


def _label_cover(project_id: str, **values) -> dict:
    base = {"kind": "frame", "project_id": project_id, "source_t": 1.0}
    return normalize_cover({"base": base, "first_frame": True, "show_source_label": True, **values})


@pytest.fixture
def cover_clips(engine, youtube) -> dict[str, bool]:
    """Rendered clips without a label over the footage, and whether their cover shows it in the video."""
    piece = {"project_id": youtube, "start": 0.0, "end": 6.0}
    layout = [{"start": 0.0, "end": 6.0, "layout": "fit_blur"}]
    covers = {"in_video": {}, "no_label": {"show_source_label": False}, "not_in_video": {"first_frame": False}}
    _add(engine, *(_clip(cid, youtube, source_label_on=False, pieces=[piece], layout_segments=layout,
                         cover=_label_cover(youtube, **values)) for cid, values in covers.items()))
    return {"in_video": True, "no_label": False, "not_in_video": False}


def _flags(engine, clip_ids) -> dict[str, bool]:
    return {cid: get_clip(engine, cid).needs_rerender for cid in clip_ids}


@pytest.mark.parametrize("patch", [{"source_name": "Ani"}, {"source_platform": "lainnya"}])
def test_rename_marks_covers_that_show_the_name_in_the_video(engine, youtube, cover_clips, patch):
    update_project(engine, youtube, patch)
    assert _flags(engine, cover_clips) == cover_clips


def test_label_look_marks_covers_that_show_it_in_the_video(engine, settings, youtube, cover_clips):
    look = {"source_label": {"color": "#FF0000"}}
    set_project_style(engine, youtube, look)
    assert _flags(engine, cover_clips) == cover_clips


def test_own_label_look_marks_covers_that_show_it_in_the_video(engine, settings, cover_clips):
    look = {"style_override": {"source_label": {"color": "#FF0000"}}}
    for cid in cover_clips:
        patch_clip(engine, cid, look, settings=settings)
    assert _flags(engine, cover_clips) == cover_clips


@pytest.mark.parametrize("label_on", [True, False])
def test_new_name_reaches_a_label_on_the_outro_card(engine, settings, youtube, label_on):
    outro = {"kind": "kartu", "duration": 3.0, "preset": "polos_warna", "pictures": []}
    _add(engine, Clip(id="c1", project_id=youtube, origin="ai", rank=1, score=80, status="rendered",
                      pieces=[{"project_id": youtube, "start": 0.0, "end": 9.0}], source_label_on=label_on,
                      style_override={"source_label": {"timing": "outro"}}, bumpers={"intro": None, "outro": outro}))
    update_project(engine, youtube, {"source_name": "Nama Baru"})
    assert get_clip(engine, "c1").needs_rerender is label_on
