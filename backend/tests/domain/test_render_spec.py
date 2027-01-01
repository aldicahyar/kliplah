import re
import struct
import zlib
from pathlib import Path

import pytest
from sqlmodel import Session

from app.core.config import Settings
from app.core.errors import AppError
from app.core.models import SubtitleLine, VideoMeta, Word
from app.db.engine import get_engine, init_db
from app.db.tables import Asset, Clip, Project
from app.domain.bumper import normalize_bumpers
from app.domain.clip_doc import subtitles_from_m1, to_clip_plan
from app.domain.fonts import FONTS_DIR
from app.domain.render_spec import DiskSourceResolver, clip_output_dir, compose_render_spec
from app.domain.style import deep_merge, default_style
from app.pipeline.caption_layout import line_height
from app.pipeline.overlays import EMOJI_DIR, SPEAKER_EMOJI_DISTANCE_FACTOR, SPEAKER_EMOJI_SIZE
from app.pipeline.render import _layout, build_render_command
from app.pipeline.render_v2 import LogoInput, PieceInput, PngOverlay, SecondaryInput, build_render_command_v2
from app.pipeline.subtitles import build_ass, load_presets
from tests.pipeline.ass_helpers import dialogues, drawing_bounds, plain_text, position

M1_LINES = [
    SubtitleLine(
        id=1,
        start=0.2,
        end=1.4,
        text="halo semua apa kabar",
        words=[
            Word(w="halo", start=0.2, end=0.5),
            Word(w="semua", start=0.5, end=0.8),
            Word(w="apa", start=0.8, end=1.0),
            Word(w="kabar", start=1.0, end=1.4),
        ],
    ),
    SubtitleLine(
        id=2,
        start=1.6,
        end=2.4,
        text="baik sekali",
        edited=True,
        words=[Word(w="baik", start=1.6, end=1.9, approx=True), Word(w="sekali", start=1.9, end=2.4, approx=True)],
    ),
]

M1_LIKE = {
    "subtitle": {"size": 72, "outline_width": 6, "position": {"anchor": "bottom", "offset_y": 420}},
    "hook": {"size": 84, "outline_width": 7, "duration": 3.0, "position": {"anchor": "top", "offset_y": 260}},
}


def _write_png(path: Path, width: int = 64, height: int = 64) -> Path:
    def chunk(tag: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    path.parent.mkdir(parents=True, exist_ok=True)
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    row = b"\x00" + b"\xff\x00\x00\xff" * width
    idat = zlib.compress(row * height)
    path.write_bytes(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", idat) + chunk(b"IEND", b""))
    return path


def _make_clip(**kw) -> Clip:
    base = dict(
        id="c1",
        project_id="p1",
        origin="ai",
        rank=1,
        score=80,
        llm_score=8,
        category="hot_take",
        reason="opini tajam",
        pieces=[{"project_id": "p1", "start": 10.0, "end": 40.0}],
        layout_segments=[
            {"start": 0.0, "end": 12.0, "layout": "face_crop", "params": {"x": 0.4, "zoom": 1.0}},
            {"start": 12.0, "end": 30.0, "layout": "fit_blur"},
        ],
        hook_text="Ini rahasianya",
        subtitles=subtitles_from_m1(M1_LINES),
        captions={
            "tiktok": {"title": "T", "caption": "cap tt", "hashtags": ["#a"]},
            "reels": {"title": "R", "caption": "cap r", "hashtags": ["#b"]},
            "shorts": {"title": "S", "caption": "cap s", "hashtags": ["#c"]},
        },
    )
    base.update(kw)
    return Clip(**base)


class FakeResolver:
    def __init__(
        self,
        *,
        size: tuple[int, int] = (1920, 1080),
        has_audio: bool = True,
        boxes: dict[str, dict | None] | None = None,
        secondaries: dict[tuple[str, float], SecondaryInput] | None = None,
        source_root: Path = Path("media"),
    ):
        self.size = size
        self.has_audio = has_audio
        self.boxes = boxes or {}
        self.secondaries = secondaries or {}
        self.source_root = source_root
        self.secondary_calls: list[tuple[str, float]] = []

    def piece(self, project_id: str, start: float, end: float) -> PieceInput:
        return PieceInput(
            path=self.source_root / f"{project_id}.mp4",
            start=start,
            end=end,
            width=self.size[0],
            height=self.size[1],
            has_audio=self.has_audio,
        )

    def secondary(self, project_id: str, start: float) -> SecondaryInput:
        self.secondary_calls.append((project_id, start))
        key = (project_id, start)
        if key in self.secondaries:
            return self.secondaries[key]
        return SecondaryInput(path=self.source_root / f"{project_id}_sec.mp4", start=start, width=1280, height=720)

    def facecam_box(self, project_id: str) -> dict | None:
        return self.boxes.get(project_id)


@pytest.fixture
def settings(tmp_path):
    return Settings(_env_file=None, data_dir=tmp_path)


@pytest.fixture
def engine(settings):
    eng = get_engine(settings)
    init_db(eng)
    return eng


def test_legacy_single_piece_clip_renders_same_layout_filters_as_m1(settings):
    clip = _make_clip()
    resolver = FakeResolver(size=(1920, 1080))
    spec = compose_render_spec(clip, default_style(), resolver, settings)
    plan, _ = to_clip_plan(clip, default_style())

    src = resolver.piece("p1", 10.0, 40.0).path
    m1_cmd = build_render_command(
        src,
        1920,
        1080,
        10.0,
        40.0,
        plan.reframe_segments,
        spec.ass_path,
        FONTS_DIR,
        Path("m1.partial.mp4"),
    )
    v2_cmd = build_render_command_v2(spec, Path("v2.partial.mp4"))

    m1_fc = m1_cmd[m1_cmd.index("-filter_complex") + 1]
    v2_fc = v2_cmd[v2_cmd.index("-filter_complex") + 1]

    for idx, seg in enumerate(plan.reframe_segments):
        m1_layout_filter = _layout(idx, seg, 1920, 1080)
        assert m1_layout_filter in m1_fc
        assert m1_layout_filter in v2_fc


@pytest.mark.parametrize("mode,m1_preset", [("line", "klasik"), ("highlight_word", "sorot_kata")])
def test_default_style_ass_in_spec_matches_m1_bytes(settings, mode, m1_preset):
    clip = _make_clip(style_override={"subtitle": {"mode": mode}})
    m1_style = deep_merge(default_style(), M1_LIKE)
    resolver = FakeResolver()

    spec = compose_render_spec(clip, m1_style, resolver, settings)
    assert spec.ass_path == clip_output_dir(clip, settings) / "subs.ass"
    m1_ass = build_ass(M1_LINES, "Ini rahasianya", 3.0, m1_preset, load_presets())
    assert spec.ass_path.read_text(encoding="utf-8") == m1_ass

    # default_style() also matches M1 adapter build_ass bytes
    clip_def = _make_clip(id="c_def", style_override={"subtitle": {"mode": mode}})
    spec_def = compose_render_spec(clip_def, default_style(), resolver, settings)
    plan_def, presets_def = to_clip_plan(clip_def, default_style())
    assert spec_def.ass_path.read_text(encoding="utf-8") == build_ass(
        plan_def.subtitles,
        plan_def.materials.hook,
        plan_def.hook_duration_sec,
        plan_def.caption_preset,
        presets_def,
    )


def test_style_override_changes_font_and_box_in_spec(settings):
    clip = _make_clip(
        style_override={
            "font_family": "Anton",
            "subtitle": {
                "box": {"enabled": True, "color": "#112233", "opacity": 0.6, "padding": 22, "radius": 10},
                "uppercase": True,
            },
            "hook": {"duration": "full"},
        }
    )
    spec = compose_render_spec(clip, default_style(), FakeResolver(), settings)
    assert spec.fonts_dir == FONTS_DIR
    ass = spec.ass_path.read_text(encoding="utf-8")
    assert "Style: Hook,Anton," in ass
    assert "Style: Sub,Anton," in ass
    # Vector box replaces BorderStyle=3; filled box hides text outline (Outline=0) and draws SubBox.
    sub_style_line = next(l for l in ass.splitlines() if l.startswith("Style: Sub,"))
    fields = sub_style_line[len("Style: ") :].split(",")
    assert fields[1] == "Anton"
    assert fields[15] == "1"
    assert fields[16] == "0"
    sub_box_events = [l for l in ass.splitlines() if l.startswith("Dialogue: ") and ",SubBox," in l]
    assert len(sub_box_events) >= 1
    assert r"\1c&H00332211&" in sub_box_events[0]
    assert r"\1a&H66&" in sub_box_events[0]
    assert ",0:00:00.00,0:00:30.00,Hook," in ass
    assert "HALO SEMUA APA KABAR" in ass


def test_compilation_uses_clip_style_not_project_style(engine, settings):
    with Session(engine) as s:
        p1 = Project(youtube_url="https://youtu.be/dQw4w9WgXcQ", style={"font_family": "Rubik Bold"})
        p2 = Project(youtube_url="https://youtu.be/dQw4w9WgXcQ", style={"font_family": "Bebas Neue"})
        s.add(p1)
        s.add(p2)
        s.commit()
        pid1, pid2 = p1.id, p2.id
        comp = Clip(
            id="comp1",
            project_id=None,
            kind="compilation",
            origin="manual",
            rank=1,
            score=0,
            pieces=[{"project_id": pid1, "start": 0.0, "end": 5.0}, {"project_id": pid2, "start": 2.0, "end": 7.0}],
            layout_segments=[{"start": 0.0, "end": 10.0, "layout": "fit_solid"}],
            style=deep_merge(default_style(), {"font_family": "Anton", "background": {"type": "solid", "color": "#223344"}}),
            style_override={"subtitle": {"size": 88}},
            hook_text="Kompilasi",
        )
        s.add(comp)
        s.commit()

    from app.services.styles import clip_base_style

    with Session(engine) as s:
        loaded_comp = s.get(Clip, "comp1")
        base_style = clip_base_style(s, loaded_comp)

    spec = compose_render_spec(loaded_comp, base_style, FakeResolver(), settings)
    assert spec.ass_path == Path(settings.data_dir) / "compilations" / "comp1" / "subs.ass"
    ass = spec.ass_path.read_text(encoding="utf-8")
    assert "Style: Sub,Anton,88," in ass
    assert "Rubik" not in ass
    assert "Bebas" not in ass
    assert len(spec.pieces) == 2
    assert [(seg.start, seg.end, seg.piece_index) for seg in spec.segments] == [
        (0.0, 5.0, 0),
        (5.0, 10.0, 1),
    ]
    assert spec.segments[0].background == {"type": "solid", "color": "#223344"}


def test_facecam_layout_without_box_is_validation_error(settings):
    for layout in ("facecam_gameplay", "gameplay_full", "facecam_full"):
        clip = _make_clip(layout_segments=[{"start": 0.0, "end": 30.0, "layout": layout}])
        with pytest.raises(AppError) as exc:
            compose_render_spec(clip, default_style(), FakeResolver(boxes={}), settings)
        assert exc.value.code == "VALIDATION"
        assert exc.value.status == 422
        assert exc.value.message == "Kotak facecam belum diatur untuk potongan ini. Atur atau deteksi dulu."
        assert not (clip_output_dir(clip, settings) / "subs.ass").exists()

    # Multi-piece: piece 0 has box, piece 1 lacks box and requests facecam_full -> error
    box = {"x": 0.7, "y": 0.7, "w": 0.2, "h": 0.25}
    comp = _make_clip(
        id="c_multi_fc",
        project_id=None,
        kind="compilation",
        pieces=[{"project_id": "p_box", "start": 0.0, "end": 5.0}, {"project_id": "p_nobox", "start": 0.0, "end": 5.0}],
        layout_segments=[
            {"start": 0.0, "end": 5.0, "layout": "facecam_gameplay"},
            {"start": 5.0, "end": 10.0, "layout": "facecam_full"},
        ],
    )
    with pytest.raises(AppError) as exc2:
        compose_render_spec(comp, default_style(), FakeResolver(boxes={"p_box": box}), settings)
    assert exc2.value.code == "VALIDATION"
    assert exc2.value.status == 422


def test_stack_secondary_outside_ranges_is_validation_error(engine, settings):
    with Session(engine) as s:
        main_p = Project(status="ready", duration_sec=60.0)
        sec_p = Project(status="ready", duration_sec=300.0, ranges=[[0.0, 30.0], [100.0, 150.0]])
        s.add(main_p)
        s.add(sec_p)
        s.commit()
        main_id, sec_id = main_p.id, sec_p.id

    main_dir = Path(settings.data_dir) / "projects" / main_id
    main_dir.mkdir(parents=True, exist_ok=True)
    (main_dir / "source.mp4").write_bytes(b"v")

    sec_dir = Path(settings.data_dir) / "projects" / sec_id
    sec_dir.mkdir(parents=True, exist_ok=True)
    (sec_dir / "source_r0.mp4").write_bytes(b"v0")
    (sec_dir / "source_r1.mp4").write_bytes(b"v1")
    meta = VideoMeta(
        source_type="youtube",
        project_id=sec_id,
        title="Sec",
        duration=300.0,
        ranges=[
            {"index": 0, "start": 0.0, "end": 30.0, "file": "source_r0.mp4"},
            {"index": 1, "start": 100.0, "end": 150.0, "file": "source_r1.mp4"},
        ],
    )
    (sec_dir / "meta.json").write_text(meta.model_dump_json(), encoding="utf-8")

    def fake_probe(_path: Path) -> dict:
        return {"streams": [{"codec_type": "video", "width": 1280, "height": 720}, {"codec_type": "audio"}]}

    for bad_start in (30.0, 50.0, 150.0, 200.0, 300.0, 350.0):
        clip = _make_clip(
            id=f"c_bad_{bad_start}",
            project_id=main_id,
            pieces=[{"project_id": main_id, "start": 0.0, "end": 10.0}],
            layout_segments=[
                {
                    "start": 0.0,
                    "end": 10.0,
                    "layout": "stack",
                    "params": {"secondary": {"project_id": sec_id, "start": bad_start}},
                }
            ],
        )
        with Session(engine) as s:
            resolver = DiskSourceResolver(s, settings, probe=fake_probe)
            with pytest.raises(AppError) as exc:
                compose_render_spec(clip, default_style(), resolver, settings, session=s)
        assert exc.value.code == "VALIDATION"
        assert exc.value.status == 422

    # Valid secondary inside r1 (start=110.0 -> local 10.0) and deduplicated across two segments
    ok_clip = _make_clip(
        id="c_ok_stack",
        project_id=main_id,
        pieces=[
            {"project_id": main_id, "start": 0.0, "end": 5.0},
            {"project_id": main_id, "start": 10.0, "end": 15.0},
        ],
        layout_segments=[
            {
                "start": 0.0,
                "end": 10.0,
                "layout": "stack",
                "params": {"secondary": {"project_id": sec_id, "start": 110.0}},
            }
        ],
    )
    with Session(engine) as s:
        resolver = DiskSourceResolver(s, settings, probe=fake_probe)
        spec = compose_render_spec(ok_clip, default_style(), resolver, settings, session=s)
    assert spec.secondaries == [SecondaryInput(path=sec_dir / "source_r1.mp4", start=10.0, width=1280, height=720)]
    assert [seg.secondary_index for seg in spec.segments] == [0, 0]


def test_spec_includes_png_overlays_and_logo(engine, settings):
    logo_path = _write_png(Path(settings.data_dir) / "assets" / "brand.png")
    with Session(engine) as s:
        p = Project(status="ready")
        asset = Asset(id="logo-1", type="logo", path="assets/brand.png")
        s.add(p)
        s.add(asset)
        s.commit()
        pid = p.id

    subs = [
        {"id": 0, "start": 0.5, "end": 2.0, "text": "lucu", "speaker_emoji": "😂", "words": []},
        {"id": 1, "start": 2.5, "end": 4.0, "text": "biasa", "speaker_emoji": None, "words": []},
    ]
    overlays = [
        {"id": "ov1", "type": "label", "start": 0.5, "end": 2.0, "x": 0.5, "y": 0.25, "text": "Puncak"},
        {"id": "ov2", "type": "arrow", "start": 1.0, "end": 3.0, "x": 0.3, "y": 0.6, "rotation": -20.0},
        {"id": "ov3", "type": "emoji", "start": 1.5, "end": 3.5, "x": 0.7, "y": 0.4, "emoji": "🔥", "style": {"size": 180}},
    ]
    clip = _make_clip(
        id="c_ov",
        project_id=pid,
        pieces=[{"project_id": pid, "start": 0.0, "end": 10.0}],
        layout_segments=[{"start": 0.0, "end": 10.0, "layout": "fit_blur"}],
        subtitles=subs,
        overlays=overlays,
    )
    style = deep_merge(
        default_style(),
        {
            "subtitle": {"speaker_emoji": True},
            "logo": {"enabled": True, "asset_id": "logo-1", "anchor": "top-right", "size": 120, "opacity": 0.8},
        },
    )

    with Session(engine) as s:
        spec = compose_render_spec(clip, style, FakeResolver(), settings, session=s)

    assert spec.logo == LogoInput(path=logo_path, anchor="top-right", size=120, opacity=0.8)
    assert len(spec.png_overlays) == 2
    assert spec.png_overlays[0] == PngOverlay(
        path=EMOJI_DIR / "1f525.png", x=0.7, y=0.4, size=180, start=1.5, end=3.5, rotation=0.0
    )
    assert spec.png_overlays[1].path == EMOJI_DIR / "1f602.png"
    assert spec.png_overlays[1].start == 0.5 and spec.png_overlays[1].end == 2.0

    ass = spec.ass_path.read_text(encoding="utf-8")
    assert "Style: Label," in ass
    assert "Style: Arrow," in ass
    assert ",Label," in ass and "Puncak" in ass
    assert ",Arrow," in ass
    assert "🔥" not in ass and "😂" not in ass


def test_disk_resolver_handles_missing_file_out_of_range_and_silent_video(engine, settings):
    with Session(engine) as s:
        p_missing = Project(status="ready", duration_sec=30.0)
        p_silent = Project(status="ready", duration_sec=30.0)
        p_ranged = Project(status="ready", duration_sec=300.0, ranges=[[0.0, 20.0], [100.0, 120.0]])
        s.add_all([p_missing, p_silent, p_ranged])
        s.commit()
        id_missing, id_silent, id_ranged = p_missing.id, p_silent.id, p_ranged.id

    silent_dir = Path(settings.data_dir) / "projects" / id_silent
    silent_dir.mkdir(parents=True, exist_ok=True)
    (silent_dir / "source.mp4").write_bytes(b"v")

    ranged_dir = Path(settings.data_dir) / "projects" / id_ranged
    ranged_dir.mkdir(parents=True, exist_ok=True)
    (ranged_dir / "source_r0.mp4").write_bytes(b"r0")
    meta = VideoMeta(
        source_type="youtube",
        project_id=id_ranged,
        title="R",
        duration=300.0,
        ranges=[
            {"index": 0, "start": 0.0, "end": 20.0, "file": "source_r0.mp4"},
            {"index": 1, "start": 100.0, "end": 120.0, "file": "source_r1.mp4"},
        ],
    )
    (ranged_dir / "meta.json").write_text(meta.model_dump_json(), encoding="utf-8")

    def silent_probe(_path: Path) -> dict:
        return {"streams": [{"codec_type": "video", "width": 720, "height": 1280}], "format": {"duration": "25.0"}}

    with Session(engine) as s:
        resolver = DiskSourceResolver(s, settings, probe=silent_probe)

        # Missing source.mp4 -> INVALID_STATE 409
        with pytest.raises(AppError) as exc_missing:
            resolver.piece(id_missing, 0.0, 5.0)
        assert exc_missing.value.code == "INVALID_STATE"
        assert exc_missing.value.status == 409
        assert exc_missing.value.message == "Video sumber sudah dihapus"

        # Past duration_sec -> VALIDATION 422
        with pytest.raises(AppError) as exc_dur:
            resolver.piece(id_silent, 10.0, 35.0)
        assert exc_dur.value.code == "VALIDATION" and exc_dur.value.status == 422

        # Out-of-range piece -> VALIDATION 422
        with pytest.raises(AppError) as exc_rng:
            resolver.piece(id_ranged, 50.0, 60.0)
        assert exc_rng.value.code == "VALIDATION" and exc_rng.value.status == 422

        # Silent video -> has_audio=False
        pi = resolver.piece(id_silent, 1.0, 6.0)
        assert pi == PieceInput(path=silent_dir / "source.mp4", start=1.0, end=6.0, width=720, height=1280, has_audio=False)


def test_compose_render_spec_rejects_malformed_box_and_missing_logo_before_writing_ass(engine, settings):
    with Session(engine) as s:
        p = Project(status="ready")
        s.add(p)
        s.commit()
        pid = p.id

    bad_box_clip = _make_clip(
        id="c_bad_box",
        project_id=pid,
        pieces=[{"project_id": pid, "start": 0.0, "end": 5.0}],
        layout_segments=[{"start": 0.0, "end": 5.0, "layout": "facecam_full"}],
    )
    with pytest.raises(AppError) as exc_box:
        compose_render_spec(
            bad_box_clip,
            default_style(),
            FakeResolver(boxes={pid: {"x": 0.9, "y": 0.9, "w": 0.5, "h": 0.5}}),
            settings,
        )
    assert exc_box.value.code == "VALIDATION" and exc_box.value.status == 422
    assert not (clip_output_dir(bad_box_clip, settings) / "subs.ass").exists()

    bad_logo_clip = _make_clip(
        id="c_bad_logo",
        project_id=pid,
        pieces=[{"project_id": pid, "start": 0.0, "end": 5.0}],
        layout_segments=[{"start": 0.0, "end": 5.0, "layout": "fit_blur"}],
        style_override={"logo": {"enabled": True, "asset_id": "missing", "anchor": "top-left", "size": 80, "opacity": 1.0}},
    )
    with Session(engine) as s:
        with pytest.raises(AppError) as exc_logo:
            compose_render_spec(bad_logo_clip, default_style(), FakeResolver(), settings, session=s)
    assert exc_logo.value.code == "VALIDATION" and exc_logo.value.status == 422
    assert not (clip_output_dir(bad_logo_clip, settings) / "subs.ass").exists()


def test_disk_resolver_invalid_state_errors_have_status_409(engine, settings):
    with Session(engine) as s:
        p_missing = Project(status="ready", duration_sec=30.0)
        p_corrupt = Project(status="ready", duration_sec=30.0)
        s.add_all([p_missing, p_corrupt])
        s.commit()
        id_missing, id_corrupt = p_missing.id, p_corrupt.id

    corrupt_dir = Path(settings.data_dir) / "projects" / id_corrupt
    corrupt_dir.mkdir(parents=True, exist_ok=True)
    (corrupt_dir / "source.mp4").write_bytes(b"corrupt")

    def audio_only_probe(_path: Path) -> dict:
        return {"streams": [{"codec_type": "audio"}]}

    with Session(engine) as s:
        resolver = DiskSourceResolver(s, settings, probe=audio_only_probe)

        for call in (
            lambda: resolver.piece(id_missing, 0.0, 5.0),
            lambda: resolver.secondary(id_missing, 1.0),
            lambda: resolver.piece(id_corrupt, 0.0, 5.0),
            lambda: resolver.secondary(id_corrupt, 1.0),
        ):
            with pytest.raises(AppError) as exc:
                call()
            assert (exc.value.code, exc.value.status) == ("INVALID_STATE", 409)

        corrupt_clip = _make_clip(
            id="c_corrupt_src",
            project_id=id_corrupt,
            pieces=[{"project_id": id_corrupt, "start": 0.0, "end": 5.0}],
            layout_segments=[{"start": 0.0, "end": 5.0, "layout": "fit_blur"}],
        )
        with pytest.raises(AppError) as exc_compose:
            compose_render_spec(corrupt_clip, default_style(), resolver, settings, session=s)
        assert (exc_compose.value.code, exc_compose.value.status) == ("INVALID_STATE", 409)


def test_render_spec_highlights_edited_synced_line(tmp_path):
    settings = Settings(data_dir=str(tmp_path / "data"))
    clip = _make_clip(
        id="c_hl_edited",
        subtitles=[
            {
                "id": 0,
                "start": 0.2,
                "end": 1.4,
                "text": "baik sekali",
                "edited": True,
                "source": "whisper",
                "words": [
                    {"w": "baik", "start": 0.2, "end": 0.8, "approx": False},
                    {"w": "sekali", "start": 0.8, "end": 1.4, "approx": False},
                ],
            }
        ],
        style_override={"subtitle": {"mode": "highlight_word", "highlight_color": "#FFE14D"}},
    )
    ass_path = tmp_path / "subs.ass"
    compose_render_spec(clip, default_style(), FakeResolver(), settings, ass_path=ass_path)
    ass_text = ass_path.read_text(encoding="utf-8")
    sub_lines = [l for l in ass_text.splitlines() if l.startswith("Dialogue:") and ",Sub," in l]
    assert len(sub_lines) == 2
    assert r"\c&H004DE1FF&" in sub_lines[0]
    assert r"\c&H004DE1FF&" in sub_lines[1]


def test_compose_resolves_follow_none_custom(tmp_path):
    settings = Settings(data_dir=str(tmp_path / "data"))
    warm = {"brightness": 5, "contrast": 0, "saturation": 10, "temperature": 40}
    bw = {"brightness": 0, "contrast": 15, "saturation": -100, "temperature": 0}
    clip = _make_clip(
        id="c_color_resolve",
        pieces=[
            {"project_id": "p1", "start": 0.0, "end": 10.0},
            {"project_id": "p1", "start": 20.0, "end": 30.0},
        ],
        layout_segments=[
            {"start": 0.0, "end": 6.0, "layout": "fit_blur"},
            {"start": 6.0, "end": 14.0, "layout": "fit_blur", "color": {"mode": "none"}},
            {"start": 14.0, "end": 18.0, "layout": "fit_blur", "color": {"mode": "custom", **bw}},
            {
                "start": 18.0,
                "end": 20.0,
                "layout": "fit_blur",
                "color": {"mode": "custom", "brightness": 0, "contrast": 0, "saturation": 0, "temperature": 0},
            },
        ],
        style_override={"color_filter": warm},
    )
    spec = compose_render_spec(clip, default_style(), FakeResolver(), settings, ass_path=tmp_path / "subs.ass")
    # Piece boundary at 10.0 splits segment [6..14] (none) into [6..10] and [10..14]
    assert [(s.start, s.end, s.color) for s in spec.segments] == [
        (0.0, 6.0, warm),
        (6.0, 10.0, None),
        (10.0, 14.0, None),
        (14.0, 18.0, bw),
        (18.0, 20.0, None),
    ]

    neutral_clip = _make_clip(
        id="c_color_neutral",
        pieces=[{"project_id": "p1", "start": 0.0, "end": 10.0}],
        layout_segments=[{"start": 0.0, "end": 10.0, "layout": "fit_blur"}],
    )
    neutral_spec = compose_render_spec(
        neutral_clip, default_style(), FakeResolver(), settings, ass_path=tmp_path / "subs_n.ass"
    )
    assert [s.color for s in neutral_spec.segments] == [None]


def test_missing_asset_raises_422(tmp_path):
    settings = Settings(data_dir=str(tmp_path / "data"))
    engine = get_engine(settings)
    init_db(engine)
    logo_path = _write_png(Path(settings.data_dir) / "assets" / "logo1.png")
    with Session(engine) as s:
        s.add(Asset(id="logo1", type="logo", path=str(logo_path)))
        s.add(Asset(id="gone_file", type="image", path="assets/does_not_exist.png", width=100, height=100))
        s.commit()

        for bad_id in ("missing_row", "gone_file", "logo1"):
            clip = _make_clip(
                pieces=[{"project_id": "p1", "start": 0.0, "end": 10.0}],
                layout_segments=[{"start": 0.0, "end": 10.0, "layout": "fit_blur"}],
                overlays=[
                    {
                        "id": "st1",
                        "type": "sticker",
                        "start": 0.0,
                        "end": 3.0,
                        "x": 0.5,
                        "y": 0.5,
                        "source": {"kind": "asset", "asset_id": bad_id, "aspect": 1.0},
                        "style": {"size": 200, "opacity": 1.0},
                    }
                ],
            )
            with pytest.raises(AppError) as exc:
                compose_render_spec(clip, default_style(), FakeResolver(), settings, session=s, ass_path=tmp_path / "s.ass")
            assert exc.value.status == 422
            assert exc.value.code == "VALIDATION"
            assert exc.value.message == "Gambar stiker tidak ditemukan; hapus atau ganti unsurnya"


def test_hidden_asset_still_renders(tmp_path):
    from datetime import datetime, timezone

    settings = Settings(data_dir=str(tmp_path / "data"))
    engine = get_engine(settings)
    init_db(engine)
    img_path = _write_png(Path(settings.data_dir) / "assets" / "hid1.png", width=300, height=150)
    with Session(engine) as s:
        s.add(
            Asset(
                id="hid1",
                type="image",
                path="assets/hid1.png",
                width=300,
                height=150,
                name="lama.png",
                hidden_at=datetime(2026, 12, 15, tzinfo=timezone.utc),
            )
        )
        s.commit()
        clip = _make_clip(
            pieces=[{"project_id": "p1", "start": 0.0, "end": 10.0}],
            layout_segments=[{"start": 0.0, "end": 10.0, "layout": "fit_blur"}],
            overlays=[
                {
                    "id": "st1",
                    "type": "sticker",
                    "start": 1.0,
                    "end": 4.0,
                    "x": 0.5,
                    "y": 0.5,
                    "source": {"kind": "asset", "asset_id": "hid1", "aspect": 2.0},
                    "style": {"size": 240, "opacity": 0.9},
                }
            ],
        )
        spec = compose_render_spec(clip, default_style(), FakeResolver(), settings, session=s, ass_path=tmp_path / "s.ass")
        assert len(spec.png_overlays) == 1
        assert spec.png_overlays[0].path == img_path
        assert spec.png_overlays[0].legacy is False


def test_invalid_effects_422(tmp_path):
    settings = Settings(data_dir=str(tmp_path / "data"))
    clip = _make_clip(
        id="c_bad_fx",
        pieces=[{"project_id": "p1", "start": 0.0, "end": 10.0}],
        layout_segments=[{"start": 0.0, "end": 10.0, "layout": "fit_blur"}],
        effects=[{"id": "bad", "type": "zoom", "start": 1.0, "end": 3.0, "scale": 9.9, "x": 0.5, "y": 0.5, "motion": "instant"}],
    )
    with pytest.raises(AppError) as exc:
        compose_render_spec(clip, default_style(), FakeResolver(), settings, ass_path=tmp_path / "subs.ass")
    assert exc.value.code == "VALIDATION" and exc.value.status == 422
    assert exc.value.message == "Data efek klip tidak valid."


def test_first_segment_transition_ignored_in_compose(tmp_path):
    settings = Settings(data_dir=str(tmp_path / "data"))
    clip = _make_clip(
        id="c_seg0_tr",
        pieces=[{"project_id": "p1", "start": 0.0, "end": 10.0}],
        layout_segments=[
            {"start": 0.0, "end": 10.0, "layout": "fit_blur", "transition": {"type": "dip_black", "duration": 0.4}}
        ],
        effects=[],
    )
    spec = compose_render_spec(clip, default_style(), FakeResolver(), settings, ass_path=tmp_path / "subs.ass")
    assert spec.video_fx is None



def test_compose_uses_the_clip_canvas(tmp_path, settings):
    override = {"subtitle": {"position": {"anchor": "bottom", "offset_y": 420}}}
    clip = _make_clip(aspect="16:9", style_override=override)
    spec = compose_render_spec(clip, default_style(), FakeResolver(), settings, ass_path=tmp_path / "subs.ass")
    ass = (tmp_path / "subs.ass").read_text(encoding="utf-8")
    margin_v = next(ln for ln in ass.splitlines() if ln.startswith("Style: Sub,")).split(",")[21]
    assert spec.canvas.id == "16:9"
    assert "PlayResX: 1920\nPlayResY: 1080" in ass
    assert margin_v == "236"  # 420 scaled once; twice would be 133
    assert clip.style_override == override


@pytest.mark.parametrize("aspect", ["3:4", "1:1", "16:9", "2.39:1"])
@pytest.mark.parametrize("anchor", ["top", "middle", "bottom"])
def test_speaker_emoji_sits_above_the_subtitle_on_every_canvas(tmp_path, settings, aspect, anchor):
    style = deep_merge(default_style(), {"subtitle": {"speaker_emoji": True, "size": 100,
                                                     "position": {"anchor": anchor, "offset_y": 384}}})
    clip = _make_clip(aspect=aspect, subtitles=[
        {"id": 0, "start": 0.5, "end": 2.0, "text": "lucu", "speaker_emoji": "\U0001f602", "words": []}])
    spec = compose_render_spec(clip, style, FakeResolver(), settings, ass_path=tmp_path / "subs.ass")
    height = spec.canvas.height
    offset = height / 5  # 384 of 1920
    text_top = {"top": offset, "middle": height / 2 + offset - 50, "bottom": height - offset - 100}[anchor]
    assert spec.png_overlays[0].y * height == pytest.approx(max(48, text_top - 1.2 * 96), abs=1)


def test_compose_rejects_an_unknown_stored_aspect(tmp_path, settings):
    with pytest.raises(AppError) as exc:
        compose_render_spec(_make_clip(aspect="2:1"), default_style(), FakeResolver(), settings,
                            ass_path=tmp_path / "subs.ass")
    assert exc.value.code == "VALIDATION"
    assert not (tmp_path / "subs.ass").exists()


@pytest.mark.parametrize("flag, project_id, channel, shown", [
    (True, "p1", "Budi", True),
    (False, "p1", "Budi", False),
    (True, "p1", None, False),
    (True, None, "Budi", False),
])
def test_source_label_is_drawn_only_when_on_and_named(engine, settings, tmp_path, flag, project_id, channel, shown):
    """V21: the switch is the clip's, the name is the project's; a compilation has no project of its own."""
    ass_path = tmp_path / "subs.ass"
    with Session(engine) as s:
        s.add(Project(id="p1", channel=channel, status="ready"))
        s.commit()
        clip = _make_clip(project_id=project_id, source_label_on=flag)
        compose_render_spec(clip, default_style(), FakeResolver(), settings, session=s, ass_path=ass_path)
    text = ass_path.read_text(encoding="utf-8")
    assert ("YT: Budi" in text) is shown
    assert ("SourceLabel" in text) is shown


_CARD = {"kind": "kartu", "duration": 3.0, "preset": "polos_warna", "pictures": []}
_VIDEO = {"kind": "video", "duration": 3.0, "asset_id": "v1"}


@pytest.mark.parametrize("bumpers, on_footage", [
    ({"outro": _CARD}, False), ({"outro": _VIDEO}, True), ({"intro": _CARD}, True), (None, True)])
def test_label_moves_to_the_outro_card_and_comes_back(engine, settings, tmp_path, bumpers, on_footage):
    """V23: the credit is in the video exactly once, whatever happens to the outro."""
    ass_path = tmp_path / "subs.ass"
    with Session(engine) as s:
        s.add(Project(id="p1", channel="Budi", status="ready"))
        s.commit()
        clip = _make_clip(project_id="p1", source_label_on=True, bumpers=normalize_bumpers(bumpers),
                          style_override={"source_label": {"timing": "outro"}})
        compose_render_spec(clip, default_style(), FakeResolver(), settings, session=s, ass_path=ass_path)
    assert ("YT: Budi" in ass_path.read_text(encoding="utf-8")) is on_footage


@pytest.mark.parametrize("transfer, expected", [
    ("arib-std-b67", "arib-std-b67"), ("smpte2084", "smpte2084"), ("bt709", None), ("unknown", None), (None, None)])
def test_the_resolver_recognizes_hdr_sources(engine, settings, transfer, expected):
    folder = Path(settings.data_dir) / "projects" / "p1"
    folder.mkdir(parents=True)
    (folder / "source.mp4").write_bytes(b"v")
    video = {"codec_type": "video", "width": 1920, "height": 1080, **({"color_transfer": transfer} if transfer else {})}
    with Session(engine) as s:
        s.add(Project(id="p1", status="ready"))
        s.commit()
        resolver = DiskSourceResolver(s, settings, probe=lambda _path: {"streams": [video]})
        assert resolver.piece("p1", 0.0, 5.0).hdr_transfer == expected
        assert resolver.secondary("p1", 0.0).hdr_transfer == expected


KEYWORD_LINE = {
    "id": 1, "start": 0.0, "end": 2.0, "text": "kami rugi dua miliar rupiah dalam sebulan", "words": [],
    "source": "translated", "text_original": "we lost two billion", "speaker_emoji": "\U0001F602",
    "marks": [{"i": 0, "by": "user"}, {"i": 3, "by": "user"}],
}
EMOJI_TO_TEXT_PX = SPEAKER_EMOJI_DISTANCE_FACTOR * SPEAKER_EMOJI_SIZE


def _emoji_scene(tmp_path, settings, sub: dict, lines: list[dict]) -> tuple[str, list[float]]:
    """Return the ASS text and the centre of every speaker emoji in canvas px."""
    override = {"subtitle": {"mode": "keyword", "size": 90, "highlight_scale": 2.4, "speaker_emoji": True, **sub},
                "hook": {"enabled": False}}
    clip = _make_clip(style_override=override, subtitles=lines)
    spec = compose_render_spec(clip, default_style(), FakeResolver(), settings, ass_path=tmp_path / "subs.ass")
    ass = (tmp_path / "subs.ass").read_text(encoding="utf-8")
    return ass, [png.y * spec.canvas.height for png in spec.png_overlays]


@pytest.mark.parametrize("anchor, offset_y", [("bottom", 420), ("middle", 0), ("top", 500)])
@pytest.mark.parametrize("language_mode", ["target", "bilingual"])
@pytest.mark.parametrize("boxes", [
    {}, {"highlight_box": {"enabled": True, "padding": 30}}, {"box": {"enabled": True, "padding": 40}},
    {"box": {"enabled": True, "padding": 40, "width": "full"}},
], ids=["no-box", "keyword-box", "line-box", "full-box"])
def test_speaker_emoji_stays_above_a_keyword_line(tmp_path, settings, anchor, offset_y, language_mode, boxes):
    sub = {"position": {"anchor": anchor, "offset_y": offset_y}, "language_mode": language_mode, **boxes}
    ass, [emoji_y] = _emoji_scene(tmp_path, settings, sub, [KEYWORD_LINE])
    family = default_style()["font_family"]
    texts = {plain_text(row): position(row)[1] for row in dialogues(ass, "Sub")}
    assert len({y for word, y in texts.items() if word in ("kami", "miliar")}) == 2  # two screen rows
    # Highest thing drawn: the enlarged first word, the original above it, or a box around them.
    tops = [texts["kami"] - line_height(family, 90 * 2.4) / 2]
    if language_mode == "bilingual":
        tops.append(texts["we lost two billion"] - line_height(family, round(90 * 0.72)) / 2)
    tops += [drawing_bounds(row)[1] for row in dialogues(ass, "SubBox")]
    assert emoji_y == pytest.approx(min(tops) - EMOJI_TO_TEXT_PX, abs=1.5)


def test_speaker_emoji_of_other_lines_does_not_move(tmp_path, settings):
    plain = {**KEYWORD_LINE, "id": 2, "start": 3.0, "end": 4.0, "marks": []}
    usual = 1920 - 420 - 90 - EMOJI_TO_TEXT_PX
    _, [plain_y, keyword_y] = _emoji_scene(tmp_path, settings, {}, [plain, KEYWORD_LINE])
    assert plain_y == pytest.approx(usual) and keyword_y < usual - 100
    # The original text is shown, or another mode: the marks are not drawn, so nothing moves.
    for sub in ({"language_mode": "original"}, {"mode": "line"}, {"mode": "highlight_word"}):
        assert _emoji_scene(tmp_path, settings, sub, [KEYWORD_LINE])[1] == [pytest.approx(usual)]


def test_speaker_emoji_stays_on_screen_above_a_high_keyword_line(tmp_path, settings):
    sub = {"position": {"anchor": "top", "offset_y": 20}}
    assert _emoji_scene(tmp_path, settings, sub, [KEYWORD_LINE])[1] == [pytest.approx(SPEAKER_EMOJI_SIZE / 2)]


@pytest.mark.parametrize("title, marks, subtitles, colored", [
    ("Harga {} naik lagi", [2], [{"source": "whisper"}], "naik"),
    # A title is split like the first line: letters in Japanese, words in the translation.
    ("\u5024\u6bb5\u304c \u4e0a", [2], [{"source": "whisper"}], "\u304c"),
    ("\u5024\u6bb5\u304c \u4e0a", [1], [{"source": "translated"}, {"source": "whisper"}], "\u4e0a"),
    # Without lines the language is unknown: marks behind the last word wait.
    ("\u5024\u6bb5\u304c \u4e0a", [2, 3], [], ""),
])
@pytest.mark.parametrize("subtitles_on", [True, False])
def test_marked_title_words_take_the_second_color(
    engine, settings, tmp_path, title, marks, subtitles, colored, subtitles_on
):
    lines = [{"id": i, "start": i, "end": i + 1.0, "text": "satu", "words": [], **line}
             for i, line in enumerate(subtitles)]
    language = "ja" if "\u5024" in title else "id"
    override = {"hook": {"mark_color": "#E11D48"}, "subtitle": {"enabled": subtitles_on}}
    with Session(engine) as s:
        s.add(Project(id="p1", source_language=language, target_language="id", status="ready"))
        s.commit()
        clip = _make_clip(hook_text=title, hook_marks=[{"i": i, "by": "user"} for i in marks], subtitles=lines,
                          style_override=override)
        compose_render_spec(clip, default_style(), FakeResolver(), settings, session=s, ass_path=tmp_path / "subs.ass")
    [row] = dialogues((tmp_path / "subs.ass").read_text(encoding="utf-8"), "Hook")
    marked = re.findall(r"\{\\1c&H00481DE1&\}(.*?)(?:\{|$)", row[9])
    assert "".join(marked).replace("\\N", "").strip() == colored


def test_compose_writes_panel_ass_and_removes_stale_and_clears_hook_when_panel_on(engine, settings, tmp_path):
    panel_path = tmp_path / "panel.ass"
    panel_path.write_text("stale", encoding="utf-8")
    with Session(engine) as s:
        s.add(Project(id="p1", source_language="id", target_language="id", status="ready"))
        s.commit()
        plain = _make_clip(hook_text="Judul biasa", style_override={"title_panel": {"enabled": True}})
        # Empty/braces title with panel enabled yields no backdrop and deletes stale panel.ass.
        empty_clip = _make_clip(hook_text="{}", style_override={"title_panel": {"enabled": True}})
        empty_spec = compose_render_spec(empty_clip, default_style(), FakeResolver(), settings, session=s, ass_path=tmp_path / "subs.ass")
        assert empty_spec.backdrop is None
        assert not panel_path.exists()

        spec = compose_render_spec(plain, default_style(), FakeResolver(), settings, session=s, ass_path=tmp_path / "subs.ass")
        assert spec.backdrop is not None and spec.backdrop.top > 0
        assert spec.backdrop.ass_path == panel_path and panel_path.is_file()
        assert not dialogues((tmp_path / "subs.ass").read_text(encoding="utf-8"), "Hook")
        assert "PanelText" in panel_path.read_text(encoding="utf-8")

        # Turn panel off again: stale panel.ass must be removed.
        off_clip = _make_clip(hook_text="Judul biasa")
        off_spec = compose_render_spec(off_clip, default_style(), FakeResolver(), settings, session=s, ass_path=tmp_path / "subs.ass")
        assert off_spec.backdrop is None and not panel_path.exists()
