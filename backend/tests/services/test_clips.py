import pytest
from sqlmodel import Session, select

from app.core.errors import AppError
from app.db.tables import Clip, Job, Project
from app.services import clips


def _render_jobs(engine) -> list[Job]:
    with Session(engine) as s:
        return list(s.exec(select(Job).where(Job.type == "render")).all())


def _seg(start, end, layout="face_crop", piece_index=0, params=None):
    return {"start": start, "end": end, "layout": layout, "params": {} if params is None else params,
            "piece_index": piece_index, "user_override": False}


def _tiles(segs: list[dict], duration: float) -> bool:
    return (segs[0]["start"] == 0.0 and segs[-1]["end"] == duration
            and all(a["end"] == b["start"] for a, b in zip(segs, segs[1:])))


def _no_overlap(subs: list[dict]) -> bool:
    return all(a["end"] <= b["start"] + 1e-6 for a, b in zip(subs, subs[1:]))


def test_list_and_get_clips(engine, ready_project, make_clip):
    project, _ = ready_project
    a = make_clip(rank=2)
    b = make_clip(rank=1)
    r = make_clip(rank=3, status="rejected")
    assert [c.id for c in clips.list_clips(engine, project.id)] == [b.id, a.id]
    assert [c.id for c in clips.list_clips(engine, project.id, include_rejected=True)] == [b.id, a.id, r.id]
    assert clips.get_clip(engine, a.id).id == a.id
    with pytest.raises(AppError) as e:
        clips.get_clip(engine, "tidak-ada")
    assert e.value.code == "NOT_FOUND" and e.value.status == 404


def test_patch_pieces_remaps_subtitles_and_fills_new_range(engine, settings, ready_project, make_clip):
    project, _ = ready_project
    clip = make_clip(12.0, 24.0)
    subs = [dict(s) for s in clip.subtitles]
    subs[0]["text"], subs[0]["edited"] = "Teks diedit", True
    clips.patch_clip(engine, clip.id, {"subtitles": subs}, settings=settings)

    out = clips.patch_clip(engine, clip.id, {"pieces": [{"project_id": project.id, "start": 6.0, "end": 30.0}]},
                           settings=settings)
    assert out.pieces == [{"project_id": project.id, "start": 6.0, "end": 30.0}]
    edited = [s for s in out.subtitles if s["edited"]]
    assert len(edited) == 1 and edited[0]["text"] == "Teks diedit"
    assert edited[0]["start"] == pytest.approx(subs[0]["start"] + 6.0)
    assert any(s["end"] <= 6.0 for s in out.subtitles)  # new head (source 6-12) filled from the transcript
    assert any(s["start"] >= 18.0 for s in out.subtitles)  # new tail (source 24-30) filled too
    assert [s["id"] for s in out.subtitles] == list(range(len(out.subtitles)))
    assert _no_overlap(out.subtitles)
    head = next(s for s in out.subtitles if s["end"] <= 6.0)
    assert head["words"] and head["words"][0]["start"] >= 0.0
    assert out.layout_segments == [{"start": 0.0, "end": 24.0, "layout": "fit_blur",
                                    "params": {"y": 0.0, "scale": 1.0}, "piece_index": 0, "user_override": False}]


def test_patch_pieces_disjoint_range_falls_back_to_fit_blur(engine, settings, ready_project, make_clip):
    project, _ = ready_project
    clip = make_clip(12.0, 24.0)
    out = clips.patch_clip(engine, clip.id, {"pieces": [{"project_id": project.id, "start": 40.0, "end": 50.0}]},
                           settings=settings)
    assert out.layout_segments == [{"start": 0.0, "end": 10.0, "layout": "fit_blur",
                                    "params": {"y": 0.0, "scale": 1.0}, "piece_index": 0, "user_override": False}]
    assert out.subtitles and all(0.0 <= s["start"] < s["end"] <= 10.0 for s in out.subtitles)


def test_patch_style_override_stored_as_minimal_diff(engine, make_clip):
    clip = make_clip()
    out = clips.patch_clip(engine, clip.id, {"style_override": {"subtitle": {"color": "#FFFFFF", "size": 130}}})
    assert out.style_override == {"subtitle": {"size": 130}}
    with pytest.raises(AppError) as e:
        clips.patch_clip(engine, clip.id, {"style_override": {"subtitle": {"size": "besar"}}})
    assert e.value.code == "VALIDATION" and e.value.status == 422


def test_patch_rejects_unknown_field_and_bad_shapes(engine, make_clip):
    clip = make_clip()
    cases = [{"status": "approved"}, {"subtitles": [{"id": 0, "start": 0}]},
             {"overlays": [{"id": "o", "type": "bintang", "start": 0, "end": 1, "x": 0, "y": 0}]},
             {"layout_segments": [{"start": 0, "end": 1, "layout": "miring"}]},
             {"pieces": [{"project_id": clip.project_id, "start": 5, "end": 2}]}, {"pieces": []},
             {"hook_text": 3}, {"captions": {"tiktok": {"title": 1}}}]
    for patch in cases:
        with pytest.raises(AppError) as e:
            clips.patch_clip(engine, clip.id, patch)
        assert e.value.code == "VALIDATION" and e.value.status == 422, patch
    with pytest.raises(AppError) as e:
        clips.patch_clip(engine, clip.id, {"subtitles": [{"id": 0, "start": 0}]})
    assert "subtitles" in e.value.message


def test_patch_flags_rendered_clip_only_on_real_change(engine, make_clip):
    clip = make_clip(status="rendered", hook_text="lama")
    out = clips.patch_clip(engine, clip.id, {"captions": {"tiktok": {"title": "T", "caption": "c", "hashtags": []}}})
    assert out.needs_rerender is False and out.captions["tiktok"]["title"] == "T"
    out = clips.patch_clip(engine, clip.id, {"hook_text": "lama", "subtitles": clip.subtitles})
    assert out.needs_rerender is False
    out = clips.patch_clip(engine, clip.id, {"hook_text": "baru"})
    assert out.needs_rerender is True and out.hook_text == "baru"


def test_approve_reject_restore_transitions(engine, make_clip):
    clip = make_clip()
    assert clips.approve(engine, clip.id).status == "approved"
    assert [j.clip_id for j in _render_jobs(engine)] == [clip.id]
    assert clips.reject(engine, clip.id).status == "rejected"
    with pytest.raises(AppError) as e:
        clips.approve(engine, clip.id)
    assert e.value.code == "INVALID_STATE" and e.value.status == 409
    assert clips.restore(engine, clip.id).status == "proposed"
    with pytest.raises(AppError) as e:
        clips.restore(engine, clip.id)
    assert e.value.code == "INVALID_STATE"
    rendering = make_clip(status="rendering", rank=2)
    with pytest.raises(AppError) as e:
        clips.reject(engine, rendering.id)
    assert e.value.code == "INVALID_STATE"


def test_restore_returns_ready_clip_to_proposed(engine, make_clip):
    clip = make_clip()
    assert clips.ready(engine, clip.id).status == "ready"
    assert clips.restore(engine, clip.id).status == "proposed"
    approved = make_clip(rank=2)
    clips.approve(engine, approved.id)
    with pytest.raises(AppError) as e:
        clips.restore(engine, approved.id)
    assert e.value.code == "INVALID_STATE"
    ready_ids = [make_clip(rank=i).id for i in (3, 4)]
    for i in ready_ids:
        clips.ready(engine, i)
    assert clips.bulk(engine, ready_ids, "restore") == {"ok": ready_ids, "errors": {}}


def test_bulk_approve_enqueues_render_per_clip(engine, make_clip):
    ids = [make_clip(rank=i).id for i in range(1, 4)]
    rejected = make_clip(rank=4, status="rejected")
    out = clips.bulk(engine, [*ids, rejected.id, "tidak-ada"], "approve")
    assert out == {"ok": ids, "errors": {rejected.id: "INVALID_STATE", "tidak-ada": "NOT_FOUND"}}
    jobs = _render_jobs(engine)
    assert sorted(j.clip_id for j in jobs) == sorted(ids)
    with Session(engine) as s:
        assert {s.get(Clip, i).status for i in ids} == {"approved"}


def test_bulk_render_skips_proposed_and_unknown_action(engine, make_clip):
    proposed = make_clip(rank=1)
    rendered = make_clip(rank=2, status="rendered")
    out = clips.bulk(engine, [proposed.id, rendered.id], "render")
    assert out == {"ok": [rendered.id], "errors": {proposed.id: "INVALID_STATE"}}
    assert [j.clip_id for j in _render_jobs(engine)] == [rendered.id]
    out = clips.bulk(engine, [proposed.id], "reject")
    assert out == {"ok": [proposed.id], "errors": {}}
    assert clips.bulk(engine, [proposed.id], "restore") == {"ok": [proposed.id], "errors": {}}
    with pytest.raises(AppError) as e:
        clips.bulk(engine, [proposed.id], "hapus")
    assert e.value.code == "VALIDATION"


def test_create_manual_clip_has_manual_origin_and_subtitles(engine, settings, ready_project, make_clip):
    project, _ = ready_project
    make_clip(rank=5)
    clip = clips.create_manual(engine, project.id, 30.0, 45.5, settings=settings)
    assert clip.origin == "manual" and clip.status == "proposed"
    assert clip.score == 0 and clip.llm_score is None and clip.rank == 6
    assert clip.pieces == [{"project_id": project.id, "start": 30.0, "end": 45.5}]
    assert clip.layout_segments == [{"start": 0.0, "end": 15.5, "layout": "fit_blur",
                                     "params": {"y": 0.0, "scale": 1.0}, "piece_index": 0, "user_override": False}]
    assert clip.subtitles and all(0.0 <= s["start"] < s["end"] <= 15.5 for s in clip.subtitles)
    assert [s["id"] for s in clip.subtitles] == list(range(len(clip.subtitles)))
    assert clip.hook_text == "" and clip.hook_options == []
    assert clip.captions == {k: {"title": "", "caption": "", "hashtags": []} for k in ("tiktok", "reels", "shorts")}


def test_create_manual_requires_ready_project(engine, settings, ready_project):
    project, _ = ready_project
    with Session(engine) as s:
        row = s.get(Project, project.id)
        row.status = "processing"
        s.add(row)
        s.commit()
    with pytest.raises(AppError) as e:
        clips.create_manual(engine, project.id, 0.0, 10.0, settings=settings)
    assert e.value.code == "INVALID_STATE" and e.value.status == 409
    with pytest.raises(AppError) as e:
        clips.create_manual(engine, "tidak-ada", 0.0, 10.0, settings=settings)
    assert e.value.code == "NOT_FOUND"


def test_patch_pieces_mid_segment_cut_keeps_layout_coverage(engine, settings, ready_project, make_clip):
    project, _ = ready_project
    clip = make_clip(12.0, 24.0, layout_segments=[_seg(0.0, 4.0), _seg(4.0, 12.0, "fit_blur")])
    pid = project.id
    # source 12-16 (face_crop) is cut in two around a fit_blur range: its longer part survives, a gap remains
    new_pieces = [{"project_id": pid, "start": 12.0, "end": 13.0}, {"project_id": pid, "start": 20.0, "end": 24.0},
                  {"project_id": pid, "start": 14.0, "end": 16.0}]
    out = clips.patch_clip(engine, clip.id, {"pieces": new_pieces}, settings=settings)
    assert out.layout_segments == [
        _seg(0.0, 1.0, "fit_blur", 0, {"y": 0.0, "scale": 1.0}),
        _seg(1.0, 5.0, "fit_blur", 1, {"y": 0.0, "scale": 1.0}),
        _seg(5.0, 7.0, "face_crop", 2, {"x": 0.5, "zoom": 1.0}),
    ]
    assert _tiles(out.layout_segments, 7.0)


def test_patch_client_layout_segments_are_normalized(engine, make_clip):
    clip = make_clip(12.0, 24.0)
    out = clips.patch_clip(engine, clip.id, {"layout_segments": [_seg(1.0, 3.0), _seg(5.0, 40.0, "fit_blur")]})
    assert out.layout_segments == [
        _seg(0.0, 5.0, "face_crop", 0, {"x": 0.5, "zoom": 1.0}),
        _seg(5.0, 12.0, "fit_blur", 0, {"y": 0.0, "scale": 1.0}),
    ]


def test_patch_client_items_rounded_and_clipped_to_output(engine, make_clip):
    clip = make_clip(12.0, 24.0)
    subs = [{"id": 0, "start": 1.00049, "end": 2.0, "text": "a", "words": [{"w": "a", "start": 1.0, "end": 2.0}]},
            {"id": 1, "start": 11.0, "end": 13.0, "text": "b", "words": [{"w": "b", "start": 11.5, "end": 12.5}]},
            {"id": 2, "start": 12.5, "end": 14.0, "text": "c"}]
    overlays = [{"id": "o1", "type": "label", "start": 10.0, "end": 30.0, "x": 0.5, "y": 0.5, "text": "hai"},
                {"id": "o2", "type": "emoji", "start": 15.0, "end": 16.0, "x": 0.5, "y": 0.5, "emoji": "x"}]
    out = clips.patch_clip(engine, clip.id, {"subtitles": subs, "overlays": overlays})
    assert [(s["start"], s["end"]) for s in out.subtitles] == [(1.0, 2.0), (11.0, 12.0)]
    assert out.subtitles[1]["words"][0]["end"] == 12.0
    assert [(o["id"], o["start"], o["end"]) for o in out.overlays] == [("o1", 10.0, 12.0)]


def test_patch_pieces_on_rendered_clip_sets_needs_rerender(engine, settings, ready_project, make_clip):
    project, _ = ready_project
    clip = make_clip(12.0, 24.0, status="rendered")
    out = clips.patch_clip(engine, clip.id, {"pieces": [{"project_id": project.id, "start": 12.0, "end": 20.0}]},
                           settings=settings)
    assert out.needs_rerender is True and out.status == "rendered"


def test_reject_cancels_queued_render_job(engine, make_clip):
    clip = make_clip()
    clips.approve(engine, clip.id)
    clips.reject(engine, clip.id)
    assert [j.status for j in _render_jobs(engine)] == ["cancelled"]


def test_patch_piece_outside_ranges_rejected(engine, settings, ready_project, make_clip):
    from app.core.models import VideoMeta

    project, _ = ready_project
    with Session(engine) as s:
        row = s.get(Project, project.id)
        row.duration_sec = 300.0
        row.ranges = [[0.0, 30.0], [100.0, 150.0]]
        s.add(row)
        s.commit()
    pdir = settings.data_dir / "projects" / project.id
    meta = VideoMeta(
        source_type="youtube", project_id=project.id, title="T", duration=300.0,
        ranges=[{"index": 0, "start": 0.0, "end": 30.0, "file": "source_r0.mp4"},
                {"index": 1, "start": 100.0, "end": 150.0, "file": "source_r1.mp4"}],
    )
    (pdir / "meta.json").write_text(meta.model_dump_json(), encoding="utf-8")

    clip = make_clip(5.0, 15.0)
    for bad in ((40.0, 50.0), (20.0, 110.0)):
        with pytest.raises(AppError) as e:
            clips.patch_clip(engine, clip.id, {"pieces": [{"project_id": project.id, "start": bad[0], "end": bad[1]}]},
                             settings=settings)
        assert e.value.code == "VALIDATION" and e.value.status == 422
        assert e.value.message == "Bagian video ini belum diunduh (di luar rentang project)."

        with pytest.raises(AppError) as e2:
            clips.create_manual(engine, project.id, bad[0], bad[1], settings=settings)
        assert e2.value.code == "VALIDATION" and e2.value.status == 422
        assert e2.value.message == "Bagian video ini belum diunduh (di luar rentang project)."

    ok = clips.create_manual(engine, project.id, 105.0, 120.0, settings=settings)
    assert ok.pieces == [{"project_id": project.id, "start": 105.0, "end": 120.0}]


def test_clip_gap_fill_keeps_translation_and_original(engine, settings):
    from app.core.models import Sentence, Transcript, Word
    from app.domain.style import default_style
    from app.domain.translation import Translation, save_translation
    from app.pipeline.subtitle_lines import clip_subtitle_lines
    from app.worker.process import transcript_dir

    words: list[Word] = []
    sentences: list[Sentence] = []
    each = 6.0
    for i in range(10):
        toks = [f"eng{i}a", f"eng{i}b", f"eng{i}c", f"eng{i}d"]
        a = len(words)
        for j, tok in enumerate(toks):
            st = round(i * each + j * 1.4, 3)
            en = round(st + 1.3, 3)
            words.append(Word(w=tok, start=st, end=en, prob=0.95, approx=False))
        sentences.append(
            Sentence(
                i=i,
                start=words[a].start,
                end=words[-1].end,
                text=" ".join(toks),
                word_range=(a, len(words)),
            )
        )
    t = Transcript(language="en", duration=60.0, words=words, sentences=sentences)

    with Session(engine, expire_on_commit=False) as s:
        p = Project(
            status="ready",
            whisper_model="small",
            source_language="en",
            target_language="id",
            transcript_source="youtube_manual",
            style=default_style(),
            duration_sec=t.duration,
            last_completed_stage="prepare",
        )
        s.add(p)
        s.commit()
        tdir = transcript_dir(settings, p)

    tdir.mkdir(parents=True, exist_ok=True)
    (tdir / "transcript.json").write_text(t.model_dump_json(), encoding="utf-8")
    tr = Translation(
        language="id",
        source_language="en",
        lines={str(i): f"indo kalimat {i}" for i in range(1, 9)},
    )
    save_translation(tdir, tr)

    initial_subs = clip_subtitle_lines(t, tr, 12.0, 24.0, max_words=4, source="youtube_manual")
    initial_subs[0]["text"] = "teks diedit manual"
    initial_subs[0]["edited"] = True
    with Session(engine, expire_on_commit=False) as s:
        clip = Clip(
            project_id=p.id,
            origin="ai",
            rank=1,
            score=80,
            status="proposed",
            pieces=[{"project_id": p.id, "start": 12.0, "end": 24.0}],
            layout_segments=[
                {"start": 0.0, "end": 12.0, "layout": "fit_blur", "params": {}, "piece_index": 0, "user_override": False}
            ],
            subtitles=initial_subs,
        )
        s.add(clip)
        s.commit()

    out = clips.patch_clip(
        engine,
        clip.id,
        {"pieces": [{"project_id": p.id, "start": 0.0, "end": 30.0}]},
        settings=settings,
    )
    assert [s["id"] for s in out.subtitles] == list(range(len(out.subtitles)))
    assert _no_overlap(out.subtitles)

    sent0_line = next(s for s in out.subtitles if s["end"] <= 6.0)
    assert sent0_line["text"] == "eng0a eng0b eng0c eng0d"
    assert sent0_line["text_original"] is None
    assert sent0_line["source"] == "youtube_manual"

    sent1_line = next(s for s in out.subtitles if 6.0 <= s["start"] < s["end"] <= 12.0)
    assert sent1_line["text"] == "indo kalimat 1"
    assert sent1_line["text_original"] == "eng1a eng1b eng1c eng1d"
    assert sent1_line["source"] == "translated"
    assert all(w["approx"] is True for w in sent1_line["words"])

    edited = [s for s in out.subtitles if s["edited"]]
    assert len(edited) == 1
    assert edited[0]["text"] == "teks diedit manual"
    assert edited[0]["start"] == pytest.approx(initial_subs[0]["start"] + 12.0)

    tail_line = next(s for s in out.subtitles if s["start"] >= 24.0)
    assert tail_line["text"] == "indo kalimat 4"
    assert tail_line["text_original"] == "eng4a eng4b eng4c eng4d"
    assert tail_line["source"] == "translated"

    manual = clips.create_manual(engine, p.id, 30.0, 42.0, settings=settings)
    assert [s["id"] for s in manual.subtitles] == list(range(len(manual.subtitles)))
    assert [s["text"] for s in manual.subtitles] == ["indo kalimat 5", "indo kalimat 6"]
    assert [s["text_original"] for s in manual.subtitles] == [
        "eng5a eng5b eng5c eng5d",
        "eng6a eng6b eng6c eng6d",
    ]
    assert all(s["source"] == "translated" for s in manual.subtitles)


def test_patch_clip_accepts_new_layouts_with_valid_params(engine, settings, ready_project, make_clip):
    from app.services import projects

    project, _ = ready_project
    projects.update_project(engine, project.id, {"facecam_box": {"x": 0.7, "y": 0.7, "w": 0.2, "h": 0.25}})
    with Session(engine, expire_on_commit=False) as s:
        sec = Project(status="ready", duration_sec=60.0)
        s.add(sec)
        s.commit()
    clip = make_clip(0.0, 14.0)
    segs = [
        {"start": 0.0, "end": 2.0, "layout": "face_crop", "params": {}},
        {"start": 2.0, "end": 4.0, "layout": "fit_blur", "params": {"y": 0.2}},
        {"start": 4.0, "end": 6.0, "layout": "fit_solid", "params": {"color": "#112233"}},
        {"start": 6.0, "end": 8.0, "layout": "facecam_gameplay", "params": {}},
        {"start": 8.0, "end": 10.0, "layout": "gameplay_full", "params": {"zoom": 1.5}},
        {"start": 10.0, "end": 12.0, "layout": "facecam_full", "params": {}},
        {"start": 12.0, "end": 14.0, "layout": "stack", "params": {"secondary": {"project_id": sec.id, "start": 5}}},
    ]
    out = clips.patch_clip(engine, clip.id, {"layout_segments": segs}, settings=settings)
    assert [s["layout"] for s in out.layout_segments] == [
        "face_crop", "fit_blur", "fit_solid", "facecam_gameplay", "gameplay_full", "facecam_full", "stack",
    ]
    assert out.layout_segments[0]["params"] == {"x": 0.5, "zoom": 1.0}
    assert out.layout_segments[1]["params"] == {"y": 0.2, "scale": 1.0}
    assert out.layout_segments[2]["params"] == {"y": -0.15, "scale": 1.0, "color": "#112233"}
    assert out.layout_segments[3]["params"] == {"split": 0.34, "game_x": 0.5}
    assert out.layout_segments[4]["params"] == {"x": 0.5, "zoom": 1.5}
    assert out.layout_segments[5]["params"] == {}
    assert out.layout_segments[6]["params"] == {
        "top": {"x": 0.5, "zoom": 1.0},
        "bottom": {"x": 0.5, "zoom": 1.0},
        "split": 0.5,
        "secondary": {"project_id": sec.id, "start": 5.0},
    }
    assert _tiles(out.layout_segments, 14.0)


def test_patch_clip_facecam_layout_without_box_rejected(engine, settings, ready_project, make_clip):
    clip = make_clip(0.0, 10.0)
    for layout in ("facecam_gameplay", "gameplay_full", "facecam_full"):
        with pytest.raises(AppError) as e:
            clips.patch_clip(engine, clip.id, {"layout_segments": [{"start": 0.0, "end": 10.0, "layout": layout}]},
                             settings=settings)
        assert e.value.code == "VALIDATION" and e.value.status == 422
        assert e.value.message == "Kotak facecam belum diatur untuk potongan ini. Atur atau deteksi dulu."


def test_patch_clip_compilation_facecam_checked_per_piece(engine, settings, ready_project):
    from app.services import projects

    p_with_box, _ = ready_project
    projects.update_project(engine, p_with_box.id, {"facecam_box": {"x": 0.7, "y": 0.7, "w": 0.2, "h": 0.25}})
    with Session(engine, expire_on_commit=False) as s:
        p_no_box = Project(status="ready", duration_sec=60.0)
        s.add(p_no_box)
        s.commit()
        comp = Clip(
            project_id=None,
            kind="compilation",
            origin="manual",
            rank=1,
            score=0,
            pieces=[
                {"project_id": p_with_box.id, "start": 0.0, "end": 5.0},
                {"project_id": p_no_box.id, "start": 0.0, "end": 5.0},
            ],
            layout_segments=[_seg(0.0, 10.0, "fit_blur")],
        )
        s.add(comp)
        s.commit()

    # Piece 0 has box, piece 1 uses fit_blur -> ok, and single segment crossing boundary is split
    ok = clips.patch_clip(
        engine,
        comp.id,
        {"layout_segments": [
            {"start": 0.0, "end": 5.0, "layout": "facecam_gameplay"},
            {"start": 5.0, "end": 10.0, "layout": "fit_blur"},
        ]},
        settings=settings,
    )
    assert [(s["piece_index"], s["layout"]) for s in ok.layout_segments] == [(0, "facecam_gameplay"), (1, "fit_blur")]

    # Piece 1 without box using facecam_full -> rejected
    with pytest.raises(AppError) as e:
        clips.patch_clip(
            engine,
            comp.id,
            {"layout_segments": [{"start": 0.0, "end": 10.0, "layout": "facecam_full"}]},
            settings=settings,
        )
    assert e.value.code == "VALIDATION" and e.value.status == 422
    assert e.value.message == "Kotak facecam belum diatur untuk potongan ini. Atur atau deteksi dulu."


def test_patch_clip_saves_and_restores_auto_layout_segments(engine, settings, ready_project, make_clip):
    clip = make_clip(0.0, 10.0)
    auto_segs = [
        {"start": 0.0, "end": 4.0, "layout": "fit_blur", "params": {}, "piece_index": 0, "user_override": False},
        {"start": 4.0, "end": 10.0, "layout": "face_crop", "params": {"x": 0.6, "zoom": 1.0}, "piece_index": 0, "user_override": False},
    ]
    saved_auto = clips.patch_clip(engine, clip.id, {"layout_segments": auto_segs}, settings=settings).layout_segments

    # First manual override saves auto_layout_segments
    over1 = clips.patch_clip(
        engine,
        clip.id,
        {"layout_segments": [{"start": 0.0, "end": 10.0, "layout": "fit_blur", "params": {}, "user_override": True}]},
        settings=settings,
    )
    assert over1.auto_layout_segments == saved_auto

    # Second manual override keeps original auto_layout_segments
    over2 = clips.patch_clip(
        engine,
        clip.id,
        {"layout_segments": [{"start": 0.0, "end": 10.0, "layout": "face_crop", "params": {"x": 0.5, "zoom": 1.0}, "user_override": True}]},
        settings=settings,
    )
    assert over2.auto_layout_segments == saved_auto

    # Restoring auto_layout_segments clears auto_layout_segments
    restored = clips.patch_clip(
        engine,
        clip.id,
        {"layout_segments": over2.auto_layout_segments},
        settings=settings,
    )
    assert restored.layout_segments == saved_auto
    assert restored.auto_layout_segments is None


def test_stack_secondary_outside_ranges_rejected(engine, settings, ready_project, make_clip):
    from app.core.models import VideoMeta

    clip = make_clip(0.0, 12.0)

    # Missing secondary in stack -> VALIDATION
    with pytest.raises(AppError) as e_missing:
        clips.patch_clip(engine, clip.id, {"layout_segments": [{"start": 0.0, "end": 12.0, "layout": "stack"}]},
                         settings=settings)
    assert e_missing.value.code == "VALIDATION" and e_missing.value.status == 422

    # Nonexistent secondary project -> VALIDATION
    with pytest.raises(AppError) as e_proj:
        clips.patch_clip(
            engine,
            clip.id,
            {"layout_segments": [
                {"start": 0.0, "end": 12.0, "layout": "stack",
                 "params": {"secondary": {"project_id": "tidak-ada", "start": 0.0}}},
            ]},
            settings=settings,
        )
    assert e_proj.value.code == "VALIDATION" and e_proj.value.status == 422

    # Ranged secondary project: [0, 30] and [100, 150], total duration 300
    with Session(engine, expire_on_commit=False) as s:
        sec = Project(status="ready", duration_sec=300.0, ranges=[[0.0, 30.0], [100.0, 150.0]])
        s.add(sec)
        s.commit()
    pdir = settings.data_dir / "projects" / sec.id
    pdir.mkdir(parents=True, exist_ok=True)
    meta = VideoMeta(
        source_type="youtube",
        project_id=sec.id,
        title="Secondary",
        duration=300.0,
        ranges=[
            {"index": 0, "start": 0.0, "end": 30.0, "file": "source_r0.mp4"},
            {"index": 1, "start": 100.0, "end": 150.0, "file": "source_r1.mp4"},
        ],
    )
    (pdir / "meta.json").write_text(meta.model_dump_json(), encoding="utf-8")

    # Gap, range end, outside ranges, and >= duration_sec must all fail
    for bad_start in (30.0, 50.0, 150.0, 200.0, 300.0, 350.0):
        with pytest.raises(AppError) as e_bad:
            clips.patch_clip(
                engine,
                clip.id,
                {"layout_segments": [
                    {"start": 0.0, "end": 12.0, "layout": "stack",
                     "params": {"secondary": {"project_id": sec.id, "start": bad_start}}},
                ]},
                settings=settings,
            )
        assert e_bad.value.code == "VALIDATION" and e_bad.value.status == 422, bad_start

    # Valid start with remaining range shorter than segment (27..30 = 3 s < 12 s) allowed for tpad (Spec 10.3)
    ok = clips.patch_clip(
        engine,
        clip.id,
        {"layout_segments": [
            {"start": 0.0, "end": 12.0, "layout": "stack",
             "params": {"secondary": {"project_id": sec.id, "start": 27.0}}},
        ]},
        settings=settings,
    )
    assert ok.layout_segments[0]["params"]["secondary"] == {"project_id": sec.id, "start": 27.0}


def test_normalize_platform_uploads():
    assert clips.normalize_platform_uploads(None) == {
        "tiktok": {"uploaded": False, "uploaded_at": None},
        "reels": {"uploaded": False, "uploaded_at": None},
        "shorts": {"uploaded": False, "uploaded_at": None},
    }
    assert clips.normalize_platform_uploads({"tiktok": {"uploaded": True, "uploaded_at": "2026-11-30T00:00:00+00:00"}}) == {
        "tiktok": {"uploaded": True, "uploaded_at": "2026-11-30T00:00:00+00:00"},
        "reels": {"uploaded": False, "uploaded_at": None},
        "shorts": {"uploaded": False, "uploaded_at": None},
    }


def test_ready_transitions_and_idempotency(engine, make_clip):
    clip = make_clip(status="proposed")
    out = clips.ready(engine, clip.id)
    assert out.status == "ready"
    assert _render_jobs(engine) == []

    # Idempotent when already ready (still no render job)
    out2 = clips.ready(engine, clip.id)
    assert out2.status == "ready"
    assert _render_jobs(engine) == []

    # Invalid statuses raise 409 INVALID_STATE
    for bad_status, r in (("rejected", 2), ("approved", 3), ("rendering", 4), ("rendered", 5), ("render_failed", 6)):
        c = make_clip(rank=r, status=bad_status)
        with pytest.raises(AppError) as e:
            clips.ready(engine, c.id)
        assert e.value.code == "INVALID_STATE" and e.value.status == 409


def test_render_queues_job_without_mutating_status(engine, make_clip):
    ready_clip = make_clip(rank=1, status="ready")
    out = clips.render(engine, ready_clip.id)
    assert out.status == "ready"
    assert [j.clip_id for j in _render_jobs(engine)] == [ready_clip.id]

    for valid_status, r in (("approved", 2), ("rendered", 3), ("render_failed", 4)):
        c = make_clip(rank=r, status=valid_status)
        out_c = clips.render(engine, c.id)
        assert out_c.status == valid_status

    for bad_status, r in (("proposed", 5), ("rejected", 6), ("rendering", 7)):
        c = make_clip(rank=r, status=bad_status)
        with pytest.raises(AppError) as e:
            clips.render(engine, c.id)
        assert e.value.code == "INVALID_STATE" and e.value.status == 409


def test_bulk_ready_and_render(engine, make_clip):
    p1 = make_clip(rank=1, status="proposed")
    r1 = make_clip(rank=2, status="ready")
    rej = make_clip(rank=3, status="rejected")
    out_ready = clips.bulk(engine, [p1.id, r1.id, rej.id], "ready")
    assert out_ready == {"ok": [p1.id, r1.id], "errors": {rej.id: "INVALID_STATE"}}
    assert _render_jobs(engine) == []
    assert clips.get_clip(engine, p1.id).status == "ready"

    p2 = make_clip(rank=4, status="proposed")
    ren = make_clip(rank=5, status="rendered")
    out_render = clips.bulk(engine, [p1.id, p2.id, ren.id], "render")
    assert out_render == {"ok": [p1.id, ren.id], "errors": {p2.id: "INVALID_STATE"}}
    assert sorted(j.clip_id for j in _render_jobs(engine)) == sorted([p1.id, ren.id])
    assert clips.get_clip(engine, p1.id).status == "ready"


def test_reject_below_all_and_scoped(engine, ready_project, make_clip):
    p1, _ = ready_project
    with Session(engine) as s:
        p2 = Project(status="ready")
        s.add(p2)
        s.commit()
        p2_id = p2.id

    c1_low = make_clip(rank=1, status="proposed")
    c1_high = make_clip(rank=2, status="proposed")
    c1_ready_low = make_clip(rank=3, status="ready")
    with Session(engine) as s:
        for cid, sc in ((c1_low.id, 40), (c1_high.id, 75), (c1_ready_low.id, 30)):
            row = s.get(Clip, cid)
            row.score = sc
            s.add(row)
        c2_low = Clip(project_id=p2_id, origin="ai", rank=1, score=25, status="proposed")
        s.add(c2_low)
        s.commit()
        c2_low_id = c2_low.id

    # Scoped to p1
    count1 = clips.reject_below(engine, 60, project_id=p1.id)
    assert count1 == clips.RejectBelowResult(rejected=1, skipped=0)
    assert clips.get_clip(engine, c1_low.id).status == "rejected"
    assert clips.get_clip(engine, c1_high.id).status == "proposed"
    assert clips.get_clip(engine, c1_ready_low.id).status == "ready"
    assert clips.get_clip(engine, c2_low_id).status == "proposed"

    # Global (all projects)
    count2 = clips.reject_below(engine, 60)
    assert count2 == clips.RejectBelowResult(rejected=1, skipped=0)
    assert clips.get_clip(engine, c2_low_id).status == "rejected"
    assert clips.get_clip(engine, c1_high.id).status == "proposed"


def test_update_platform_uploads(engine, make_clip):
    clip = make_clip(status="rendered")
    assert clip.needs_rerender is False

    updated = clips.update_platform_uploads(engine, clip.id, "tiktok", True)
    assert updated.needs_rerender is False
    assert updated.platform_uploads["tiktok"]["uploaded"] is True
    assert updated.platform_uploads["tiktok"]["uploaded_at"] is not None
    assert updated.platform_uploads["reels"] == {"uploaded": False, "uploaded_at": None}
    assert updated.platform_uploads["shorts"] == {"uploaded": False, "uploaded_at": None}

    cleared = clips.update_platform_uploads(engine, clip.id, "tiktok", False)
    assert cleared.needs_rerender is False
    assert cleared.platform_uploads["tiktok"] == {"uploaded": False, "uploaded_at": None}

    with pytest.raises(AppError) as e:
        clips.update_platform_uploads(engine, clip.id, "youtube", True)
    assert e.value.code == "VALIDATION" and e.value.status == 422


def _auto_face(dur=10.0, x=0.6):
    return [
        {"start": 0.0, "end": 4.0, "layout": "fit_blur", "params": {}, "piece_index": 0, "user_override": False},
        {"start": 4.0, "end": dur, "layout": "face_crop", "params": {"x": x, "zoom": 1.0}, "piece_index": 0,
         "user_override": False},
    ]


def test_apply_frame_mode_full_then_auto_restores_without_reanalysis(engine, settings, ready_project, make_clip):
    project, _ = ready_project
    a = make_clip(0.0, 10.0, layout_segments=_auto_face())
    b = make_clip(20.0, 30.0, status="approved", rank=2, layout_segments=_auto_face())
    rejected = make_clip(40.0, 50.0, status="rejected", rank=3, layout_segments=_auto_face())
    rendered = make_clip(50.0, 60.0, status="rendered", rank=4, layout_segments=_auto_face())

    out = clips.apply_frame_mode(engine, project.id, "full", settings=settings)
    assert (out["updated"], out["skipped"]) == (2, 0)
    assert out["project"].frame_mode == "full"
    with Session(engine) as s:
        got_a = s.get(Clip, a.id)
        assert [(g["layout"], g["user_override"]) for g in got_a.layout_segments] == [("fit_blur", True)]
        assert got_a.layout_segments[0]["end"] == 10.0
        assert got_a.auto_layout_segments is not None
        assert s.get(Clip, b.id).layout_segments[0]["layout"] == "fit_blur"
        # Rejected and already-rendered clips are not touched (no surprise re-render).
        assert s.get(Clip, rejected.id).layout_segments[1]["layout"] == "face_crop"
        assert s.get(Clip, rendered.id).layout_segments[1]["layout"] == "face_crop"

    back = clips.apply_frame_mode(engine, project.id, "auto", settings=settings)
    assert back["updated"] == 2
    with Session(engine) as s:
        got_a = s.get(Clip, a.id)
        assert [g["layout"] for g in got_a.layout_segments] == ["fit_blur", "face_crop"]
        assert not any(g["user_override"] for g in got_a.layout_segments)
        assert got_a.auto_layout_segments is None


def test_apply_frame_mode_face_uses_detected_face_and_skips_clips_without_faces(engine, settings, ready_project,
                                                                               make_clip):
    project, _ = ready_project
    with_face = make_clip(0.0, 10.0, layout_segments=_auto_face(x=0.3))
    no_face = make_clip(20.0, 30.0, rank=2)  # fixture default: fit_blur only, no face found

    out = clips.apply_frame_mode(engine, project.id, "face", settings=settings)
    assert (out["updated"], out["skipped"]) == (1, 1)
    with Session(engine) as s:
        segs = s.get(Clip, with_face.id).layout_segments
        assert [(g["layout"], g["params"]["x"], g["user_override"]) for g in segs] == [("face_crop", 0.3, True)]
        assert s.get(Clip, no_face.id).layout_segments[0]["layout"] == "fit_blur"


def test_apply_frame_mode_rejects_unknown_mode(engine, settings, ready_project):
    project, _ = ready_project
    with pytest.raises(AppError) as e:
        clips.apply_frame_mode(engine, project.id, "bogus", settings=settings)
    assert e.value.code == "VALIDATION"


def test_patch_hook_free_text_marks_edited(engine, settings, make_clip):
    c = make_clip(0.0, 10.0, hook_text="A", hook_options=["A", "B"])
    updated = clips.patch_clip(engine, c.id, {"hook_text": "Tulisan saya"}, settings=settings)
    assert "hook_text" in updated.edited_fields


def test_patch_hook_ai_option_unmarks_edited(engine, settings, make_clip):
    c = make_clip(0.0, 10.0, hook_text="A", hook_options=["A", "B"])
    clips.patch_clip(engine, c.id, {"hook_text": "Tulisan saya"}, settings=settings)
    updated = clips.patch_clip(engine, c.id, {"hook_text": " B "}, settings=settings)
    assert "hook_text" not in updated.edited_fields


def test_patch_hook_empty_counts_as_edited(engine, settings, make_clip):
    c = make_clip(0.0, 10.0, hook_text="A", hook_options=["A", "B"])
    updated = clips.patch_clip(engine, c.id, {"hook_text": ""}, settings=settings)
    assert "hook_text" in updated.edited_fields


def test_patch_caption_field_marks_only_changed(engine, settings, make_clip):
    c = make_clip(
        0.0,
        10.0,
        captions={"tiktok": {"title": "Lama", "caption": "Isi", "hashtags": ["#satu"]}},
    )
    updated = clips.patch_clip(
        engine,
        c.id,
        {"captions": {"tiktok": {"title": "Baru", "caption": "Isi", "hashtags": ["#satu"]}}},
        settings=settings,
    )
    assert updated.edited_fields == ["captions.tiktok.title"]


def test_patch_caption_empty_releases_field(engine, settings, make_clip):
    c = make_clip(
        0.0,
        10.0,
        captions={"tiktok": {"title": "Lama", "caption": "Isi", "hashtags": ["#satu"]}},
    )
    clips.patch_clip(
        engine,
        c.id,
        {"captions": {"tiktok": {"title": "Baru", "hashtags": ["#dua"]}}},
        settings=settings,
    )
    updated = clips.patch_clip(
        engine,
        c.id,
        {"captions": {"tiktok": {"title": "", "hashtags": []}}},
        settings=settings,
    )
    assert updated.edited_fields == []


def test_patch_pieces_sets_materials_pieces_when_null(engine, settings, ready_project, make_clip):
    from app.api.schemas import ClipOut
    from app.services import clip_versions

    project, _ = ready_project
    c = make_clip(0.0, 10.0)
    old_pieces = list(c.pieces)
    updated = clips.patch_clip(
        engine,
        c.id,
        {"pieces": [{"project_id": project.id, "start": 1.0, "end": 10.0}]},
        settings=settings,
    )
    assert updated.materials_pieces == old_pieces
    assert ClipOut.model_validate({**updated.model_dump(), "group": clip_versions.read_groups(engine, [updated])[updated.id]}).materials_stale is True


def test_patch_pieces_back_to_original_clears_stale(engine, settings, ready_project, make_clip):
    from app.api.schemas import ClipOut
    from app.services import clip_versions

    project, _ = ready_project
    c = make_clip(0.0, 10.0)
    old_pieces = list(c.pieces)
    clips.patch_clip(
        engine,
        c.id,
        {"pieces": [{"project_id": project.id, "start": 1.0, "end": 10.0}]},
        settings=settings,
    )
    reverted = clips.patch_clip(engine, c.id, {"pieces": old_pieces}, settings=settings)
    assert ClipOut.model_validate({**reverted.model_dump(), "group": clip_versions.read_groups(engine, [reverted])[reverted.id]}).materials_stale is False


def test_patch_does_not_accept_materials_fields(engine, settings, make_clip):
    c = make_clip(0.0, 10.0)
    for field in ("edited_fields", "materials_status", "materials_error", "materials_pieces"):
        with pytest.raises(AppError) as e:
            clips.patch_clip(engine, c.id, {field: []}, settings=settings)
        assert e.value.code == "VALIDATION"


def test_patch_subtitles_syncs_words(engine, settings, make_clip):
    c = make_clip(0.0, 10.0)
    subs = [dict(s) for s in c.subtitles]
    first = dict(subs[0])
    old_words = [dict(w) for w in first["words"]]
    assert len(old_words) >= 2
    tokens = first["text"].split()
    tokens[0] = "KOREKSI"
    first["text"] = " ".join(tokens)
    subs[0] = first

    out = clips.patch_clip(engine, c.id, {"subtitles": subs}, settings=settings)
    updated_first = out.subtitles[0]
    assert updated_first["edited"] is True
    assert updated_first["words"][0]["w"] == "KOREKSI"
    assert updated_first["words"][0]["start"] == pytest.approx(old_words[0]["start"])
    assert updated_first["words"][0]["end"] == pytest.approx(old_words[0]["end"])
    assert all(not w.get("approx", False) for w in updated_first["words"])


def test_patch_subtitles_marks_edited_fields(engine, settings, make_clip):
    c = make_clip(0.0, 10.0)
    identical = [dict(s) for s in c.subtitles]
    same = clips.patch_clip(engine, c.id, {"subtitles": identical}, settings=settings)
    assert "subtitles" not in (same.edited_fields or [])

    subs = [dict(s) for s in c.subtitles]
    subs[0] = {**subs[0], "text": "Teks baru"}
    changed = clips.patch_clip(engine, c.id, {"subtitles": subs}, settings=settings)
    assert "subtitles" in (changed.edited_fields or [])


def test_trim_without_subtitles_does_not_mark_subtitles_edited(engine, settings, ready_project, make_clip):
    project, _ = ready_project
    c = make_clip(10.0, 20.0)
    out = clips.patch_clip(
        engine,
        c.id,
        {"pieces": [{"project_id": project.id, "start": 11.0, "end": 23.0}]},
        settings=settings,
    )
    assert out.subtitles != c.subtitles  # the trim re-timed the lines
    assert "subtitles" not in (out.edited_fields or [])


def test_deleted_line_stays_deleted_after_extending_end(engine, settings, ready_project, make_clip):
    project, _ = ready_project
    c = make_clip(10.0, 20.0)
    assert len(c.subtitles) >= 3
    deleted = dict(c.subtitles[1])
    remaining = [dict(s) for i, s in enumerate(c.subtitles) if i != 1]
    clips.patch_clip(engine, c.id, {"subtitles": remaining}, settings=settings)

    out = clips.patch_clip(
        engine,
        c.id,
        {"pieces": [{"project_id": project.id, "start": 10.0, "end": 23.0}]},
        settings=settings,
    )
    assert not any(
        abs(s["start"] - deleted["start"]) < 0.05 and abs(s["end"] - deleted["end"]) < 0.05
        for s in out.subtitles
    )
    assert any(s["start"] >= 10.0 - 0.05 for s in out.subtitles)


def test_shortened_line_gap_not_refilled(engine, settings, ready_project, make_clip):
    project, _ = ready_project
    c = make_clip(10.0, 20.0)
    subs = [dict(s) for s in c.subtitles]
    assert len(subs) >= 2
    orig_end = subs[0]["end"]
    subs[0]["end"] = round(subs[0]["start"] + 0.5, 3)
    assert subs[0]["end"] < orig_end - 0.2
    clips.patch_clip(engine, c.id, {"subtitles": subs}, settings=settings)

    out = clips.patch_clip(
        engine,
        c.id,
        {"pieces": [{"project_id": project.id, "start": 8.0, "end": 20.0}]},
        settings=settings,
    )
    # Shifted by +2.0s; the gap after line 0 should remain empty (no line inserted between shifted end and next line)
    shifted_end = round(subs[0]["end"] + 2.0, 3)
    next_start = round(subs[1]["start"] + 2.0, 3)
    assert not any(s["start"] >= shifted_end - 0.01 and s["end"] <= next_start + 0.01 for s in out.subtitles)


def test_line_animation_survives_patch_and_renumber(engine, settings, make_clip):
    c = make_clip(10.0, 20.0)
    subs = [dict(s) for s in c.subtitles]
    assert len(subs) >= 2
    subs[0]["animation"] = {"mode": "active", "type": "zoom"}
    out = clips.patch_clip(engine, c.id, {"subtitles": subs}, settings=settings)
    assert out.subtitles[0]["animation"] == {"mode": "active", "type": "zoom"}
    assert out.subtitles[1]["animation"] is None

    renumbered = clips._renumber(list(reversed(out.subtitles)))
    assert renumbered[0]["id"] == 0
    assert renumbered[0]["animation"] == {"mode": "active", "type": "zoom"}
    assert renumbered[1]["animation"] is None


def test_label_animation_invalid_rejected(engine, settings, make_clip):
    c = make_clip(10.0, 20.0)
    with pytest.raises(clips.AppError) as exc:
        clips.patch_clip(
            engine,
            c.id,
            {
                "overlays": [
                    {
                        "id": "ov1",
                        "type": "label",
                        "start": 0.0,
                        "end": 2.0,
                        "x": 0.5,
                        "y": 0.5,
                        "text": "Halo",
                        "style": {"animation": {"in": "spin", "out": "none"}},
                    }
                ]
            },
            settings=settings,
        )
    assert exc.value.code == "VALIDATION"


def test_style_override_does_not_pin_new_defaults(engine, settings, ready_project, make_clip):
    from sqlalchemy.orm import Session
    from app.db.tables import Project

    project, _ = ready_project
    # Simulate a pre-V15a project.style in DB without animation keys
    with Session(engine) as s:
        p = s.get(Project, project.id)
        old_style = {k: v for k, v in p.style.items()}
        old_style["subtitle"] = {k: v for k, v in old_style["subtitle"].items() if k != "animation"}
        old_style["hook"] = {k: v for k, v in old_style["hook"].items() if k != "animation"}
        p.style = old_style
        s.add(p)
        s.commit()

    c = make_clip(10.0, 20.0)
    out = clips.patch_clip(engine, c.id, {"style_override": {"subtitle": {"size": 90}}}, settings=settings)
    assert out.style_override == {"subtitle": {"size": 90}}


def test_style_override_empty_stays_empty(engine, settings, ready_project, make_clip):
    from sqlalchemy.orm import Session
    from app.db.tables import Project

    project, _ = ready_project
    with Session(engine) as s:
        p = s.get(Project, project.id)
        old_style = {k: v for k, v in p.style.items()}
        old_style["subtitle"] = {k: v for k, v in old_style["subtitle"].items() if k != "animation"}
        old_style["hook"] = {k: v for k, v in old_style["hook"].items() if k != "animation"}
        p.style = old_style
        s.add(p)
        s.commit()

    c = make_clip(10.0, 20.0)
    out = clips.patch_clip(engine, c.id, {"style_override": {}}, settings=settings)
    assert out.style_override == {}


def test_patch_keeps_segment_color(engine, settings, make_clip):
    c = make_clip(0.0, 10.0)
    custom = {"mode": "custom", "brightness": 5, "contrast": 0, "saturation": 10, "temperature": 40}
    segs = [
        {"start": 0.0, "end": 5.0, "layout": "fit_blur", "params": {}, "piece_index": 0, "user_override": False, "color": custom},
        {"start": 5.0, "end": 10.0, "layout": "fit_blur", "params": {}, "piece_index": 0, "user_override": False, "color": {"mode": "none"}},
    ]
    out = clips.patch_clip(engine, c.id, {"layout_segments": segs}, settings=settings)
    got = clips.get_clip(engine, c.id)
    assert got.layout_segments[0]["color"] == custom
    assert got.layout_segments[1]["color"] == {"mode": "none"}


def test_color_survives_piece_change(engine, settings, ready_project, make_clip):
    project, _ = ready_project
    c = make_clip(10.0, 20.0)
    custom = {"mode": "custom", "brightness": 0, "contrast": 15, "saturation": -100, "temperature": 0}
    clips.patch_clip(
        engine,
        c.id,
        {"layout_segments": [{"start": 0.0, "end": 10.0, "layout": "fit_blur", "params": {}, "piece_index": 0, "user_override": False, "color": custom}]},
        settings=settings,
    )
    out = clips.patch_clip(
        engine,
        c.id,
        {"pieces": [{"project_id": project.id, "start": 8.0, "end": 22.0}]},
        settings=settings,
    )
    assert out.layout_segments[0]["color"] == custom


def test_color_edit_keeps_auto_snapshot_and_override(engine, settings, make_clip):
    c = make_clip(0.0, 10.0, layout_segments=_auto_face())
    custom = {"mode": "custom", "brightness": 10, "contrast": -35, "saturation": -30, "temperature": 10}
    # Color change on auto segment must keep user_override=False and auto_layout_segments=None
    auto_colored = [
        {**_auto_face()[0], "color": custom},
        _auto_face()[1],
    ]
    out1 = clips.patch_clip(engine, c.id, {"layout_segments": auto_colored}, settings=settings)
    assert [s["user_override"] for s in out1.layout_segments] == [False, False]
    assert out1.auto_layout_segments is None

    # After manual layout override creates snapshot, editing color keeps snapshot intact
    manual = [{"start": 0.0, "end": 10.0, "layout": "fit_blur", "params": {}, "piece_index": 0, "user_override": True}]
    out2 = clips.patch_clip(engine, c.id, {"layout_segments": manual}, settings=settings)
    snap = list(out2.auto_layout_segments)
    out3 = clips.patch_clip(
        engine,
        c.id,
        {"layout_segments": [{**manual[0], "color": {"mode": "none"}}]},
        settings=settings,
    )
    assert out3.auto_layout_segments == snap
    assert out3.layout_segments[0]["color"] == {"mode": "none"}


def test_auto_snapshot_strips_color(engine, settings, make_clip):
    c = make_clip(0.0, 10.0, layout_segments=_auto_face())
    custom = {"mode": "custom", "brightness": 5, "contrast": 0, "saturation": 10, "temperature": 40}
    clips.patch_clip(
        engine,
        c.id,
        {"layout_segments": [{**_auto_face()[0], "color": custom}, _auto_face()[1]]},
        settings=settings,
    )
    over = clips.patch_clip(
        engine,
        c.id,
        {"layout_segments": [{"start": 0.0, "end": 10.0, "layout": "fit_blur", "params": {}, "piece_index": 0, "user_override": True}]},
        settings=settings,
    )
    assert over.auto_layout_segments is not None
    assert all("color" not in seg for seg in over.auto_layout_segments)


def test_frame_mode_resets_color(engine, settings, ready_project, make_clip):
    project, _ = ready_project
    custom = {"mode": "custom", "brightness": 5, "contrast": 0, "saturation": 10, "temperature": 40}
    c = make_clip(0.0, 10.0, layout_segments=[
        {**_auto_face()[0], "color": custom},
        _auto_face()[1],
    ])
    clips.apply_frame_mode(engine, project.id, "full", settings=settings)
    got_full = clips.get_clip(engine, c.id)
    assert all("color" not in seg for seg in got_full.layout_segments)

    # Restore auto: color must stay absent
    clips.patch_clip(
        engine,
        c.id,
        {"layout_segments": [{**got_full.layout_segments[0], "color": {"mode": "none"}}]},
        settings=settings,
    )
    clips.apply_frame_mode(engine, project.id, "auto", settings=settings)
    got_auto = clips.get_clip(engine, c.id)
    assert all("color" not in seg for seg in got_auto.layout_segments)

    # Also test auto mode resetting color on a clip without user_override
    clips.patch_clip(
        engine,
        c.id,
        {"layout_segments": [{**got_auto.layout_segments[0], "color": custom}, got_auto.layout_segments[1]]},
        settings=settings,
    )
    clips.apply_frame_mode(engine, project.id, "auto", settings=settings)
    got_auto2 = clips.get_clip(engine, c.id)
    assert all("color" not in seg for seg in got_auto2.layout_segments)


def test_clip_zero_filter_overrides_project(engine, settings, ready_project, make_clip):
    from app.domain.style import effective_style
    from app.services import styles

    project, _ = ready_project
    warm = {"brightness": 5, "contrast": 0, "saturation": 10, "temperature": 40}
    styles.set_project_style(engine, project.id, {"color_filter": warm})
    zero = {"brightness": 0, "contrast": 0, "saturation": 0, "temperature": 0}
    c = make_clip(0.0, 10.0)
    out = clips.patch_clip(engine, c.id, {"style_override": {"color_filter": zero}}, settings=settings)
    assert out.style_override == {"color_filter": {"brightness": 0, "saturation": 0, "temperature": 0}}
    with Session(engine) as s:
        p = s.get(Project, project.id)
        eff = effective_style(p.style, out.style_override)
    assert eff["color_filter"] == zero

    dramatic = {"brightness": -10, "contrast": 40, "saturation": -25, "temperature": -10}
    styles.set_project_style(engine, project.id, {"color_filter": dramatic})
    out2 = clips.patch_clip(engine, c.id, {"style_override": {"color_filter": zero}}, settings=settings)
    assert out2.style_override == {"color_filter": zero}
    with Session(engine) as s:
        p = s.get(Project, project.id)
        assert effective_style(p.style, out2.style_override)["color_filter"] == zero


def test_template_carries_color_filter(engine, settings, make_clip):
    from app.domain.style import effective_style
    from app.services import styles

    warm = {"brightness": 5, "contrast": 0, "saturation": 10, "temperature": 40}
    c1 = make_clip(0.0, 10.0)
    clips.patch_clip(engine, c1.id, {"style_override": {"color_filter": warm}}, settings=settings)
    tpl = styles.save_clip_as_template(engine, c1.id, "Templat Hangat")
    assert tpl.style["color_filter"] == warm

    c2 = make_clip(12.0, 22.0, rank=2)
    out = clips.patch_clip(engine, c2.id, {"style_override": tpl.style}, settings=settings)
    with Session(engine) as s:
        p = s.get(Project, c2.project_id)
        eff = effective_style(p.style, out.style_override)
    assert eff["color_filter"] == warm


def test_legacy_overlays_round_trip_unchanged(engine, settings, make_clip):
    from app.services.preview import preview_key, preview_window

    legacy = [
        {"id": "l1", "type": "label", "start": 0.0, "end": 2.0, "x": 0.5, "y": 0.3, "rotation": 0.0, "text": "Hai", "emoji": None, "style": {}},
        {"id": "a1", "type": "arrow", "start": 1.0, "end": 3.0, "x": 0.4, "y": 0.4, "rotation": -15.0, "text": None, "emoji": None, "style": {"size": 160}},
        {"id": "e1", "type": "emoji", "start": 2.0, "end": 4.0, "x": 0.6, "y": 0.5, "rotation": 25.0, "text": None, "emoji": "🔥", "style": {"size": 180}},
    ]
    c = make_clip(0.0, 10.0)
    patched = clips.patch_clip(engine, c.id, {"overlays": legacy}, settings=settings)
    assert patched.overlays == legacy
    with Session(engine) as s:
        db_clip = s.get(Clip, c.id)
        db_clip.status = "rendered"
        db_clip.needs_rerender = False
        s.add(db_clip)
        s.commit()
        win = preview_window(0.0, 10.0)
        key_before = preview_key(db_clip, s, settings, win)

    repatched = clips.patch_clip(engine, c.id, {"overlays": legacy}, settings=settings)
    assert repatched.overlays == legacy
    assert all("source" not in o for o in repatched.overlays)
    assert repatched.needs_rerender is False
    with Session(engine) as s:
        key_after = preview_key(s.get(Clip, c.id), s, settings, win)
    assert key_after == key_before


def test_patch_keeps_shape_and_sticker(engine, settings, make_clip):
    from app.db.tables import Asset

    with Session(engine) as s:
        s.add(Asset(id="img1", type="image", path="assets/img1.png", width=800, height=1200, name="foto.png"))
        s.commit()

    items = [
        {
            "id": "sh1",
            "type": "shape",
            "start": 0.5,
            "end": 3.5,
            "x": 0.5,
            "y": 0.5,
            "rotation": 15.0,
            "style": {
                "shape": "rect",
                "w": 400,
                "h": 260,
                "fill": None,
                "outline_color": "#FF3B3B",
                "outline_width": 10,
                "opacity": 0.8,
                "animation": {"in": "pop", "out": "fade"},
            },
        },
        {
            "id": "st1",
            "type": "sticker",
            "start": 1.0,
            "end": 4.0,
            "x": 0.3,
            "y": 0.6,
            "rotation": -10.0,
            "source": {"kind": "asset", "asset_id": "img1", "aspect": 0.666667},
            "style": {"size": 480, "opacity": 0.9, "animation": {"in": "slide_left", "out": "none"}},
        },
    ]
    c = make_clip(0.0, 10.0)
    out = clips.patch_clip(engine, c.id, {"overlays": items}, settings=settings)
    got = clips.get_clip(engine, c.id)
    assert got.overlays == out.overlays
    assert got.overlays[0]["style"]["shape"] == "rect"
    assert got.overlays[1]["source"] == {"kind": "asset", "asset_id": "img1", "aspect": 0.666667}


def test_shape_survives_piece_change(engine, settings, make_clip):
    c = make_clip(10.0, 20.0)
    pid = c.project_id
    items = [
        {
            "id": "sh1",
            "type": "shape",
            "start": 2.0,
            "end": 6.0,
            "x": 0.5,
            "y": 0.5,
            "rotation": 0.0,
            "style": {
                "shape": "check",
                "w": 220,
                "h": 180,
                "fill": "#22C55E",
                "outline_color": "#FFFFFF",
                "outline_width": 6,
                "opacity": 1.0,
                "animation": None,
            },
        },
        {
            "id": "st1",
            "type": "sticker",
            "start": 3.0,
            "end": 7.0,
            "x": 0.4,
            "y": 0.4,
            "rotation": 0.0,
            "source": {"kind": "emoji", "emoji": "🔥"},
            "style": {"size": 160, "opacity": 1.0, "animation": None},
        },
    ]
    clips.patch_clip(engine, c.id, {"overlays": items}, settings=settings)
    out = clips.patch_clip(engine, c.id, {"pieces": [{"project_id": pid, "start": 11.0, "end": 19.0}]}, settings=settings)
    assert len(out.overlays) == 2
    assert out.overlays[0]["start"] == 1.0 and out.overlays[0]["end"] == 5.0
    assert out.overlays[0]["style"]["shape"] == "check"
    assert out.overlays[1]["start"] == 2.0 and out.overlays[1]["end"] == 6.0
    assert out.overlays[1]["source"] == {"kind": "emoji", "emoji": "🔥"}


def test_overlay_caps_rejected(engine, settings, make_clip):
    c = make_clip(0.0, 10.0)
    stickers_20 = [
        {
            "id": f"st{i}",
            "type": "sticker",
            "start": 0.0,
            "end": 1.0,
            "x": 0.5,
            "y": 0.5,
            "source": {"kind": "emoji", "emoji": "🔥"},
            "style": {"size": 160, "opacity": 1.0},
        }
        for i in range(20)
    ]
    ok_st = clips.patch_clip(engine, c.id, {"overlays": stickers_20}, settings=settings)
    assert len(ok_st.overlays) == 20

    stickers_21 = stickers_20 + [{**stickers_20[0], "id": "st20"}]
    with pytest.raises(clips.AppError) as exc1:
        clips.patch_clip(engine, c.id, {"overlays": stickers_21}, settings=settings)
    assert exc1.value.code == "VALIDATION" and exc1.value.status == 422
    assert exc1.value.message == "Batas 20 stiker per klip."

    mixed_21 = stickers_20[:19] + [
        {"id": f"em{i}", "type": "emoji", "start": 0.0, "end": 1.0, "x": 0.5, "y": 0.5, "emoji": "🔥"}
        for i in range(2)
    ]
    with pytest.raises(clips.AppError) as exc2:
        clips.patch_clip(engine, c.id, {"overlays": mixed_21}, settings=settings)
    assert exc2.value.code == "VALIDATION" and exc2.value.status == 422
    assert exc2.value.message == "Batas 20 stiker per klip."

    shapes_30 = [
        {
            "id": f"sh{i}",
            "type": "shape",
            "start": 0.0,
            "end": 1.0,
            "x": 0.5,
            "y": 0.5,
            "style": {
                "shape": "rect",
                "w": 100,
                "h": 100,
                "fill": None,
                "outline_color": "#FF3B3B",
                "outline_width": 4,
                "opacity": 1.0,
            },
        }
        for i in range(30)
    ]
    ok_sh = clips.patch_clip(engine, c.id, {"overlays": shapes_30}, settings=settings)
    assert len(ok_sh.overlays) == 30

    shapes_31 = shapes_30 + [{**shapes_30[0], "id": "sh30"}]
    with pytest.raises(clips.AppError) as exc3:
        clips.patch_clip(engine, c.id, {"overlays": shapes_31}, settings=settings)
    assert exc3.value.code == "VALIDATION" and exc3.value.status == 422
    assert exc3.value.message == "Batas 30 bentuk per klip."

    mixed_shapes_31 = shapes_30[:29] + [
        {"id": f"ar{i}", "type": "arrow", "start": 0.0, "end": 1.0, "x": 0.5, "y": 0.5, "style": {"size": 160}}
        for i in range(2)
    ]
    with pytest.raises(clips.AppError) as exc4:
        clips.patch_clip(engine, c.id, {"overlays": mixed_shapes_31}, settings=settings)
    assert exc4.value.code == "VALIDATION" and exc4.value.status == 422
    assert exc4.value.message == "Batas 30 bentuk per klip."


def test_patch_rejects_missing_or_logo_asset(engine, settings, make_clip):
    from app.db.tables import Asset

    with Session(engine) as s:
        s.add(Asset(id="logo1", type="logo", path="assets/logo1.png"))
        s.commit()

    c = make_clip(0.0, 10.0)
    for aid in ("missing-asset", "logo1"):
        with pytest.raises(clips.AppError) as exc:
            clips.patch_clip(
                engine,
                c.id,
                {
                    "overlays": [
                        {
                            "id": "st1",
                            "type": "sticker",
                            "start": 0.0,
                            "end": 2.0,
                            "x": 0.5,
                            "y": 0.5,
                            "source": {"kind": "asset", "asset_id": aid, "aspect": 1.0},
                            "style": {"size": 200, "opacity": 1.0},
                        }
                    ]
                },
                settings=settings,
            )
        assert exc.value.code == "VALIDATION" and exc.value.status == 422
        assert exc.value.message == "Gambar stiker tidak ditemukan; hapus atau ganti unsurnya"


def test_patch_accepts_hidden_asset(engine, settings, make_clip):
    from datetime import datetime, timezone
    from app.db.tables import Asset

    with Session(engine) as s:
        s.add(
            Asset(
                id="img-hidden",
                type="image",
                path="assets/img-hidden.png",
                width=400,
                height=400,
                name="hidden.png",
                hidden_at=datetime.now(timezone.utc),
            )
        )
        s.commit()

    c = make_clip(0.0, 10.0)
    out = clips.patch_clip(
        engine,
        c.id,
        {
            "overlays": [
                {
                    "id": "st1",
                    "type": "sticker",
                    "start": 0.0,
                    "end": 2.0,
                    "x": 0.5,
                    "y": 0.5,
                    "source": {"kind": "asset", "asset_id": "img-hidden", "aspect": 1.0},
                    "style": {"size": 200, "opacity": 1.0},
                }
            ]
        },
        settings=settings,
    )
    assert out.overlays[0]["source"]["asset_id"] == "img-hidden"


def _zoom(id="z1", start=1.0, end=3.0, scale=1.3, x=0.5, y=0.5, motion="smooth"):
    return {"id": id, "type": "zoom", "start": start, "end": end, "scale": scale, "x": x, "y": y, "motion": motion}


@pytest.mark.parametrize(
    "bad_effects,expected_msg",
    [
        ([_zoom(scale=1.05)], None),
        ([_zoom(scale=2.1)], None),
        ([_zoom(x=-0.1)], None),
        ([_zoom(motion="bounce")], None),
        ([_zoom(start=1.0, end=1.1)], None),
        ([_zoom(id="a", start=1.0, end=3.0), _zoom(id="b", start=2.5, end=4.0)], "Blok zoom tidak boleh bertumpuk."),
        ([_zoom(id=f"z{i}", start=i * 0.3, end=i * 0.3 + 0.25) for i in range(31)], "Batas 30 zoom per klip."),
        ([{**_zoom(), "extra": 1}], None),
    ],
)
def test_effects_validation_422(engine, settings, make_clip, bad_effects, expected_msg):
    c = make_clip(0.0, 20.0)
    with pytest.raises(clips.AppError) as exc:
        clips.patch_clip(engine, c.id, {"effects": bad_effects}, settings=settings)
    assert exc.value.code == "VALIDATION" and exc.value.status == 422
    if expected_msg is not None:
        assert exc.value.message == expected_msg


def test_effects_patch_round_trip(engine, settings, make_clip):
    c = make_clip(0.0, 10.0)
    eff = [
        _zoom(id="z2", start=5.0, end=7.0, scale=1.5, x=0.25, y=0.75, motion="instant"),
        _zoom(id="z1", start=1.0, end=3.0, scale=1.3, x=0.5, y=0.5, motion="smooth"),
    ]
    out = clips.patch_clip(engine, c.id, {"effects": eff}, settings=settings)
    assert [e["id"] for e in out.effects] == ["z1", "z2"]
    got = clips.get_clip(engine, c.id)
    assert got.effects == out.effects


def test_effects_remapped_on_piece_trim(engine, settings, make_clip):
    c = make_clip(10.0, 22.0)
    pid = c.project_id
    eff = [
        _zoom(id="z1", start=1.0, end=3.0),
        _zoom(id="z2", start=5.0, end=8.0),
        _zoom(id="z3", start=11.0, end=11.5),
    ]
    clips.patch_clip(engine, c.id, {"effects": eff}, settings=settings)
    # Trim start by +1s (10->11) and drop middle [14, 16]: pieces [11, 14], [16, 22]
    # z1: source 11..13 -> out 0..2
    # z2: source 15..18 -> kept part 16..18 -> out 3..5
    # z3: source 21..21.5 -> out 8..8.5
    out = clips.patch_clip(
        engine,
        c.id,
        {
            "pieces": [
                {"project_id": pid, "start": 11.0, "end": 14.0},
                {"project_id": pid, "start": 16.0, "end": 22.0},
            ]
        },
        settings=settings,
    )
    assert [(e["id"], e["start"], e["end"]) for e in out.effects] == [
        ("z1", 0.0, 2.0),
        ("z2", 3.0, 5.0),
        ("z3", 8.0, 8.5),
    ]


def test_effects_mark_needs_rerender(engine, settings, make_clip):
    c = make_clip(0.0, 10.0, status="rendered")
    out = clips.patch_clip(engine, c.id, {"effects": [_zoom()]}, settings=settings)
    assert out.needs_rerender is True


def test_old_clip_round_trip_no_transition_key(engine, settings, make_clip):
    from app.services.preview import preview_key, preview_window

    segs = [
        {"start": 0.0, "end": 5.0, "layout": "fit_blur", "params": {"y": 0.0, "scale": 1.0}, "piece_index": 0, "user_override": False},
        {"start": 5.0, "end": 10.0, "layout": "face_crop", "params": {"x": 0.5, "zoom": 1.0}, "piece_index": 0, "user_override": False},
    ]
    c = make_clip(0.0, 10.0, layout_segments=segs, status="rendered")
    with Session(engine) as s:
        win = preview_window(0.0, 10.0)
        key_before = preview_key(s.get(Clip, c.id), s, settings, win)

    out = clips.patch_clip(engine, c.id, {"layout_segments": segs}, settings=settings)
    assert out.layout_segments == segs
    assert all("transition" not in seg for seg in out.layout_segments)
    assert out.needs_rerender is False
    with Session(engine) as s:
        key_after = preview_key(s.get(Clip, c.id), s, settings, win)
    assert key_after == key_before


def test_patch_without_transition_keys_carries_old(engine, settings, make_clip):
    c = make_clip(0.0, 10.0)
    with_tr = [
        _seg(0.0, 5.0, "fit_blur", params={"y": 0.0, "scale": 1.0}),
        {**_seg(5.0, 10.0, "face_crop", params={"x": 0.5, "zoom": 1.0}), "transition": {"type": "dip_black", "duration": 0.4}},
    ]
    clips.patch_clip(engine, c.id, {"layout_segments": with_tr}, settings=settings)
    # PATCH layout_segments without any "transition" key -> server preserves old transition at 5.0
    no_key = [
        _seg(0.0, 5.0, "face_crop", params={"x": 0.4, "zoom": 1.0}),
        _seg(5.0, 10.0, "fit_blur", params={"y": 0.0, "scale": 1.0}),
    ]
    out = clips.patch_clip(engine, c.id, {"layout_segments": no_key}, settings=settings)
    assert out.layout_segments[1]["transition"] == {"type": "dip_black", "duration": 0.4}


def test_explicit_null_removes_transition(engine, settings, make_clip):
    c = make_clip(0.0, 10.0)
    with_tr = [
        _seg(0.0, 5.0, "fit_blur", params={"y": 0.0, "scale": 1.0}),
        {**_seg(5.0, 10.0, "fit_blur", params={"y": 0.0, "scale": 1.0}), "transition": {"type": "dip_black", "duration": 0.4}},
    ]
    clips.patch_clip(engine, c.id, {"layout_segments": with_tr}, settings=settings)
    explicit_null = [
        _seg(0.0, 5.0, "fit_blur", params={"y": 0.0, "scale": 1.0}),
        {**_seg(5.0, 10.0, "fit_blur", params={"y": 0.0, "scale": 1.0}), "transition": None},
    ]
    out = clips.patch_clip(engine, c.id, {"layout_segments": explicit_null}, settings=settings)
    assert "transition" not in out.layout_segments[1]


def test_whole_clip_single_segment_carries_piece_join_transitions(engine, settings, ready_project):
    proj, _ = ready_project
    with Session(engine, expire_on_commit=False) as s:
        c = Clip(
            project_id=proj.id,
            origin="ai",
            rank=1,
            score=70,
            pieces=[
                {"project_id": proj.id, "start": 0.0, "end": 5.0},
                {"project_id": proj.id, "start": 10.0, "end": 15.0},
            ],
            layout_segments=[
                _seg(0.0, 5.0, "face_crop", piece_index=0, params={"x": 0.5, "zoom": 1.0}),
                {**_seg(5.0, 10.0, "fit_blur", piece_index=1, params={"y": 0.0, "scale": 1.0}), "transition": {"type": "flash", "duration": 0.2}},
            ],
            subtitles=[],
        )
        s.add(c)
        s.commit()

    single = [{"start": 0.0, "end": 10.0, "layout": "fit_blur", "params": {}, "piece_index": 0, "user_override": True}]
    out = clips.patch_clip(engine, c.id, {"layout_segments": single}, settings=settings)
    assert len(out.layout_segments) == 2
    assert out.layout_segments[1]["transition"] == {"type": "flash", "duration": 0.2}


def test_apply_frame_mode_keeps_transitions(engine, settings, ready_project):
    proj, _ = ready_project
    with Session(engine, expire_on_commit=False) as s:
        c = Clip(
            project_id=proj.id,
            origin="ai",
            rank=1,
            score=70,
            pieces=[
                {"project_id": proj.id, "start": 0.0, "end": 5.0},
                {"project_id": proj.id, "start": 10.0, "end": 15.0},
            ],
            layout_segments=[
                _seg(0.0, 5.0, "face_crop", piece_index=0, params={"x": 0.5, "zoom": 1.0}),
                {**_seg(5.0, 10.0, "face_crop", piece_index=1, params={"x": 0.5, "zoom": 1.0}), "transition": {"type": "dip_white", "duration": 0.4}},
            ],
            subtitles=[],
        )
        s.add(c)
        s.commit()
    clips.apply_frame_mode(engine, proj.id, "full", settings=settings)
    got = clips.get_clip(engine, c.id)
    assert got.layout_segments[1]["transition"] == {"type": "dip_white", "duration": 0.4}
    clips.apply_frame_mode(engine, proj.id, "auto", settings=settings)
    got2 = clips.get_clip(engine, c.id)
    assert got2.layout_segments[1]["transition"] == {"type": "dip_white", "duration": 0.4}


def test_auto_snapshot_strips_transition(engine, settings, make_clip):
    segs = [
        _seg(0.0, 5.0, "face_crop", params={"x": 0.5, "zoom": 1.0}),
        {**_seg(5.0, 10.0, "fit_blur", params={"y": 0.0, "scale": 1.0}), "transition": {"type": "dip_black", "duration": 0.4}},
    ]
    c = make_clip(0.0, 10.0, layout_segments=segs)
    override_segs = [
        {**_seg(0.0, 5.0, "fit_blur", params={"y": 0.0, "scale": 1.0}), "user_override": True},
        {**_seg(5.0, 10.0, "fit_blur", params={"y": 0.0, "scale": 1.0}), "user_override": True, "transition": {"type": "dip_black", "duration": 0.4}},
    ]
    out = clips.patch_clip(engine, c.id, {"layout_segments": override_segs}, settings=settings)
    assert out.auto_layout_segments is not None
    assert all("transition" not in s for s in out.auto_layout_segments)


def test_transition_does_not_set_user_override(engine, settings, make_clip):
    segs = [
        _seg(0.0, 5.0, "face_crop", params={"x": 0.5, "zoom": 1.0}),
        {**_seg(5.0, 10.0, "fit_blur", params={"y": 0.0, "scale": 1.0}), "transition": {"type": "dip_black", "duration": 0.4}},
    ]
    c = make_clip(0.0, 10.0)
    out = clips.patch_clip(engine, c.id, {"layout_segments": segs}, settings=settings)
    assert all(not s["user_override"] for s in out.layout_segments)
    assert out.auto_layout_segments is None


def test_remap_effects_trims_overlap_and_drops_short():
    from app.domain.clip_doc import remap_effects
    from app.domain.timeline import Piece

    old_dup = [Piece(project_id="p1", start=0.0, end=5.0), Piece(project_id="p1", start=0.0, end=5.0)]
    new_single = [Piece(project_id="p1", start=0.0, end=5.0)]
    effects_clean = [
        {"id": "z1", "type": "zoom", "start": 1.0, "end": 3.5, "scale": 1.3, "x": 0.5, "y": 0.5, "motion": "instant"},
        {"id": "z_short", "type": "zoom", "start": 5.0, "end": 5.15, "scale": 1.2, "x": 0.5, "y": 0.5, "motion": "instant"},
        {"id": "z_drop", "type": "zoom", "start": 7.0, "end": 8.6, "scale": 1.4, "x": 0.5, "y": 0.5, "motion": "smooth"},
    ]
    out_drop = remap_effects(effects_clean, old_dup, new_single, 5.0)
    assert [e["id"] for e in out_drop] == ["z1"]

    effects_trim = [
        {"id": "z1", "type": "zoom", "start": 1.0, "end": 3.5, "scale": 1.3, "x": 0.5, "y": 0.5, "motion": "instant"},
        {"id": "z2", "type": "zoom", "start": 7.0, "end": 9.0, "scale": 1.4, "x": 0.5, "y": 0.5, "motion": "smooth"},
    ]
    out_trim = remap_effects(effects_trim, old_dup, new_single, 5.0)
    assert [e["id"] for e in out_trim] == ["z1", "z2"]
    assert out_trim[0]["start"] == 1.0 and out_trim[0]["end"] == 3.5
    assert out_trim[1]["start"] == 3.5 and out_trim[1]["end"] == 4.0


def test_patch_clip_remap_transitions_overlapping_and_split_merge_pieces(engine, settings, ready_project):
    proj, _ = ready_project
    tr = {"type": "dip_black", "duration": 0.4}

    def seed(pieces, segs):
        with Session(engine, expire_on_commit=False) as s:
            c = Clip(
                project_id=proj.id,
                origin="ai",
                rank=1,
                score=70,
                pieces=pieces,
                layout_segments=segs,
            )
            s.add(c)
            s.commit()
            s.refresh(c)
            return c.id

    # 1) A=[0,5], B=[3,8] with transition at A|B -> PATCH [B, A]: dropped!
    c1 = seed(
        [{"project_id": proj.id, "start": 0.0, "end": 5.0}, {"project_id": proj.id, "start": 3.0, "end": 8.0}],
        [
            _seg(0.0, 5.0, "fit_blur", params={"y": 0.0, "scale": 1.0}, piece_index=0),
            {**_seg(5.0, 10.0, "fit_blur", params={"y": 0.0, "scale": 1.0}, piece_index=1), "transition": tr},
        ],
    )
    out1 = clips.patch_clip(
        engine,
        c1,
        {"pieces": [{"project_id": proj.id, "start": 3.0, "end": 8.0}, {"project_id": proj.id, "start": 0.0, "end": 5.0}]},
        settings=settings,
    )
    assert all("transition" not in s for s in out1.layout_segments)

    # 2) A=[0,5], B=[2,7], C=[20,25] with transition at B|C -> PATCH [A, C]: dropped!
    c2 = seed(
        [
            {"project_id": proj.id, "start": 0.0, "end": 5.0},
            {"project_id": proj.id, "start": 2.0, "end": 7.0},
            {"project_id": proj.id, "start": 20.0, "end": 25.0},
        ],
        [
            _seg(0.0, 5.0, "fit_blur", params={"y": 0.0, "scale": 1.0}, piece_index=0),
            _seg(5.0, 10.0, "fit_blur", params={"y": 0.0, "scale": 1.0}, piece_index=1),
            {**_seg(10.0, 15.0, "fit_blur", params={"y": 0.0, "scale": 1.0}, piece_index=2), "transition": tr},
        ],
    )
    out2 = clips.patch_clip(
        engine,
        c2,
        {"pieces": [{"project_id": proj.id, "start": 0.0, "end": 5.0}, {"project_id": proj.id, "start": 20.0, "end": 25.0}]},
        settings=settings,
    )
    assert all("transition" not in s for s in out2.layout_segments)

    # 3) [A, B] -> [A, B, A, B]: only first A|B keeps transition;
    #    [A, B, A2, B2] with transition at second A2|B2 keeps it on second pair (distinguishes 1-to-1 from plain overlap);
    #    [A, B] -> [A_short, B_short, A, B] moves transition to second full A|B pair.
    c3 = seed(
        [{"project_id": proj.id, "start": 0.0, "end": 5.0}, {"project_id": proj.id, "start": 10.0, "end": 15.0}],
        [
            _seg(0.0, 5.0, "fit_blur", params={"y": 0.0, "scale": 1.0}, piece_index=0),
            {**_seg(5.0, 10.0, "fit_blur", params={"y": 0.0, "scale": 1.0}, piece_index=1), "transition": tr},
        ],
    )
    out3 = clips.patch_clip(
        engine,
        c3,
        {
            "pieces": [
                {"project_id": proj.id, "start": 0.0, "end": 5.0},
                {"project_id": proj.id, "start": 10.0, "end": 15.0},
                {"project_id": proj.id, "start": 0.0, "end": 5.0},
                {"project_id": proj.id, "start": 10.0, "end": 15.0},
            ]
        },
        settings=settings,
    )
    assert [s.get("transition") for s in out3.layout_segments] == [None, tr, None, None]

    c3b = seed(
        [
            {"project_id": proj.id, "start": 0.0, "end": 5.0},
            {"project_id": proj.id, "start": 10.0, "end": 15.0},
            {"project_id": proj.id, "start": 0.0, "end": 5.0},
            {"project_id": proj.id, "start": 10.0, "end": 15.0},
        ],
        [
            _seg(0.0, 5.0, "fit_blur", params={"y": 0.0, "scale": 1.0}, piece_index=0),
            _seg(5.0, 10.0, "fit_blur", params={"y": 0.0, "scale": 1.0}, piece_index=1),
            _seg(10.0, 15.0, "fit_blur", params={"y": 0.0, "scale": 1.0}, piece_index=2),
            {**_seg(15.0, 20.0, "fit_blur", params={"y": 0.0, "scale": 1.0}, piece_index=3), "transition": tr},
        ],
    )
    out3b = clips.patch_clip(
        engine,
        c3b,
        {
            "pieces": [
                {"project_id": proj.id, "start": 0.0, "end": 5.0},
                {"project_id": proj.id, "start": 10.0, "end": 15.0},
                {"project_id": proj.id, "start": 0.0, "end": 4.5},
                {"project_id": proj.id, "start": 10.0, "end": 15.0},
            ]
        },
        settings=settings,
    )
    assert [s.get("transition") for s in out3b.layout_segments] == [None, None, None, tr]

    c3c = seed(
        [{"project_id": proj.id, "start": 0.0, "end": 5.0}, {"project_id": proj.id, "start": 10.0, "end": 15.0}],
        [
            _seg(0.0, 5.0, "fit_blur", params={"y": 0.0, "scale": 1.0}, piece_index=0),
            {**_seg(5.0, 10.0, "fit_blur", params={"y": 0.0, "scale": 1.0}, piece_index=1), "transition": tr},
        ],
    )
    out3c = clips.patch_clip(
        engine,
        c3c,
        {
            "pieces": [
                {"project_id": proj.id, "start": 0.0, "end": 2.0},
                {"project_id": proj.id, "start": 10.0, "end": 12.0},
                {"project_id": proj.id, "start": 0.0, "end": 5.0},
                {"project_id": proj.id, "start": 10.0, "end": 15.0},
            ]
        },
        settings=settings,
    )
    assert [s.get("transition") for s in out3c.layout_segments] == [None, None, None, tr, None]
    assert [(s["start"], s.get("transition")) for s in out3c.layout_segments if s.get("transition")] == [(9.0, tr)]

    # 4) Item 3 via patch_clip: [0, 10] split into [0, 5]+[5, 10] and merged back into [0, 10]
    c4 = seed(
        [{"project_id": proj.id, "start": 0.0, "end": 10.0}],
        [
            _seg(0.0, 5.0, "fit_blur", params={"y": 0.0, "scale": 1.0}, piece_index=0),
            {**_seg(5.0, 10.0, "fit_blur", params={"y": 0.0, "scale": 1.0}, piece_index=0), "transition": tr},
        ],
    )
    out4_split = clips.patch_clip(
        engine,
        c4,
        {"pieces": [{"project_id": proj.id, "start": 0.0, "end": 5.0}, {"project_id": proj.id, "start": 5.0, "end": 10.0}]},
        settings=settings,
    )
    assert out4_split.layout_segments[1].get("transition") == tr
    out4_merge = clips.patch_clip(
        engine,
        c4,
        {"pieces": [{"project_id": proj.id, "start": 0.0, "end": 10.0}]},
        settings=settings,
    )
    assert out4_merge.layout_segments[1].get("transition") == tr


def test_patch_clip_shared_merge_and_move_boundary_rules(engine, settings, make_clip):
    import json
    from app.core.config import REPO_DIR
    from app.domain.layouts import normalize_layout_segments

    cases = json.loads((REPO_DIR / "shared" / "transition_rule_cases.json").read_text(encoding="utf-8"))

    mg = cases["merge"]
    c_mg = make_clip(0.0, 10.0, layout_segments=mg["segments"])
    idx = mg["merge_index"]
    merged_segments = [
        *mg["segments"][:idx],
        {**mg["segments"][idx], "end": mg["segments"][idx + 1]["end"]},
        *mg["segments"][idx + 2 :],
    ]
    merged_no_key = [{k: v for k, v in seg.items() if k != "transition"} for seg in merged_segments]
    out_mg = clips.patch_clip(engine, c_mg.id, {"layout_segments": normalize_layout_segments(merged_no_key, 10.0)}, settings=settings)
    assert [s.get("transition") for s in out_mg.layout_segments] == mg["expected_transitions"]

    mb = cases["move_boundary"]
    c_mb = make_clip(0.0, 10.0, layout_segments=mb["segments"])
    mv_idx = mb["index"]
    moved_no_key = [
        {k: v for k, v in seg.items() if k != "transition"}
        for seg in (
            {**mb["segments"][mv_idx], "end": mb["new_end"]},
            {**mb["segments"][mv_idx + 1], "start": mb["new_end"]},
        )
    ]
    out_mb = clips.patch_clip(engine, c_mb.id, {"layout_segments": normalize_layout_segments(moved_no_key, 10.0)}, settings=settings)
    assert out_mb.layout_segments[mv_idx + 1]["start"] == mb["expected_start"]
    assert out_mb.layout_segments[mv_idx + 1].get("transition") is None


def test_patch_clip_intra_piece_split_and_merge_keeps_transitions(engine, settings, ready_project):
    proj, _ = ready_project
    tr1 = {"type": "flash", "duration": 0.2}
    tr2 = {"type": "dip_black", "duration": 0.4}

    def run_case(old_ranges, segs, new_ranges):
        with Session(engine, expire_on_commit=False) as s:
            c = Clip(
                project_id=proj.id,
                origin="ai",
                rank=1,
                score=70,
                pieces=[{"project_id": proj.id, "start": a, "end": b} for a, b in old_ranges],
                layout_segments=segs,
            )
            s.add(c)
            s.commit()
            s.refresh(c)
            cid = c.id
        out = clips.patch_clip(
            engine,
            cid,
            {"pieces": [{"project_id": proj.id, "start": a, "end": b} for a, b in new_ranges]},
            settings=settings,
        )
        return out.layout_segments

    # 1) [0,10] tr@7 -> [0,5]+[5,10] keeps tr at 7
    s1 = run_case(
        [(0.0, 10.0)],
        [
            _seg(0.0, 7.0, "fit_blur", params={"y": 0.0, "scale": 1.0}, piece_index=0),
            {**_seg(7.0, 10.0, "fit_blur", params={"y": 0.0, "scale": 1.0}, piece_index=0), "transition": tr1},
        ],
        [(0.0, 5.0), (5.0, 10.0)],
    )
    assert [(s["start"], s.get("transition")) for s in s1] == [(0.0, None), (5.0, None), (7.0, tr1)]

    # 2) [0,10] tr@7 -> [0,6]+[6,10] keeps tr at 7
    s2 = run_case(
        [(0.0, 10.0)],
        [
            _seg(0.0, 7.0, "fit_blur", params={"y": 0.0, "scale": 1.0}, piece_index=0),
            {**_seg(7.0, 10.0, "fit_blur", params={"y": 0.0, "scale": 1.0}, piece_index=0), "transition": tr1},
        ],
        [(0.0, 6.0), (6.0, 10.0)],
    )
    assert [(s["start"], s.get("transition")) for s in s2] == [(0.0, None), (6.0, None), (7.0, tr1)]

    # 3) [0,10] tr@3 & 7 -> [0,5]+[5,10] keeps BOTH 3 and 7
    s3 = run_case(
        [(0.0, 10.0)],
        [
            _seg(0.0, 3.0, "fit_blur", params={"y": 0.0, "scale": 1.0}, piece_index=0),
            {**_seg(3.0, 7.0, "fit_blur", params={"y": 0.0, "scale": 1.0}, piece_index=0), "transition": tr1},
            {**_seg(7.0, 10.0, "fit_blur", params={"y": 0.0, "scale": 1.0}, piece_index=0), "transition": tr2},
        ],
        [(0.0, 5.0), (5.0, 10.0)],
    )
    assert [(s["start"], s.get("transition")) for s in s3] == [
        (0.0, None),
        (3.0, tr1),
        (5.0, None),
        (7.0, tr2),
    ]

    # 4) [0,5]+[5,10] tr@7 -> [0,10] keeps tr at 7 (segment at 5.0 stays segment boundary without transition)
    s4 = run_case(
        [(0.0, 5.0), (5.0, 10.0)],
        [
            _seg(0.0, 5.0, "fit_blur", params={"y": 0.0, "scale": 1.0}, piece_index=0),
            _seg(5.0, 7.0, "fit_blur", params={"y": 0.0, "scale": 1.0}, piece_index=1),
            {**_seg(7.0, 10.0, "fit_blur", params={"y": 0.0, "scale": 1.0}, piece_index=1), "transition": tr1},
        ],
        [(0.0, 10.0)],
    )
    assert [(s["start"], s.get("transition")) for s in s4] == [(0.0, None), (5.0, None), (7.0, tr1)]

    # 5) [0,4]+[4,10] tr@7 -> [0,10] keeps tr at 7
    s5 = run_case(
        [(0.0, 4.0), (4.0, 10.0)],
        [
            _seg(0.0, 4.0, "fit_blur", params={"y": 0.0, "scale": 1.0}, piece_index=0),
            _seg(4.0, 7.0, "fit_blur", params={"y": 0.0, "scale": 1.0}, piece_index=1),
            {**_seg(7.0, 10.0, "fit_blur", params={"y": 0.0, "scale": 1.0}, piece_index=1), "transition": tr2},
        ],
        [(0.0, 10.0)],
    )
    assert [(s["start"], s.get("transition")) for s in s5] == [(0.0, None), (4.0, None), (7.0, tr2)]

    # 6) Negative overlapping check: A=[0,5], B=[3,8] with intra-piece tr inside A at 4.0 -> delete A leaving [B=[3,8]]
    #    must DROP transition even though B overlaps 4.0!
    s6 = run_case(
        [(0.0, 5.0), (3.0, 8.0)],
        [
            _seg(0.0, 4.0, "fit_blur", params={"y": 0.0, "scale": 1.0}, piece_index=0),
            {**_seg(4.0, 5.0, "fit_blur", params={"y": 0.0, "scale": 1.0}, piece_index=0), "transition": tr1},
            _seg(5.0, 10.0, "fit_blur", params={"y": 0.0, "scale": 1.0}, piece_index=1),
        ],
        [(3.0, 8.0)],
    )
    assert all("transition" not in s for s in s6)


def test_patch_subtitles_splits_words_by_line_language(engine, settings, ready_project, make_clip):
    project, _ = ready_project
    with Session(engine) as s:
        row = s.get(Project, project.id)
        row.source_language, row.target_language = "ja", "id"
        s.add(row)
        s.commit()
    clip = make_clip(0.0, 10.0)
    subs = [
        {"id": 0, "start": 0.0, "end": 2.0, "text": "Rahasia sukses besar", "source": "translated",
         "text_original": "成功の秘密"},
        {"id": 1, "start": 2.0, "end": 4.0, "text": "成功の", "source": "whisper"},
    ]
    out = clips.patch_clip(engine, clip.id, {"subtitles": subs}, settings=settings)
    assert [w["w"] for w in out.subtitles[0]["words"]] == ["Rahasia", "sukses", "besar"]
    assert [w["w"] for w in out.subtitles[1]["words"]] == ["成", "功", "の"]


def _split_like_a_preset(lines: list[dict]) -> list[dict]:
    """First line cut into two parts, as the editor sends it after a preset click."""
    first, *rest = [dict(line) for line in lines]
    cut = first["words"][1]["start"]
    next_id = max(line["id"] for line in lines) + 1
    head, tail = first["text"].split(maxsplit=1)
    return [
        {**first, "end": cut, "text": head, "words": first["words"][:1], "split_group": next_id},
        {**first, "id": next_id, "start": cut, "text": tail, "words": first["words"][1:], "split_group": next_id},
        *rest,
    ]


def test_preset_split_and_its_undo_do_not_count_as_edited(engine, settings, make_clip):
    c = make_clip(0.0, 10.0)
    before = [dict(line) for line in c.subtitles]
    parts = _split_like_a_preset(before)

    split = clips.patch_clip(engine, c.id, {"subtitles": parts}, settings=settings)
    assert len(split.subtitles) == len(before) + 1
    assert split.subtitles[0]["split_group"] == split.subtitles[1]["split_group"] is not None
    assert not any(line["edited"] for line in split.subtitles)
    assert "subtitles" not in (split.edited_fields or [])

    undone = clips.patch_clip(engine, c.id, {"subtitles": before}, settings=settings)
    assert not any(line["edited"] for line in undone.subtitles)
    assert "subtitles" not in (undone.edited_fields or [])


def test_text_changed_in_a_preset_part_counts_as_edited(engine, settings, make_clip):
    c = make_clip(0.0, 10.0)
    parts = _split_like_a_preset([dict(line) for line in c.subtitles])
    parts[0]["text"] = "KOREKSI"
    out = clips.patch_clip(engine, c.id, {"subtitles": parts}, settings=settings)
    assert out.subtitles[0]["edited"] is True
    assert "subtitles" in out.edited_fields


def test_person_name_survives_frame_mode_and_split_names_drop(engine, settings, ready_project, make_clip):
    project, _ = ready_project
    c = make_clip(0.0, 10.0)
    auto_segs = [
        _seg(0.0, 5.0, "face_crop", params={"x": 0.3, "zoom": 1.0}),
        _seg(5.0, 10.0, "fit_blur"),
    ]
    clips.patch_clip(engine, c.id, {"layout_segments": auto_segs}, settings=settings)
    named_segs = [
        {**_seg(0.0, 4.0, "face_crop", params={"x": 0.3, "zoom": 1.0}), "user_override": True, "person": {"name": "Budi", "role": "Host"}},
        {**_seg(4.0, 10.0, "fit_blur"), "user_override": True},
    ]
    clips.patch_clip(engine, c.id, {"layout_segments": named_segs}, settings=settings)

    clips.apply_frame_mode(engine, project.id, "full", settings=settings)
    after_full = clips.get_clip(engine, c.id).layout_segments
    assert [(s["start"], s["end"], s["layout"], s.get("person")) for s in after_full] == [
        (0.0, 4.0, "fit_blur", {"name": "Budi", "role": "Host"}),
        (4.0, 10.0, "fit_blur", None),
    ]

    clips.apply_frame_mode(engine, project.id, "face", settings=settings)
    after_face = clips.get_clip(engine, c.id).layout_segments
    assert after_face[0]["layout"] == "face_crop" and after_face[0]["person"] == {"name": "Budi", "role": "Host"}
    assert "person" not in after_face[1]

    clips.apply_frame_mode(engine, project.id, "auto", settings=settings)
    after_auto = clips.get_clip(engine, c.id).layout_segments
    assert after_auto[0]["person"] == {"name": "Budi", "role": "Host"}
    assert after_auto[1]["layout"] == "face_crop" and "person" not in after_auto[1]

    split_segs = [{
        **_seg(0.0, 10.0, "people_split", params={
            "people": [{"x": 0.2, "y": 0.5, "name": "Budi"}, {"x": 0.8, "y": 0.5, "name": "Rina"}]
        }),
        "user_override": True,
    }]
    clips.patch_clip(engine, c.id, {"layout_segments": split_segs}, settings=settings)
    clips.apply_frame_mode(engine, project.id, "full", settings=settings)
    assert all("person" not in s for s in clips.get_clip(engine, c.id).layout_segments)


def test_patch_rejects_bad_person_name_and_ignores_idle_panel_for_rerender(engine, settings, make_clip):
    c = make_clip(0.0, 10.0, status="rendered")
    with pytest.raises(AppError) as exc:
        clips.patch_clip(engine, c.id, {"layout_segments": [{**_seg(0.0, 10.0, "fit_blur"), "person": {"name": "a" * 41}}]}, settings=settings)
    assert exc.value.status == 422
    with pytest.raises(AppError) as exc_role:
        clips.patch_clip(engine, c.id, {"layout_segments": [{**_seg(0.0, 10.0, "fit_blur"), "person": {"name": "", "role": "Host"}}]}, settings=settings)
    assert exc_role.value.status == 422

    out = clips.patch_clip(engine, c.id, {"style_override": {"title_panel": {"color": "#FF0000"}, "name_label": {"color": "#00FF00"}}}, settings=settings)
    assert out.needs_rerender is False
    out = clips.patch_clip(engine, c.id, {"style_override": {"title_panel": {"enabled": True, "color": "#FF0000"}}}, settings=settings)
    assert out.needs_rerender is True


def test_person_name_survives_piece_trim_and_duplicate(engine, settings, make_clip):
    from app.services.clip_duplicate import duplicate_clip

    c = make_clip(10.0, 20.0)
    clips.patch_clip(
        engine, c.id,
        {"layout_segments": [{**_seg(0.0, 10.0, "fit_blur"), "user_override": True, "person": {"name": "Rina", "role": "Host"}}]},
        settings=settings,
    )
    trimmed = clips.patch_clip(
        engine, c.id,
        {"pieces": [{"project_id": c.project_id, "start": 12.0, "end": 18.0}]},
        settings=settings,
    )
    assert trimmed.layout_segments[0]["person"] == {"name": "Rina", "role": "Host"}
    dup = duplicate_clip(engine, c.id, "1:1", settings=settings)
    assert dup.layout_segments[0]["person"] == {"name": "Rina", "role": "Host"}
