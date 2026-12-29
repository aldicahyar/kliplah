import pytest
from sqlmodel import Session, select

from app.core.errors import AppError
from app.db.tables import Clip, Job, JobStep, Project
from app.domain.style import deep_merge, default_style
from app.services import projects, styles

URL = "https://www.youtube.com/watch?v=dQw4w9WgXcQ"


def _jobs(engine, project_id=None) -> list[Job]:
    with Session(engine) as s:
        q = select(Job)
        if project_id is not None:
            q = q.where(Job.project_id == project_id)
        return list(s.exec(q).all())


def test_create_project_copies_default_template_style_and_enqueues(engine, settings):
    p = projects.create_project(engine, url=URL, settings=settings)
    default = next(t for t in styles.list_templates(engine) if t.is_default)
    assert p.style == default.style == default_style()
    assert p.style_template_id == default.id
    assert p.source_type == "youtube" and p.youtube_url == URL and p.video_id == "dQw4w9WgXcQ"
    assert p.status == "queued" and p.moment_source == "claude_manual" and p.max_clips == 8
    assert p.whisper_model == "large-v3-turbo"
    assert len(p.id) == 32
    jobs = _jobs(engine, p.id)
    assert [(j.type, j.status, j.clip_id) for j in jobs] == [("process", "queued", None)]


def test_create_project_copies_chosen_template(engine, settings):
    t = styles.create_template(engine, "Kuning", deep_merge(default_style(), {"subtitle": {"color": "#FFE14D"}}))
    p = projects.create_project(engine, url=URL, style_template_id=t.id, settings=settings)
    assert p.style == t.style and p.style_template_id == t.id
    with pytest.raises(AppError) as e:
        projects.create_project(engine, url=URL, style_template_id="tidak-ada", settings=settings)
    assert e.value.code == "NOT_FOUND" and e.value.status == 404


def test_create_project_invalid_url(engine, settings):
    with pytest.raises(AppError) as e:
        projects.create_project(engine, url="https://example.com/video", settings=settings)
    assert e.value.code == "INVALID_URL" and e.value.status == 400
    assert _jobs(engine) == []


def test_create_project_needs_exactly_one_source(engine, settings, tmp_path):
    f = tmp_path / "a.mp4"
    f.write_bytes(b"x")
    for kwargs in ({}, {"url": URL, "upload_path": f}):
        with pytest.raises(AppError) as e:
            projects.create_project(engine, settings=settings, **kwargs)
        assert e.value.code == "VALIDATION" and e.value.status == 422


def test_profile_defaults_fill_durations(engine, settings):
    p = projects.create_project(engine, url=URL, content_type="stream", settings=settings)
    assert (p.min_clip_sec, p.max_clip_sec) == (15, 35)
    q = projects.create_project(engine, url=URL, content_type="stream", min_clip_sec=20, max_clip_sec=40,
                                settings=settings)
    assert (q.min_clip_sec, q.max_clip_sec) == (20, 40)
    with pytest.raises(AppError) as e:
        projects.create_project(engine, url=URL, content_type="opera", settings=settings)
    assert e.value.code == "VALIDATION" and e.value.status == 422


def test_create_project_uses_app_setting_default_content_type(engine, settings):
    from app.db.engine import session_scope
    from app.services.settings_store import put_app_settings

    with session_scope(engine) as s:
        put_app_settings(s, {"content_type": "stream"}, settings=settings)
    p = projects.create_project(engine, url=URL, settings=settings)
    assert (p.content_type, p.min_clip_sec, p.max_clip_sec) == ("stream", 15, 35)
    explicit = projects.create_project(engine, url=URL, content_type="podcast", settings=settings)
    assert (explicit.content_type, explicit.min_clip_sec, explicit.max_clip_sec) == ("podcast", 30, 90)


def test_new_project_snapshots_app_setting_model(engine, settings):
    from app.db.engine import session_scope
    from app.services.settings_store import put_app_settings

    with session_scope(engine) as s:
        put_app_settings(s, {"whisper_model": "small"}, settings=settings)
    p = projects.create_project(engine, url=URL, settings=settings)
    assert p.whisper_model == "small"


def test_existing_project_keeps_its_model(engine, settings):
    from app.db.engine import session_scope
    from app.services.settings_store import put_app_settings

    p = projects.create_project(engine, url=URL, settings=settings)
    assert p.whisper_model == "large-v3-turbo"
    with session_scope(engine) as s:
        put_app_settings(s, {"whisper_model": "small"}, settings=settings)
    reloaded, *_ = projects.get_project(engine, p.id)
    assert reloaded.whisper_model == "large-v3-turbo"


def test_whisper_factor_per_model():
    assert projects.whisper_factor("small") == 0.85
    assert projects.whisper_factor("medium") == 1.0
    assert projects.whisper_factor("large-v3-turbo") == 2.1
    assert projects.whisper_factor("unknown-model") == 2.1


def test_create_project_upload_moves_file(engine, settings, tmp_path):
    src = tmp_path / "incoming" / "tmp123.part"
    src.parent.mkdir()
    src.write_bytes(b"video")
    p = projects.create_project(engine, upload_path=src, original_filename="rekaman saya.mp4", settings=settings)
    dest = settings.data_dir / "uploads" / p.id / "rekaman saya.mp4"
    assert dest.read_bytes() == b"video" and not src.exists()
    assert p.source_type == "upload" and p.original_filename == "rekaman saya.mp4" and p.ranges is None
    assert [j.type for j in _jobs(engine, p.id)] == ["process"]


def test_list_and_get_project(engine, settings):
    a = projects.create_project(engine, url=URL, settings=settings)
    b = projects.create_project(engine, url=URL, settings=settings)
    assert [p.id for p in projects.list_projects(engine)] == [b.id, a.id]
    project, job = projects.get_project(engine, a.id)
    assert project.id == a.id and job is not None and job.type == "process"
    with pytest.raises(AppError) as e:
        projects.get_project(engine, "tidak-ada")
    assert e.value.status == 404


def test_delete_project_removes_rows_and_folders(engine, settings, ready_project, make_clip):
    project, _ = ready_project
    make_clip()
    with Session(engine) as s:
        s.add(Job(type="process", project_id=project.id, status="succeeded"))
        s.commit()
    up = settings.data_dir / "uploads" / project.id
    up.mkdir(parents=True)
    projects.delete_project(engine, project.id, settings=settings)
    with Session(engine) as s:
        assert s.get(Project, project.id) is None
        assert s.exec(select(Clip)).all() == [] and s.exec(select(Job)).all() == []
    assert not (settings.data_dir / "projects" / project.id).exists() and not up.exists()


def test_delete_project_removes_job_step_rows_respecting_foreign_keys(engine, settings, ready_project):
    project, _ = ready_project
    other_project = projects.create_project(engine, url=URL, settings=settings)
    with Session(engine) as s:
        job = Job(type="process", project_id=project.id, status="succeeded")
        other_job = s.exec(select(Job).where(Job.project_id == other_project.id)).one()
        s.add(job)
        s.flush()
        s.add(
            JobStep(
                job_id=job.id,
                project_id=project.id,
                stage="moments",
                seq=1,
                key="moments.window",
                label="Bagian 1 dari 1",
                status="done",
            )
        )
        s.add(
            JobStep(
                job_id=other_job.id,
                project_id=other_project.id,
                stage="ingest",
                seq=1,
                key="ingest.info",
                label="Mengambil info video",
                status="running",
            )
        )
        s.commit()

    projects.delete_project(engine, project.id, settings=settings)
    with Session(engine) as s:
        assert s.get(Project, project.id) is None
        assert s.exec(select(JobStep).where(JobStep.project_id == project.id)).all() == []
        assert len(s.exec(select(JobStep).where(JobStep.project_id == other_project.id)).all()) == 1


def test_delete_project_refused_while_job_running(engine, settings, ready_project):
    project, _ = ready_project
    with Session(engine) as s:
        s.add(Job(type="process", project_id=project.id, status="running"))
        s.commit()
    with pytest.raises(AppError) as e:
        projects.delete_project(engine, project.id, settings=settings)
    assert e.value.code == "INVALID_STATE" and e.value.status == 409


def test_retry_project_only_failed(engine, settings, ready_project):
    project, _ = ready_project
    with pytest.raises(AppError) as e:
        projects.retry_project(engine, project.id)
    assert e.value.code == "INVALID_STATE"
    with Session(engine) as s:
        row = s.get(Project, project.id)
        row.status = "failed"
        s.add(row)
        s.commit()
    out = projects.retry_project(engine, project.id)
    assert out.status == "queued"
    assert [j.type for j in _jobs(engine, project.id)] == ["process"]


def test_update_project_fields_and_style(engine, ready_project, make_clip):
    project, _ = ready_project
    clip = make_clip(status="rendered")
    new_style = deep_merge(default_style(), {"hook": {"size": 80}})
    out = projects.update_project(engine, project.id, {"style": new_style, "keep_source": True,
                                                       "content_type": "podcast",
                                                       "facecam_box": {"x": 0.1, "y": 0.1, "w": 0.2, "h": 0.2}})
    assert out.style == new_style and out.keep_source and out.content_type == "podcast"
    assert out.facecam_box == {"x": 0.1, "y": 0.1, "w": 0.2, "h": 0.2}
    with Session(engine) as s:
        assert s.get(Clip, clip.id).needs_rerender is True
    for bad in ({"title": "x"}, {"keep_source": "ya"}, {"facecam_box": {"x": 2, "y": 0, "w": 0.1, "h": 0.1}},
                {"content_type": "opera"}):
        with pytest.raises(AppError) as e:
            projects.update_project(engine, project.id, bad)
        assert e.value.code == "VALIDATION" and e.value.status == 422


def test_partial_project_style_patch_keeps_other_fields(engine, ready_project):
    project, _ = ready_project
    custom = deep_merge(default_style(), {"subtitle": {"color": "#FFE14D"}, "hook": {"size": 80}})
    projects.update_project(engine, project.id, {"style": custom})
    out = projects.update_project(engine, project.id, {"style": {"subtitle": {"size": 120}}})
    assert out.style == deep_merge(custom, {"subtitle": {"size": 120}})
    assert styles.set_project_style(engine, project.id, {"hook": {"size": 70}}).style["subtitle"]["size"] == 120


def test_update_project_is_one_transaction(engine, ready_project):
    project, _ = ready_project
    with pytest.raises(AppError):
        projects.update_project(engine, project.id, {"keep_source": True, "style": {"subtitle": {"size": -1}}})
    with Session(engine) as s:
        assert s.get(Project, project.id).keep_source is False


def test_facecam_box_change_flags_rendered_facecam_clips(engine, ready_project, make_clip):
    project, _ = ready_project
    facecam = make_clip(status="rendered", rank=1, layout_segments=[
        {"start": 0.0, "end": 12.0, "layout": "facecam_full", "params": {}, "piece_index": 0,
         "user_override": False}])
    gameplay = make_clip(status="rendered", rank=2, layout_segments=[
        {"start": 0.0, "end": 12.0, "layout": "gameplay_full", "params": {"x": 0.5, "zoom": 1.0}, "piece_index": 0,
         "user_override": False}])
    plain = make_clip(status="rendered", rank=3)
    projects.update_project(engine, project.id, {"facecam_box": {"x": 0.0, "y": 0.0, "w": 0.3, "h": 0.3}})
    with Session(engine) as s:
        assert s.get(Clip, facecam.id).needs_rerender is True
        assert s.get(Clip, gameplay.id).needs_rerender is True
        assert s.get(Clip, plain.id).needs_rerender is False


def test_probe_estimates_and_warns_for_long_video(engine, settings, monkeypatch):
    from app.core.models import VideoMeta

    meta = VideoMeta(
        source_type="youtube", project_id="vid1", title="Stream 8 Jam", channel="Tara",
        duration=31380.0, video_id="vid1", heatmap=[], chapters=[{"start": 0.0, "end": 600.0, "title": "Intro"}],
        subtitles={"manual": [], "auto": ["id"]}, has_live_chat=True,
    )
    monkeypatch.setattr(projects, "probe_youtube", lambda url, s, cookies_browser="": meta)

    full = projects.probe(engine, URL, settings=settings)
    assert full["title"] == "Stream 8 Jam" and full["channel"] == "Tara" and full["duration"] == 31380.0
    assert full["has_live_chat"] is True and full["has_heatmap"] is False
    assert full["transcript_source_auto"] == "whisper"
    assert full["warnings"] and any("2 jam" in w for w in full["warnings"])
    assert full["estimate"]["disk_gb"] > 40.0

    ranged = projects.probe(engine, URL, ranges=[[1800, 3600]], settings=settings)
    assert ranged["warnings"] == []
    assert ranged["estimate"]["process_minutes"] == 103
    assert ranged["estimate"]["disk_gb"] == 1.1


BREAKDOWN_KEYS = {
    "ingest_min",
    "audio_min",
    "transcribe_min",
    "translate_min",
    "signals_min",
    "moments_min",
    "prepare_min",
}


def test_probe_estimate_includes_encode_time(engine, settings, monkeypatch):
    from app.core.models import VideoMeta

    assert projects.ENCODE_FACTOR == pytest.approx(0.35)
    meta = VideoMeta(
        source_type="youtube", project_id="vid2", title="Stream", channel="Ch",
        duration=10800.0, video_id="vid2", subtitles={"manual": ["id"], "auto": []}, has_live_chat=False,
    )
    monkeypatch.setattr(projects, "probe_youtube", lambda url, s, cookies_browser="": meta)

    # 30 minutes (1800 s) with youtube_manual (no whisper) at default 1080p: 1.5x of 720p base (1590 s) -> 2385 s -> 40 min, 1.6 GB
    ranged = projects.probe(engine, URL, ranges=[[0, 1800]], settings=settings)
    assert ranged["estimate"]["process_minutes"] == 40
    assert ranged["estimate"]["disk_gb"] == 1.1

    # Full video keeps 1.5 MB/s and adds no encode factor (10800 s -> 360 s download + 5400 s prepare = 96 min)
    full = projects.probe(engine, URL, settings=settings)
    assert full["estimate"]["process_minutes"] == 96
    assert full["estimate"]["disk_gb"] == 16.1
    assert set(full["estimate"]["breakdown"]) == BREAKDOWN_KEYS
    assert full["estimate"]["process_minutes"] == sum(full["estimate"]["breakdown"].values())


def test_probe_breakdown_stream_ollama_30m_range_and_profiles(engine, settings, monkeypatch):
    from app.core.models import VideoMeta
    from app.db.engine import session_scope
    from app.services.settings_store import put_app_settings

    assert projects.WHISPER_FACTOR == pytest.approx(0.85)
    assert projects.CHAT_SEC_PER_HOUR == pytest.approx(50.0)
    assert projects.LLM_SEC_PER_WINDOW == pytest.approx(480.0)
    assert projects.LLM_SEC_PER_CLIP == pytest.approx(25.0)

    meta = VideoMeta(
        source_type="youtube", project_id="vid_tara", title="Tara Arts GTA", channel="Tara",
        duration=31380.0, video_id="vid_tara", subtitles={"manual": [], "auto": ["id"]},
        has_live_chat=True,
    )
    monkeypatch.setattr(projects, "probe_youtube", lambda url, s, cookies_browser="": meta)

    with session_scope(engine) as s:
        put_app_settings(s, {"content_type": "stream", "moment_source": "ollama", "max_clips": 8}, settings=settings)

    # 30-min range at 05:20-05:50 (19200-21000) -> ~103 min (including prepare)
    ranged = projects.probe(engine, URL, ranges=[[19200, 21000]], settings=settings)
    est = ranged["estimate"]
    b = est["breakdown"]
    assert set(b) == BREAKDOWN_KEYS
    assert est["process_minutes"] == sum(b.values())
    assert 98 <= est["process_minutes"] <= 160
    assert b["moments_min"] > 0 and b["prepare_min"] > 0

    # claude_manual sets moments_min = 0, keeps signals_min
    manual = projects.probe(engine, URL, ranges=[[19200, 21000]], moment_source="claude_manual", settings=settings)
    assert manual["estimate"]["breakdown"]["moments_min"] == 0
    assert manual["estimate"]["breakdown"]["signals_min"] == b["signals_min"]
    assert manual["estimate"]["process_minutes"] == sum(manual["estimate"]["breakdown"].values())

    # variety uses live_chat; podcast does not
    variety = projects.probe(engine, URL, ranges=[[19200, 21000]], content_type="variety", settings=settings)
    podcast = projects.probe(engine, URL, ranges=[[19200, 21000]], content_type="podcast", settings=settings)
    assert variety["estimate"]["breakdown"]["signals_min"] == b["signals_min"]
    assert podcast["estimate"]["breakdown"]["signals_min"] == 0

    # No live chat on video -> signals_min = 0 even for stream
    no_chat_meta = meta.model_copy(update={"has_live_chat": False})
    monkeypatch.setattr(projects, "probe_youtube", lambda url, s, cookies_browser="": no_chat_meta)
    no_chat = projects.probe(engine, URL, ranges=[[19200, 21000]], content_type="stream", settings=settings)
    assert no_chat["estimate"]["breakdown"]["signals_min"] == 0


def test_probe_uses_history_when_three_projects(engine, settings, monkeypatch):
    from app.core.models import VideoMeta

    for _ in range(3):
        with Session(engine) as s:
            s.add(Project(
                source_type="youtube",
                duration_sec=1200.0,
                ranges=None,
                stage_timings={"ingest": 60.0, "audio": 4.0, "transcribe": 560.0, "moments": 1600.0, "prepare": 540.0},
                transcript_source="whisper",
                whisper_model="large-v3-turbo",
                moment_source="ollama",
                last_completed_stage="prepare",
                status="ready",
            ))
            s.commit()

    meta = VideoMeta(
        source_type="youtube", project_id="vid_hist", title="Full", channel="Ch",
        duration=1800.0, video_id="vid_hist", subtitles={"manual": ["id"], "auto": []},
        has_live_chat=False,
    )
    monkeypatch.setattr(projects, "probe_youtube", lambda url, s, cookies_browser="": meta)
    est = projects.probe(engine, URL, moment_source="ollama", settings=settings)["estimate"]
    m = next(b for b in est["basis"] if b["stage"] == "moments")
    assert m["source"] == "history" and m["samples"] == 3
    assert est["breakdown"]["moments_min"] == 40
    assert est["process_minutes"] == sum(est["breakdown"].values())


def test_probe_without_history_uses_formula_and_counts_prepare(engine, settings, monkeypatch):
    from app.core.models import VideoMeta

    meta = VideoMeta(
        source_type="youtube", project_id="vid_form", title="Full", channel="Ch",
        duration=1800.0, video_id="vid_form", subtitles={"manual": ["id"], "auto": []},
        has_live_chat=False,
    )
    monkeypatch.setattr(projects, "probe_youtube", lambda url, s, cookies_browser="": meta)
    est = projects.probe(engine, URL, moment_source="ollama", settings=settings)["estimate"]
    assert all(b["source"] == "formula" for b in est["basis"])
    assert est["breakdown"]["prepare_min"] > 0


def test_create_project_normalizes_ranges(engine, settings):
    p = projects.create_project(
        engine, url=URL, ranges=[[3600, 3900], [1800, 2000], [1900, 2100]],
        transcript_source="youtube_auto", settings=settings,
    )
    assert p.ranges == [[1800.0, 2100.0], [3600.0, 3900.0]]
    assert p.transcript_source == "youtube_auto"
    with pytest.raises(AppError) as e:
        projects.create_project(engine, url=URL, transcript_source="gpt", settings=settings)
    assert e.value.code == "VALIDATION" and e.value.status == 422


def test_create_upload_with_ranges_succeeds(engine, settings, monkeypatch, tmp_path):
    monkeypatch.setattr(
        projects,
        "probe_media_file",
        lambda path, fallback_title=None: {
            "title": "up",
            "duration": 180.0,
            "width": 1280,
            "height": 720,
            "has_audio": True,
            "chapters": [],
        },
    )
    src = tmp_path / "up.mp4"
    src.write_bytes(b"video")
    p = projects.create_project(
        engine, upload_path=src, original_filename="up.mp4", ranges=[[0, 60]], settings=settings
    )
    assert p.source_type == "upload"
    assert p.ranges == [[0.0, 60.0]]
    assert not src.exists()


def test_probe_returns_heatmap_ranges_and_probe_local_file(engine, settings, monkeypatch, tmp_path):
    from app.core.models import HeatPoint, VideoMeta

    meta = VideoMeta(
        source_type="youtube",
        project_id="abc123def45",
        title="Video Heatmap",
        duration=300.0,
        heatmap=[HeatPoint(start=60.0, end=90.0, value=0.88)],
        chapters=[{"start": 0.0, "end": 60.0, "title": "Intro"}],
    )
    monkeypatch.setattr(projects, "probe_youtube", lambda url, s, cookies_browser="": meta)
    res = projects.probe(engine, "https://youtu.be/abc123def45", settings=settings)
    assert res["has_heatmap"] is True
    assert res["heatmap_ranges"] == [{"start": 60.0, "end": 90.0, "peak": 0.88}]

    local_src = tmp_path / "local.mp4"
    local_src.write_bytes(b"mp4")
    monkeypatch.setattr(
        projects,
        "probe_media_file",
        lambda path, fallback_title=None: {
            "title": "local",
            "duration": 90.0,
            "width": 1280,
            "height": 720,
            "has_audio": True,
            "chapters": [],
        },
    )
    local_res = projects.probe_local_file(local_src, original_filename="local.mp4")
    assert local_res["filename"] == "local.mp4"
    assert local_res["width"] == 1280 and local_res["has_audio"] is True


def test_create_project_normalizes_source_language(engine, settings):
    default_proj = projects.create_project(engine, url=URL, settings=settings)
    assert default_proj.source_language is None

    ko = projects.create_project(engine, url=URL, source_language="KO", settings=settings)
    assert ko.source_language == "ko"

    region = projects.create_project(engine, url=URL, source_language="en-US", settings=settings)
    assert region.source_language == "en"

    auto = projects.create_project(engine, url=URL, source_language="auto", settings=settings)
    assert auto.source_language is None

    with pytest.raises(AppError) as e:
        projects.create_project(engine, url=URL, source_language="xx", settings=settings)
    assert e.value.code == "VALIDATION" and e.value.status == 422


def test_probe_reports_subtitle_plan_and_translation_engine(engine, settings, monkeypatch):
    from app.core.models import VideoMeta

    meta_en = VideoMeta(
        source_type="youtube",
        project_id="vid_en",
        title="English Talk",
        channel="Ch",
        duration=1800.0,
        video_id="vid_en",
        subtitles={"manual": ["en"], "auto": []},
        language="ko",
    )
    monkeypatch.setattr(projects, "probe_youtube", lambda url, s, cookies_browser="": meta_en)

    res_claude = projects.probe(engine, URL, target_language="id", moment_source="claude_manual", settings=settings)
    assert res_claude["source_language_hint"] == "ko"
    assert res_claude["subtitle_plan"] == {"source": "youtube_manual", "language": "en", "needs_translation": True}
    assert res_claude["transcript_source_auto"] == "youtube_manual"
    assert res_claude["translation_engine"] == "claude"

    res_ollama = projects.probe(engine, URL, target_language="id", moment_source="ollama", settings=settings)
    assert res_ollama["translation_engine"] == "ollama"

    meta_id = meta_en.model_copy(update={"subtitles": {"manual": ["id", "en"], "auto": []}, "language": "id"})
    monkeypatch.setattr(projects, "probe_youtube", lambda url, s, cookies_browser="": meta_id)
    res_id = projects.probe(engine, URL, target_language="id", settings=settings)
    assert res_id["subtitle_plan"] == {"source": "youtube_manual", "language": "id", "needs_translation": False}

    meta_multi = meta_en.model_copy(update={"subtitles": {"manual": ["ja", "th"], "auto": []}})
    monkeypatch.setattr(projects, "probe_youtube", lambda url, s, cookies_browser="": meta_multi)
    res_th = projects.probe(engine, URL, source_language="TH", target_language="id", settings=settings)
    assert res_th["subtitle_plan"] == {"source": "youtube_manual", "language": "th", "needs_translation": True}

    with pytest.raises(AppError) as e_src:
        projects.probe(engine, URL, source_language="xx", settings=settings)
    assert e_src.value.code == "VALIDATION" and e_src.value.status == 422

    with pytest.raises(AppError) as e_tgt:
        projects.probe(engine, URL, target_language="xx", settings=settings)
    assert e_tgt.value.code == "VALIDATION" and e_tgt.value.status == 422

    with pytest.raises(AppError) as e_create_tgt:
        projects.create_project(engine, url=URL, target_language="xx", settings=settings)
    assert e_create_tgt.value.code == "VALIDATION" and e_create_tgt.value.status == 422

    for tgt in ("auto", "AUTO"):
        with pytest.raises(AppError) as e_auto_probe:
            projects.probe(engine, URL, target_language=tgt, settings=settings)
        assert e_auto_probe.value.code == "VALIDATION" and e_auto_probe.value.status == 422

        with pytest.raises(AppError) as e_auto_create:
            projects.create_project(engine, url=URL, target_language=tgt, settings=settings)
        assert e_auto_create.value.code == "VALIDATION" and e_auto_create.value.status == 422


def test_probe_warns_weak_local_translation_for_korean_with_ollama(engine, settings, monkeypatch):
    from app.core.models import VideoMeta

    meta_ko_sub = VideoMeta(
        source_type="youtube",
        project_id="vid_ko",
        title="Korean Show",
        duration=1800.0,
        video_id="vid_ko",
        subtitles={"manual": ["ko"], "auto": []},
        language="ko",
    )
    monkeypatch.setattr(projects, "probe_youtube", lambda url, s, cookies_browser="": meta_ko_sub)
    res_sub = projects.probe(engine, URL, moment_source="ollama", settings=settings)
    assert any("Korea" in w and "Claude" in w for w in res_sub["warnings"])
    assert not any("whisper_model" in w for w in res_sub["warnings"])

    meta_ko_whisper = meta_ko_sub.model_copy(update={"subtitles": {"manual": [], "auto": ["ko"]}})
    monkeypatch.setattr(projects, "probe_youtube", lambda url, s, cookies_browser="": meta_ko_whisper)
    res_wh = projects.probe(engine, URL, moment_source="ollama", settings=settings)
    assert any("Korea" in w and "Claude" in w for w in res_wh["warnings"])
    assert any("whisper_model" in w and "medium" in w for w in res_wh["warnings"])

    meta_fr_whisper = meta_ko_sub.model_copy(update={"subtitles": {"manual": [], "auto": []}, "language": "fr"})
    monkeypatch.setattr(projects, "probe_youtube", lambda url, s, cookies_browser="": meta_fr_whisper)
    res_fr = projects.probe(engine, URL, source_language="fr", moment_source="ollama", settings=settings)
    assert not any("Claude" in w for w in res_fr["warnings"])
    assert any("whisper_model" in w and "medium" in w for w in res_fr["warnings"])


def test_probe_no_warning_for_claude_manual(engine, settings, monkeypatch):
    from app.core.models import VideoMeta

    meta_ko = VideoMeta(
        source_type="youtube",
        project_id="vid_ko_manual",
        title="Korean Show",
        duration=1800.0,
        video_id="vid_ko_manual",
        subtitles={"manual": ["ko"], "auto": []},
        language="ko",
    )
    monkeypatch.setattr(projects, "probe_youtube", lambda url, s, cookies_browser="": meta_ko)
    res = projects.probe(engine, URL, moment_source="claude_manual", settings=settings)
    assert res["warnings"] == []

    meta_wh = meta_ko.model_copy(update={"subtitles": {"manual": [], "auto": []}})
    monkeypatch.setattr(projects, "probe_youtube", lambda url, s, cookies_browser="": meta_wh)
    res_wh = projects.probe(engine, URL, source_language="ko", moment_source="claude_manual", settings=settings)
    assert not any("Claude" in w for w in res_wh["warnings"])


def test_probe_estimate_includes_translate_minutes_only_when_needed(engine, settings, monkeypatch):
    from app.core.models import VideoMeta

    assert projects.TRANSLATE_SEC_PER_MIN == pytest.approx(190.0)

    meta_en = VideoMeta(
        source_type="youtube",
        project_id="vid_tr",
        title="Talk",
        duration=3600.0,
        video_id="vid_tr",
        subtitles={"manual": ["en"], "auto": []},
    )
    monkeypatch.setattr(projects, "probe_youtube", lambda url, s, cookies_browser="": meta_en)

    # 30 minutes (1800 s): translate_sec = (1800/60)*190 = 5700s = 95m
    ollama_en = projects.probe(engine, URL, ranges=[[0, 1800]], moment_source="ollama", settings=settings)
    assert ollama_en["estimate"]["breakdown"]["translate_min"] == 95
    assert ollama_en["estimate"]["process_minutes"] == sum(ollama_en["estimate"]["breakdown"].values())

    claude_en = projects.probe(engine, URL, ranges=[[0, 1800]], moment_source="claude_manual", settings=settings)
    assert claude_en["estimate"]["breakdown"]["translate_min"] == 0

    meta_id = meta_en.model_copy(update={"subtitles": {"manual": ["id"], "auto": []}})
    monkeypatch.setattr(projects, "probe_youtube", lambda url, s, cookies_browser="": meta_id)
    ollama_id = projects.probe(engine, URL, ranges=[[0, 1800]], moment_source="ollama", settings=settings)
    assert ollama_id["estimate"]["breakdown"]["translate_min"] == 0

    meta_wh = meta_en.model_copy(update={"subtitles": {"manual": [], "auto": []}})
    monkeypatch.setattr(projects, "probe_youtube", lambda url, s, cookies_browser="": meta_wh)
    ollama_wh_ko = projects.probe(
        engine, URL, ranges=[[0, 1800]], source_language="ko", moment_source="ollama", settings=settings
    )
    assert ollama_wh_ko["estimate"]["breakdown"]["translate_min"] == 95


def test_probe_constants_calibrated(engine, settings, monkeypatch):
    from app.core.models import VideoMeta

    assert projects.WHISPER_FACTOR == pytest.approx(0.85)
    assert projects.CHAT_SEC_PER_HOUR == pytest.approx(50.0)
    assert projects.TRANSLATE_SEC_PER_MIN == pytest.approx(190.0)

    meta = VideoMeta(
        source_type="youtube",
        project_id="vid_cal",
        title="Stream",
        duration=31380.0,
        video_id="vid_cal",
        subtitles={"manual": [], "auto": ["id"]},
        has_live_chat=True,
    )
    monkeypatch.setattr(projects, "probe_youtube", lambda url, s, cookies_browser="": meta)
    res = projects.probe(
        engine, URL, ranges=[[19200, 21000]], content_type="stream", moment_source="ollama", settings=settings
    )
    b = res["estimate"]["breakdown"]
    assert b["signals_min"] >= 0
    assert 62 <= b["transcribe_min"] <= 64


def test_probe_estimate_uses_given_whisper_model(engine, settings, monkeypatch):
    from app.core.models import VideoMeta

    meta = VideoMeta(source_type="youtube", project_id="vid_wm", title="Stream", duration=31380.0,
                     video_id="vid_wm", subtitles={"manual": [], "auto": ["id"]}, has_live_chat=True)
    monkeypatch.setattr(projects, "probe_youtube", lambda url, s, cookies_browser="": meta)
    kwargs = dict(ranges=[[19200, 21000]], content_type="stream", moment_source="ollama", settings=settings)
    small = projects.probe(engine, URL, whisper_model="small", **kwargs)
    assert 25 <= small["estimate"]["breakdown"]["transcribe_min"] <= 26
    default = projects.probe(engine, URL, **kwargs)  # app setting: large-v3-turbo
    assert 62 <= default["estimate"]["breakdown"]["transcribe_min"] <= 64


def test_create_project_persists_and_normalizes_probe_metadata(engine, settings):
    p = projects.create_project(
        engine,
        url=URL,
        title="  Podcast Episode 1  ",
        channel="  Kanal Utama ",
        duration_sec=3600,
        settings=settings,
    )
    assert p.title == "Podcast Episode 1"
    assert p.channel == "Kanal Utama"
    assert p.duration_sec == 3600.0 and isinstance(p.duration_sec, float)
    assert p.stage_timings is None

    loaded, _ = projects.get_project(engine, p.id)
    assert (loaded.title, loaded.channel, loaded.duration_sec, loaded.stage_timings) == (
        "Podcast Episode 1", "Kanal Utama", 3600.0, None
    )

    blank = projects.create_project(
        engine, url=URL, title="   ", channel="\t\n ", duration_sec=0, settings=settings
    )
    assert blank.title is None
    assert blank.channel is None
    # Minor: 0 means "unknown" (a probe that found no duration), never a real length that would reject every clip
    assert blank.duration_sec is None


def test_create_project_rejects_invalid_probe_metadata(engine, settings):
    with pytest.raises(AppError) as e_title:
        projects.create_project(engine, url=URL, title=123, settings=settings)
    assert e_title.value.code == "VALIDATION" and e_title.value.status == 422
    assert e_title.value.message == "Judul project harus berupa teks."

    with pytest.raises(AppError) as e_channel:
        projects.create_project(engine, url=URL, channel=456, settings=settings)
    assert e_channel.value.code == "VALIDATION" and e_channel.value.status == 422
    assert e_channel.value.message == "Nama kanal harus berupa teks."

    for bad_dur in (True, False, -1, -0.01, float("nan"), float("inf"), float("-inf"), "120"):
        with pytest.raises(AppError) as e_dur:
            projects.create_project(engine, url=URL, duration_sec=bad_dur, settings=settings)
        assert e_dur.value.code == "VALIDATION" and e_dur.value.status == 422
        assert e_dur.value.message == "Durasi video harus berupa angka tidak negatif."


def test_update_clip_bounds_validates_and_blocks_during_moments(engine, settings):
    project = projects.create_project(engine, url=URL, content_type="podcast", settings=settings)
    assert (project.min_clip_sec, project.max_clip_sec) == (30, 90)

    # Updating before Momen runs (queued / ingest / signals) succeeds immediately
    updated = projects.update_clip_bounds(engine, project.id, 15, 55)
    assert (updated.min_clip_sec, updated.max_clip_sec) == (15, 55)

    for bad_min, bad_max in ((0, 50), (15, 0), (-5, 40), (True, 50), (15, False), (15.5, 50)):
        with pytest.raises(AppError) as err_val:
            projects.update_clip_bounds(engine, project.id, bad_min, bad_max)
        assert err_val.value.code == "VALIDATION" and err_val.value.status == 422

    with pytest.raises(AppError) as err_order:
        projects.update_clip_bounds(engine, project.id, 60, 45)
    assert err_order.value.code == "VALIDATION" and err_order.value.status == 422

    # Block while `moments` stage is actively running
    with Session(engine) as s:
        job = s.exec(select(Job).where(Job.project_id == project.id)).one()
        job.status = "running"
        job.stage = "moments"
        s.add(job)
        s.commit()

    with pytest.raises(AppError) as err_busy:
        projects.update_clip_bounds(engine, project.id, 20, 60)
    assert err_busy.value.code == "INVALID_STATE" and err_busy.value.status == 409


def test_reanalyze_moments_rewinds_to_signals_and_blocks_any_active_job(engine, settings, ready_project, make_clip):
    from app.worker.process import transcript_dir

    project, _ = ready_project
    pdir = settings.data_dir / "projects" / project.id
    tdir = transcript_dir(settings, project)
    (pdir / "picks.json").parent.mkdir(parents=True, exist_ok=True)
    (pdir / "picks.json").write_text("[]", encoding="utf-8")
    (pdir / "signals.json").write_text("{}", encoding="utf-8")
    (tdir / "moments").mkdir(parents=True, exist_ok=True)
    (tdir / "moments" / "part_1.json").write_text("{}", encoding="utf-8")

    # Seed clips across all statuses: 2 replaceable (proposed + ready), 5 protected
    make_clip(status="proposed", rank=1)
    make_clip(status="ready", rank=2)
    protected = [
        make_clip(status=st, rank=idx)
        for idx, st in enumerate(("approved", "rendering", "rendered", "render_failed", "rejected"), start=3)
    ]

    # Render job active on the project blocks re-analyze
    with Session(engine) as s:
        s.add(Job(type="render", project_id=project.id, clip_id=protected[0].id, status="queued"))
        s.commit()

    with pytest.raises(AppError) as err_busy:
        projects.reanalyze_moments(engine, project.id, settings=settings)
    assert err_busy.value.code == "INVALID_STATE" and err_busy.value.status == 409

    with Session(engine) as s:
        for j in s.exec(select(Job).where(Job.project_id == project.id)).all():
            j.status = "succeeded"
            s.add(j)
        p = s.get(Project, project.id)
        p.last_completed_stage = "prepare"
        p.stage_timings = {"ingest": 10.0, "signals": 4.0, "moments": 30.0}
        s.add(p)
        s.commit()

    projects.update_clip_bounds(engine, project.id, 12, 48)
    out = projects.reanalyze_moments(engine, project.id, settings=settings)
    assert out["replaceable_clip_count"] == 2
    assert out["project"].status == "queued"
    assert out["project"].last_completed_stage == "signals"
    assert out["project"].min_clip_sec == 12
    assert out["project"].max_clip_sec == 48
    assert out["project"].stage_timings == {"ingest": 10.0, "signals": 4.0, "moments": 30.0}
    assert out["job"].type == "process" and out["job"].status == "queued"
    assert not (pdir / "picks.json").exists()
    assert not (tdir / "moments").exists()
    assert (pdir / "signals.json").exists()


def test_cancel_queued_project_cancels_immediately(engine, settings):
    p = projects.create_project(engine, url="https://youtu.be/dQw4w9WgXcQ", settings=settings)
    updated, state = projects.cancel_project(engine, p.id)
    assert state == "cancelled"
    assert updated.status == "cancelled"
    with Session(engine) as s:
        job = s.exec(select(Job).where(Job.project_id == p.id)).one()
        assert job.status == "cancelled"
        assert job.finished_at is not None


def test_cancel_running_project_requests_cancel_and_is_idempotent(engine, settings):
    from app.worker import queue

    p = projects.create_project(engine, url="https://youtu.be/dQw4w9WgXcQ", settings=settings)
    with Session(engine) as s:
        queue.claim_next(s)
        row = s.get(Project, p.id)
        row.status = "processing"
        s.add(row)
        s.commit()

    updated1, state1 = projects.cancel_project(engine, p.id)
    assert state1 == "cancelling"
    assert updated1.status == "processing"
    with Session(engine) as s:
        first_ts = s.exec(select(Job).where(Job.project_id == p.id)).one().cancel_requested_at
        assert first_ts is not None

    updated2, state2 = projects.cancel_project(engine, p.id)
    assert state2 == "cancelling"
    assert updated2.status == "processing"
    with Session(engine) as s:
        assert s.exec(select(Job).where(Job.project_id == p.id)).one().cancel_requested_at == first_ts


def test_cancel_already_cancelled_project_is_idempotent(engine, settings):
    p = projects.create_project(engine, url="https://youtu.be/dQw4w9WgXcQ", settings=settings)
    projects.cancel_project(engine, p.id)
    updated, state = projects.cancel_project(engine, p.id)
    assert state == "cancelled"
    assert updated.status == "cancelled"


def test_retry_resumes_cancelled_project_from_last_stage(engine, settings):
    p = projects.create_project(engine, url="https://youtu.be/dQw4w9WgXcQ", settings=settings)
    projects.cancel_project(engine, p.id)
    with Session(engine) as s:
        row = s.get(Project, p.id)
        row.last_completed_stage = "audio"
        s.add(row)
        s.commit()

    resumed = projects.retry_project(engine, p.id)
    assert resumed.status == "queued"
    assert resumed.last_completed_stage == "audio"

    with Session(engine) as s:
        row = s.get(Project, p.id)
        row.status = "ready"
        s.add(row)
        s.commit()
    with pytest.raises(AppError) as exc:
        projects.retry_project(engine, p.id)
    assert exc.value.code == "INVALID_STATE"
    assert "Hanya project yang gagal atau dibatalkan yang bisa dilanjutkan (status: 'ready')" in exc.value.message


def test_cancel_project_falls_back_to_request_cancel_when_worker_claims_mid_flight(engine, settings, monkeypatch):
    from app.worker import queue

    p = projects.create_project(engine, url="https://youtu.be/dQw4w9WgXcQ", settings=settings)
    real_cancel_if_queued = queue.cancel_if_queued

    def claim_then_cancel(s: Session, job_id: str) -> bool:
        with Session(engine) as worker_s:
            claimed = queue.claim_next(worker_s)
            assert claimed is not None and claimed.id == job_id
        return real_cancel_if_queued(s, job_id)

    monkeypatch.setattr(queue, "cancel_if_queued", claim_then_cancel)

    updated, state = projects.cancel_project(engine, p.id)
    assert state == "cancelling"
    assert updated.status != "cancelled"
    with Session(engine) as s:
        job = s.exec(select(Job).where(Job.project_id == p.id)).one()
        assert job.status == "running"
        assert job.cancel_requested_at is not None
        assert job.finished_at is None


def test_activity_lists_active_and_recent(engine):
    from datetime import datetime, timedelta, timezone

    now = datetime(2026, 12, 9, 12, 0, 0, tzinfo=timezone.utc)
    with Session(engine) as s:
        p1 = Project(status="processing", title="Aktif")
        p2 = Project(status="ready", title="Baru", updated_at=now - timedelta(minutes=5))
        p3 = Project(status="ready", title="Lama", updated_at=now - timedelta(minutes=20))
        p4 = Project(status="cancelled", title="Batal", updated_at=now - timedelta(minutes=1))
        s.add_all([p1, p2, p3, p4])
        s.flush()
        j1 = Job(
            project_id=p1.id,
            type="process",
            status="running",
            stage="moments",
            progress=0.42,
            started_at=now - timedelta(minutes=2),
        )
        s.add(j1)
        s.commit()
        p1_id, p2_id = p1.id, p2.id

    out = projects.activity(engine, now=now)
    assert [a["id"] for a in out["active"]] == [p1_id]
    assert out["active"][0]["stage"] == "moments"
    assert out["active"][0]["progress"] == pytest.approx(0.42)
    assert [r["id"] for r in out["recent"]] == [p2_id]


def test_create_youtube_project_fills_download_height(engine, settings, tmp_path):
    from app.services.settings_store import put_app_settings

    with Session(engine) as s:
        put_app_settings(s, {"default_download_height": 1440}, settings=settings)

    p_default = projects.create_project(engine, url="https://youtu.be/dQw4w9WgXcQ", settings=settings)
    assert p_default.download_max_height == 1440

    p_explicit = projects.create_project(
        engine, url="https://youtu.be/dQw4w9WgXcQ", download_max_height=720, settings=settings
    )
    assert p_explicit.download_max_height == 720

    up = tmp_path / "up.mp4"
    up.write_bytes(b"v")
    p_upload = projects.create_project(engine, upload_path=up, settings=settings)
    assert p_upload.download_max_height is None


def _mock_probe_meta(monkeypatch, *, duration=600.0, options=None, estimated_bytes=200_000_000):
    from app.core.models import VideoMeta

    meta = VideoMeta(
        source_type="youtube",
        project_id="v1",
        title="Video Uji",
        channel="Kanal",
        duration=duration,
        video_id="dQw4w9WgXcQ",
        subtitles={"manual": ["id"], "auto": []},
        has_live_chat=False,
        estimated_bytes=estimated_bytes,
        resolution_options=options if options is not None else [
            {"height": 720, "label": "720p", "estimated_bytes": 100_000_000},
            {"height": 1080, "label": "1080p", "estimated_bytes": 200_000_000},
            {"height": 1440, "label": "1440p", "estimated_bytes": 400_000_000},
        ],
    )
    monkeypatch.setattr(projects, "probe_youtube", lambda url, s, cookies_browser="": meta)
    return meta


def test_probe_options_carry_estimates(engine, settings, monkeypatch):
    _mock_probe_meta(monkeypatch, duration=1800.0)
    out = projects.probe(engine, "https://youtu.be/dQw4w9WgXcQ", settings=settings)
    opts = {o["height"]: o for o in out["resolution_options"]}
    assert opts[1440]["process_minutes"] > opts[1080]["process_minutes"] > opts[720]["process_minutes"]
    for h, est_b in ((720, 100_000_000), (1080, 200_000_000), (1440, 400_000_000)):
        assert opts[h]["disk_gb"] == round((est_b + 1800.0 * 32 * 1024) / 1024**3, 1)


def test_probe_default_option_equals_top_level(engine, settings, monkeypatch):
    _mock_probe_meta(monkeypatch, duration=1800.0)
    out = projects.probe(engine, "https://youtu.be/dQw4w9WgXcQ", settings=settings)
    default_opt = next(o for o in out["resolution_options"] if o["height"] == out["default_download_height"])
    assert default_opt["process_minutes"] == out["estimate"]["process_minutes"]
    assert default_opt["disk_gb"] == out["estimate"]["disk_gb"]
    assert default_opt["breakdown"] == out["estimate"]["breakdown"]


def test_probe_ranges_scale_option_bytes(engine, settings, monkeypatch):
    _mock_probe_meta(monkeypatch, duration=600.0)
    out = projects.probe(engine, "https://youtu.be/dQw4w9WgXcQ", ranges=[[0, 300]], settings=settings)
    opts = {o["height"]: o for o in out["resolution_options"]}
    assert opts[1080]["estimated_bytes"] == 100_000_000
    assert opts[1080]["disk_gb"] == round((100_000_000 + 300.0 * 32 * 1024) / 1024**3, 1)


def test_probe_unknown_option_size(engine, settings, monkeypatch):
    from app.services.estimates import resolution_factor

    _mock_probe_meta(
        monkeypatch,
        duration=600.0,
        options=[{"height": 1440, "label": "1440p", "estimated_bytes": None}],
        estimated_bytes=None,
    )
    out = projects.probe(engine, "https://youtu.be/dQw4w9WgXcQ", settings=settings)
    opt = out["resolution_options"][0]
    expected_bytes = 600.0 * (1.5 * 1024**2 * resolution_factor(1440) + 32 * 1024)
    assert opt["disk_gb"] == round(expected_bytes / 1024**3, 1)
    assert opt["disk_warning"] is None


def test_probe_disk_warning_per_option(engine, settings, monkeypatch):
    from collections import namedtuple
    from app.services import storage

    DiskUsage = namedtuple("DiskUsage", "total used free")
    GB = 1024**3
    _mock_probe_meta(
        monkeypatch,
        duration=600.0,
        options=[
            {"height": 1080, "label": "1080p", "estimated_bytes": 1 * GB},
            {"height": 2160, "label": "2160p", "estimated_bytes": 6 * GB},
        ],
        estimated_bytes=1 * GB,
    )
    monkeypatch.setattr(storage.shutil, "disk_usage", lambda _p: DiskUsage(500 * GB, 475 * GB, 25 * GB))
    out = projects.probe(engine, "https://youtu.be/dQw4w9WgXcQ", settings=settings)
    opts = {o["height"]: o for o in out["resolution_options"]}
    assert opts[1080]["disk_warning"] is None
    assert opts[2160]["disk_warning"] is not None
    assert not any(w.startswith("Unduhan ini") for w in out["warnings"])


def test_probe_without_options_keeps_disk_warning(engine, settings, monkeypatch):
    from collections import namedtuple
    from app.services import storage

    DiskUsage = namedtuple("DiskUsage", "total used free")
    GB = 1024**3
    _mock_probe_meta(monkeypatch, duration=600.0, options=[], estimated_bytes=6 * GB)
    monkeypatch.setattr(storage.shutil, "disk_usage", lambda _p: DiskUsage(500 * GB, 475 * GB, 25 * GB))
    out = projects.probe(engine, "https://youtu.be/dQw4w9WgXcQ", settings=settings)
    assert any(w.startswith("Unduhan ini") for w in out["warnings"])


def test_probe_default_height_from_setting(engine, settings, monkeypatch):
    from app.services.settings_store import put_app_settings

    with Session(engine) as s:
        put_app_settings(s, {"default_download_height": 1440}, settings=settings)
    _mock_probe_meta(monkeypatch, duration=600.0)
    out_full = projects.probe(engine, "https://youtu.be/dQw4w9WgXcQ", settings=settings)
    out_range = projects.probe(engine, "https://youtu.be/dQw4w9WgXcQ", ranges=[[0, 60]], settings=settings)
    assert out_full["default_download_height"] == 1440
    assert out_range["default_download_height"] == 1440





def test_delete_project_with_version_group_leaves_no_clips(engine, settings, ready_project, make_clip):
    project, _ = ready_project
    primary = make_clip(status="ready", aspect="9:16")
    make_clip(status="rendered", aspect="16:9", version_of=primary.id)
    projects.delete_project(engine, project.id, settings=settings)
    with Session(engine) as s:
        assert s.get(Project, project.id) is None
        assert s.exec(select(Clip)).all() == []
