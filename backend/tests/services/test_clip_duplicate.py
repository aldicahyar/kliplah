"""V20: copying a clip to another output aspect."""
import logging
import shutil

import pytest
from sqlmodel import Session, select

from app.core.errors import AppError
from app.db.tables import Clip, Job, Project
from app.domain.bumper import normalize_bumpers
from app.domain.cover import normalize_cover
from app.domain.render_spec import clip_output_dir, cover_dir
from app.domain.style import default_style
from app.services.clip_delete import delete_version
from app.services.clip_duplicate import duplicate_clip
from app.services.clips import get_clip, patch_clip

COPIED = ("project_id", "kind", "origin", "score", "llm_score", "heatmap_bonus", "signal_bonus", "category", "reason",
          "pieces", "layout_segments", "auto_layout_segments", "style_override", "style", "overlays", "effects",
          "audio", "hook_text", "hook_options", "subtitles", "captions", "generated_by_model", "materials_pieces",
          "edited_fields", "source_label_on", "source_credit_on", "cover", "bumpers", "hook_marks")


@pytest.fixture
def rich_clip(make_clip) -> Clip:
    """Every copied column differs from its default, so a forgotten one shows up."""
    return make_clip(
        status="rendered", rank=4, llm_score=61, heatmap_bonus=5, signal_bonus=3, category="hot_take", reason="tajam",
        kind="single", style=default_style(), aspect="4:5",
        auto_layout_segments=[{"start": 0.0, "end": 12.0, "layout": "face_crop"}],
        style_override={"subtitle": {"size": 90}}, hook_text="Hook", hook_options=["Hook", "Lain"],
        hook_marks=[{"i": 0, "by": "user"}],
        overlays=[{"id": "l1", "type": "label", "start": 0.0, "end": 2.0, "x": 0.5, "y": 0.5, "text": "Hai"}],
        effects=[{"id": "z1", "type": "zoom", "start": 1.0, "end": 3.0, "scale": 1.3, "x": 0.5, "y": 0.5}],
        audio={"voice_volume": 80}, captions={"tiktok": {"title": "T", "caption": "C", "hashtags": ["#a"]}},
        generated_by_model="model-x", materials_pieces=[{"start": 12.0, "end": 24.0}], edited_fields=["hook_text"],
        materials_status="failed", materials_error="gagal", output_path="lama/final.mp4", needs_rerender=True,
        platform_uploads={"tiktok": {"uploaded": True}}, source_label_on=True, source_credit_on=True,
        cover=normalize_cover({"base": {"kind": "frame", "project_id": "p1", "source_t": 13.0}, "text": "PIKIR"}),
        bumpers=normalize_bumpers({"intro": {"kind": "kartu", "duration": 2.0, "preset": "polos_warna", "pictures": []}}),
    )


@pytest.fixture
def compilation(engine) -> Clip:
    clip = Clip(project_id=None, kind="compilation", origin="manual", rank=7, score=0, style=default_style(),
                pieces=[{"project_id": "p1", "start": 0.0, "end": 5.0}])
    with Session(engine, expire_on_commit=False) as s:
        s.add(clip)
        s.commit()
    return clip


def _clip_count(engine) -> int:
    with Session(engine) as s:
        return len(s.exec(select(Clip.id)).all())


def test_every_clip_column_is_decided():
    """A new Clip column fails here until someone decides whether a copy takes it over."""
    decided = {*COPIED, "id", "aspect", "version_of", "rank", "platform_uploads", "status", "needs_rerender",
               "output_path", "materials_status", "materials_error", "created_at", "updated_at"}
    assert decided == set(Clip.model_fields)


def test_copy_has_all_edits_and_source_is_untouched(engine, settings, rich_clip):
    before = get_clip(engine, rich_clip.id).model_dump()
    copy_ = duplicate_clip(engine, rich_clip.id, "16:9", settings=settings)
    assert {f: getattr(copy_, f) for f in COPIED} == {f: before[f] for f in COPIED}
    assert (copy_.aspect, copy_.output_path, copy_.needs_rerender, copy_.platform_uploads) == ("16:9", None, False, {})
    assert (copy_.materials_status, copy_.materials_error) == ("idle", None)
    assert copy_.id != rich_clip.id
    assert get_clip(engine, copy_.id).model_dump() == copy_.model_dump()
    assert get_clip(engine, rich_clip.id).model_dump() == before


def test_copy_keeps_line_marks_and_colors(engine, settings, make_clip):
    clip = make_clip()
    lines = [{**line, "marks": [{"i": 0, "by": "user"}], "color": "#FF7AC6"} for line in clip.subtitles]
    patch_clip(engine, clip.id, {"subtitles": lines}, settings=settings)
    copied = duplicate_clip(engine, clip.id, "16:9", settings=settings)
    assert copied.subtitles and copied.subtitles == get_clip(engine, clip.id).subtitles
    assert all(line["marks"] == [{"i": 0, "by": "user"}] and line["color"] == "#FF7AC6" for line in copied.subtitles)


@pytest.mark.parametrize("status, expected", [("proposed", "proposed"), ("ready", "ready"), ("approved", "ready"),
                                              ("rendering", "ready"), ("rendered", "ready"), ("render_failed", "ready")])
def test_copy_status(engine, settings, make_clip, status, expected):
    clip = make_clip(status=status)
    assert duplicate_clip(engine, clip.id, "16:9", settings=settings).status == expected
    assert get_clip(engine, clip.id).status == status


def test_rejected_clip_cannot_be_copied(engine, settings, make_clip):
    rejected = make_clip(status="rejected")
    with pytest.raises(AppError) as exc:
        duplicate_clip(engine, rejected.id, "16:9", settings=settings)
    assert (exc.value.code, exc.value.message) == (
        "INVALID_STATE", "Klip yang ditolak tidak bisa digandakan. Kembalikan dulu klipnya.")
    assert _clip_count(engine) == 1


def test_copy_goes_to_the_end_of_its_own_list(engine, settings, make_clip, compilation):
    first = make_clip(rank=2)
    make_clip(rank=9)
    assert duplicate_clip(engine, first.id, "1:1", settings=settings).rank == 10
    assert duplicate_clip(engine, compilation.id, "1:1", settings=settings).rank == 8


def test_editing_the_copy_leaves_the_source_alone(engine, settings, rich_clip):
    before = get_clip(engine, rich_clip.id).model_dump()
    copy_ = duplicate_clip(engine, rich_clip.id, "16:9", settings=settings)
    patch_clip(engine, copy_.id, {"hook_text": "Baru", "overlays": [], "style_override": {}}, settings=settings)
    assert get_clip(engine, rich_clip.id).model_dump() == before


def test_no_render_job_is_started(engine, settings, rich_clip):
    duplicate_clip(engine, rich_clip.id, "16:9", settings=settings)
    with Session(engine) as s:
        assert s.exec(select(Job)).all() == []


@pytest.mark.parametrize("source", ["project", "compilation"])
def test_thumbnail_is_copied(engine, settings, rich_clip, compilation, source):
    clip = rich_clip if source == "project" else compilation
    thumb = clip_output_dir(clip, settings) / "thumb.jpg"
    thumb.parent.mkdir(parents=True)
    thumb.write_bytes(b"gambar")
    copy_ = duplicate_clip(engine, clip.id, "16:9", settings=settings)
    assert (clip_output_dir(copy_, settings) / "thumb.jpg").read_bytes() == b"gambar"


@pytest.mark.parametrize("problem", ["missing", "locked"])
def test_missing_thumbnail_does_not_fail(engine, settings, rich_clip, monkeypatch, caplog, problem):
    if problem == "locked":
        thumb = clip_output_dir(rich_clip, settings) / "thumb.jpg"
        thumb.parent.mkdir(parents=True)
        thumb.write_bytes(b"gambar")

        def refuse(*_args, **_kwargs):
            raise PermissionError("terkunci")

        monkeypatch.setattr(shutil, "copyfile", refuse)
    with caplog.at_level(logging.WARNING, logger="app.services.clip_duplicate"):
        copy_ = duplicate_clip(engine, rich_clip.id, "16:9", settings=settings)
    assert get_clip(engine, copy_.id).aspect == "16:9"
    assert len([r for r in caplog.records if r.name == "app.services.clip_duplicate"]) == 1


@pytest.mark.parametrize("known_clip, aspect, code", [(True, "2:1", "VALIDATION"), (False, "16:9", "NOT_FOUND")])
def test_refused_copy_creates_nothing(engine, settings, make_clip, known_clip, aspect, code):
    clip = make_clip()
    with pytest.raises(AppError) as exc:
        duplicate_clip(engine, clip.id if known_clip else "tidak-ada", aspect, settings=settings)
    assert exc.value.code == code
    assert _clip_count(engine) == 1


@pytest.mark.parametrize("status, allowed", [("queued", False), ("processing", False), ("awaiting_moments", False),
                                             ("ready", True), ("failed", True), ("archived", True)])
def test_no_copy_while_the_project_is_being_analysed(engine, settings, make_clip, status, allowed):
    """The analysis ends by replacing every unrendered clip, so a copy made meanwhile would vanish with its edits."""
    clip = make_clip(status="rendered")
    with Session(engine) as s:
        s.get(Project, clip.project_id).status = status
        s.commit()
    if allowed:
        assert duplicate_clip(engine, clip.id, "16:9", settings=settings).project_id == clip.project_id
        return
    with pytest.raises(AppError) as exc:
        duplicate_clip(engine, clip.id, "16:9", settings=settings)
    assert exc.value.code == "INVALID_STATE"
    assert _clip_count(engine) == 1


COVER_FILES = ("base_1.png", "cand_1.jpg", "frames.json", "texts.json", "image_prompt.txt")


@pytest.fixture
def clip_with_cover_files(settings, rich_clip) -> Clip:
    folder = cover_dir(rich_clip, settings)
    folder.mkdir(parents=True)
    for name in (*COVER_FILES, "preview_1.jpg", "final_1.jpg", "tmp_1.png"):
        (folder / name).write_text(name, encoding="utf-8")
    return rich_clip


def test_cover_materials_are_copied_but_not_its_results(engine, settings, clip_with_cover_files):
    copy_ = duplicate_clip(engine, clip_with_cover_files.id, "16:9", settings=settings)
    copied = {path.name: path.read_text(encoding="utf-8") for path in cover_dir(copy_, settings).iterdir()}
    assert copied == {name: name for name in COVER_FILES}


def test_covers_of_versions_are_independent(engine, settings, clip_with_cover_files):
    copy_ = duplicate_clip(engine, clip_with_cover_files.id, "16:9", settings=settings)
    patch_clip(engine, copy_.id, {"cover": {**copy_.cover, "text": "LAIN"}}, settings=settings)
    assert get_clip(engine, clip_with_cover_files.id).cover["text"] == "PIKIR"
    delete_version(engine, copy_.id, settings=settings)
    assert not cover_dir(copy_, settings).exists()
    assert (cover_dir(clip_with_cover_files, settings) / "base_1.png").is_file()


def test_locked_cover_files_do_not_stop_the_copy(engine, settings, clip_with_cover_files, monkeypatch, caplog):
    def refuse(*_args, **_kwargs):
        raise PermissionError("terkunci")

    monkeypatch.setattr(shutil, "copyfile", refuse)
    with caplog.at_level(logging.WARNING, logger="app.services.clip_duplicate"):
        copy_ = duplicate_clip(engine, clip_with_cover_files.id, "16:9", settings=settings)
    assert get_clip(engine, copy_.id).cover["text"] == "PIKIR"
    assert "Bahan sampul" in caplog.text
