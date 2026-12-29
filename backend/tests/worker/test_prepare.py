import json
import logging
import subprocess
from pathlib import Path

import pytest
from sqlmodel import Session, select

from app.core.config import Settings
from app.core.models import Candidate, Materials, PlatformCaption, ReframeSegment, Sentence, Transcript, VideoMeta, Word
from app.db.engine import get_engine, init_db
from app.db.tables import Clip, Project
from app.domain.clip_doc import SubtitleLineV2, subtitles_from_m1
from app.domain.translation import Translation, load_translation, save_translation, translation_path
from app.pipeline.subtitles import group_lines
from app.providers.llm import LLMUnavailable
from app.worker.prepare import PrepareDeps, build_clips_from_picks, make_proxy, make_thumbnail, prepare_project_clips
from app.worker.process import transcript_dir
from tests.helpers import make_transcript


def _pick(start: float, end: float, score: int, no_ai: bool = False) -> tuple[Candidate, Materials]:
    cap = PlatformCaption(title="judul", caption="isi", hashtags=["#a"])
    c = Candidate(start_sentence=0, end_sentence=1, start=start, end=end, llm_score=None if no_ai else score,
                  category="cerita", reason="alasan", hook=f"hook {score}", heatmap_bonus=5, score=score,
                  no_ai=no_ai)
    return c, Materials(hook=f"hook {score}", tiktok=cap, reels=cap, shorts=cap)


class FakeMedia:
    def __init__(self):
        self.reframed: list[tuple[float, float]] = []
        self.thumbs: list[tuple[float, Path]] = []

    def reframe(self, video, start, end):
        self.reframed.append((start, end))
        return [ReframeSegment(start=0.0, end=round(end - start, 3), mode="track", x=0.4)], "face_crop"

    def thumbnail(self, src, t, out):
        self.thumbs.append((t, out))
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_bytes(b"jpg")


@pytest.fixture
def settings(tmp_path):
    return Settings(_env_file=None, data_dir=tmp_path)


@pytest.fixture
def engine(settings):
    eng = get_engine(settings)
    init_db(eng)
    return eng


@pytest.fixture
def project_id(engine, settings):
    with Session(engine) as s:
        p = Project(youtube_url="https://youtu.be/dQw4w9WgXcQ", style={"subtitle": {"words_per_line": 2}})
        s.add(p)
        s.commit()
        pid = p.id
    d = Path(settings.data_dir) / "projects" / pid
    tdir = d / "transcripts" / "small"
    tdir.mkdir(parents=True)
    (d / "source.mp4").write_bytes(b"v")
    t = make_transcript(30)
    (tdir / "transcript.json").write_text(t.model_dump_json(), encoding="utf-8")
    (d / "silences.json").write_text("[]", encoding="utf-8")
    meta = VideoMeta(source_type="youtube", project_id=pid, title="Judul", duration=t.duration)
    (d / "meta.json").write_text(meta.model_dump_json(), encoding="utf-8")
    return pid


def _clips(engine, pid) -> list[Clip]:
    with Session(engine) as s:
        return list(s.exec(select(Clip).where(Clip.project_id == pid).order_by(Clip.rank)))


def test_prepare_creates_ranked_v2_clips(engine, settings, project_id):
    media = FakeMedia()
    deps = PrepareDeps(settings=settings, reframe=media.reframe, thumbnail=media.thumbnail)
    ids = build_clips_from_picks(engine, project_id, [_pick(0.0, 40.0, 70), _pick(60.0, 100.0, 90)], deps)
    clips = _clips(engine, project_id)
    assert sorted(ids) == sorted(c.id for c in clips) and len(clips) == 2
    top = clips[0]
    assert (top.rank, top.score, clips[1].rank, clips[1].score) == (1, 90, 2, 70)
    assert top.origin == "ai" and top.status == "proposed" and top.kind == "single"
    assert (top.source_label_on, top.source_credit_on) == (True, True)
    assert (top.llm_score, top.heatmap_bonus, top.category, top.reason) == (90, 5, "cerita", "alasan")
    assert len(top.pieces) == 1
    piece = top.pieces[0]
    assert piece["project_id"] == project_id and 55.0 <= piece["start"] < piece["end"] <= 105.0
    assert top.layout_segments[0]["layout"] in {"face_crop", "fit_blur"}
    assert top.subtitles and top.subtitles[0]["words"]
    assert all(len(line["words"]) <= 2 for line in top.subtitles)  # words_per_line from project style
    assert top.subtitles[0]["start"] < 5.0  # output timeline
    assert top.hook_text == "hook 90" and top.hook_options == ["hook 90"]
    assert set(top.captions) == {"tiktok", "reels", "shorts"}
    assert top.captions["tiktok"] == {"title": "judul", "caption": "isi", "hashtags": ["#a"]}
    thumb = Path(settings.data_dir) / "projects" / project_id / "clips" / top.id / "thumb.jpg"
    assert thumb.exists()
    t, _ = next(x for x in media.thumbs if x[1] == thumb)
    assert t == pytest.approx(piece["start"] + 1.0)


def test_prepare_marks_fallback_origin(engine, settings, project_id):
    media = FakeMedia()
    deps = PrepareDeps(settings=settings, reframe=media.reframe, thumbnail=media.thumbnail)
    build_clips_from_picks(engine, project_id, [_pick(0.0, 40.0, 60, no_ai=True)], deps)
    (clip,) = _clips(engine, project_id)
    assert clip.origin == "fallback" and clip.llm_score is None


def test_prepare_keeps_approved_clips_on_rerun(engine, settings, project_id):
    media = FakeMedia()
    deps = PrepareDeps(settings=settings, reframe=media.reframe, thumbnail=media.thumbnail)
    first = build_clips_from_picks(engine, project_id, [_pick(0.0, 40.0, 70), _pick(60.0, 100.0, 90)], deps)
    with Session(engine) as s:
        kept = s.get(Clip, first[0])
        kept.status = "approved"
        s.add(kept)
        s.commit()
        kept_rank = kept.rank
    dropped = next(i for i in first if i != first[0])
    pdir = Path(settings.data_dir) / "projects" / project_id
    assert (pdir / "clips" / dropped).exists()

    second = build_clips_from_picks(engine, project_id, [_pick(120.0, 160.0, 50)], deps)
    clips = {c.id: c for c in _clips(engine, project_id)}
    assert set(clips) == {first[0], *second}
    assert clips[first[0]].status == "approved" and clips[first[0]].rank == kept_rank
    assert clips[second[0]].rank == 1 and clips[second[0]].status == "proposed"
    assert not (pdir / "clips" / dropped).exists()
    assert (pdir / "clips" / first[0] / "thumb.jpg").exists()


def test_clips_take_project_aspect(engine, settings, project_id):
    media = FakeMedia()
    deps = PrepareDeps(settings=settings, reframe=media.reframe, thumbnail=media.thumbnail)
    made = {}
    for aspect in ("9:16", "16:9"):
        with Session(engine) as s:
            project = s.get(Project, project_id)
            project.clip_aspect = aspect
            s.add(project)
            s.commit()
        build_clips_from_picks(engine, project_id, [_pick(0.0, 40.0, 70)], deps)
        (made[aspect],) = _clips(engine, project_id)  # the earlier proposed clip is replaced
    assert {aspect: clip.aspect for aspect, clip in made.items()} == {"9:16": "9:16", "16:9": "16:9"}
    assert made["16:9"].layout_segments == made["9:16"].layout_segments


@pytest.mark.slow
def test_make_proxy_and_thumbnail_real_ffmpeg(synthetic_video, tmp_path):
    proxy = tmp_path / "proxy.mp4"
    make_proxy(synthetic_video, proxy)
    out = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                          "stream=width,height", "-of", "json", str(proxy)],
                         capture_output=True, text=True, check=True).stdout
    stream = json.loads(out)["streams"][0]
    assert stream["height"] == 480 and stream["width"] % 2 == 0
    assert not (tmp_path / "proxy.partial.mp4").exists()
    mtime = proxy.stat().st_mtime_ns
    make_proxy(synthetic_video, proxy)  # already there: skipped
    assert proxy.stat().st_mtime_ns == mtime

    thumb = tmp_path / "clips" / "abc" / "thumb.jpg"
    make_thumbnail(synthetic_video, 2.0, thumb)
    assert thumb.exists() and thumb.stat().st_size > 0
    out = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "stream=width", "-of", "json", str(thumb)],
                         capture_output=True, text=True, check=True).stdout
    assert json.loads(out)["streams"][0]["width"] == 360


def test_prepare_project_clips_forwards_settings_and_normalizes_layouts(engine, settings, project_id, monkeypatch):
    from app.worker import prepare

    seen = {}

    def fake_reframe(video, start, end, models_dir=None, keep_group=False):
        seen["models_dir"] = models_dir
        seen["keep_group"] = keep_group
        # intentional small gap (0.2 s) and unrounded end to verify normalize_layout_segments runs
        return [ReframeSegment(start=0.0, end=5.0, mode="track", x=0.4),
                ReframeSegment(start=5.2, end=round(end - start - 0.1, 3), mode="wide", x=0.5)], "face_crop"

    monkeypatch.setattr(prepare, "reframe_clip", fake_reframe)
    monkeypatch.setattr(prepare, "make_thumbnail", lambda src, t, out: (out.parent.mkdir(parents=True, exist_ok=True),
                                                                        out.write_bytes(b"jpg")))
    monkeypatch.setattr(prepare, "make_proxy", lambda src, out: out.write_bytes(b"proxy"))

    prepare_project_clips(engine, project_id, [_pick(10.0, 40.0, 85)], settings=settings)
    assert seen["models_dir"] == settings.data_dir / "models"
    assert seen["keep_group"] is True  # V2 P-16: non-podcast projects never crop people out of a group shot
    [clip] = _clips(engine, project_id)
    dur = round(clip.pieces[0]["end"] - clip.pieces[0]["start"], 3)
    assert clip.layout_segments[0]["start"] == 0.0
    assert clip.layout_segments[0]["end"] == clip.layout_segments[1]["start"]
    assert clip.layout_segments[-1]["end"] == dur
    assert (Path(settings.data_dir) / "projects" / project_id / "proxy.mp4").read_bytes() == b"proxy"


@pytest.mark.slow
def test_e2e_api_worker_process_prepare_and_render(tmp_path, synthetic_video, monkeypatch):
    import shutil
    from fastapi.testclient import TestClient
    from app.api.main import create_app
    from app.pipeline import reframe
    from app.services import clips as clip_service
    from app.worker.main import worker_main
    from app.worker.process import ProcessDeps

    scratch = Settings(_env_file=None, data_dir=tmp_path / "scratch")
    monkeypatch.setattr(reframe, "ensure_face_model", lambda models_dir: (_ for _ in ()).throw(OSError("offline")))

    with TestClient(create_app(scratch)) as client:
        r = client.post("/api/projects", json={"url": "https://youtu.be/dQw4w9WgXcQ", "moment_source": "ollama"})
        assert r.status_code == 201
        pid = r.json()["project"]["id"]

    t = make_transcript(12, each=1.5)  # 18 s within synthetic_video (20 s)

    def fake_ingest(project, s):
        pdir = Path(s.data_dir) / "projects" / project.id
        pdir.mkdir(parents=True, exist_ok=True)
        shutil.copy(synthetic_video, pdir / "source.mp4")
        return pdir / "source.mp4", VideoMeta(source_type="youtube", project_id=project.id, title="E2E",
                                             duration=18.0, video_id="dQw4w9WgXcQ")

    def fake_transcribe(wav, duration, tdir, model, corrections, on_progress=None):
        (tdir / "transcript.json").write_text(t.model_dump_json(), encoding="utf-8")
        return t

    deps = ProcessDeps(
        settings=scratch,
        ingest=fake_ingest,
        extract_audio=lambda src, wav: wav.write_bytes(b"wav"),
        detect_silences=lambda wav: [],
        transcribe=fake_transcribe,
        analyze=lambda tr, meta, max_clips, min_sec, max_sec, ck, s: [_pick(1.0, 9.0, 95)],
    )
    eng = get_engine(scratch)
    worker_main(scratch, once=True, process_deps=deps)  # runs real default_prepare -> prepare_project_clips

    clips = clip_service.list_clips(eng, pid)
    assert len(clips) == 1 and clips[0].status == "proposed"
    pdir = Path(scratch.data_dir) / "projects" / pid
    assert (pdir / "proxy.mp4").is_file()
    assert (pdir / "clips" / clips[0].id / "thumb.jpg").is_file()

    clip_service.approve(eng, clips[0].id)
    worker_main(scratch, once=True)  # runs real run_render_job -> ffmpeg final.mp4
    done = clip_service.get_clip(eng, clips[0].id)
    assert done.status == "rendered" and done.output_path and Path(done.output_path).is_file()


def test_prepare_reframes_range_file_with_local_times(engine, settings, monkeypatch):
    from app.worker import prepare

    with Session(engine) as s:
        p = Project(youtube_url="https://youtu.be/dQw4w9WgXcQ", transcript_source="youtube_manual",
                    target_language="id", ranges=[[1800, 1860], [3600, 3660]])
        s.add(p)
        s.commit()
        pid = p.id
    d = Path(settings.data_dir) / "projects" / pid
    tdir = d / "transcripts" / "youtube-manual-id"
    tdir.mkdir(parents=True)
    (d / "source_r0.mp4").write_bytes(b"v0")
    (d / "source_r1.mp4").write_bytes(b"v1")
    t_base = make_transcript(12, each=5.0)
    # 6 sentences in r0 (1800..1830), 6 in r1 (3600..3630)
    words = []
    sents = []
    for i, sent in enumerate(t_base.sentences):
        shift = 1800.0 if i < 6 else 3600.0 - 30.0
        a, b = sent.word_range
        for w in t_base.words[a:b]:
            words.append(w.model_copy(update={"start": round(w.start + shift, 3), "end": round(w.end + shift, 3)}))
        sents.append(sent.model_copy(update={"start": round(sent.start + shift, 3), "end": round(sent.end + shift, 3)}))
    t = t_base.model_copy(update={"duration": 4000.0, "words": words, "sentences": sents})
    (tdir / "transcript.json").write_text(t.model_dump_json(), encoding="utf-8")
    (d / "silences.json").write_text("[]", encoding="utf-8")
    ranges_meta = [
        {"index": 0, "start": 1800.0, "end": 1860.0, "file": "source_r0.mp4"},
        {"index": 1, "start": 3600.0, "end": 3660.0, "file": "source_r1.mp4"},
    ]
    meta = VideoMeta(source_type="youtube", project_id=pid, title="T", duration=4000.0,
                     ranges=ranges_meta, transcript_source="youtube_manual")
    (d / "meta.json").write_text(meta.model_dump_json(), encoding="utf-8")

    seen_reframe, seen_thumbs, seen_proxies = [], [], []
    monkeypatch.setattr(prepare, "reframe_clip", lambda src, a, b, models_dir=None, keep_group=False: (
        seen_reframe.append((src.name, a, b))
        or ([ReframeSegment(start=0.0, end=round(b - a, 3), mode="track", x=0.5)], "face_crop")
    ))
    monkeypatch.setattr(prepare, "make_thumbnail", lambda src, tm, out: (
        seen_thumbs.append((src.name, tm)), out.parent.mkdir(parents=True, exist_ok=True), out.write_bytes(b"j")
    ))
    monkeypatch.setattr(prepare, "make_proxy", lambda src, out: (
        seen_proxies.append((src.name, out.name)), out.write_bytes(b"p")
    ))

    # One valid pick in r1 (3605..3625), one invalid pick crossing the gap (1820..3610)
    prepare_project_clips(engine, pid, [_pick(3605.0, 3625.0, 90), _pick(1820.0, 3610.0, 50)], settings=settings)
    clips = _clips(engine, pid)
    assert len(clips) == 1
    assert clips[0].pieces[0]["start"] >= 3600.0 and clips[0].pieces[0]["end"] <= 3660.0
    assert seen_reframe and seen_reframe[0][0] == "source_r1.mp4"
    assert 0.0 <= seen_reframe[0][1] < seen_reframe[0][2] <= 60.0
    assert seen_thumbs and seen_thumbs[0][0] == "source_r1.mp4" and 0.0 <= seen_thumbs[0][1] <= 60.0
    assert seen_proxies == [("source_r0.mp4", "proxy_r0.mp4"), ("source_r1.mp4", "proxy_r1.mp4")]


def test_prepare_legacy_keeps_last_clip_ending_slightly_after_rounded_meta_duration(engine, settings):
    with Session(engine) as s:
        p = Project(youtube_url="https://youtu.be/dQw4w9WgXcQ")
        s.add(p)
        s.commit()
        pid = p.id
    d = Path(settings.data_dir) / "projects" / pid
    tdir = d / "transcripts" / "small"
    tdir.mkdir(parents=True)
    (d / "source.mp4").write_bytes(b"v")
    t = make_transcript(30, each=6.0)  # 0..180.0 base
    # Last sentence and word extend 0.8 s past rounded integer meta.duration (180.0)
    t.sentences[-1] = t.sentences[-1].model_copy(update={"end": 180.8})
    t.words[-1] = t.words[-1].model_copy(update={"end": 180.8})
    (tdir / "transcript.json").write_text(t.model_dump_json(), encoding="utf-8")
    (d / "silences.json").write_text("[]", encoding="utf-8")
    meta = VideoMeta(source_type="youtube", project_id=pid, title="Judul", duration=180.0)
    (d / "meta.json").write_text(meta.model_dump_json(), encoding="utf-8")

    media = FakeMedia()
    deps = PrepareDeps(settings=settings, reframe=media.reframe, thumbnail=media.thumbnail)
    ids = build_clips_from_picks(engine, pid, [_pick(150.0, 180.8, 90)], deps)
    assert len(ids) == 1
    [clip] = _clips(engine, pid)
    assert clip.pieces[0]["end"] == pytest.approx(180.8, abs=0.1)
    assert clip.pieces[0]["end"] > 180.5


def _foreign_project(
    engine,
    settings,
    *,
    n: int = 10,
    each: float = 6.0,
    lang: str = "en",
    target_language: str = "id",
    transcript_source: str = "whisper",
    words_per_line: int = 4,
) -> tuple[str, Path, Transcript]:
    words: list[Word] = []
    sentences: list[Sentence] = []
    for i in range(n):
        toks = [f"sent{i}w0", f"sent{i}w1", f"sent{i}w2", f"sent{i}w3"]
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
    t = Transcript(language=lang, duration=round(n * each, 3), words=words, sentences=sentences)
    with Session(engine, expire_on_commit=False) as s:
        p = Project(
            youtube_url="https://youtu.be/dQw4w9WgXcQ",
            source_language=lang,
            target_language=target_language,
            transcript_source=transcript_source,
            style={"subtitle": {"words_per_line": words_per_line}},
        )
        s.add(p)
        s.commit()
        pid = p.id
        tdir = transcript_dir(settings, p)
    d = Path(settings.data_dir) / "projects" / pid
    tdir.mkdir(parents=True, exist_ok=True)
    (d / "source.mp4").write_bytes(b"v")
    (tdir / "transcript.json").write_text(t.model_dump_json(), encoding="utf-8")
    (d / "silences.json").write_text("[]", encoding="utf-8")
    meta = VideoMeta(
        source_type="youtube",
        project_id=pid,
        title="Foreign Video",
        duration=t.duration,
        transcript_source=transcript_source,
        source_language=lang,
    )
    (d / "meta.json").write_text(meta.model_dump_json(), encoding="utf-8")
    return pid, tdir, t


def test_prepare_uses_existing_translation_for_clip_lines(engine, settings, monkeypatch):
    from app.worker import prepare, process

    pid, tdir, _ = _foreign_project(engine, settings, transcript_source="youtube_manual")
    save_translation(
        tdir,
        Translation(
            language="id",
            source_language="en",
            lines={"2": "kalimat dua indonesia", "3": "kalimat tiga indonesia"},
        ),
    )

    def fail_translate(*args, **kwargs):
        raise AssertionError("translate must not be called when clip lines already translated")

    monkeypatch.setattr(prepare, "default_translate", fail_translate, raising=False)
    monkeypatch.setattr(process, "default_translate", fail_translate)

    media = FakeMedia()
    deps = PrepareDeps(settings=settings, reframe=media.reframe, thumbnail=media.thumbnail)
    ids = build_clips_from_picks(engine, pid, [_pick(12.0, 24.0, 90)], deps)
    assert len(ids) == 1
    [clip] = _clips(engine, pid)
    assert [line["text"] for line in clip.subtitles] == ["kalimat dua indonesia", "kalimat tiga indonesia"]
    assert [line["text_original"] for line in clip.subtitles] == [
        "sent2w0 sent2w1 sent2w2 sent2w3",
        "sent3w0 sent3w1 sent3w2 sent3w3",
    ]
    assert all(line["source"] == "translated" for line in clip.subtitles)
    for line in clip.subtitles:
        SubtitleLineV2.model_validate(line)


def test_prepare_translates_missing_sentences_with_ollama(engine, settings):
    pid, tdir, _ = _foreign_project(engine, settings, n=10, transcript_source="whisper")
    save_translation(
        tdir,
        Translation(language="id", source_language="en", lines={"2": "kalimat dua sudah ada"}),
    )

    calls: list[tuple[list[int], str, str, Path]] = []

    def fake_translate(sentences, source, target, checkpoint_dir, s, on_progress=None):
        calls.append(([sent.i for sent in sentences], source, target, checkpoint_dir))
        return {sent.i: f"terjemahan kalimat {sent.i}" for sent in sentences}, []

    media = FakeMedia()
    deps = PrepareDeps(
        settings=settings,
        reframe=media.reframe,
        thumbnail=media.thumbnail,
        translate=fake_translate,
    )
    ids = build_clips_from_picks(engine, pid, [_pick(12.0, 24.0, 90), _pick(18.0, 30.0, 80)], deps)
    assert len(ids) == 2
    assert calls == [([3, 4], "en", "id", tdir / "checkpoints")]

    saved = load_translation(tdir, "id", "en")
    assert saved.lines == {
        "2": "kalimat dua sudah ada",
        "3": "terjemahan kalimat 3",
        "4": "terjemahan kalimat 4",
    }

    top, second = _clips(engine, pid)
    assert [line["text"] for line in top.subtitles] == [
        "kalimat dua sudah ada",
        "terjemahan kalimat 3",
    ]
    assert [line["text_original"] for line in top.subtitles] == [
        "sent2w0 sent2w1 sent2w2 sent2w3",
        "sent3w0 sent3w1 sent3w2 sent3w3",
    ]
    assert all(line["source"] == "translated" for line in top.subtitles)
    assert [line["text"] for line in second.subtitles] == [
        "terjemahan kalimat 3",
        "terjemahan kalimat 4",
    ]
    assert all(line["source"] == "translated" for line in second.subtitles)


def test_prepare_missing_translation_falls_back_to_original(engine, settings, caplog):
    pid, tdir, _ = _foreign_project(engine, settings, transcript_source="youtube_manual")

    def down_translate(*args, **kwargs):
        raise LLMUnavailable("Ollama tidak berjalan")

    media = FakeMedia()
    deps = PrepareDeps(
        settings=settings,
        reframe=media.reframe,
        thumbnail=media.thumbnail,
        translate=down_translate,
    )
    with caplog.at_level(logging.WARNING):
        ids = build_clips_from_picks(engine, pid, [_pick(12.0, 24.0, 90)], deps)

    assert len(ids) == 1
    [clip] = _clips(engine, pid)
    assert clip.status == "proposed"
    assert [line["text"] for line in clip.subtitles] == [
        "sent2w0 sent2w1 sent2w2 sent2w3",
        "sent3w0 sent3w1 sent3w2 sent3w3",
    ]
    assert all(line["text_original"] is None for line in clip.subtitles)
    assert all(line["source"] == "youtube_manual" for line in clip.subtitles)
    assert any(r.levelno == logging.WARNING for r in caplog.records)

    # Partial sentence failure keeps translated lines, falls back failed sentences, and warns
    caplog.clear()
    pid2, tdir2, _ = _foreign_project(engine, settings, transcript_source="youtube_auto")

    def partial_translate(sentences, source, target, checkpoint_dir, s, on_progress=None):
        return {2: "kalimat dua terjemahan"}, [3]

    deps2 = PrepareDeps(
        settings=settings,
        reframe=media.reframe,
        thumbnail=media.thumbnail,
        translate=partial_translate,
    )
    with caplog.at_level(logging.WARNING):
        ids2 = build_clips_from_picks(engine, pid2, [_pick(12.0, 24.0, 90)], deps2)

    assert len(ids2) == 1
    [clip2] = _clips(engine, pid2)
    assert [line["text"] for line in clip2.subtitles] == [
        "kalimat dua terjemahan",
        "sent3w0 sent3w1 sent3w2 sent3w3",
    ]
    assert [line["source"] for line in clip2.subtitles] == ["translated", "youtube_auto"]
    assert [line["text_original"] for line in clip2.subtitles] == [
        "sent2w0 sent2w1 sent2w2 sent2w3",
        None,
    ]
    assert load_translation(tdir2, "id", "en").lines == {"2": "kalimat dua terjemahan"}
    assert any(r.levelno == logging.WARNING for r in caplog.records)


def test_prepare_indonesian_transcript_unchanged(engine, settings, monkeypatch):
    from app.worker import prepare, process

    def fail_translate(*args, **kwargs):
        raise AssertionError("translate must not be called for target-language transcript")

    monkeypatch.setattr(prepare, "default_translate", fail_translate, raising=False)
    monkeypatch.setattr(process, "default_translate", fail_translate)

    media = FakeMedia()
    deps = PrepareDeps(settings=settings, reframe=media.reframe, thumbnail=media.thumbnail)

    for src, lang, expected_source in (
        ("whisper", "id", "whisper"),
        ("youtube_manual", "id", "youtube_manual"),
        ("youtube_auto", "id", "youtube_auto"),
        ("auto", "id-ID", "whisper"),
    ):
        pid, tdir, t = _foreign_project(
            engine, settings, lang=lang, target_language="id", transcript_source=src, words_per_line=2
        )
        ids = build_clips_from_picks(engine, pid, [_pick(12.0, 24.0, 90)], deps)
        assert len(ids) == 1
        assert not translation_path(tdir).exists()
        [clip] = _clips(engine, pid)
        piece = clip.pieces[0]
        expected = subtitles_from_m1(group_lines(t.words, piece["start"], piece["end"], max_words=2))
        if expected_source != "whisper":
            for item in expected:
                item["source"] = expected_source
        assert clip.subtitles == expected


def _setup_project_files(settings: Settings, pid: str, *, ranges: list[dict] | None = None) -> None:
    d = Path(settings.data_dir) / "projects" / pid
    tdir = d / "transcripts" / "small"
    tdir.mkdir(parents=True, exist_ok=True)
    if ranges:
        for r in ranges:
            (d / r["file"]).write_bytes(b"v")
        t = make_transcript(12, each=5.0)
        words = [w.model_copy(update={"start": round(w.start + 1800.0, 3), "end": round(w.end + 1800.0, 3)}) for w in t.words]
        sents = [s.model_copy(update={"start": round(s.start + 1800.0, 3), "end": round(s.end + 1800.0, 3)}) for s in t.sentences]
        t = t.model_copy(update={"duration": 2000.0, "words": words, "sentences": sents})
        meta = VideoMeta(source_type="youtube", project_id=pid, title="Stream", duration=2000.0, ranges=ranges)
    else:
        (d / "source.mp4").write_bytes(b"v")
        t = make_transcript(30)
        meta = VideoMeta(source_type="youtube", project_id=pid, title="Judul", duration=t.duration)
    (tdir / "transcript.json").write_text(t.model_dump_json(), encoding="utf-8")
    (d / "silences.json").write_text("[]", encoding="utf-8")
    (d / "meta.json").write_text(meta.model_dump_json(), encoding="utf-8")


def test_prepare_detects_facecam_for_stream_profile_only(engine, settings):
    with Session(engine) as s:
        stream_p = Project(
            youtube_url="https://youtu.be/dQw4w9WgXcQ",
            content_type="stream",
            ranges=[[1800, 1860], [3600, 3660]],
        )
        podcast_p = Project(youtube_url="https://youtu.be/dQw4w9WgXcQ", content_type="podcast")
        s.add(stream_p)
        s.add(podcast_p)
        s.commit()
        stream_id, podcast_id = stream_p.id, podcast_p.id

    ranges_meta = [
        {"index": 0, "start": 1800.0, "end": 1860.0, "file": "source_r0.mp4"},
        {"index": 1, "start": 3600.0, "end": 3660.0, "file": "source_r1.mp4"},
    ]
    _setup_project_files(settings, stream_id, ranges=ranges_meta)
    _setup_project_files(settings, podcast_id)

    calls: list[tuple[str, float, float]] = []
    detected = {"x": 0.78, "y": 0.7, "w": 0.2, "h": 0.28}

    def fake_detect(video: Path, start: float, end: float) -> dict | None:
        calls.append((video.name, start, end))
        return detected

    media = FakeMedia()
    deps = PrepareDeps(settings=settings, reframe=media.reframe, thumbnail=media.thumbnail, facecam_detect=fake_detect)

    build_clips_from_picks(engine, podcast_id, [_pick(0.0, 40.0, 80)], deps)
    assert calls == []
    with Session(engine) as s:
        assert s.get(Project, podcast_id).facecam_box is None

    build_clips_from_picks(engine, stream_id, [_pick(1805.0, 1835.0, 90)], deps)
    assert calls == [("source_r0.mp4", 0.0, 60.0)]
    with Session(engine) as s:
        saved = s.get(Project, stream_id)
        assert saved.facecam_box == detected
        assert saved.facecam_box is not detected  # fresh copy persisted


def test_prepare_default_facecam_detect_forwards_models_dir_and_updates_timestamp(engine, settings, monkeypatch):
    from datetime import timedelta
    from app.db.tables import utcnow
    from app.worker import prepare

    old_ts = utcnow() - timedelta(minutes=10)
    with Session(engine) as s:
        p = Project(youtube_url="https://youtu.be/dQw4w9WgXcQ", content_type="stream", updated_at=old_ts)
        s.add(p)
        s.commit()
        pid = p.id
    _setup_project_files(settings, pid)

    seen = {}
    detected = {"x": 0.78, "y": 0.708, "w": 0.22, "h": 0.264}

    def fake_detect(video: Path, start: float, end: float, *, models_dir=None):
        seen["args"] = (video.name, start, end, models_dir)
        return detected

    monkeypatch.setattr(prepare, "detect_facecam_box", fake_detect)
    media = FakeMedia()
    deps = PrepareDeps(settings=settings, reframe=media.reframe, thumbnail=media.thumbnail)
    build_clips_from_picks(engine, pid, [_pick(0.0, 40.0, 90)], deps)

    assert seen["args"] == ("source.mp4", 0.0, 180.0, settings.data_dir / "models")
    with Session(engine) as s:
        saved = s.get(Project, pid)
        assert saved.facecam_box == detected
        assert saved.updated_at > old_ts


def test_prepare_never_overwrites_user_box(engine, settings):
    user_box = {"x": 0.05, "y": 0.05, "w": 0.25, "h": 0.25}
    with Session(engine) as s:
        p = Project(youtube_url="https://youtu.be/dQw4w9WgXcQ", content_type="stream", facecam_box=user_box)
        s.add(p)
        s.commit()
        pid = p.id
    _setup_project_files(settings, pid)

    def fail_detect(video: Path, start: float, end: float):
        raise AssertionError("facecam_detect must not be called when user box is already set")

    media = FakeMedia()
    deps = PrepareDeps(settings=settings, reframe=media.reframe, thumbnail=media.thumbnail, facecam_detect=fail_detect)
    build_clips_from_picks(engine, pid, [_pick(0.0, 40.0, 90)], deps)

    with Session(engine) as s:
        assert s.get(Project, pid).facecam_box == user_box


def test_prepare_without_detection_keeps_box_none_and_does_not_fail(engine, settings, caplog):
    with Session(engine) as s:
        p1 = Project(youtube_url="https://youtu.be/dQw4w9WgXcQ", content_type="stream")
        p2 = Project(youtube_url="https://youtu.be/dQw4w9WgXcQ", content_type="stream")
        s.add(p1)
        s.add(p2)
        s.commit()
        pid1, pid2 = p1.id, p2.id
    _setup_project_files(settings, pid1)
    _setup_project_files(settings, pid2)

    media = FakeMedia()
    deps_none = PrepareDeps(
        settings=settings,
        reframe=media.reframe,
        thumbnail=media.thumbnail,
        facecam_detect=lambda v, s, e: None,
    )
    ids1 = build_clips_from_picks(engine, pid1, [_pick(0.0, 40.0, 90)], deps_none)
    assert len(ids1) == 1
    with Session(engine) as s:
        assert s.get(Project, pid1).facecam_box is None

    def boom_detect(v, s, e):
        raise RuntimeError("detector crashed")

    deps_err = PrepareDeps(
        settings=settings,
        reframe=media.reframe,
        thumbnail=media.thumbnail,
        facecam_detect=boom_detect,
    )
    with caplog.at_level(logging.WARNING):
        ids2 = build_clips_from_picks(engine, pid2, [_pick(0.0, 40.0, 90)], deps_err)
    assert len(ids2) == 1
    with Session(engine) as s:
        assert s.get(Project, pid2).facecam_box is None
    assert any(r.levelno == logging.WARNING for r in caplog.records)


def test_prepare_stores_proposed_layout_segments_for_stream_clip(engine, settings, monkeypatch):
    from app.pipeline.signals import Signals, save_signals
    from app.worker import prepare

    with Session(engine) as s:
        stream_p = Project(youtube_url="https://youtu.be/dQw4w9WgXcQ", content_type="stream")
        variety_p = Project(
            youtube_url="https://youtu.be/dQw4w9WgXcQ",
            content_type="variety",
            style={"background": {"type": "solid", "color": "#102030"}},
        )
        s.add(stream_p)
        s.add(variety_p)
        s.commit()
        stream_id, variety_id = stream_p.id, variety_p.id

    _setup_project_files(settings, stream_id)
    _setup_project_files(settings, variety_id)
    stream_dir = Path(settings.data_dir) / "projects" / stream_id
    save_signals(
        stream_dir / "signals.json",
        Signals(
            chat=[{"start": 40.0, "end": 40.0, "value": 0.9}],
            audio=[{"start": 55.0, "end": 57.0, "value": 0.85}],
        ),
    )

    def fail_reframe(*args, **kwargs):
        raise AssertionError("reframe_clip must be skipped for stream project with facecam_box")

    monkeypatch.setattr(prepare, "reframe_clip", fail_reframe)
    detected_box = {"x": 0.76, "y": 0.70, "w": 0.22, "h": 0.26}
    media = FakeMedia()
    stream_deps = PrepareDeps(
        settings=settings,
        reframe=None,
        thumbnail=media.thumbnail,
        facecam_detect=lambda v, s, e: detected_box,
    )
    ids = build_clips_from_picks(engine, stream_id, [_pick(30.0, 70.0, 90)], stream_deps)
    assert len(ids) == 1
    [stream_clip] = _clips(engine, stream_id)
    piece = stream_clip.pieces[0]
    dur = round(piece["end"] - piece["start"], 3)
    assert piece["start"] > 0.0
    assert stream_clip.layout_segments[0]["start"] == 0.0
    assert stream_clip.layout_segments[-1]["end"] == dur
    assert [seg["layout"] for seg in stream_clip.layout_segments] == [
        "facecam_gameplay",
        "facecam_full",
        "facecam_gameplay",
        "facecam_full",
        "facecam_gameplay",
    ]
    assert stream_clip.layout_segments[1]["start"] == pytest.approx(round(40.0 - piece["start"] - 2.0, 3))
    assert stream_clip.layout_segments[1]["end"] == pytest.approx(round(40.0 - piece["start"] + 2.0, 3))
    assert stream_clip.layout_segments[3]["start"] == pytest.approx(round(56.0 - piece["start"] - 2.0, 3))
    assert stream_clip.layout_segments[3]["end"] == pytest.approx(round(56.0 - piece["start"] + 2.0, 3))
    assert all(seg["piece_index"] == 0 for seg in stream_clip.layout_segments)
    assert stream_clip.layout_segments[0]["params"] == {"split": 0.34, "game_x": 0.5}
    assert stream_clip.layout_segments[1]["params"] == {}

    # Variety profile with solid background replaces wide/general fit_blur with fit_solid
    variety_deps = PrepareDeps(
        settings=settings,
        reframe=lambda video, s, e: (
            [
                ReframeSegment(start=0.0, end=10.0, mode="track", x=0.4),
                ReframeSegment(start=10.0, end=round(e - s, 3), mode="wide", x=0.5),
            ],
            "face_crop",
        ),
        thumbnail=media.thumbnail,
    )
    build_clips_from_picks(engine, variety_id, [_pick(0.0, 40.0, 85)], variety_deps)
    [variety_clip] = _clips(engine, variety_id)
    assert [seg["layout"] for seg in variety_clip.layout_segments] == ["face_crop", "fit_solid"]
    assert variety_clip.layout_segments[1]["params"] == {"y": -0.15, "scale": 1.0, "color": None}


def test_prepare_stores_hook_options_and_first_as_hook_text(engine, settings, project_id):
    media = FakeMedia()
    deps = PrepareDeps(settings=settings, reframe=media.reframe, thumbnail=media.thumbnail)
    cap = PlatformCaption(title="judul", caption="isi", hashtags=["#a"])

    c1 = Candidate(
        start_sentence=0, end_sentence=1, start=0.0, end=40.0,
        llm_score=90, category="hot_take", reason="alasan", hook="Hook 1", score=90,
    )
    m1 = Materials(
        hook="Hook 1",
        hook_options=["Hook 1", "Hook 2", "Hook 3"],
        tiktok=cap, reels=cap, shorts=cap,
    )

    c2 = Candidate(
        start_sentence=10, end_sentence=11, start=60.0, end=100.0,
        llm_score=70, category="hook", reason="alasan 2", hook="Fallback hook", score=70,
    )
    m2 = Materials(
        hook="Fallback hook",
        tiktok=cap, reels=cap, shorts=cap,
    )

    build_clips_from_picks(engine, project_id, [(c1, m1), (c2, m2)], deps)
    clips = _clips(engine, project_id)
    assert len(clips) == 2

    top, second = clips[0], clips[1]
    assert top.hook_options == ["Hook 1", "Hook 2", "Hook 3"]
    assert top.hook_text == "Hook 1"
    assert second.hook_options == ["Fallback hook"]
    assert second.hook_text == "Fallback hook"


def test_prepare_replaces_proposed_and_ready_while_preserving_acted_on_clips(engine, settings, project_id):
    media = FakeMedia()
    deps = PrepareDeps(settings=settings, reframe=media.reframe, thumbnail=media.thumbnail)
    first = build_clips_from_picks(
        engine,
        project_id,
        [
            _pick(0.0, 20.0, 95),
            _pick(25.0, 45.0, 90),
            _pick(50.0, 70.0, 85),
            _pick(75.0, 95.0, 80),
            _pick(100.0, 120.0, 75),
            _pick(125.0, 145.0, 70),
            _pick(150.0, 170.0, 65),
        ],
        deps,
    )
    assert len(first) == 7
    pdir = Path(settings.data_dir) / "projects" / project_id

    preserved_statuses = ("approved", "rendering", "rendered", "render_failed", "rejected")
    replaced_ids = {first[0], first[1]}  # proposed + ready
    kept_map: dict[str, str] = {}

    with Session(engine) as s:
        s.get(Clip, first[0]).status = "proposed"
        s.get(Clip, first[1]).status = "ready"
        for cid, st in zip(first[2:], preserved_statuses):
            row = s.get(Clip, cid)
            row.status = st
            s.add(row)
            kept_map[cid] = st
        s.commit()

    fresh_ids = build_clips_from_picks(engine, project_id, [_pick(10.0, 30.0, 88)], deps)
    all_clips = {c.id: c for c in _clips(engine, project_id)}

    for rid in replaced_ids:
        assert rid not in all_clips
        assert not (pdir / "clips" / rid).exists()

    for cid, expected_status in kept_map.items():
        assert all_clips[cid].status == expected_status
        assert (pdir / "clips" / cid / "thumb.jpg").exists()

    assert len(fresh_ids) == 1
    assert all_clips[fresh_ids[0]].status == "proposed"


def test_prepare_detaches_inactive_clip_jobs_and_skips_active_clip_jobs(engine, settings, project_id):
    from app.db.tables import Job

    media = FakeMedia()
    deps = PrepareDeps(settings=settings, reframe=media.reframe, thumbnail=media.thumbnail)
    first = build_clips_from_picks(engine, project_id, [_pick(0.0, 20.0, 90), _pick(30.0, 50.0, 80)], deps)
    restored_id, busy_id = first[0], first[1]

    with Session(engine) as s:
        s.get(Clip, restored_id).status = "proposed"
        s.get(Clip, busy_id).status = "ready"
        inactive_job = Job(type="render", project_id=project_id, clip_id=restored_id, status="cancelled")
        active_job = Job(type="render", project_id=project_id, clip_id=busy_id, status="queued")
        s.add(inactive_job)
        s.add(active_job)
        s.commit()
        inactive_job_id = inactive_job.id
        active_job_id = active_job.id

    fresh_ids = build_clips_from_picks(engine, project_id, [_pick(60.0, 85.0, 95)], deps)
    all_clips = {c.id: c for c in _clips(engine, project_id)}
    assert restored_id not in all_clips
    assert busy_id in all_clips
    assert len(fresh_ids) == 1

    with Session(engine) as s:
        assert s.get(Job, inactive_job_id).clip_id is None
        assert s.get(Job, active_job_id).clip_id == busy_id


def test_prepare_respects_frame_mode_full_face_and_auto(engine, settings, project_id, monkeypatch):
    from app.core.models import ReframeSegment
    from app.worker import prepare as prepare_mod

    seen_keep_group: list[bool] = []

    def fake_reframe_clip(src, ls, le, models_dir=None, *, keep_group=True):
        seen_keep_group.append(keep_group)
        return ([ReframeSegment(start=0.0, end=le - ls, mode="track", x=0.6, zoom=1.0)], (1920, 1080))

    monkeypatch.setattr(prepare_mod, "reframe_clip", fake_reframe_clip)
    deps = PrepareDeps(settings=settings, thumbnail=FakeMedia().thumbnail)

    # full: skips reframe_clip and forces fit_blur
    with Session(engine) as s:
        p = s.get(Project, project_id)
        p.frame_mode = "full"
        p.content_type = "general"
        s.add(p)
        s.commit()
    ids_full = build_clips_from_picks(engine, project_id, [_pick(0.0, 20.0, 90)], deps)
    assert seen_keep_group == []
    with Session(engine) as s:
        c = s.get(Clip, ids_full[0])
        assert all(seg["layout"] == "fit_blur" for seg in c.layout_segments)

    # face: keep_group=False even for content_type="general"
    with Session(engine) as s:
        p = s.get(Project, project_id)
        p.frame_mode = "face"
        p.content_type = "general"
        s.add(p)
        s.commit()
    ids_face = build_clips_from_picks(engine, project_id, [_pick(30.0, 50.0, 88)], deps)
    assert seen_keep_group == [False]
    with Session(engine) as s:
        c = s.get(Clip, ids_face[0])
        assert all(seg["layout"] == "face_crop" for seg in c.layout_segments)

    # auto: keep_group=True for content_type="general"
    with Session(engine) as s:
        p = s.get(Project, project_id)
        p.frame_mode = "auto"
        p.content_type = "general"
        s.add(p)
        s.commit()
    build_clips_from_picks(engine, project_id, [_pick(60.0, 80.0, 85)], deps)
    assert seen_keep_group == [False, True]


def test_build_clips_records_prepare_steps_with_activities(engine, settings, project_id, monkeypatch):
    from app.db.tables import Job, JobStep
    from app.services.steps import DbStepRecorder
    from app.worker import prepare, queue
    from app.worker.process import ProcessDeps, run_process_job, save_picks

    def _steps_for(jid: str) -> list[JobStep]:
        with Session(engine) as s:
            return list(s.exec(select(JobStep).where(JobStep.job_id == jid).order_by(JobStep.seq)).all())

    # Part A: Direct build_clips_from_picks records per-clip steps and sequential activities
    with Session(engine, expire_on_commit=False) as s:
        job1 = queue.enqueue(s, "process", project_id)
        assert queue.claim_next(s).id == job1.id
        jid1 = job1.id

    observed_activities: list[tuple[int, int, str, str, str | None]] = []
    orig_propose = prepare.propose_layout_segments

    def spy_reframe(src, ls, le):
        rows = _steps_for(jid1)
        running = [r for r in rows if r.status == "running"]
        assert len(running) == 1
        observed_activities.append((running[0].part, running[0].total_parts, running[0].key, running[0].label, running[0].activity))
        return [ReframeSegment(start=0.0, end=round(le - ls, 3), mode="track", x=0.4)], "face_crop"

    def spy_layout(**kwargs):
        rows = _steps_for(jid1)
        running = [r for r in rows if r.status == "running"]
        assert len(running) == 1
        observed_activities.append((running[0].part, running[0].total_parts, running[0].key, running[0].label, running[0].activity))
        return orig_propose(**kwargs)

    def spy_thumbnail(src, tm, out):
        rows = _steps_for(jid1)
        running = [r for r in rows if r.status == "running"]
        assert len(running) == 1
        observed_activities.append((running[0].part, running[0].total_parts, running[0].key, running[0].label, running[0].activity))
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_bytes(b"jpg")

    monkeypatch.setattr(prepare, "propose_layout_segments", spy_layout)
    deps1 = PrepareDeps(settings=settings, reframe=spy_reframe, thumbnail=spy_thumbnail)
    with Session(engine, expire_on_commit=False) as rec_session:
        recorder = DbStepRecorder(rec_session, jid1, project_id, "prepare")
        ids1 = build_clips_from_picks(
            engine, project_id, [_pick(0.0, 40.0, 70), _pick(60.0, 100.0, 90)], deps1, steps=recorder
        )
        queue.finish_job(rec_session, jid1)

    assert len(ids1) == 2
    assert observed_activities == [
        (1, 2, "prepare.clip", "Klip 1 dari 2", "reframe"),
        (1, 2, "prepare.clip", "Klip 1 dari 2", "layout"),
        (1, 2, "prepare.clip", "Klip 1 dari 2", "thumbnail"),
        (2, 2, "prepare.clip", "Klip 2 dari 2", "reframe"),
        (2, 2, "prepare.clip", "Klip 2 dari 2", "layout"),
        (2, 2, "prepare.clip", "Klip 2 dari 2", "thumbnail"),
    ]
    assert [
        (r.stage, r.key, r.label, r.part, r.total_parts, r.status, r.activity)
        for r in _steps_for(jid1)
    ] == [
        ("prepare", "prepare.clip", "Klip 1 dari 2", 1, 2, "done", None),
        ("prepare", "prepare.clip", "Klip 2 dari 2", 2, 2, "done", None),
    ]

    # Part B: stage_prepare via run_process_job forwards DbStepRecorder("prepare") through default_prepare -> prepare_project_clips
    with Session(engine, expire_on_commit=False) as s:
        p = s.get(Project, project_id)
        p.moment_source = "claude_manual"
        p.last_completed_stage = "moments"
        p.status = "processing"
        s.add(p)
        s.commit()
        job2 = queue.enqueue(s, "process", project_id)
        assert queue.claim_next(s).id == job2.id
        jid2 = job2.id

    pdir = Path(settings.data_dir) / "projects" / project_id
    save_picks(pdir / "picks.json", [_pick(5.0, 35.0, 80), _pick(50.0, 85.0, 95)])

    stage_seen: list[tuple[str, str | None]] = []
    monkeypatch.setattr(prepare, "propose_layout_segments", orig_propose)
    monkeypatch.setattr(
        prepare,
        "reframe_clip",
        lambda src, ls, le, models_dir=None, keep_group=True: (
            stage_seen.extend((r.stage, r.activity) for r in _steps_for(jid2) if r.status == "running")
            or ([ReframeSegment(start=0.0, end=round(le - ls, 3), mode="track", x=0.5)], "face_crop")
        ),
    )
    monkeypatch.setattr(
        prepare,
        "make_thumbnail",
        lambda src, tm, out: (
            stage_seen.extend((r.stage, r.activity) for r in _steps_for(jid2) if r.status == "running"),
            out.parent.mkdir(parents=True, exist_ok=True),
            out.write_bytes(b"jpg"),
        ),
    )
    monkeypatch.setattr(prepare, "make_proxy", lambda src, out: out.write_bytes(b"proxy"))

    assert run_process_job(engine, jid2, ProcessDeps(settings=settings)) == "done"
    assert stage_seen == [
        ("prepare", "reframe"),
        ("prepare", "thumbnail"),
        ("prepare", "reframe"),
        ("prepare", "thumbnail"),
    ]
    assert [
        (r.stage, r.key, r.label, r.part, r.total_parts, r.status, r.activity)
        for r in _steps_for(jid2)
    ] == [
        ("prepare", "prepare.clip", "Klip 1 dari 2", 1, 2, "done", None),
        ("prepare", "prepare.clip", "Klip 2 dari 2", 2, 2, "done", None),
        ("prepare", "prepare.proxy", "Membuat pratinjau", None, None, "done", None),
    ]

    # Part C: Failure on clip 2 cleans up clip 1's uncommitted thumbnail folder and marks clip 2 step failed
    existing_clip_ids = {c.id for c in _clips(engine, project_id)}
    assert len(existing_clip_ids) == 2

    with Session(engine, expire_on_commit=False) as s:
        p = s.get(Project, project_id)
        p.last_completed_stage = "moments"
        p.status = "processing"
        s.add(p)
        s.commit()
        job3 = queue.enqueue(s, "process", project_id)
        assert queue.claim_next(s).id == job3.id
        jid3 = job3.id

    thumb_calls = 0

    def fail_on_second_thumb(src, tm, out):
        nonlocal thumb_calls
        thumb_calls += 1
        if thumb_calls == 2:
            raise RuntimeError("thumbnail gagal")
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_bytes(b"jpg")

    monkeypatch.setattr(prepare, "make_thumbnail", fail_on_second_thumb)
    assert run_process_job(engine, jid3, ProcessDeps(settings=settings)) == "done"
    with Session(engine) as s:
        assert s.get(Job, jid3).status == "failed"
    assert [
        (r.stage, r.key, r.label, r.part, r.total_parts, r.status, r.activity)
        for r in _steps_for(jid3)
    ] == [
        ("prepare", "prepare.clip", "Klip 1 dari 2", 1, 2, "done", None),
        ("prepare", "prepare.clip", "Klip 2 dari 2", 2, 2, "failed", None),
    ]
    assert {c.id for c in _clips(engine, project_id)} == existing_clip_ids
    assert {p.name for p in (pdir / "clips").iterdir()} == existing_clip_ids


def test_prepare_records_proxy_step(engine, settings, project_id, monkeypatch):
    from app.db.tables import JobStep
    from app.services.steps import DbStepRecorder
    from app.worker import prepare, queue

    def _steps_for(jid: str) -> list[JobStep]:
        with Session(engine) as s:
            return list(s.exec(select(JobStep).where(JobStep.job_id == jid).order_by(JobStep.seq)).all())

    monkeypatch.setattr(
        prepare,
        "reframe_clip",
        lambda src, ls, le, models_dir=None, keep_group=True: (
            [ReframeSegment(start=0.0, end=round(le - ls, 3), mode="track", x=0.5)],
            "face_crop",
        ),
    )
    monkeypatch.setattr(
        prepare,
        "make_thumbnail",
        lambda src, tm, out: (out.parent.mkdir(parents=True, exist_ok=True), out.write_bytes(b"jpg")),
    )

    proxy_calls: list[tuple[str, str]] = []

    def fake_make_proxy(src: Path, out: Path) -> None:
        proxy_calls.append((src.name, out.name))
        if out.exists():
            return
        out.write_bytes(b"proxy")

    monkeypatch.setattr(prepare, "make_proxy", fake_make_proxy)

    # Case 1: Single-source -> "Membuat pratinjau" (done), then rerun with existing proxy -> cached
    with Session(engine, expire_on_commit=False) as s:
        j1 = queue.enqueue(s, "process", project_id)
        assert queue.claim_next(s).id == j1.id
        jid1 = j1.id
    with Session(engine, expire_on_commit=False) as rec_s:
        prepare_project_clips(
            engine,
            project_id,
            [_pick(5.0, 35.0, 80)],
            settings=settings,
            steps=DbStepRecorder(rec_s, jid1, project_id, "prepare"),
        )
        queue.finish_job(rec_s, jid1)
    assert [(r.key, r.label, r.part, r.total_parts, r.status) for r in _steps_for(jid1)] == [
        ("prepare.clip", "Klip 1 dari 1", 1, 1, "done"),
        ("prepare.proxy", "Membuat pratinjau", None, None, "done"),
    ]
    assert proxy_calls == [("source.mp4", "proxy.mp4")]

    proxy_calls.clear()
    with Session(engine, expire_on_commit=False) as s:
        j2 = queue.enqueue(s, "process", project_id)
        assert queue.claim_next(s).id == j2.id
        jid2 = j2.id
    with Session(engine, expire_on_commit=False) as rec_s:
        prepare_project_clips(
            engine,
            project_id,
            [_pick(5.0, 35.0, 80)],
            settings=settings,
            steps=DbStepRecorder(rec_s, jid2, project_id, "prepare"),
        )
        queue.finish_job(rec_s, jid2)
    assert [(r.key, r.label, r.part, r.total_parts, r.status) for r in _steps_for(jid2)] == [
        ("prepare.clip", "Klip 1 dari 1", 1, 1, "done"),
        ("prepare.proxy", "Membuat pratinjau", None, None, "cached"),
    ]
    assert proxy_calls == [("source.mp4", "proxy.mp4")]

    # Case 2: Ranged project (2 ranges) -> "Membuat pratinjau rentang i dari 2", partial cache -> cached + done
    with Session(engine) as s:
        p_ranged = Project(
            youtube_url="https://youtu.be/dQw4w9WgXcQ",
            transcript_source="youtube_manual",
            target_language="id",
            ranges=[[1800, 1860], [3600, 3660]],
        )
        s.add(p_ranged)
        s.commit()
        rpid = p_ranged.id

    rd = Path(settings.data_dir) / "projects" / rpid
    rtdir = rd / "transcripts" / "youtube-manual-id"
    rtdir.mkdir(parents=True)
    (rd / "source_r0.mp4").write_bytes(b"v0")
    (rd / "source_r1.mp4").write_bytes(b"v1")
    (rd / "proxy_r0.mp4").write_bytes(b"cached-r0")  # pre-existing proxy for range 0
    t_base = make_transcript(12, each=5.0)
    words, sents = [], []
    for i, sent in enumerate(t_base.sentences):
        shift = 1800.0 if i < 6 else 3600.0 - 30.0
        a, b = sent.word_range
        for w in t_base.words[a:b]:
            words.append(w.model_copy(update={"start": round(w.start + shift, 3), "end": round(w.end + shift, 3)}))
        sents.append(sent.model_copy(update={"start": round(sent.start + shift, 3), "end": round(sent.end + shift, 3)}))
    rt = t_base.model_copy(update={"duration": 4000.0, "words": words, "sentences": sents})
    (rtdir / "transcript.json").write_text(rt.model_dump_json(), encoding="utf-8")
    (rd / "silences.json").write_text("[]", encoding="utf-8")
    (rd / "signals.json").write_text('{"chat": [], "audio": []}', encoding="utf-8")
    ranges_meta = [
        {"index": 0, "start": 1800.0, "end": 1860.0, "file": "source_r0.mp4"},
        {"index": 1, "start": 3600.0, "end": 3660.0, "file": "source_r1.mp4"},
    ]
    (rd / "meta.json").write_text(
        VideoMeta(
            source_type="youtube",
            project_id=rpid,
            title="Ranged",
            duration=4000.0,
            ranges=ranges_meta,
            transcript_source="youtube_manual",
        ).model_dump_json(),
        encoding="utf-8",
    )

    proxy_calls.clear()
    with Session(engine, expire_on_commit=False) as s:
        jr = queue.enqueue(s, "process", rpid)
        assert queue.claim_next(s).id == jr.id
        jidr = jr.id
    with Session(engine, expire_on_commit=False) as rec_s:
        prepare_project_clips(
            engine,
            rpid,
            [_pick(3605.0, 3625.0, 90)],
            settings=settings,
            steps=DbStepRecorder(rec_s, jidr, rpid, "prepare"),
        )
        queue.finish_job(rec_s, jidr)

    assert [(r.key, r.label, r.part, r.total_parts, r.status) for r in _steps_for(jidr)] == [
        ("prepare.clip", "Klip 1 dari 1", 1, 1, "done"),
        ("prepare.proxy", "Membuat pratinjau rentang 1 dari 2", 1, 2, "cached"),
        ("prepare.proxy", "Membuat pratinjau rentang 2 dari 2", 2, 2, "done"),
    ]
    assert proxy_calls == [("source_r0.mp4", "proxy_r0.mp4"), ("source_r1.mp4", "proxy_r1.mp4")]
    assert (rd / "proxy_r0.mp4").read_bytes() == b"cached-r0"
    assert (rd / "proxy_r1.mp4").read_bytes() == b"proxy"






def _assert_groups_valid(engine) -> None:
    with Session(engine) as s:
        by_id = {c.id: c for c in s.exec(select(Clip)).all()}
    for clip in by_id.values():
        if clip.version_of is not None:
            parent = by_id.get(clip.version_of)
            assert parent is not None, f"{clip.id} points at missing {clip.version_of}"
            assert parent.status != "rejected", f"{clip.id} points at rejected {parent.id}"
            assert parent.version_of is None, f"{clip.id} points at version {parent.id}"


def _v20_seed_clip(engine, pid: str, cid: str, minute: int, *, aspect: str = "9:16",
                   status: str = "ready", version_of: str | None = None, rank: int = 1) -> Clip:
    from datetime import datetime, timezone

    ts = datetime(2026, 12, 28, 10, minute, 0, tzinfo=timezone.utc)
    clip = Clip(
        id=cid, project_id=pid, origin="ai", rank=rank, score=80, aspect=aspect,
        status=status, version_of=version_of, created_at=ts, updated_at=ts,
        pieces=[{"project_id": pid, "start": 0.0, "end": 10.0}],
    )
    with Session(engine, expire_on_commit=False) as s:
        s.add(clip)
        s.commit()
    return clip


def test_reanalysis_promotes_the_oldest_surviving_version(engine, settings, project_id):
    from app.db.tables import Job

    media = FakeMedia()
    deps = PrepareDeps(settings=settings, reframe=media.reframe, thumbnail=media.thumbnail)

    # Case 1: primary ready + 4:5 ready (oldest) removed; 16:9 rendered (2nd oldest) promoted; 1:1 follows 16:9.
    _v20_seed_clip(engine, project_id, "g1_p", 1, aspect="9:16", status="ready")
    # Insert out of chronological order so promotion must sort by created_at, not insertion order.
    _v20_seed_clip(engine, project_id, "g1_11", 5, aspect="1:1", status="render_failed", version_of="g1_p")
    _v20_seed_clip(engine, project_id, "g1_169", 3, aspect="16:9", status="rendered", version_of="g1_p")
    _v20_seed_clip(engine, project_id, "g1_45", 2, aspect="4:5", status="ready", version_of="g1_p")

    with Session(engine) as s:
        before_169 = s.get(Clip, "g1_169").model_dump()
        before_11 = s.get(Clip, "g1_11").model_dump()

    # Case 2: primary rendered, version proposed -> version removed, primary stays.
    _v20_seed_clip(engine, project_id, "g2_p", 6, aspect="9:16", status="rendered")
    _v20_seed_clip(engine, project_id, "g2_v", 7, aspect="16:9", status="proposed", version_of="g2_p")

    # Case 3: primary ready with queued job (survives), version ready without job (removed).
    _v20_seed_clip(engine, project_id, "g3_p", 8, aspect="9:16", status="ready")
    _v20_seed_clip(engine, project_id, "g3_v", 9, aspect="16:9", status="ready", version_of="g3_p")
    with Session(engine) as s:
        s.add(Job(id="j_g3p", type="render", project_id=project_id, clip_id="g3_p", status="queued"))
        s.commit()

    # Case 4: primary ready without job (removed), version ready with queued job (survives & promoted).
    _v20_seed_clip(engine, project_id, "g4_p", 10, aspect="9:16", status="ready")
    _v20_seed_clip(engine, project_id, "g4_v", 11, aspect="16:9", status="ready", version_of="g4_p")
    with Session(engine) as s:
        s.add(Job(id="j_g4v", type="render", project_id=project_id, clip_id="g4_v", status="queued"))
        s.commit()

    # Case 5: two groups both losing primary get their own surviving primary.
    _v20_seed_clip(engine, project_id, "g5_p", 12, aspect="9:16", status="ready")
    _v20_seed_clip(engine, project_id, "g5_v", 13, aspect="16:9", status="rendered", version_of="g5_p")

    build_clips_from_picks(engine, project_id, [_pick(0.0, 20.0, 75)], deps)

    with Session(engine) as s:
        rows = {c.id: c for c in s.exec(select(Clip).where(Clip.project_id == project_id)).all()}

    for gone in ("g1_p", "g1_45", "g2_v", "g3_v", "g4_p", "g5_p"):
        assert gone not in rows
    assert rows["g1_169"].version_of is None
    assert rows["g1_11"].version_of == "g1_169"
    assert {k: v for k, v in rows["g1_169"].model_dump().items() if k != "version_of"} == {
        k: v for k, v in before_169.items() if k != "version_of"
    }
    assert {k: v for k, v in rows["g1_11"].model_dump().items() if k != "version_of"} == {
        k: v for k, v in before_11.items() if k != "version_of"
    }
    assert rows["g2_p"].version_of is None
    assert rows["g3_p"].version_of is None
    assert rows["g4_v"].version_of is None
    assert rows["g5_v"].version_of is None
    _assert_groups_valid(engine)


def test_reanalysis_holds_the_write_lock_while_picking_a_new_primary(engine, settings, project_id, monkeypatch):
    """A duplicate made between the read and the delete would point to a deleted primary."""
    import sqlite3

    from app.worker import prepare

    media = FakeMedia()
    deps = PrepareDeps(settings=settings, reframe=media.reframe, thumbnail=media.thumbnail)
    _v20_seed_clip(engine, project_id, "p", 1, aspect="9:16", status="ready")
    promote = prepare.promote_survivors
    outcomes = []

    def promote_while_another_writer_tries(session, deleted_ids):
        other = sqlite3.connect(engine.url.database, timeout=0)
        try:
            other.execute("BEGIN IMMEDIATE")
            outcomes.append("written")
            other.rollback()
        except sqlite3.OperationalError as exc:
            outcomes.append(str(exc))
        finally:
            other.close()
        promote(session, deleted_ids)

    monkeypatch.setattr(prepare, "promote_survivors", promote_while_another_writer_tries)
    build_clips_from_picks(engine, project_id, [_pick(0.0, 20.0, 75)], deps)

    assert outcomes == ["database is locked"]
