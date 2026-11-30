"""Task 12: Service tests for create_compilation / list_compilations / sources_in_use / patch_clip compilations."""
import copy
from pathlib import Path

import pytest
from sqlmodel import Session, select

from app.core.config import Settings
from app.core.errors import AppError
from app.db.engine import get_engine, init_db
from app.db.tables import Clip, Project, StyleTemplate
from app.domain.clip_doc import subtitles_from_m1
from app.domain.style import default_style
from app.pipeline.subtitles import group_lines
from app.services import compilations, clips
from tests.helpers import make_transcript


# ---------- fixtures ----------

@pytest.fixture
def settings(tmp_path):
    return Settings(_env_file=None, data_dir=tmp_path)


@pytest.fixture
def engine(settings):
    eng = get_engine(settings)
    init_db(eng)
    return eng


def _make_ready_project(engine, settings, duration=60.0, n_sentences=10, each=6.0):
    """Return (project, transcript)."""
    t = make_transcript(n_sentences, each=each)
    with Session(engine, expire_on_commit=False) as s:
        p = Project(status="ready", whisper_model="small", style=default_style(),
                    duration_sec=duration, last_completed_stage="prepare")
        s.add(p)
        s.commit()
    tdir = settings.data_dir / "projects" / p.id / "transcripts" / "small"
    tdir.mkdir(parents=True)
    (tdir / "transcript.json").write_text(t.model_dump_json(), encoding="utf-8")
    return p, t


@pytest.fixture
def two_projects(engine, settings):
    p1, t1 = _make_ready_project(engine, settings, duration=60.0)
    p2, t2 = _make_ready_project(engine, settings, duration=60.0)
    return (p1, t1), (p2, t2)


@pytest.fixture
def template(engine):
    with Session(engine, expire_on_commit=False) as s:
        tpl = StyleTemplate(name="Test", style=default_style())
        s.add(tpl)
        s.commit()
    return tpl


# ---------- helpers ----------

def _pieces_for(p1, p2):
    return [
        {"project_id": p1.id, "start": 5.0, "end": 15.0},
        {"project_id": p2.id, "start": 10.0, "end": 20.0},
    ]


# ---------- create_compilation ----------

def test_create_compilation_from_two_projects_builds_full_document(engine, settings, two_projects):
    (p1, t1), (p2, t2) = two_projects
    pieces = _pieces_for(p1, p2)
    comp = compilations.create_compilation(engine, pieces, settings=settings)

    assert comp.kind == "compilation"
    assert comp.project_id is None
    assert comp.origin == "manual"
    assert comp.status == "proposed"
    assert comp.hook_text == ""
    assert comp.hook_options == []
    # captions: empty per platform
    for k in ("tiktok", "reels", "shorts"):
        assert k in comp.captions
    # pieces
    assert len(comp.pieces) == 2
    assert comp.pieces[0]["project_id"] == p1.id
    assert comp.pieces[1]["project_id"] == p2.id
    # layout_segments: one fit_blur per piece
    assert len(comp.layout_segments) == 2
    for i, seg in enumerate(comp.layout_segments):
        assert seg["layout"] == "fit_blur"
        assert seg["piece_index"] == i
    # subtitle total start coverage
    all_starts = [s["start"] for s in comp.subtitles]
    assert len(comp.subtitles) >= 2  # both pieces contribute subtitles
    # second piece subtitles offset by duration of first piece
    piece1_dur = pieces[0]["end"] - pieces[0]["start"]  # 10.0
    second_piece_subs = [s for s in comp.subtitles if s["start"] >= piece1_dur - 0.01]
    assert second_piece_subs, "Second piece subtitles must be offset"


def test_create_compilation_piece_outside_ranges_rejected(engine, settings, two_projects):
    (p1, _), (p2, _) = two_projects
    # piece 2: end exceeds duration_sec of p2 (60s)
    pieces = [
        {"project_id": p1.id, "start": 5.0, "end": 15.0},
        {"project_id": p2.id, "start": 55.0, "end": 70.0},  # exceeds 60s
    ]
    with pytest.raises(AppError) as e:
        compilations.create_compilation(engine, pieces, settings=settings)
    assert e.value.code == "VALIDATION"


def test_create_compilation_requires_ready_projects(engine, settings, two_projects):
    (p1, _), (p2, _) = two_projects
    # Set p2 to downloading
    with Session(engine) as s:
        p2_db = s.get(Project, p2.id)
        p2_db.status = "downloading"
        s.add(p2_db)
        s.commit()
    with pytest.raises(AppError) as e:
        compilations.create_compilation(engine, _pieces_for(p1, p2), settings=settings)
    assert e.value.code == "VALIDATION"


def test_compilation_style_is_independent_copy_of_template(engine, settings, two_projects, template):
    (p1, _), (p2, _) = two_projects
    comp = compilations.create_compilation(engine, _pieces_for(p1, p2), style_template_id=template.id, settings=settings)
    # Mutate template on disk
    with Session(engine) as s:
        tpl = s.get(StyleTemplate, template.id)
        tpl.style = default_style()  # reset to defaults
        new_style = copy.deepcopy(tpl.style)
        new_style["subtitle"]["size"] = 999
        tpl.style = new_style
        s.add(tpl)
        s.commit()
    # comp.style must not have changed
    assert comp.style["subtitle"]["size"] != 999


# ---------- list_compilations / sources_in_use ----------

def test_list_compilations_returns_compilations_only(engine, settings, two_projects):
    (p1, _), (p2, _) = two_projects
    compilations.create_compilation(engine, _pieces_for(p1, p2), settings=settings)
    # Also create a regular single clip
    with Session(engine, expire_on_commit=False) as s:
        t = make_transcript(5, each=6.0)
        single = Clip(project_id=p1.id, kind="single", origin="ai", rank=1, score=50,
                      status="proposed", pieces=[{"project_id": p1.id, "start": 0, "end": 10}],
                      subtitles=[], layout_segments=[], hook_text="")
        s.add(single)
        s.commit()

    result = compilations.list_compilations(engine)
    assert all(c.kind == "compilation" for c in result)
    assert len(result) >= 1


def test_sources_in_use_excludes_rendered_compilations(engine, settings, two_projects):
    (p1, _), (p2, _) = two_projects
    comp = compilations.create_compilation(engine, _pieces_for(p1, p2), settings=settings)

    # Not rendered yet: both project IDs should be in use
    in_use = compilations.sources_in_use(engine)
    assert p1.id in in_use
    assert p2.id in in_use

    # Mark as rendered
    with Session(engine) as s:
        c = s.get(Clip, comp.id)
        c.status = "rendered"
        s.add(c)
        s.commit()

    in_use2 = compilations.sources_in_use(engine)
    assert p1.id not in in_use2
    assert p2.id not in in_use2


# ---------- patch_clip compilations ----------

def test_patch_compilation_pieces_from_other_project_allowed(engine, settings, two_projects):
    (p1, _), (p2, _) = two_projects
    comp = compilations.create_compilation(engine, _pieces_for(p1, p2), settings=settings)
    # Swap order
    new_pieces = [
        {"project_id": p2.id, "start": 10.0, "end": 20.0},
        {"project_id": p1.id, "start": 5.0, "end": 15.0},
    ]
    out = clips.patch_clip(engine, comp.id, {"pieces": new_pieces}, settings=settings)
    assert out.pieces[0]["project_id"] == p2.id
    assert out.pieces[1]["project_id"] == p1.id


def test_rank_increments_across_compilations(engine, settings, two_projects):
    (p1, _), (p2, _) = two_projects
    c1 = compilations.create_compilation(engine, _pieces_for(p1, p2), settings=settings)
    c2 = compilations.create_compilation(engine, _pieces_for(p1, p2), settings=settings)
    assert c2.rank > c1.rank


@pytest.mark.slow
def test_compilation_render_two_projects_real_ffmpeg(engine, settings, two_projects):
    """Integration: create compilation from two synthetic-video projects and render it."""
    import json
    import subprocess

    from app.db.tables import Job
    from app.services.clips import approve, get_clip
    from app.worker.render_job import run_render_job
    from sqlmodel import Session as Sess

    (p1, _), (p2, _) = two_projects

    # Create synthetic source videos at project dirs (different resolutions)
    for proj, (w, h) in [(p1, (1280, 720)), (p2, (640, 480))]:
        pdir = Path(settings.data_dir) / "projects" / proj.id
        pdir.mkdir(parents=True, exist_ok=True)
        src = pdir / "source.mp4"
        subprocess.run([
            "ffmpeg", "-v", "error", "-y",
            "-f", "lavfi", "-i", f"color=c=blue:s={w}x{h}:d=30:r=30",
            "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo",
            "-t", "30", "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac",
            str(src)
        ], check=True, timeout=60)

    pieces = [
        {"project_id": p1.id, "start": 0.0, "end": 5.0},
        {"project_id": p2.id, "start": 0.0, "end": 5.0},
    ]
    comp = compilations.create_compilation(engine, pieces, settings=settings)

    # Approve -> queues render job
    approve(engine, comp.id)

    with Sess(engine, expire_on_commit=False) as s:
        jobs = list(s.exec(select(Job).where(Job.clip_id == comp.id)).all())
    assert jobs, "Render job should be queued"

    run_render_job(engine, jobs[0].id, settings=settings)

    result = get_clip(engine, comp.id)
    assert result.status == "rendered"
    out_path = Path(settings.data_dir) / "compilations" / comp.id / "final.mp4"
    assert out_path.exists()

    # Check dimensions with ffprobe
    probe = subprocess.run(
        ["ffprobe", "-v", "quiet", "-print_format", "json", "-show_streams", str(out_path)],
        capture_output=True, text=True, check=True, timeout=30,
    )
    streams = json.loads(probe.stdout)["streams"]
    video = next(s for s in streams if s.get("codec_type") == "video")
    assert int(video["width"]) == 1080
    assert int(video["height"]) == 1920
    # Duration: 5+5 = 10s approx
    dur = float(video.get("duration", 0))
    assert 9.0 <= dur <= 11.0


def _make_synth_mp4(path: Path, duration: float = 5.0, color: str = "blue") -> None:
    import subprocess

    path.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(
        [
            "ffmpeg", "-v", "error", "-y",
            "-f", "lavfi", "-i", f"color=c={color}:s=320x240:d={duration}:r=30",
            "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo",
            "-t", str(duration), "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac",
            str(path),
        ],
        check=True,
        timeout=60,
    )


@pytest.mark.slow
def test_compilation_thumbnail_ranged_project_second_range(engine, settings):
    """Thumbnail for a ranged project resolves source_r1.mp4 and local time."""
    with Session(engine, expire_on_commit=False) as s:
        p = Project(
            status="ready",
            whisper_model="small",
            style=default_style(),
            duration_sec=300.0,
            ranges=[[100.0, 105.0], [200.0, 205.0]],
            last_completed_stage="prepare",
        )
        s.add(p)
        s.commit()

    pdir = Path(settings.data_dir) / "projects" / p.id
    _make_synth_mp4(pdir / "source_r0.mp4", duration=5.0, color="red")
    _make_synth_mp4(pdir / "source_r1.mp4", duration=5.0, color="green")

    pieces = [
        {"project_id": p.id, "start": 201.0, "end": 204.0},
        {"project_id": p.id, "start": 100.0, "end": 103.0},
    ]
    comp = compilations.create_compilation(engine, pieces, settings=settings)

    thumb = Path(settings.data_dir) / "compilations" / comp.id / "thumb.jpg"
    assert thumb.is_file()
    assert thumb.stat().st_size > 0


@pytest.mark.slow
def test_compilation_thumbnail_ranged_fallback_to_piece_start(engine, settings):
    """When first_piece.start + 1.0 >= rf.end, fallback to first_piece.start."""
    with Session(engine, expire_on_commit=False) as s:
        p = Project(
            status="ready",
            whisper_model="small",
            style=default_style(),
            duration_sec=300.0,
            ranges=[[100.0, 105.0], [200.0, 205.0]],
            last_completed_stage="prepare",
        )
        s.add(p)
        s.commit()

    pdir = Path(settings.data_dir) / "projects" / p.id
    _make_synth_mp4(pdir / "source_r0.mp4", duration=5.0, color="blue")
    _make_synth_mp4(pdir / "source_r1.mp4", duration=5.0, color="yellow")

    # first_piece ends at 105.0; 104.0 + 1.0 == 105.0 >= rf.end -> fallback to 104.0 (local 4.0)
    pieces = [
        {"project_id": p.id, "start": 104.0, "end": 105.0},
        {"project_id": p.id, "start": 200.0, "end": 202.0},
    ]
    comp = compilations.create_compilation(engine, pieces, settings=settings)

    thumb = Path(settings.data_dir) / "compilations" / comp.id / "thumb.jpg"
    assert thumb.is_file()
    assert thumb.stat().st_size > 0


@pytest.mark.slow
def test_compilation_thumbnail_unranged_project(engine, settings, two_projects):
    """Unranged project with source.mp4 still generates compilations/<id>/thumb.jpg."""
    (p1, _), (p2, _) = two_projects
    _make_synth_mp4(Path(settings.data_dir) / "projects" / p1.id / "source.mp4", duration=20.0)

    comp = compilations.create_compilation(engine, _pieces_for(p1, p2), settings=settings)

    thumb = Path(settings.data_dir) / "compilations" / comp.id / "thumb.jpg"
    assert thumb.is_file()
    assert thumb.stat().st_size > 0


def test_compilation_thumbnail_missing_source_logs_warning(engine, settings, two_projects, caplog):
    """Missing source file does not fail create_compilation, writes no thumb.jpg, and logs a warning."""
    import logging

    (p1, _), (p2, _) = two_projects
    with caplog.at_level(logging.WARNING, logger="app.services.compilations"):
        comp = compilations.create_compilation(engine, _pieces_for(p1, p2), settings=settings)

    thumb = Path(settings.data_dir) / "compilations" / comp.id / "thumb.jpg"
    assert not thumb.exists()
    assert any(rec.levelno == logging.WARNING for rec in caplog.records)
