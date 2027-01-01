import pytest
from sqlmodel import Session

from app.core.errors import AppError
from app.db.tables import Clip, Project
from app.domain.style import deep_merge, default_style
from app.services import styles


def test_ensure_default_template_creates_once(engine):
    first = styles.ensure_default_template(engine)
    assert first.name == "Default" and first.is_default
    assert first.style == default_style()
    assert styles.ensure_default_template(engine).id == first.id
    assert len(styles.list_templates(engine)) == 1


def test_create_template_duplicate_name_refused(engine):
    styles.create_template(engine, "Podcast Kuning", default_style())
    with pytest.raises(AppError) as e:
        styles.create_template(engine, "Podcast Kuning", default_style())
    assert e.value.code == "INVALID_STATE" and e.value.status == 409


def test_create_template_invalid_style(engine):
    bad = deep_merge(default_style(), {"subtitle": {"color": "kuning"}})
    with pytest.raises(AppError) as e:
        styles.create_template(engine, "Rusak", bad)
    assert e.value.code == "VALIDATION" and e.value.status == 422


def test_delete_default_template_refused(engine):
    default = styles.ensure_default_template(engine)
    with pytest.raises(AppError) as e:
        styles.delete_template(engine, default.id)
    assert e.value.code == "INVALID_STATE" and e.value.status == 409
    other = styles.create_template(engine, "Lain", default_style())
    styles.delete_template(engine, other.id)
    assert [t.id for t in styles.list_templates(engine)] == [default.id]


def test_set_default_keeps_exactly_one(engine):
    default = styles.ensure_default_template(engine)
    other = styles.create_template(engine, "Lain", default_style())
    styles.set_default(engine, other.id)
    flags = {t.id: t.is_default for t in styles.list_templates(engine)}
    assert flags == {default.id: False, other.id: True}
    styles.delete_template(engine, default.id)  # no longer default -> allowed


def test_update_template_renames_and_validates(engine):
    t = styles.create_template(engine, "A", default_style())
    new_style = deep_merge(default_style(), {"subtitle": {"size": 120}})
    out = styles.update_template(engine, t.id, name="B", style=new_style)
    assert out.name == "B" and out.style["subtitle"]["size"] == 120
    with pytest.raises(AppError) as e:
        styles.update_template(engine, "tidak-ada", name="C")
    assert e.value.code == "NOT_FOUND" and e.value.status == 404


def test_save_clip_as_template_uses_effective_style(engine, make_clip):
    clip = make_clip(style_override={"subtitle": {"color": "#FFE14D", "size": 130}})
    t = styles.save_clip_as_template(engine, clip.id, "Dari Klip")
    assert t.name == "Dari Klip" and not t.is_default
    expected = deep_merge(default_style(), {"subtitle": {"color": "#FFE14D", "size": 130}})
    assert t.style == expected


def test_project_style_change_flags_only_affected_rendered_clips(engine, ready_project, make_clip):
    project, _ = ready_project
    plain = make_clip(status="rendered", rank=1)
    overrides_color = make_clip(status="rendered", rank=2, style_override={"subtitle": {"color": "#00FF00"}})
    proposed = make_clip(status="proposed", rank=3)

    new_style = deep_merge(default_style(), {"subtitle": {"color": "#FFE14D"}})
    out = styles.set_project_style(engine, project.id, new_style)
    assert out.style == new_style

    with Session(engine) as s:
        assert s.get(Project, project.id).style == new_style
        assert s.get(Clip, plain.id).needs_rerender is True
        assert s.get(Clip, overrides_color.id).needs_rerender is False  # its override hides the change
        assert s.get(Clip, proposed.id).needs_rerender is False  # not rendered yet


def test_project_style_change_without_effect_flags_nothing(engine, ready_project, make_clip):
    project, _ = ready_project
    clip = make_clip(status="rendered")
    styles.set_project_style(engine, project.id, default_style())
    with Session(engine) as s:
        assert s.get(Clip, clip.id).needs_rerender is False


def test_set_project_style_invalid(engine, ready_project):
    project, _ = ready_project
    with pytest.raises(AppError) as e:
        styles.set_project_style(engine, project.id, {"subtitle": {"size": -1}})
    assert e.value.code == "VALIDATION" and e.value.status == 422


def test_strip_custom_source_timing_does_not_mutate_input():
    original = deep_merge(
        default_style(),
        {
            "source_label": {
                "timing": "custom",
                "start": 12.0,
                "end": 18.0,
                "animation": {"in": "pop", "out": "fade"},
                "color": "#FFD21F",
            }
        },
    )
    cleaned = styles.strip_custom_source_timing(original)
    assert cleaned["source_label"]["timing"] == "full"
    assert cleaned["source_label"]["start"] is None
    assert cleaned["source_label"]["end"] is None
    assert cleaned["source_label"]["animation"] == {"in": "pop", "out": "fade"}
    assert cleaned["source_label"]["color"] == "#FFD21F"
    assert original["source_label"]["timing"] == "custom"
    assert original["source_label"]["start"] == 12.0
    assert original["source_label"]["end"] == 18.0


def test_project_style_ignores_idle_panel_and_label_without_names(engine, ready_project, make_clip):
    project, _ = ready_project
    plain = make_clip(status="rendered", rank=1)
    named = make_clip(status="rendered", rank=2)
    with Session(engine) as s:
        row = s.get(Clip, named.id)
        row.layout_segments = [
            {"start": 0.0, "end": 5.0, "layout": "fit_blur", "piece_index": 0, "person": {"name": "Budi"}}
        ]
        s.add(row)
        s.commit()

    styles.set_project_style(engine, project.id, {"title_panel": {"color": "#FF0000"}})
    with Session(engine) as s:
        assert s.get(Clip, plain.id).needs_rerender is False
        assert s.get(Clip, named.id).needs_rerender is False

    styles.set_project_style(engine, project.id, {"name_label": {"color": "#00FF00"}})
    with Session(engine) as s:
        assert s.get(Clip, plain.id).needs_rerender is False
        assert s.get(Clip, named.id).needs_rerender is True


def test_save_clip_as_template_strips_custom_source_timing(engine, make_clip):
    clip = make_clip(
        style_override={
            "source_label": {
                "timing": "custom",
                "start": 12.0,
                "end": 18.0,
                "animation": {"in": "pop", "out": "fade"},
                "color": "#FFD21F",
            }
        }
    )
    tpl = styles.save_clip_as_template(engine, clip.id, "Label Kustom")
    label = tpl.style["source_label"]
    assert label["timing"] == "full"
    assert label["start"] is None
    assert label["end"] is None
    assert label["animation"] == {"in": "pop", "out": "fade"}
    assert label["color"] == "#FFD21F"


@pytest.mark.parametrize("timing", ["start", "end", "outro"])
def test_save_clip_as_template_keeps_relative_source_timing(engine, make_clip, timing):
    clip = make_clip(style_override={"source_label": {"timing": timing}})
    tpl = styles.save_clip_as_template(engine, clip.id, f"Label {timing}")
    assert tpl.style["source_label"]["timing"] == timing


def test_templates_and_project_style_reject_custom_source_timing(engine, ready_project):
    project, _ = ready_project
    custom_style = deep_merge(
        default_style(),
        {"source_label": {"timing": "custom", "start": 2.0, "end": 6.0}},
    )
    existing_tpl = styles.create_template(engine, "Aman", default_style())

    with pytest.raises(AppError) as create_err:
        styles.create_template(engine, "Kustom", custom_style)
    assert create_err.value.code == "VALIDATION" and create_err.value.status == 422
    assert "Waktu kustom hanya berlaku per klip" in create_err.value.message

    with pytest.raises(AppError) as update_err:
        styles.update_template(engine, existing_tpl.id, style=custom_style)
    assert update_err.value.code == "VALIDATION" and update_err.value.status == 422
    assert "Waktu kustom hanya berlaku per klip" in update_err.value.message

    with pytest.raises(AppError) as project_full_err:
        styles.set_project_style(engine, project.id, custom_style)
    assert project_full_err.value.code == "VALIDATION" and project_full_err.value.status == 422
    assert "Waktu kustom hanya berlaku per klip" in project_full_err.value.message

    with pytest.raises(AppError) as project_patch_err:
        styles.set_project_style(engine, project.id, {"source_label": {"timing": "custom"}})
    assert project_patch_err.value.code == "VALIDATION" and project_patch_err.value.status == 422
    assert "Waktu kustom hanya berlaku per klip" in project_patch_err.value.message

    with Session(engine) as s:
        loaded_project = s.get(Project, project.id)
        with pytest.raises(AppError) as apply_err:
            styles.apply_project_style(s, loaded_project, {"source_label": {"timing": "custom"}})
        assert apply_err.value.code == "VALIDATION" and apply_err.value.status == 422
        assert "Waktu kustom hanya berlaku per klip" in apply_err.value.message


@pytest.mark.parametrize(
    "patch",
    [
        {"source_label": {"animation": {"in": "pop"}}},
        {"source_label": {"timing": "start"}},
        {"source_label": {"timing": "outro"}},
    ],
)
def test_apply_project_style_source_label_change_flags_only_clips_with_label_on(
    engine, ready_project, make_clip, patch
):
    project, _ = ready_project
    with Session(engine) as s:
        p = s.get(Project, project.id)
        p.source_name = "Sumber Tes"
        s.add(p)
        s.commit()

    with_label = make_clip(status="rendered", rank=1, source_label_on=True)
    without_label = make_clip(status="rendered", rank=2, source_label_on=False)

    with Session(engine) as s:
        loaded_project = s.get(Project, project.id)
        styles.apply_project_style(s, loaded_project, patch)
        s.commit()

    with Session(engine) as s:
        assert s.get(Clip, with_label.id).needs_rerender is True
        assert s.get(Clip, without_label.id).needs_rerender is False


def test_templates_and_project_style_store_no_window_of_a_clip(engine, ready_project):
    project, _ = ready_project
    stray = {"source_label": {"timing": "full", "start": 2.0, "end": 5.0}}
    template = styles.create_template(engine, "Tanpa jendela", deep_merge(default_style(), stray))
    saved = styles.set_project_style(engine, project.id, stray)
    for label in (template.style["source_label"], saved.style["source_label"]):
        assert (label["timing"], label["start"], label["end"]) == ("full", None, None)
