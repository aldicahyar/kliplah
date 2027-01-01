import json
import math
import struct
import subprocess
import zlib
from pathlib import Path

import pytest

from app.core.errors import AppError
from app.pipeline.render import RenderError, finalize_preview_output
from app.pipeline.render_v2 import (
    LogoInput,
    PieceInput,
    PngOverlay,
    PreviewWindow,
    RenderSpec,
    SecondaryInput,
    SegmentSpec,
    build_render_command_v2,
    render_clip_v2,
)


def _write_png(path: Path, width: int = 64, height: int = 64, rgba: tuple[int, int, int, int] = (255, 0, 0, 255)) -> Path:
    def chunk(tag: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    row = b"\x00" + bytes(rgba) * width
    idat = zlib.compress(row * height)
    path.write_bytes(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", idat) + chunk(b"IEND", b""))
    return path


def _ffprobe(path: Path) -> dict:
    out = subprocess.run(
        [
            "ffprobe",
            "-v",
            "error",
            "-show_entries",
            "stream=codec_type,width,height,r_frame_rate,avg_frame_rate,sample_rate,channels:format=duration",
            "-of",
            "json",
            str(path),
        ],
        capture_output=True,
        text=True,
        check=True,
    )
    return json.loads(out.stdout)


def _fc(cmd: list[str]) -> str:
    return cmd[cmd.index("-filter_complex") + 1]


def _inputs(cmd: list[str]) -> list[tuple[list[str], str]]:
    """Return list of (options_before_-i, input_path) pairs in order."""
    out: list[tuple[list[str], str]] = []
    opts: list[str] = []
    i = 0
    # skip binary + global flags before first -ss/-loop/-i
    while i < len(cmd):
        tok = cmd[i]
        if tok == "-filter_complex":
            break
        if tok == "-i":
            out.append((opts, cmd[i + 1]))
            opts = []
            i += 2
            continue
        if tok in ("-ss", "-to", "-t", "-loop"):
            opts.extend([tok, cmd[i + 1]])
            i += 2
            continue
        i += 1
    return out


def test_single_piece_command_has_no_fades_and_matches_m1_structure():
    spec = RenderSpec(
        pieces=[PieceInput(Path("s.mp4"), 100.0, 160.0, 1920, 1080, True)],
        secondaries=[],
        segments=[
            SegmentSpec(0.0, 30.0, 0, "face_crop", {"x": 0.3, "zoom": 1.0}),
            SegmentSpec(30.0, 60.0, 0, "fit_blur", {}),
        ],
        ass_path=Path("subs.ass"),
        fonts_dir=Path("fonts"),
        png_overlays=[],
        logo=None,
    )
    assert spec.duration == 60.0
    cmd = build_render_command_v2(spec, Path("final.partial.mp4"))
    fc = _fc(cmd)

    assert "concat=n=2:v=1:a=1" in fc
    assert "loudnorm=I=-14" in fc
    assert "ass=filename=" in fc
    assert "afade" not in fc
    assert "crop=608:1080:" in fc and "boxblur" in fc
    assert "trim=start=0:end=30" in fc and "trim=start=30:end=60" in fc
    assert "atrim=start=0:end=30" in fc and "atrim=start=30:end=60" in fc
    assert "aresample=48000,aformat=channel_layouts=stereo" in fc

    ins = _inputs(cmd)
    assert len(ins) == 1
    assert ins[0] == (["-ss", "100", "-to", "160"], "s.mp4")
    assert cmd[cmd.index("-c:v") + 1] == "libx264"
    assert "+faststart" in cmd
    assert "-progress" in cmd
    assert cmd[-1].endswith("final.partial.mp4")


def test_multi_piece_inputs_and_fades_only_at_joins():
    spec = RenderSpec(
        pieces=[
            PieceInput(Path("p0.mp4"), 10.0, 14.0, 1920, 1080, True),
            PieceInput(Path("p1.mp4"), 20.0, 25.0, 1280, 720, True),
            PieceInput(Path("p2.mp4"), 30.0, 33.0, 1920, 1080, True),
        ],
        secondaries=[],
        segments=[
            SegmentSpec(0.0, 2.0, 0, "face_crop", {"x": 0.3}),
            SegmentSpec(2.0, 4.0, 0, "fit_blur", {}),
            SegmentSpec(4.0, 9.0, 1, "face_crop", {"x": 0.5}),
            SegmentSpec(9.0, 12.0, 2, "fit_solid", {"color": "#112233"}),
        ],
        ass_path=None,
        fonts_dir=Path("fonts"),
        png_overlays=[],
        logo=None,
    )
    assert spec.duration == 12.0
    cmd = build_render_command_v2(spec, Path("out.partial.mp4"))
    ins = _inputs(cmd)
    assert ins == [
        (["-ss", "10", "-to", "14"], "p0.mp4"),
        (["-ss", "20", "-to", "25"], "p1.mp4"),
        (["-ss", "30", "-to", "33"], "p2.mp4"),
    ]

    fc = _fc(cmd)
    parts = fc.split(";")
    audio_parts = {p[-4:]: p for p in parts if p.endswith(("[a0]", "[a1]", "[a2]", "[a3]"))}

    # Piece-local trimming on piece 0 (offset 0), piece 1 (offset 4), piece 2 (offset 9)
    assert "[0:a]atrim=start=0:end=2," in audio_parts["[a0]"]
    assert "[0:a]atrim=start=2:end=4," in audio_parts["[a1]"]
    assert "[1:a]atrim=start=0:end=5," in audio_parts["[a2]"]
    assert "[2:a]atrim=start=0:end=3," in audio_parts["[a3]"]

    # Fades only at joins between pieces (0->1 and 1->2), duration 0.03
    assert "afade" not in audio_parts["[a0]"]
    assert "afade=t=out:st=1.97:d=0.03" in audio_parts["[a1]"] and "afade=t=in" not in audio_parts["[a1]"]
    assert "afade=t=in:st=0:d=0.03" in audio_parts["[a2]"]
    assert "afade=t=out:st=4.97:d=0.03" in audio_parts["[a2]"]
    assert "afade=t=in:st=0:d=0.03" in audio_parts["[a3]"] and "afade=t=out" not in audio_parts["[a3]"]
    assert "concat=n=4:v=1:a=1" in fc


def test_stack_adds_secondary_input_with_tpad_and_no_audio():
    spec = RenderSpec(
        pieces=[PieceInput(Path("main.mp4"), 5.0, 10.0, 1920, 1080, True)],
        secondaries=[SecondaryInput(Path("sec.mp4"), 12.0, 1280, 720)],
        segments=[
            SegmentSpec(
                0.0,
                5.0,
                0,
                "stack",
                {"top": {"x": 0.4, "zoom": 1.0}, "bottom": {"x": 0.6, "zoom": 1.2}, "split": 0.5},
                secondary_index=0,
            ),
        ],
        ass_path=None,
        fonts_dir=Path("fonts"),
        png_overlays=[],
        logo=None,
    )
    cmd = build_render_command_v2(spec, Path("out.partial.mp4"))
    ins = _inputs(cmd)
    assert ins == [
        (["-ss", "5", "-to", "10"], "main.mp4"),
        (["-ss", "12", "-t", "5"], "sec.mp4"),
    ]
    fc = _fc(cmd)
    assert "[1:v]tpad=stop_mode=clone:stop_duration=5,trim=duration=5,setpts=PTS-STARTPTS,fps=30,setsar=1" in fc
    assert "[1:a]" not in fc
    assert "vstack" in fc


def test_piece_without_audio_uses_silence():
    spec = RenderSpec(
        pieces=[
            PieceInput(Path("a.mp4"), 0.0, 3.0, 1280, 720, True),
            PieceInput(Path("silent.mp4"), 4.0, 7.0, 640, 360, False),
        ],
        secondaries=[],
        segments=[
            SegmentSpec(0.0, 3.0, 0, "fit_blur"),
            SegmentSpec(3.0, 6.0, 1, "fit_blur"),
        ],
        ass_path=None,
        fonts_dir=Path("fonts"),
        png_overlays=[],
        logo=None,
    )
    cmd = build_render_command_v2(spec, Path("out.partial.mp4"))
    fc = _fc(cmd)
    assert "[0:a]atrim=start=0:end=3,asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo" in fc
    assert "anullsrc=r=48000:cl=stereo,atrim=duration=3,asetpts=PTS-STARTPTS" in fc
    assert "[1:a]" not in fc
    assert "concat=n=2:v=1:a=1" in fc


def test_png_overlays_and_logo_use_enable_windows():
    spec = RenderSpec(
        pieces=[PieceInput(Path("s.mp4"), 0.0, 8.0, 1920, 1080, True)],
        secondaries=[],
        segments=[SegmentSpec(0.0, 8.0, 0, "face_crop", {"x": 0.5})],
        ass_path=Path("subs.ass"),
        fonts_dir=Path("fonts"),
        png_overlays=[
            PngOverlay(Path("emoji1.png"), x=0.5, y=0.25, size=160, start=1.0, end=3.5, rotation=0.0),
            PngOverlay(Path("emoji2.png"), x=0.2, y=0.75, size=120, start=4.0, end=6.0, rotation=15.0),
        ],
        logo=LogoInput(Path("logo.png"), anchor="top-right", size=140, opacity=0.8),
    )
    cmd = build_render_command_v2(spec, Path("out.partial.mp4"))
    ins = _inputs(cmd)
    assert ins == [
        (["-ss", "0", "-to", "8"], "s.mp4"),
        (["-loop", "1", "-t", "8"], "logo.png"),
        ([], "emoji1.png"),
        ([], "emoji2.png"),
    ]
    fc = _fc(cmd)

    # Logo scaling, opacity, anchor, and full-clip enable window
    assert "[1:v]scale=140:-1,format=rgba,colorchannelmixer=aa=0.8[logo]" in fc
    assert "overlay=W-w-48:48:enable='between(t,0,8)'" in fc

    # Overlay 0: centered at (0.5*1080, 0.25*1920) = (540, 480), no rotation, decode-once + settb=1/30 + bounded loop
    assert "[2:v]scale=160:-1,format=rgba,settb=1/30,loop=loop=-1:size=1,setpts=N,trim=duration=2.55,setpts=PTS+30[ov0]" in fc
    assert "overlay=x=540-w/2:y=480-h/2:enable='between(t,1,3.5)':eof_action=pass" in fc

    # Overlay 1: centered at (216, 1440), rotated by radians(15) before loop
    rad15 = round(math.radians(15.0), 6)
    assert f"[3:v]scale=120:-1,format=rgba,rotate={rad15:g}:c=none:" in fc
    assert "trim=duration=2.05,setpts=PTS+120[ov1]" in fc
    assert "overlay=x=216-w/2:y=1440-h/2:enable='between(t,4,6)':eof_action=pass" in fc

    # Order: concat -> logo & png overlays -> ass
    assert fc.index("concat=n=1:v=1:a=1") < fc.index("overlay=W-w-48:48")
    assert fc.index("overlay=W-w-48:48") < fc.index("overlay=x=540-w/2")
    assert fc.index("overlay=x=216-w/2") < fc.index("ass=filename=")


@pytest.mark.slow
def test_render_mixed_resolution_fps_and_missing_audio_real_ffmpeg(tmp_path: Path):
    v1 = tmp_path / "v720_30_mono.mp4"
    v2 = tmp_path / "v1080_60_stereo.mp4"
    v3 = tmp_path / "v360_24_noaudio.mp4"
    logo_png = _write_png(tmp_path / "logo.png", 64, 64, (255, 255, 0, 200))
    emoji_png = _write_png(tmp_path / "emoji.png", 64, 64, (0, 255, 128, 255))

    subprocess.run(
        [
            "ffmpeg", "-v", "error", "-y",
            "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=30:duration=3",
            "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=44100:duration=3",
            "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", str(v1),
        ],
        check=True,
        timeout=30,
    )
    subprocess.run(
        [
            "ffmpeg", "-v", "error", "-y",
            "-f", "lavfi", "-i", "testsrc2=size=1920x1080:rate=60:duration=3",
            "-f", "lavfi", "-i", "sine=frequency=550:sample_rate=48000:duration=3",
            "-af", "aformat=channel_layouts=stereo",
            "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", str(v2),
        ],
        check=True,
        timeout=30,
    )
    subprocess.run(
        [
            "ffmpeg", "-v", "error", "-y",
            "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=24:duration=3",
            "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", str(v3),
        ],
        check=True,
        timeout=30,
    )

    spec = RenderSpec(
        pieces=[
            PieceInput(v1, 0.5, 2.5, 1280, 720, True),
            PieceInput(v2, 0.5, 2.5, 1920, 1080, True),
            PieceInput(v3, 0.5, 2.5, 640, 360, False),
        ],
        secondaries=[],
        segments=[
            SegmentSpec(0.0, 2.0, 0, "face_crop", {"x": 0.4}),
            SegmentSpec(2.0, 4.0, 1, "fit_solid", {"color": "#102030"}),
            SegmentSpec(4.0, 6.0, 2, "fit_blur", {}),
        ],
        ass_path=None,
        fonts_dir=Path("fonts"),
        png_overlays=[PngOverlay(emoji_png, x=0.5, y=0.3, size=96, start=1.0, end=5.0, rotation=20.0)],
        logo=LogoInput(logo_png, anchor="bottom-right", size=80, opacity=0.75),
    )

    out_dir = tmp_path / "out"
    final = render_clip_v2(spec, out_dir)
    assert final == out_dir / "final.mp4"
    assert final.exists()
    assert not list(out_dir.glob("*.partial.mp4"))

    probe = _ffprobe(final)
    vstream = next(s for s in probe["streams"] if s["codec_type"] == "video")
    astream = next(s for s in probe["streams"] if s["codec_type"] == "audio")
    assert (vstream["width"], vstream["height"]) == (1080, 1920)
    assert vstream["r_frame_rate"] == "30/1"
    assert astream["sample_rate"] == "48000"
    assert astream["channels"] == 2
    assert float(probe["format"]["duration"]) == pytest.approx(6.0, abs=0.2)


@pytest.mark.slow
def test_secondary_shorter_than_segment_holds_last_frame_real_ffmpeg(synthetic_video: Path, tmp_path: Path):
    short_sec = tmp_path / "sec_2s.mp4"
    subprocess.run(
        [
            "ffmpeg", "-v", "error", "-y",
            "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=25:duration=2",
            "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", str(short_sec),
        ],
        check=True,
        timeout=30,
    )

    spec = RenderSpec(
        pieces=[PieceInput(synthetic_video, 0.0, 5.0, 1280, 720, True)],
        secondaries=[SecondaryInput(short_sec, 0.0, 1280, 720)],
        segments=[
            SegmentSpec(
                0.0,
                5.0,
                0,
                "stack",
                {"top": {"x": 0.5, "zoom": 1.0}, "bottom": {"x": 0.5, "zoom": 1.0}, "split": 0.5},
                secondary_index=0,
            ),
        ],
        ass_path=None,
        fonts_dir=Path("fonts"),
        png_overlays=[],
        logo=None,
    )
    out_dir = tmp_path / "stack_out"
    final = render_clip_v2(spec, out_dir)
    assert final.exists()

    probe = _ffprobe(final)
    vstream = next(s for s in probe["streams"] if s["codec_type"] == "video")
    assert (vstream["width"], vstream["height"]) == (1080, 1920)
    assert vstream["r_frame_rate"] == "30/1"
    assert any(s["codec_type"] == "audio" for s in probe["streams"])
    assert float(probe["format"]["duration"]) == pytest.approx(5.0, abs=0.2)


def test_render_failure_cleans_partial_and_reports_code(monkeypatch, tmp_path: Path):
    spec = RenderSpec(
        pieces=[PieceInput(Path("s.mp4"), 0.0, 4.0, 1280, 720, True)],
        secondaries=[],
        segments=[SegmentSpec(0.0, 4.0, 0, "fit_blur")],
        ass_path=None,
        fonts_dir=Path("fonts"),
        png_overlays=[],
        logo=None,
    )

    def failing_run(cmd: list[str], stall_timeout: float = 120.0, on_progress=None) -> None:
        Path(cmd[-1]).write_bytes(b"corrupt partial")
        raise RenderError("RENDER_FAILED", "boom")

    monkeypatch.setattr("app.pipeline.render_v2.run_ffmpeg", failing_run)
    out_dir = tmp_path / "fail_dir"
    with pytest.raises(RenderError) as exc:
        render_clip_v2(spec, out_dir)
    assert exc.value.code == "RENDER_FAILED"
    assert not (out_dir / "final.partial.mp4").exists()
    assert not (out_dir / "final.mp4").exists()


def test_render_finalize_failure_also_cleans_partial(monkeypatch, tmp_path: Path):
    spec = RenderSpec(
        pieces=[PieceInput(Path("s.mp4"), 0.0, 4.0, 1280, 720, True)],
        segments=[SegmentSpec(0.0, 4.0, 0, "fit_blur")],
    )

    def ok_run(cmd: list[str], stall_timeout: float = 120.0, on_progress=None) -> None:
        Path(cmd[-1]).write_bytes(b"partial")

    def failing_finalize(partial: Path, final: Path, expected_duration: float) -> None:
        raise OSError("replace failed")

    monkeypatch.setattr("app.pipeline.render_v2.run_ffmpeg", ok_run)
    monkeypatch.setattr("app.pipeline.render_v2.finalize_output", failing_finalize)
    out_dir = tmp_path / "finalize_fail_dir"
    with pytest.raises(OSError, match="replace failed"):
        render_clip_v2(spec, out_dir)
    assert not (out_dir / "final.partial.mp4").exists()


def test_large_timestamps_preserve_millisecond_precision():
    spec = RenderSpec(
        pieces=[PieceInput(Path("long.mp4"), 10000.123, 10005.456, 1920, 1080, True)],
        secondaries=[SecondaryInput(Path("sec.mp4"), 12345.678, 1280, 720)],
        segments=[
            SegmentSpec(0.0, 2.345, 0, "face_crop", {"x": 0.5}),
            SegmentSpec(2.345, 5.333, 0, "stack", {"split": 0.5}, secondary_index=0),
        ],
    )
    assert spec.duration == 5.333
    cmd = build_render_command_v2(spec, Path("out.partial.mp4"))
    ins = _inputs(cmd)
    assert ins == [
        (["-ss", "10000.123", "-to", "10005.456"], "long.mp4"),
        (["-ss", "12345.678", "-t", "2.988"], "sec.mp4"),
    ]
    fc = _fc(cmd)
    assert "trim=start=0:end=2.345" in fc
    assert "trim=start=2.345:end=5.333" in fc


def test_validate_spec_rejects_overlapping_gapped_uncovered_and_missing_secondary():
    p5 = [PieceInput(Path("s.mp4"), 0.0, 5.0, 1280, 720, True)]

    # Overlap
    with pytest.raises(AppError) as exc_overlap:
        build_render_command_v2(
            RenderSpec(pieces=p5, segments=[SegmentSpec(0.0, 3.0, 0, "fit_blur"), SegmentSpec(2.5, 5.0, 0, "fit_blur")]),
            Path("o.partial.mp4"),
        )
    assert exc_overlap.value.code == "VALIDATION"

    # Gap
    with pytest.raises(AppError) as exc_gap:
        build_render_command_v2(
            RenderSpec(pieces=p5, segments=[SegmentSpec(0.0, 2.0, 0, "fit_blur"), SegmentSpec(2.5, 5.0, 0, "fit_blur")]),
            Path("o.partial.mp4"),
        )
    assert exc_gap.value.code == "VALIDATION"

    # Does not start at 0
    with pytest.raises(AppError) as exc_start:
        build_render_command_v2(
            RenderSpec(pieces=p5, segments=[SegmentSpec(0.5, 5.0, 0, "fit_blur")]),
            Path("o.partial.mp4"),
        )
    assert exc_start.value.code == "VALIDATION"

    # Does not end at spec.duration
    with pytest.raises(AppError) as exc_end:
        build_render_command_v2(
            RenderSpec(pieces=p5, segments=[SegmentSpec(0.0, 4.5, 0, "fit_blur")]),
            Path("o.partial.mp4"),
        )
    assert exc_end.value.code == "VALIDATION"

    # Uncovered piece (even within 2ms tolerance)
    with pytest.raises(AppError) as exc_uncovered:
        build_render_command_v2(
            RenderSpec(
                pieces=[PieceInput(Path("a.mp4"), 0.0, 3.0, 1280, 720, True), PieceInput(Path("b.mp4"), 0.0, 0.001, 1280, 720, True)],
                segments=[SegmentSpec(0.0, 3.001, 0, "fit_blur")],
            ),
            Path("o.partial.mp4"),
        )
    assert exc_uncovered.value.code == "VALIDATION"

    # Stack without secondary_index
    with pytest.raises(AppError) as exc_stack:
        build_render_command_v2(
            RenderSpec(pieces=p5, segments=[SegmentSpec(0.0, 5.0, 0, "stack", {"split": 0.5}, secondary_index=None)]),
            Path("o.partial.mp4"),
        )
    assert exc_stack.value.code == "VALIDATION"


def test_build_render_command_v2_validates_inputs():
    with pytest.raises(AppError) as exc_empty_pieces:
        build_render_command_v2(
            RenderSpec(pieces=[], secondaries=[], segments=[SegmentSpec(0.0, 1.0, 0, "fit_blur")]),
            Path("o.partial.mp4"),
        )
    assert exc_empty_pieces.value.code == "VALIDATION"

    with pytest.raises(AppError) as exc_empty_segs:
        build_render_command_v2(
            RenderSpec(pieces=[PieceInput(Path("s.mp4"), 0.0, 2.0, 1280, 720, True)], segments=[]),
            Path("o.partial.mp4"),
        )
    assert exc_empty_segs.value.code == "VALIDATION"

    with pytest.raises(AppError) as exc_bad_anchor:
        build_render_command_v2(
            RenderSpec(
                pieces=[PieceInput(Path("s.mp4"), 0.0, 2.0, 1280, 720, True)],
                segments=[SegmentSpec(0.0, 2.0, 0, "fit_blur")],
                logo=LogoInput(Path("logo.png"), anchor="center", size=100, opacity=1.0),
            ),
            Path("o.partial.mp4"),
        )
    assert exc_bad_anchor.value.code == "VALIDATION"

    with pytest.raises(AppError) as exc_bad_piece_idx:
        build_render_command_v2(
            RenderSpec(
                pieces=[PieceInput(Path("s.mp4"), 0.0, 2.0, 1280, 720, True)],
                segments=[SegmentSpec(0.0, 2.0, 1, "fit_blur")],
            ),
            Path("o.partial.mp4"),
        )
    assert exc_bad_piece_idx.value.code == "VALIDATION"


@pytest.mark.parametrize(
    ("anchor", "expected_xy"),
    [
        ("top-left", "48:48"),
        ("top-right", "W-w-48:48"),
        ("bottom-left", "48:H-h-48"),
        ("bottom-right", "W-w-48:H-h-48"),
        ("top-center", "(W-w)/2:48"),
    ],
)
def test_logo_anchors_and_full_opacity_omits_colorchannelmixer(anchor: str, expected_xy: str):
    spec = RenderSpec(
        pieces=[PieceInput(Path("s.mp4"), 0.0, 4.0, 1280, 720, True)],
        segments=[SegmentSpec(0.0, 4.0, 0, "fit_blur")],
        logo=LogoInput(Path("logo.png"), anchor=anchor, size=100, opacity=1.0),
    )
    fc = _fc(build_render_command_v2(spec, Path("o.partial.mp4")))
    assert "colorchannelmixer" not in fc
    assert f"overlay={expected_xy}:enable='between(t,0,4)'" in fc


def test_window_none_is_byte_identical():
    s1 = RenderSpec(
        pieces=[PieceInput(Path("s.mp4"), 100.0, 160.0, 1920, 1080, True)],
        secondaries=[],
        segments=[
            SegmentSpec(0.0, 30.0, 0, "face_crop", {"x": 0.3, "zoom": 1.0}),
            SegmentSpec(30.0, 60.0, 0, "fit_blur", {}),
        ],
        ass_path=Path("subs.ass"),
        fonts_dir=Path("fonts"),
        png_overlays=[],
        logo=None,
    )
    s2 = RenderSpec(
        pieces=[
            PieceInput(Path("p0.mp4"), 10.0, 14.0, 1920, 1080, True),
            PieceInput(Path("p1.mp4"), 20.0, 25.0, 1280, 720, True),
            PieceInput(Path("p2.mp4"), 30.0, 33.0, 1920, 1080, True),
        ],
        secondaries=[],
        segments=[
            SegmentSpec(0.0, 2.0, 0, "face_crop", {"x": 0.3}),
            SegmentSpec(2.0, 4.0, 0, "fit_blur", {}),
            SegmentSpec(4.0, 9.0, 1, "face_crop", {"x": 0.5}),
            SegmentSpec(9.0, 12.0, 2, "fit_solid", {"color": "#112233"}),
        ],
        ass_path=None,
        fonts_dir=Path("fonts"),
        png_overlays=[],
        logo=None,
    )
    s3 = RenderSpec(
        pieces=[PieceInput(Path("s.mp4"), 0.0, 8.0, 1920, 1080, True)],
        secondaries=[],
        segments=[SegmentSpec(0.0, 8.0, 0, "face_crop", {"x": 0.5})],
        ass_path=Path("subs.ass"),
        fonts_dir=Path("fonts"),
        png_overlays=[
            PngOverlay(Path("emoji1.png"), x=0.5, y=0.25, size=160, start=1.0, end=3.5, rotation=0.0),
            PngOverlay(Path("emoji2.png"), x=0.2, y=0.75, size=120, start=4.0, end=6.0, rotation=15.0),
        ],
        logo=LogoInput(Path("logo.png"), anchor="top-right", size=140, opacity=0.8),
    )

    snap1 = [
        "ffmpeg", "-hide_banner", "-y", "-ss", "100", "-to", "160", "-i", "s.mp4",
        "-filter_complex",
        "[0:v]trim=start=0:end=30,setpts=PTS-STARTPTS[vin0];[vin0]crop=608:1080:272:0,scale=1080:1920[vraw0];[vraw0]fps=30,setsar=1[v0];"
        "[0:a]atrim=start=0:end=30,asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo[a0];"
        "[0:v]trim=start=30:end=60,setpts=PTS-STARTPTS[vin1];[vin1]split[bg1][fg1];[bg1]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=20:2[bgb1];[fg1]scale=1080:-2[fgs1];[bgb1][fgs1]overlay=(W-w)/2:(H-h)/2[vraw1];[vraw1]fps=30,setsar=1[v1];"
        "[0:a]atrim=start=30:end=60,asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo[a1];"
        "[v0][a0][v1][a1]concat=n=2:v=1:a=1[vc][ac];"
        "[vc]ass=filename=subs.ass:fontsdir=fonts[vo];"
        "[ac]asetnsamples=n=4800:p=1,loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000[ao]",
        "-map", "[vo]", "-map", "[ao]",
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart",
        "-progress", "pipe:1", "-nostats", "out.partial.mp4",
    ]
    snap2 = [
        "ffmpeg", "-hide_banner", "-y",
        "-ss", "10", "-to", "14", "-i", "p0.mp4",
        "-ss", "20", "-to", "25", "-i", "p1.mp4",
        "-ss", "30", "-to", "33", "-i", "p2.mp4",
        "-filter_complex",
        "[0:v]trim=start=0:end=2,setpts=PTS-STARTPTS[vin0];[vin0]crop=608:1080:272:0,scale=1080:1920[vraw0];[vraw0]fps=30,setsar=1[v0];"
        "[0:a]atrim=start=0:end=2,asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo[a0];"
        "[0:v]trim=start=2:end=4,setpts=PTS-STARTPTS[vin1];[vin1]split[bg1][fg1];[bg1]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=20:2[bgb1];[fg1]scale=1080:-2[fgs1];[bgb1][fgs1]overlay=(W-w)/2:(H-h)/2[vraw1];[vraw1]fps=30,setsar=1[v1];"
        "[0:a]atrim=start=2:end=4,asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo,afade=t=out:st=1.97:d=0.03[a1];"
        "[1:v]trim=start=0:end=5,setpts=PTS-STARTPTS[vin2];[vin2]crop=404:720:438:0,scale=1080:1920[vraw2];[vraw2]fps=30,setsar=1[v2];"
        "[1:a]atrim=start=0:end=5,asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo,afade=t=in:st=0:d=0.03,afade=t=out:st=4.97:d=0.03[a2];"
        "[2:v]trim=start=0:end=3,setpts=PTS-STARTPTS,fps=30,setsar=1[vin3];[vin3]scale=1080:-2,setsar=1[fgs3];color=c=#112233:s=1080x1920:r=30[bg3];[bg3][fgs3]overlay=(W-w)/2:(H-h)/2-288:shortest=1[vraw3];[vraw3]fps=30,setsar=1[v3];"
        "[2:a]atrim=start=0:end=3,asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo,afade=t=in:st=0:d=0.03[a3];"
        "[v0][a0][v1][a1][v2][a2][v3][a3]concat=n=4:v=1:a=1[vc][ac];"
        "[ac]asetnsamples=n=4800:p=1,loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000[ao]",
        "-map", "[vc]", "-map", "[ao]",
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart",
        "-progress", "pipe:1", "-nostats", "out.partial.mp4",
    ]
    snap3 = [
        "ffmpeg", "-hide_banner", "-y",
        "-ss", "0", "-to", "8", "-i", "s.mp4",
        "-loop", "1", "-t", "8", "-i", "logo.png",
        "-i", "emoji1.png",
        "-i", "emoji2.png",
        "-filter_complex",
        "[0:v]trim=start=0:end=8,setpts=PTS-STARTPTS[vin0];[vin0]crop=608:1080:656:0,scale=1080:1920[vraw0];[vraw0]fps=30,setsar=1[v0];"
        "[0:a]atrim=start=0:end=8,asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo[a0];"
        "[v0][a0]concat=n=1:v=1:a=1[vc][ac];"
        "[1:v]scale=140:-1,format=rgba,colorchannelmixer=aa=0.8[logo];"
        "[vc][logo]overlay=W-w-48:48:enable='between(t,0,8)'[vl];"
        "[2:v]scale=160:-1,format=rgba,settb=1/30,loop=loop=-1:size=1,setpts=N,trim=duration=2.55,setpts=PTS+30[ov0];"
        "[vl][ov0]overlay=x=540-w/2:y=480-h/2:enable='between(t,1,3.5)':eof_action=pass[vov0];"
        "[3:v]scale=120:-1,format=rgba,rotate=0.261799:c=none:ow='rotw(0.261799)':oh='roth(0.261799)',settb=1/30,loop=loop=-1:size=1,setpts=N,trim=duration=2.05,setpts=PTS+120[ov1];"
        "[vov0][ov1]overlay=x=216-w/2:y=1440-h/2:enable='between(t,4,6)':eof_action=pass[vov1];"
        "[vov1]ass=filename=subs.ass:fontsdir=fonts[vo];"
        "[ac]asetnsamples=n=4800:p=1,loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000[ao]",
        "-map", "[vo]", "-map", "[ao]",
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart",
        "-progress", "pipe:1", "-nostats", "out.partial.mp4",
    ]

    for spec, snap in ((s1, snap1), (s2, snap2), (s3, snap3)):
        out = Path("out.partial.mp4")
        c_default = build_render_command_v2(spec, out)
        c_none = build_render_command_v2(spec, out, window=None)
        assert c_default == snap
        assert c_none == snap


def test_window_command_structure():
    spec = RenderSpec(
        pieces=[PieceInput(Path("s.mp4"), 10.0, 30.0, 1920, 1080, True)],
        segments=[SegmentSpec(0.0, 20.0, 0, "face_crop", {"x": 0.5})],
        ass_path=Path("preview/abcd.ass"),
        fonts_dir=Path("fonts"),
        png_overlays=[PngOverlay(Path("e.png"), x=0.5, y=0.5, size=100, start=4.0, end=7.0)],
    )
    cmd = build_render_command_v2(spec, Path("preview/abcd.partial.mp4"), window=PreviewWindow(3.0, 11.0))
    ins = _inputs(cmd)
    assert ins[0] == (["-ss", "13", "-to", "21"], "s.mp4")

    fc = _fc(cmd)
    assert "setpts=PTS+3/TB" in fc
    assert fc.index("setpts=PTS+3/TB") < fc.index("overlay=")
    assert fc.index("overlay=") < fc.index("ass=filename=")
    assert "scale=540:960" in fc
    assert fc.index("ass=filename=") < fc.index("scale=540:960")
    assert "loudnorm" not in fc
    assert "-an" in cmd
    assert "-c:a" not in cmd
    assert cmd[cmd.index("-preset") + 1] == "ultrafast"
    assert cmd[cmd.index("-crf") + 1] == "30"


def test_window_spanning_two_pieces():
    spec = RenderSpec(
        pieces=[
            PieceInput(Path("p0.mp4"), 10.0, 16.0, 1920, 1080, True),
            PieceInput(Path("p1.mp4"), 20.0, 26.0, 1920, 1080, True),
        ],
        segments=[
            SegmentSpec(0.0, 6.0, 0, "fit_blur"),
            SegmentSpec(6.0, 12.0, 1, "face_crop", {"x": 0.5}),
        ],
    )
    cmd = build_render_command_v2(spec, Path("p.partial.mp4"), window=PreviewWindow(4.0, 12.0))
    ins = _inputs(cmd)
    assert ins == [
        (["-ss", "14", "-to", "16"], "p0.mp4"),
        (["-ss", "20", "-to", "26"], "p1.mp4"),
    ]
    fc = _fc(cmd)
    assert "concat=n=2:v=1:a=0" in fc
    assert "[0:v]trim=start=0:end=2,setpts=PTS-STARTPTS" in fc
    assert "[1:v]trim=start=0:end=6,setpts=PTS-STARTPTS" in fc


def test_window_mid_stack_segment_offsets_secondary():
    spec = RenderSpec(
        pieces=[PieceInput(Path("main.mp4"), 0.0, 10.0, 1920, 1080, True)],
        secondaries=[SecondaryInput(Path("sec.mp4"), 50.0, 1280, 720)],
        segments=[
            SegmentSpec(0.0, 2.0, 0, "fit_blur"),
            SegmentSpec(2.0, 10.0, 0, "stack", {"split": 0.5}, secondary_index=0),
        ],
    )
    cmd = build_render_command_v2(spec, Path("p.partial.mp4"), window=PreviewWindow(5.0, 10.0))
    ins = _inputs(cmd)
    assert ins == [
        (["-ss", "5", "-to", "10"], "main.mp4"),
        (["-ss", "53", "-t", "5"], "sec.mp4"),
    ]
    fc = _fc(cmd)
    assert "concat=n=1:v=1:a=0" in fc
    assert "tpad=stop_mode=clone:stop_duration=5,trim=duration=5" in fc


def test_window_drops_pieces_outside():
    spec = RenderSpec(
        pieces=[
            PieceInput(Path("p0.mp4"), 0.0, 4.0, 1920, 1080, True),
            PieceInput(Path("p1.mp4"), 10.0, 14.0, 1920, 1080, True),
            PieceInput(Path("p2.mp4"), 20.0, 24.0, 1920, 1080, True),
        ],
        segments=[
            SegmentSpec(0.0, 4.0, 0, "fit_blur"),
            SegmentSpec(4.0, 8.0, 1, "face_crop", {"x": 0.4}),
            SegmentSpec(8.0, 12.0, 2, "fit_blur"),
        ],
    )
    cmd = build_render_command_v2(spec, Path("p.partial.mp4"), window=PreviewWindow(4.5, 7.5))
    ins = _inputs(cmd)
    assert ins == [(["-ss", "10.5", "-to", "13.5"], "p1.mp4")]
    fc = _fc(cmd)
    assert "[0:v]trim=start=0:end=3" in fc
    assert "[1:v]" not in fc
    assert "concat=n=1:v=1:a=0" in fc


def _extract_rgb_frame(video_path: Path, at_sec: float, *, scale_540: bool = False) -> bytes:
    cmd = ["ffmpeg", "-v", "error", "-ss", str(at_sec), "-i", str(video_path), "-frames:v", "1"]
    if scale_540:
        cmd.extend(["-vf", "scale=540:960"])
    cmd.extend(["-f", "rawvideo", "-pix_fmt", "rgb24", "-"])
    out = subprocess.run(cmd, capture_output=True, check=True, timeout=30)
    assert len(out.stdout) == 540 * 960 * 3
    return out.stdout


def _avg_rgb_in_box(rgb: bytes, x0: int, y0: int, w: int, h: int) -> tuple[float, float, float]:
    sr = sg = sb = count = 0
    for y in range(y0, y0 + h):
        row = y * 540 * 3
        for x in range(x0, x0 + w):
            idx = row + x * 3
            sr += rgb[idx]
            sg += rgb[idx + 1]
            sb += rgb[idx + 2]
            count += 1
    return sr / count, sg / count, sb / count


@pytest.mark.slow
def test_window_timing_matches_full_render_real_ffmpeg(synthetic_video: Path, tmp_path: Path):
    # 12s synthetic clip: red PNG overlay at top (0-2s) + green ASS drawing box at bottom (0-2s)
    red_png = _write_png(tmp_path / "red.png", 200, 200, (255, 0, 0, 255))
    ass_path = tmp_path / "hook.ass"
    ass_path.write_text(
        "\n".join([
            "[Script Info]",
            "ScriptType: v4.00+",
            "PlayResX: 1080",
            "PlayResY: 1920",
            "",
            "[V4+ Styles]",
            "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, "
            "Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, "
            "MarginL, MarginR, MarginV, Encoding",
            "Style: Default,Arial,48,&H0000FF00,&H0000FF00,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1",
            "",
            "[Events]",
            "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
            r"Dialogue: 1,0:00:00.00,0:00:02.00,Default,,0,0,0,,{\an7\pos(440,1200)\c&H00FF00&\bord0\shad0\p1}m 0 0 l 200 0 200 200 0 200{\p0}",
            "",
        ]),
        encoding="utf-8",
    )

    spec = RenderSpec(
        pieces=[PieceInput(synthetic_video, 0.0, 12.0, 1280, 720, True)],
        segments=[SegmentSpec(0.0, 12.0, 0, "fit_blur")],
        ass_path=ass_path,
        fonts_dir=tmp_path,
        png_overlays=[PngOverlay(red_png, x=0.5, y=0.25, size=200, start=0.0, end=2.0)],
    )

    from app.pipeline.render_v2 import run_ffmpeg

    full_final = render_clip_v2(spec, tmp_path / "full")

    # Window 3-11: hook (0-2s) must NOT appear at 0.5s into window (clip t=3.5s)
    p_late_partial = tmp_path / "late.partial.mp4"
    p_late_final = tmp_path / "late.mp4"
    run_ffmpeg(build_render_command_v2(spec, p_late_partial, window=PreviewWindow(3.0, 11.0)))
    finalize_preview_output(p_late_partial, p_late_final, 8.0)
    late_rgb = _extract_rgb_frame(p_late_final, 0.5)
    # Red overlay center at 540x960: (270, 240) size 100x100 -> sample inner (240..300, 210..270)
    # Green ASS box at 540x960: x=220..320, y=600..700 -> sample inner (240..300, 620..680)
    lr, lg, lb = _avg_rgb_in_box(late_rgb, 240, 210, 60, 60)
    assert not (lr > 200 and lg < 60 and lb < 60), f"Unexpected red overlay in late window: {(lr, lg, lb)}"
    gr, gg, gb = _avg_rgb_in_box(late_rgb, 240, 620, 60, 60)
    assert not (gg > 200 and gr < 60 and gb < 60), f"Unexpected green ASS box in late window: {(gr, gg, gb)}"

    # Window 0-8: frame at 1.0s must show both red overlay & green ASS box, and match downscaled full render
    p_early_partial = tmp_path / "early.partial.mp4"
    p_early_final = tmp_path / "early.mp4"
    run_ffmpeg(build_render_command_v2(spec, p_early_partial, window=PreviewWindow(0.0, 8.0)))
    finalize_preview_output(p_early_partial, p_early_final, 8.0)

    early_rgb = _extract_rgb_frame(p_early_final, 1.0)
    er, eg, eb = _avg_rgb_in_box(early_rgb, 240, 210, 60, 60)
    assert er > 200 and eg < 50 and eb < 50, f"Missing red overlay in early window: {(er, eg, eb)}"
    egr, egg, egb = _avg_rgb_in_box(early_rgb, 240, 620, 60, 60)
    assert egg > 200 and egr < 50 and egb < 50, f"Missing green ASS box in early window: {(egr, egg, egb)}"

    full_rgb_540 = _extract_rgb_frame(full_final, 1.0, scale_540=True)
    # Threshold: 12.0 / 255 mean absolute channel difference across 540x960 frame (ultrafast crf 30 vs veryfast crf 20)
    mean_diff = sum(abs(a - b) for a, b in zip(early_rgb, full_rgb_540)) / len(early_rgb)
    assert mean_diff < 12.0, f"Frame mismatch vs full render: mean_diff={mean_diff:.2f}"


def test_finalize_preview_output_rejects_audio_and_bad_duration(monkeypatch, tmp_path: Path):
    partial = tmp_path / "p.partial.mp4"
    final = tmp_path / "p.mp4"

    # Rejects when audio stream is present
    partial.write_bytes(b"x")
    monkeypatch.setattr(
        "app.pipeline.render._probe",
        lambda _p: {"streams": [{"codec_type": "video"}, {"codec_type": "audio"}], "format": {"duration": "8.0"}},
    )
    with pytest.raises(RenderError) as exc_audio:
        finalize_preview_output(partial, final, 8.0)
    assert exc_audio.value.code == "RENDER_FAILED"
    assert not partial.exists() and not final.exists()

    # Rejects when duration is outside +/- 0.2s
    partial.write_bytes(b"x")
    monkeypatch.setattr(
        "app.pipeline.render._probe",
        lambda _p: {"streams": [{"codec_type": "video"}], "format": {"duration": "7.7"}},
    )
    with pytest.raises(RenderError):
        finalize_preview_output(partial, final, 8.0)
    assert not partial.exists()

    # Accepts video-only within +/- 0.2s
    partial.write_bytes(b"ok")
    monkeypatch.setattr(
        "app.pipeline.render._probe",
        lambda _p: {"streams": [{"codec_type": "video"}], "format": {"duration": "8.15"}},
    )
    finalize_preview_output(partial, final, 8.0)
    assert not partial.exists() and final.read_bytes() == b"ok"


def test_layout_filter_fast_blur_flag():
    from app.pipeline.layout_filters import SegmentGeometry, _fit_blur_body, layout_filter

    geo = SegmentGeometry(layout="fit_blur", params={"y": 0.0, "scale": 1.0}, src_w=1920, src_h=1080)
    default_chain = layout_filter(geo, "vin", "vout")
    explicit_false = layout_filter(geo, "vin", "vout", fast_blur=False)
    assert default_chain == explicit_false
    assert "scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=20:2[bgb0]" in default_chain

    fast_chain = layout_filter(geo, "vin", "vout", fast_blur=True)
    assert "scale=270:480:force_original_aspect_ratio=increase,crop=270:480,boxblur=5:2,scale=1080:1920[bgb0]" in fast_chain
    assert "boxblur=20:2" not in fast_chain
    assert "[fg0]scale=1080:-2[fgs0]" in fast_chain
    assert "[bgb0][fgs0]overlay=(W-w)/2:(H-h)/2[vout]" in fast_chain

    face_geo = SegmentGeometry(
        layout="facecam_full",
        params={},
        src_w=1920,
        src_h=1080,
        facecam_box={"x": 0.1, "y": 0.1, "w": 0.3, "h": 0.4},
    )
    face_fast = layout_filter(face_geo, "vin", "vout", fast_blur=True)
    assert "scale=270:480:force_original_aspect_ratio=increase,crop=270:480,boxblur=5:2,scale=1080:1920,setsar=1[bgb0]" in face_fast
    assert _fit_blur_body("x") == _fit_blur_body("x", fast_blur=False)


def test_preview_fit_blur_uses_fast_blur_while_full_render_keeps_full_blur():
    spec = RenderSpec(
        pieces=[PieceInput(Path("s.mp4"), 0.0, 12.0, 1920, 1080, True)],
        segments=[SegmentSpec(0.0, 12.0, 0, "fit_blur", {})],
        ass_path=Path("subs.ass"),
        fonts_dir=Path("fonts"),
    )
    preview_fc = _fc(build_render_command_v2(spec, Path("p.partial.mp4"), window=PreviewWindow(0.0, 8.0)))
    assert "scale=270:480" in preview_fc
    assert "boxblur=5:2" in preview_fc
    assert "boxblur=20:2" not in preview_fc

    full_fc = _fc(build_render_command_v2(spec, Path("full.partial.mp4")))
    assert "boxblur=20:2" in full_fc
    assert "scale=270:480" not in full_fc


def test_command_byte_identical_without_filter():
    snap_path = Path(__file__).resolve().parent / "snapshots" / "v15b_no_filter_cmd.json"
    snap = json.loads(snap_path.read_text(encoding="utf-8"))
    spec = RenderSpec(
        pieces=[
            PieceInput(Path("media/p0.mp4"), 10.0, 20.0, 1920, 1080, True),
            PieceInput(Path("media/p1.mp4"), 5.0, 11.0, 1280, 720, False),
        ],
        secondaries=[SecondaryInput(Path("media/sec.mp4"), 2.0, 1280, 720)],
        segments=[
            SegmentSpec(0.0, 5.0, 0, "face_crop", {"x": 0.4, "zoom": 1.0}),
            SegmentSpec(5.0, 10.0, 0, "fit_blur", {"y": 0.0, "scale": 1.0}),
            SegmentSpec(10.0, 13.0, 1, "fit_solid", {"y": -0.15, "scale": 1.0, "color": "#112233"}),
            SegmentSpec(
                13.0,
                16.0,
                1,
                "stack",
                {"split": 0.5, "top": {"x": 0.5, "zoom": 1.0}, "bottom": {"x": 0.5, "zoom": 1.0}},
                secondary_index=0,
            ),
        ],
        ass_path=Path("out/subs.ass"),
        fonts_dir=Path("assets/fonts"),
        png_overlays=[PngOverlay(Path("ov.png"), x=0.5, y=0.3, size=120, start=1.0, end=4.0, rotation=15.0)],
        logo=LogoInput(Path("logo.png"), anchor="top-right", size=140, opacity=0.9),
    )
    assert [a.replace("\\", "/") for a in build_render_command_v2(spec, Path("out/final.partial.mp4"))] == [
        a.replace("\\", "/") for a in snap["full"]
    ]
    assert [
        a.replace("\\", "/")
        for a in build_render_command_v2(spec, Path("out/preview.partial.mp4"), window=PreviewWindow(2.0, 10.0))
    ] == [a.replace("\\", "/") for a in snap["preview"]]


def test_filtered_segment_forces_yuv420p():
    from app.domain.color_filter import lutyuv_filter

    warm = {"brightness": 5, "contrast": 0, "saturation": 10, "temperature": 40}
    spec = RenderSpec(
        pieces=[PieceInput(Path("s.mp4"), 0.0, 10.0, 1920, 1080, True)],
        segments=[
            SegmentSpec(0.0, 5.0, 0, "fit_blur", {}, color=warm),
            SegmentSpec(5.0, 10.0, 0, "fit_solid", {"color": "#112233"}, color=None),
        ],
    )
    fc = _fc(build_render_command_v2(spec, Path("out.partial.mp4")))
    parts = fc.split(";")
    vin0 = next(p for p in parts if p.endswith("[vin0]"))
    vin1 = next(p for p in parts if p.endswith("[vin1]"))

    expected_lut = lutyuv_filter(warm)
    assert vin0 == f"[0:v]trim=start=0:end=5,setpts=PTS-STARTPTS,scale=out_range=tv,format=yuv420p,{expected_lut}[vin0]"
    assert vin1 == "[0:v]trim=start=5:end=10,setpts=PTS-STARTPTS,fps=30,setsar=1[vin1]"
    assert "scale=out_range=tv" not in vin1 and "format=yuv420p" not in vin1 and "lutyuv" not in vin1


def test_stack_secondary_filtered():
    from app.domain.color_filter import lutyuv_filter

    bw = {"brightness": 0, "contrast": 15, "saturation": -100, "temperature": 0}
    spec = RenderSpec(
        pieces=[PieceInput(Path("s.mp4"), 0.0, 6.0, 1920, 1080, True)],
        secondaries=[SecondaryInput(Path("sec.mp4"), 1.0, 1280, 720)],
        segments=[
            SegmentSpec(
                0.0,
                6.0,
                0,
                "stack",
                {"split": 0.5, "top": {"x": 0.5, "zoom": 1.0}, "bottom": {"x": 0.5, "zoom": 1.0}},
                secondary_index=0,
                color=bw,
            )
        ],
    )
    fc = _fc(build_render_command_v2(spec, Path("out.partial.mp4")))
    parts = fc.split(";")
    vin0 = next(p for p in parts if p.endswith("[vin0]"))
    sec0 = next(p for p in parts if p.endswith("[sec0]"))
    expected_lut = lutyuv_filter(bw)
    assert vin0.endswith(f",fps=30,setsar=1,scale=out_range=tv,format=yuv420p,{expected_lut}[vin0]")
    assert sec0.endswith(f",fps=30,setsar=1,scale=out_range=tv,format=yuv420p,{expected_lut}[sec0]")


def test_fit_solid_background_untouched():
    from app.domain.color_filter import lutyuv_filter

    warm = {"brightness": 5, "contrast": 0, "saturation": 10, "temperature": 40}
    spec = RenderSpec(
        pieces=[PieceInput(Path("s.mp4"), 0.0, 5.0, 1920, 1080, True)],
        segments=[SegmentSpec(0.0, 5.0, 0, "fit_solid", {"color": "#224466"}, color=warm)],
    )
    fc = _fc(build_render_command_v2(spec, Path("out.partial.mp4")))
    parts = fc.split(";")
    vin0 = next(p for p in parts if p.endswith("[vin0]"))
    color_src = next(p for p in parts if "color=c=#224466" in p)
    assert f",scale=out_range=tv,format=yuv420p,{lutyuv_filter(warm)}[vin0]" in vin0
    assert "lutyuv" not in color_src


def test_preview_command_includes_filter():
    from app.domain.color_filter import lutyuv_filter

    warm = {"brightness": 5, "contrast": 0, "saturation": 10, "temperature": 40}
    spec = RenderSpec(
        pieces=[PieceInput(Path("s.mp4"), 0.0, 10.0, 1920, 1080, True)],
        segments=[
            SegmentSpec(0.0, 5.0, 0, "fit_blur", {}, color=warm),
            SegmentSpec(5.0, 10.0, 0, "fit_blur", {}, color=None),
        ],
    )
    fc = _fc(build_render_command_v2(spec, Path("p.partial.mp4"), window=PreviewWindow(0.0, 8.0)))
    parts = fc.split(";")
    vin0 = next(p for p in parts if p.endswith("[vin0]"))
    vin1 = next(p for p in parts if p.endswith("[vin1]"))
    assert f"scale=out_range=tv,format=yuv420p,{lutyuv_filter(warm)}" in vin0
    assert "lutyuv" not in vin1


def _editor_matrix_rgb(rgb: tuple[int, int, int], values: dict[str, int]) -> tuple[int, int, int]:
    from app.domain.color_filter import K_BRIGHTNESS, K_CONTRAST, K_TEMPERATURE

    kr, kg, kb = 0.2126, 0.7152, 0.0722
    rn, gn, bn = rgb[0] / 255.0, rgb[1] / 255.0, rgb[2] / 255.0
    yn = kr * rn + kg * gn + kb * bn
    un = (bn - yn) / (2.0 * (1.0 - kb))
    vn = (rn - yn) / (2.0 * (1.0 - kr))

    b = values["brightness"] / 100.0
    c = values["contrast"] / 100.0
    s = values["saturation"] / 100.0
    t = values["temperature"] / 100.0
    y2 = (yn - 0.5) * (1.0 + K_CONTRAST * c) + 0.5 + K_BRIGHTNESS * b
    u2 = un * (1.0 + s) - K_TEMPERATURE * t
    v2 = vn * (1.0 + s) + K_TEMPERATURE * t

    r2 = y2 + 2.0 * (1.0 - kr) * v2
    g2 = y2 - (2.0 * kb * (1.0 - kb) / kg) * u2 - (2.0 * kr * (1.0 - kr) / kg) * v2
    b2 = y2 + 2.0 * (1.0 - kb) * u2
    return (
        max(0, min(255, round(r2 * 255.0))),
        max(0, min(255, round(g2 * 255.0))),
        max(0, min(255, round(b2 * 255.0))),
    )


def _extract_yuv_frame(video_path: Path, at_sec: float, w: int = 1080, h: int = 1920) -> tuple[bytes, bytes, bytes]:
    cmd = [
        "ffmpeg", "-v", "error", "-ss", str(at_sec), "-i", str(video_path),
        "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "yuv420p", "-",
    ]
    out = subprocess.run(cmd, capture_output=True, check=True, timeout=30).stdout
    y_len = w * h
    uv_len = (w // 2) * (h // 2)
    assert len(out) == y_len + 2 * uv_len
    return out[:y_len], out[y_len : y_len + uv_len], out[y_len + uv_len :]


def _avg_yuv_box(
    planes: tuple[bytes, bytes, bytes], w: int, x0: int, y0: int, bw: int, bh: int
) -> tuple[float, float, float]:
    yp, up, vp = planes
    sy = su = sv = cnt = 0
    for y in range(y0, y0 + bh):
        for x in range(x0, x0 + bw):
            sy += yp[y * w + x]
            uv_idx = (y // 2) * (w // 2) + (x // 2)
            su += up[uv_idx]
            sv += vp[uv_idx]
            cnt += 1
    return sy / cnt, su / cnt, sv / cnt


@pytest.mark.slow
def test_slow_filter_matches_editor_matrix(tmp_path: Path):
    from app.domain.color_filter import apply_yuv

    patches = [
        ("#808080", (128, 128, 128), 320),   # midgray band y=0..640
        ("#c89678", (200, 150, 120), 960),   # warm skin tone band y=640..1280
        ("#5a8c96", (90, 140, 150), 1600),   # cool teal band y=1280..1920
    ]
    src = tmp_path / "patches.mp4"
    fc_src = (
        "color=c=#808080:s=1080x640:r=30:d=3,format=rgb24[p0];"
        "color=c=#c89678:s=1080x640:r=30:d=3,format=rgb24[p1];"
        "color=c=#5a8c96:s=1080x640:r=30:d=3,format=rgb24[p2];"
        "[p0][p1][p2]vstack=inputs=3,scale=out_color_matrix=bt709:out_range=tv,format=yuv420p[v];"
        "sine=frequency=440:sample_rate=48000:duration=3,aformat=channel_layouts=stereo[a]"
    )
    subprocess.run(
        [
            "ffmpeg", "-v", "error", "-y", "-filter_complex", fc_src,
            "-map", "[v]", "-map", "[a]", "-t", "3",
            "-c:v", "libx264", "-crf", "12", "-pix_fmt", "yuv420p", "-c:a", "aac", str(src),
        ],
        check=True,
        timeout=60,
    )

    # Probe exact encoded input YUV of each patch center before filtering
    src_yuv = _extract_yuv_frame(src, 0.5)
    patch_in_yuv = [_avg_yuv_box(src_yuv, 1080, 500, cy - 40, 80, 80) for _, _, cy in patches]

    hangat = {"brightness": 5, "contrast": 0, "saturation": 10, "temperature": 40}
    hitam_putih = {"brightness": 0, "contrast": 15, "saturation": -100, "temperature": 0}
    spec = RenderSpec(
        pieces=[PieceInput(src, 0.0, 3.0, 1080, 1920, True)],
        segments=[
            SegmentSpec(0.0, 1.0, 0, "fit_blur", {}, color=hangat),
            SegmentSpec(1.0, 2.0, 0, "fit_blur", {}, color=hitam_putih),
            SegmentSpec(2.0, 3.0, 0, "fit_blur", {}, color=None),
        ],
    )
    out = render_clip_v2(spec, tmp_path / "render_out")

    def extract_bt709_540(at_sec: float) -> bytes:
        cmd = [
            "ffmpeg", "-v", "error", "-ss", str(at_sec), "-i", str(out),
            "-frames:v", "1", "-vf", "scale=540:960:in_color_matrix=bt709:in_range=tv",
            "-f", "rawvideo", "-pix_fmt", "rgb24", "-",
        ]
        raw = subprocess.run(cmd, capture_output=True, check=True, timeout=30).stdout
        assert len(raw) == 540 * 960 * 3
        return raw

    for at_sec, filt in ((0.5, hangat), (1.5, hitam_putih), (2.5, None)):
        yuv_planes = _extract_yuv_frame(out, at_sec)
        rgb_bytes = extract_bt709_540(at_sec)
        for idx, (_hex, rgb_in, cy) in enumerate(patches):
            yin, uin, vin = (round(v) for v in patch_in_yuv[idx])
            ay, au, av = (yin, uin, vin) if filt is None else apply_yuv(yin, uin, vin, filt)
            gy, gu, gv = _avg_yuv_box(yuv_planes, 1080, 500, cy - 40, 80, 80)
            assert abs(gy - ay) <= 3.0 and abs(gu - au) <= 3.0 and abs(gv - av) <= 3.0, (
                f"t={at_sec} patch={idx} YUV got=({gy:.1f},{gu:.1f},{gv:.1f}) exp=({ay},{au},{av})"
            )

            exp_rgb = rgb_in if filt is None else _editor_matrix_rgb(rgb_in, filt)
            gr, gg, gb = _avg_rgb_in_box(rgb_bytes, 250, cy // 2 - 20, 40, 40)
            assert (
                abs(gr - exp_rgb[0]) <= 4.0
                and abs(gg - exp_rgb[1]) <= 4.0
                and abs(gb - exp_rgb[2]) <= 4.0
            ), f"t={at_sec} patch={idx} RGB got=({gr:.1f},{gg:.1f},{gb:.1f}) exp={exp_rgb}"


@pytest.mark.slow
def test_slow_yuvj_source_filtered(tmp_path: Path):
    src = tmp_path / "yuvj_src.mp4"
    subprocess.run(
        [
            "ffmpeg", "-v", "error", "-y", "-f", "lavfi",
            "-i", "color=c=#d06040:s=640x360:r=30:d=1,format=yuvj420p",
            "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=1",
            "-t", "1", "-c:v", "libx264", "-pix_fmt", "yuvj420p", "-c:a", "aac", str(src),
        ],
        check=True,
        timeout=60,
    )
    hitam_putih = {"brightness": 0, "contrast": 15, "saturation": -100, "temperature": 0}
    spec = RenderSpec(
        pieces=[PieceInput(src, 0.0, 1.0, 640, 360, True)],
        segments=[SegmentSpec(0.0, 1.0, 0, "fit_blur", {}, color=hitam_putih)],
    )
    out = render_clip_v2(spec, tmp_path / "render_yuvj")
    probe = json.loads(
        subprocess.run(
            ["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=color_range", "-of", "json", str(out)],
            capture_output=True,
            text=True,
            check=True,
            timeout=30,
        ).stdout
    )
    assert probe["streams"][0].get("color_range") != "pc"
    yuv_planes = _extract_yuv_frame(out, 0.5)
    _, gu, gv = _avg_yuv_box(yuv_planes, 1080, 500, 920, 80, 80)
    assert abs(gu - 128.0) <= 2.0
    assert abs(gv - 128.0) <= 2.0


@pytest.mark.slow
def test_slow_full_range_filtered_matches_unfiltered_levels(tmp_path: Path):
    src = tmp_path / "pc_levels.mp4"
    # Build full-range (pc / yuvj420p) source with Y=0 black top half and Y=255 white bottom half
    fc_src = (
        "color=c=#000000:s=640x180:r=30:d=2,format=rgb24,scale=out_color_matrix=bt709:out_range=pc,format=yuvj420p[top];"
        "color=c=#ffffff:s=640x180:r=30:d=2,format=rgb24,scale=out_color_matrix=bt709:out_range=pc,format=yuvj420p[bot];"
        "[top][bot]vstack=inputs=2[v];"
        "sine=frequency=440:sample_rate=48000:duration=2,aformat=channel_layouts=stereo[a]"
    )
    subprocess.run(
        [
            "ffmpeg", "-v", "error", "-y", "-filter_complex", fc_src,
            "-map", "[v]", "-map", "[a]", "-t", "2",
            "-c:v", "libx264", "-crf", "12", "-pix_fmt", "yuvj420p", "-color_range", "pc", "-c:a", "aac", str(src),
        ],
        check=True,
        timeout=60,
    )
    probe_src = json.loads(
        subprocess.run(
            ["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=color_range", "-of", "json", str(src)],
            capture_output=True,
            text=True,
            check=True,
            timeout=30,
        ).stdout
    )
    assert probe_src["streams"][0].get("color_range") == "pc"

    bright_1 = {"brightness": 1, "contrast": 0, "saturation": 0, "temperature": 0}
    spec = RenderSpec(
        pieces=[PieceInput(src, 0.0, 2.0, 640, 360, True)],
        segments=[
            SegmentSpec(0.0, 1.0, 0, "fit_blur", {}, color=None),
            SegmentSpec(1.0, 2.0, 0, "fit_blur", {}, color=bright_1),
        ],
    )
    out = render_clip_v2(spec, tmp_path / "render_pc")

    def extract_rgb(at_sec: float) -> bytes:
        cmd = [
            "ffmpeg", "-v", "error", "-ss", str(at_sec), "-i", str(out),
            "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-",
        ]
        raw = subprocess.run(cmd, capture_output=True, check=True, timeout=30).stdout
        assert len(raw) == 1080 * 1920 * 3
        return raw

    def luma_box(raw: bytes, y0: int) -> float:
        total = 0.0
        cnt = 0
        for y in range(y0, y0 + 60):
            row = y * 1080
            for x in range(500, 580):
                i = (row + x) * 3
                total += 0.2126 * raw[i] + 0.7152 * raw[i + 1] + 0.0722 * raw[i + 2]
                cnt += 1
        return total / cnt

    raw_unfiltered = extract_rgb(0.5)
    raw_filtered = extract_rgb(1.5)
    black_unfilt = luma_box(raw_unfiltered, 760)
    black_filt = luma_box(raw_filtered, 760)
    white_unfilt = luma_box(raw_unfiltered, 1100)
    white_filt = luma_box(raw_filtered, 1100)
    assert abs(black_filt - black_unfilt) <= 4.0, f"black diff too large: {black_filt:.2f} vs {black_unfilt:.2f}"
    assert abs(white_filt - white_unfilt) <= 4.0, f"white diff too large: {white_filt:.2f} vs {white_unfilt:.2f}"


def test_no_sticker_cmd_byte_identical():
    snap_path = Path(__file__).parent / "snapshots" / "v15c_no_sticker_cmd.json"
    snaps = json.loads(snap_path.read_text(encoding="utf-8"))
    spec = RenderSpec(
        pieces=[PieceInput(Path("src/video.mp4"), 0.0, 12.0, 1920, 1080, True)],
        segments=[
            SegmentSpec(0.0, 6.0, 0, "fit_blur", {}),
            SegmentSpec(6.0, 12.0, 0, "face_crop", {"x": 0.5, "zoom": 1.2}),
        ],
        ass_path=Path("work/subs.ass"),
        png_overlays=[
            PngOverlay(path=Path("emoji/1f525.png"), x=0.25, y=0.4, size=180, start=1.0, end=5.0, rotation=-15.0),
            PngOverlay(path=Path("emoji/1f602.png"), x=0.7, y=0.6, size=96, start=3.0, end=8.0, rotation=0.0),
        ],
        logo=LogoInput(path=Path("assets/logo.png"), anchor="top-right", size=120, opacity=0.8),
    )
    assert build_render_command_v2(spec, Path("out/final.mp4")) == snaps["full"]
    assert build_render_command_v2(spec, Path("preview/abc.partial.mp4"), window=PreviewWindow(3.0, 11.0)) == snaps["preview"]


def test_clip_without_images_byte_identical():
    spec = RenderSpec(
        pieces=[PieceInput(Path("s.mp4"), 0.0, 8.0, 1920, 1080, True)],
        segments=[SegmentSpec(0.0, 8.0, 0, "face_crop", {"x": 0.5})],
        ass_path=Path("subs.ass"),
        fonts_dir=Path("fonts"),
        png_overlays=[],
        logo=LogoInput(path=Path("logo.png"), anchor="top-right", size=140, opacity=0.8),
    )
    expected_full = [
        "ffmpeg", "-hide_banner", "-y",
        "-ss", "0", "-to", "8", "-i", "s.mp4",
        "-loop", "1", "-t", "8", "-i", "logo.png",
        "-filter_complex",
        "[0:v]trim=start=0:end=8,setpts=PTS-STARTPTS[vin0];[vin0]crop=608:1080:656:0,scale=1080:1920[vraw0];[vraw0]fps=30,setsar=1[v0];"
        "[0:a]atrim=start=0:end=8,asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo[a0];"
        "[v0][a0]concat=n=1:v=1:a=1[vc][ac];"
        "[1:v]scale=140:-1,format=rgba,colorchannelmixer=aa=0.8[logo];"
        "[vc][logo]overlay=W-w-48:48:enable='between(t,0,8)'[vl];"
        "[vl]ass=filename=subs.ass:fontsdir=fonts[vo];"
        "[ac]asetnsamples=n=4800:p=1,loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000[ao]",
        "-map", "[vo]", "-map", "[ao]",
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart",
        "-progress", "pipe:1", "-nostats", "out.partial.mp4",
    ]
    expected_prev = [
        "ffmpeg", "-hide_banner", "-y",
        "-ss", "1", "-to", "7", "-i", "s.mp4",
        "-loop", "1", "-t", "6.5", "-i", "logo.png",
        "-filter_complex",
        "[0:v]trim=start=0:end=6,setpts=PTS-STARTPTS[vin0];[vin0]crop=608:1080:656:0,scale=1080:1920[vraw0];[vraw0]fps=30,setsar=1[v0];"
        "[v0]concat=n=1:v=1:a=0[vc];"
        "[vc]setpts=PTS+1/TB[vw];"
        "[1:v]scale=140:-1,format=rgba,colorchannelmixer=aa=0.8,setpts=PTS+1/TB[logo];"
        "[vw][logo]overlay=W-w-48:48:enable='between(t,0,8)':shortest=1[vl];"
        "[vl]ass=filename=subs.ass:fontsdir=fonts[vo];"
        "[vo]setpts=PTS-STARTPTS,scale=540:960[vp]",
        "-map", "[vp]", "-an",
        "-c:v", "libx264", "-preset", "ultrafast", "-crf", "30", "-pix_fmt", "yuv420p",
        "-movflags", "+faststart",
        "-progress", "pipe:1", "-nostats", "prev.partial.mp4",
    ]
    assert build_render_command_v2(spec, Path("out.partial.mp4")) == expected_full
    assert build_render_command_v2(spec, Path("prev.partial.mp4"), window=PreviewWindow(1.0, 7.0)) == expected_prev


def test_new_sticker_cmd_decode_once_loop_trim_and_neg_rotation():
    spec = RenderSpec(
        pieces=[PieceInput(Path("s.mp4"), 0.0, 15.0, 1920, 1080, True)],
        segments=[SegmentSpec(0.0, 15.0, 0, "face_crop", {"x": 0.5})],
        png_overlays=[
            PngOverlay(Path("legacy.png"), x=0.2, y=0.2, size=100, start=1.0, end=5.0, rotation=20.0),
            PngOverlay(
                Path("sticker.png"),
                x=0.5,
                y=0.5,
                size=240,
                height=180,
                start=4.0,
                end=9.0,
                rotation=30.0,
                opacity=0.6,
                in_type="slide_left",
                out_type="fade",
                legacy=False,
            ),
        ],
    )
    full_cmd = build_render_command_v2(spec, Path("out/final.mp4"))
    ins_full = _inputs(full_cmd)
    assert ins_full == [
        (["-ss", "0", "-to", "15"], "s.mp4"),
        ([], "legacy.png"),
        ([], "sticker.png"),
    ]

    full_fc = _fc(full_cmd)
    rad20 = f"{math.radians(20.0):.6f}".rstrip("0").rstrip(".")
    rad30_neg = f"{math.radians(-30.0):.6f}".rstrip("0").rstrip(".")
    assert (
        f"[1:v]scale=100:-1,format=rgba,rotate={rad20}:c=none:ow='rotw({rad20})':oh='roth({rad20})',"
        f"settb=1/30,loop=loop=-1:size=1,setpts=N,trim=duration=4.05,setpts=PTS+30[ov0]"
    ) in full_fc
    assert "[vc][ov0]overlay=x=216-w/2:y=384-h/2:enable='between(t,1,5)':eof_action=pass[vov0]" in full_fc
    assert (
        f"[2:v]scale=240:180,format=rgba,colorchannelmixer=aa=0.6,"
        f"rotate={rad30_neg}:c=none:ow='rotw({rad30_neg})':oh='roth({rad30_neg})',"
        f"settb=1/30,loop=loop=-1:size=1,setpts=N,trim=duration=5.05,setpts=PTS+120"
    ) in full_fc
    assert ":eof_action=pass[vov1]" in full_fc

    prev_cmd = build_render_command_v2(spec, Path("preview/p.partial.mp4"), window=PreviewWindow(3.0, 11.0))
    ins_prev = _inputs(prev_cmd)
    assert ins_prev == [
        (["-ss", "3", "-to", "11"], "s.mp4"),
        ([], "legacy.png"),
        ([], "sticker.png"),
    ]
    prev_fc = _fc(prev_cmd)
    # Preview window [3, 11] clamps legacy [1, 5] to [3, 5] -> frame_offset=0 + 3/TB
    assert "settb=1/30,loop=loop=-1:size=1,setpts=N,trim=duration=2.05,setpts=PTS+3/TB[ov0]" in prev_fc
    assert ":eof_action=pass[vov0]" in prev_fc
    assert ":shortest=1[vov0]" not in prev_fc
    assert "settb=1/30,loop=loop=-1:size=1,setpts=N,trim=duration=5.05,setpts=PTS+30+3/TB" in prev_fc
    assert ":eof_action=pass[vov1]" in prev_fc
    assert ":shortest=1[vov1]" not in prev_fc


def test_preview_window_sticker_anim_clip_time():
    from app.domain.text_animation import fit_in_out

    spec = RenderSpec(
        pieces=[PieceInput(Path("s.mp4"), 0.0, 20.0, 1920, 1080, True)],
        segments=[SegmentSpec(0.0, 20.0, 0, "face_crop", {"x": 0.5})],
        png_overlays=[
            PngOverlay(
                Path("stk.png"),
                x=0.5,
                y=0.5,
                size=200,
                height=200,
                start=3.0,
                end=6.0,
                rotation=0.0,
                opacity=1.0,
                in_type="pop",
                out_type="fade",
                legacy=False,
            )
        ],
    )
    prev_fc = _fc(build_render_command_v2(spec, Path("p.partial.mp4"), window=PreviewWindow(3.1, 11.1)))
    in_dur, out_dur = fit_in_out(3.0, "pop", "fade")
    in_end = round(3.0 + in_dur, 4)
    out_start = round(6.0 - out_dur, 4)
    # Preview decodes once, sets 1/30 TB, loops, trims to window-clamped [3.1, 6.0] (2.95s), and shifts PTS to 3.1
    assert "[1:v]scale=200:200,format=rgba,settb=1/30,loop=loop=-1:size=1,setpts=N,trim=duration=2.95,setpts=PTS+3.1/TB" in prev_fc
    assert "between(t,3,6)" in prev_fc
    assert ":eof_action=pass" in prev_fc
    assert f"between(t,3,{in_end})+between(t,{out_start},6)" in prev_fc or f"between(t,3,{in_end})" in prev_fc
    assert "between(t,-0.1,2.9)" not in prev_fc


@pytest.mark.slow
def test_slow_sticker_anim_matches_editor(tmp_path: Path):
    import numpy as np
    from PIL import Image
    from app.domain.text_animation import state_at
    from app.pipeline.overlays import emoji_png

    src = tmp_path / "src.mp4"
    subprocess.run(
        [
            "ffmpeg", "-v", "error", "-y", "-f", "lavfi",
            "-i", "color=c=black:s=1280x720:r=30:d=8",
            "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=8",
            "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", str(src),
        ],
        check=True,
        timeout=60,
    )
    thumb_png = emoji_png("👍")
    assert thumb_png.is_file()
    # Rectangular green sticker for exact slide_left center & 30 deg CCW steady check
    stk_png = _write_png(tmp_path / "green.png", width=200, height=100, rgba=(0, 220, 0, 255))
    spec = RenderSpec(
        pieces=[PieceInput(src, 0.0, 8.0, 1280, 720, True)],
        segments=[SegmentSpec(0.0, 8.0, 0, "fit_solid", {"y": 0.0, "scale": 1.0, "color": "#000000"})],
        png_overlays=[
            PngOverlay(
                path=stk_png,
                x=0.5,
                y=0.2,  # y=384
                size=200,
                height=100,
                start=1.0,
                end=4.0,
                rotation=30.0,
                opacity=0.6,
                in_type="slide_left",
                out_type="fade",
                legacy=False,
            ),
            PngOverlay(
                path=thumb_png,
                x=0.5,
                y=0.7,  # y=1344
                size=240,
                height=240,
                start=3.0,
                end=7.0,
                rotation=20.0,
                opacity=1.0,
                in_type="pop",
                out_type="none",
                legacy=False,
            ),
        ],
    )
    out = render_clip_v2(spec, tmp_path / "full")
    prev_partial = tmp_path / "prev.partial.mp4"
    subprocess.run(build_render_command_v2(spec, prev_partial, window=PreviewWindow(3.1, 7.5)), check=True, timeout=60)

    def frame_n(vid: Path, idx: int, name: str) -> np.ndarray:
        png = tmp_path / f"{name}.png"
        subprocess.run(
            ["ffmpeg", "-v", "error", "-y", "-i", str(vid), "-vf", f"select=eq(n\\,{idx})", "-frames:v", "1", str(png)],
            check=True,
            timeout=30,
        )
        return np.array(Image.open(png).convert("RGB"))

    before = frame_n(out, 15, "before")  # t=0.5s
    assert before[300:460, 440:640].max() < 15

    # 1. Steady green sticker at t=2.5s (n=75, opacity 0.6, 30 deg CCW)
    mid = frame_n(out, 75, "mid")
    patch = mid[384 - 10 : 384 + 10, 540 - 10 : 540 + 10, 1].mean()
    assert abs(float(patch) - 132.0) <= 10.0

    ys, xs = np.nonzero(mid[260:510, 380:700, 1] > 40)
    assert abs(float(xs.mean() + 380) - 540.0) <= 3.0
    assert abs(float(ys.mean() + 260) - 384.0) <= 3.0
    exp_w = 200 * math.cos(math.radians(30)) + 100 * math.sin(math.radians(30))
    exp_h = 200 * math.sin(math.radians(30)) + 100 * math.cos(math.radians(30))
    assert abs((int(xs.max()) - int(xs.min()) + 1) - exp_w) <= 6
    assert abs((int(ys.max()) - int(ys.min()) + 1) - exp_h) <= 6

    # 2. slide_left at exact 30fps frame n=32 (t=32/30=1.0667, elapsed=0.0667): center x matches state_at within <= 4 px
    slide = frame_n(out, 32, "slide")
    _, sxs = np.nonzero(slide[260:510, 350:800, 1] > 20)
    st_slide = state_at("in", "slide_left", (32 / 30.0) - 1.0)
    exp_cx = 540.0 + st_slide.dx
    meas_cx = (int(sxs.min()) + int(sxs.max())) / 2.0 + 350.0
    assert abs(meas_cx - exp_cx) <= 4.0, f"slide_left cx={meas_cx:.2f} vs state_at={exp_cx:.2f}"

    # 3. Emoji pop rotated +20 deg CCW at n=93 (t=3.1, elapsed=0.1): bbox & CCW direction match state_at
    pop_full = frame_n(out, 93, "pop_full")
    st_pop = state_at("in", "pop", (93 / 30.0) - 3.0)
    sw = max(1, int(round(240 * st_pop.scale)))
    with Image.open(thumb_png).convert("RGBA") as em_im:
        scaled_em = em_im.resize((sw, sw), Image.Resampling.BICUBIC)
        ref_ccw = np.array(scaled_em.rotate(20.0, resample=Image.Resampling.BICUBIC, expand=True))
        ref_cw = np.array(scaled_em.rotate(-20.0, resample=Image.Resampling.BICUBIC, expand=True))
    ry_ccw, rx_ccw = np.nonzero(ref_ccw[:, :, 3] > 60)
    ref_w = int(rx_ccw.max()) - int(rx_ccw.min()) + 1
    ref_h = int(ry_ccw.max()) - int(ry_ccw.min()) + 1

    p_band = pop_full[1140:1550, 340:740]
    py, px = np.nonzero(p_band.max(axis=2) > 40)
    full_w = int(px.max()) - int(px.min()) + 1
    full_h = int(py.max()) - int(py.min()) + 1
    assert abs(full_w - ref_w) <= 4, f"pop rot+20 width {full_w} vs expected {ref_w}"
    assert abs(full_h - ref_h) <= 4, f"pop rot+20 height {full_h} vs expected {ref_h}"

    # Distinguish +20 CCW vs -20 CW by comparing normalized binary masks inside tight bbox
    tight_full = (p_band[py.min() : py.max() + 1, px.min() : px.max() + 1].max(axis=2) > 40).astype(float)
    tight_ccw = np.array(
        Image.fromarray(((ref_ccw[ry_ccw.min() : ry_ccw.max() + 1, rx_ccw.min() : rx_ccw.max() + 1, 3] > 60).astype(np.uint8) * 255))
        .resize((tight_full.shape[1], tight_full.shape[0]), Image.Resampling.NEAREST)
    ) > 128
    ry_cw, rx_cw = np.nonzero(ref_cw[:, :, 3] > 60)
    tight_cw = np.array(
        Image.fromarray(((ref_cw[ry_cw.min() : ry_cw.max() + 1, rx_cw.min() : rx_cw.max() + 1, 3] > 60).astype(np.uint8) * 255))
        .resize((tight_full.shape[1], tight_full.shape[0]), Image.Resampling.NEAREST)
    ) > 128
    iou_ccw = float(np.logical_and(tight_full > 0.5, tight_ccw).sum()) / float(np.logical_or(tight_full > 0.5, tight_ccw).sum())
    iou_cw = float(np.logical_and(tight_full > 0.5, tight_cw).sum()) / float(np.logical_or(tight_full > 0.5, tight_cw).sum())
    assert iou_ccw > iou_cw + 0.05, f"Expected CCW match (iou_ccw={iou_ccw:.3f}, iou_cw={iou_cw:.3f})"

    # 4. Preview window starting mid-animation at t=3.1 (n=0): first frame matches full render at t=3.1 (<= 4 px in 1080 coords)
    prev_0 = frame_n(prev_partial, 0, "prev_0")
    pr_band = prev_0[570:775, 170:370]
    pry, prx = np.nonzero(pr_band.max(axis=2) > 40)
    prev_w_1080 = (int(prx.max()) - int(prx.min()) + 1) * 2
    prev_h_1080 = (int(pry.max()) - int(pry.min()) + 1) * 2
    assert abs(prev_w_1080 - full_w) <= 4, f"preview t=3.1 width {prev_w_1080} vs full {full_w}"
    assert abs(prev_h_1080 - full_h) <= 4, f"preview t=3.1 height {prev_h_1080} vs full {full_h}"


@pytest.mark.slow
def test_slow_legacy_emoji_pixels_unchanged(tmp_path: Path):
    import numpy as np
    from PIL import Image
    from app.pipeline.overlays import emoji_png

    src = tmp_path / "src.mp4"
    subprocess.run(
        [
            "ffmpeg", "-v", "error", "-y", "-f", "lavfi",
            "-i", "color=c=#182028:s=1280x720:r=30:d=4",
            "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=4",
            "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", str(src),
        ],
        check=True,
        timeout=60,
    )
    fire_png = emoji_png("🔥")
    assert fire_png.is_file()

    # Old -loop 1 command baseline for legacy rotated emoji
    rad = f"{math.radians(-15.0):.6f}".rstrip("0").rstrip(".")
    old_out = tmp_path / "old.mp4"
    old_cmd = [
        "ffmpeg", "-hide_banner", "-y",
        "-ss", "0", "-to", "4", "-i", str(src),
        "-loop", "1", "-t", "4", "-i", str(fire_png),
        "-filter_complex",
        f"[0:v]trim=start=0:end=4,setpts=PTS-STARTPTS,crop=404:720:438:0,scale=1080:1920,fps=30,setsar=1[vc];"
        f"[0:a]atrim=start=0:end=4,asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo[ao];"
        f"[1:v]scale=180:-1,format=rgba,rotate={rad}:c=none:ow='rotw({rad})':oh='roth({rad})'[ov0];"
        f"[vc][ov0]overlay=x=270-w/2:y=768-h/2:enable='between(t,1,2.5)'[vo]",
        "-map", "[vo]", "-map", "[ao]",
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-b:a", "160k", str(old_out),
    ]
    subprocess.run(old_cmd, check=True, timeout=60)

    spec = RenderSpec(
        pieces=[PieceInput(src, 0.0, 4.0, 1280, 720, True)],
        segments=[SegmentSpec(0.0, 4.0, 0, "face_crop", {"x": 0.5})],
        png_overlays=[PngOverlay(path=fire_png, x=0.25, y=0.4, size=180, start=1.0, end=2.5, rotation=-15.0)],
    )
    new_out = render_clip_v2(spec, tmp_path / "new")

    for idx in (15, 45, 90):
        old_png = tmp_path / f"old_{idx}.png"
        new_png = tmp_path / f"new_{idx}.png"
        subprocess.run(
            ["ffmpeg", "-v", "error", "-y", "-i", str(old_out), "-vf", f"select=eq(n\\,{idx})", "-frames:v", "1", str(old_png)],
            check=True,
            timeout=30,
        )
        subprocess.run(
            ["ffmpeg", "-v", "error", "-y", "-i", str(new_out), "-vf", f"select=eq(n\\,{idx})", "-frames:v", "1", str(new_png)],
            check=True,
            timeout=30,
        )
        a = np.array(Image.open(old_png).convert("RGB"), dtype=int)
        b = np.array(Image.open(new_png).convert("RGB"), dtype=int)
        assert np.abs(a - b).max() <= 2, f"frame {idx} diff {np.abs(a - b).max()} > 2"


@pytest.mark.slow
def test_slow_sticker_anim_frame_aligned(tmp_path: Path):
    import numpy as np
    from PIL import Image
    from app.domain.text_animation import state_at

    src = tmp_path / "src.mp4"
    subprocess.run(
        [
            "ffmpeg", "-v", "error", "-y", "-f", "lavfi",
            "-i", "color=c=black:s=640x360:r=30:d=3",
            "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo", "-t", "3",
            "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", str(src),
        ],
        check=True,
        timeout=60,
    )
    png = _write_png(tmp_path / "g.png", width=200, height=200, rgba=(0, 255, 0, 255))

    def measure_green_width(vid: Path, idx: int, tag: str) -> int:
        f = tmp_path / f"{tag}_{idx}.png"
        subprocess.run(
            ["ffmpeg", "-v", "error", "-y", "-i", str(vid), "-vf", f"select=eq(n\\,{idx})", "-frames:v", "1", str(f)],
            check=True,
            timeout=30,
        )
        arr = np.asarray(Image.open(f).convert("RGB")).astype(int)
        # pop in-animation opacity starts at 0 -> ~0.49 at elapsed=0.016s (G ~ 125), so G > 50 reliably captures the shape
        m = (arr[:, :, 1] > 50) & (arr[:, :, 0] < 100)
        xs = m.any(0).nonzero()[0]
        return int(xs.max() - xs.min() + 1) if len(xs) else 0

    for start in (1.0, 1.017):
        spec = RenderSpec(
            pieces=[PieceInput(src, 0.0, 3.0, 640, 360, True)],
            segments=[SegmentSpec(0.0, 3.0, 0, "fit_solid", {"y": 0.0, "scale": 1.0, "color": "#000000"})],
            png_overlays=[
                PngOverlay(
                    path=png,
                    x=0.5,
                    y=0.5,
                    size=400,
                    height=400,
                    start=start,
                    end=2.8,
                    rotation=0.0,
                    opacity=1.0,
                    in_type="pop",
                    out_type="none",
                    legacy=False,
                )
            ],
        )
        out = render_clip_v2(spec, tmp_path / f"full_{start}")
        for n in (31, 32, 33, 34, 36):
            width = measure_green_width(out, n, f"full_{start}")
            t = n / 30.0
            exp = 400.0 * state_at("in", "pop", t - start).scale
            assert width > 0, f"blank sticker at full start={start} n={n} t={t:.4f}"
            assert abs(width - exp) <= 4.0, (
                f"full start={start} n={n} t={t:.4f}: measured {width} vs expected {exp:.1f}"
            )

    # Preview window starting off the global 1/30 grid (0.95s) with pop sticker starting inside window (1.05s)
    prev_start = 1.05
    w_start = 0.95
    prev_spec = RenderSpec(
        pieces=[PieceInput(src, 0.0, 3.0, 640, 360, True)],
        segments=[SegmentSpec(0.0, 3.0, 0, "fit_solid", {"y": 0.0, "scale": 1.0, "color": "#000000"})],
        png_overlays=[
            PngOverlay(
                path=png,
                x=0.5,
                y=0.5,
                size=400,
                height=400,
                start=prev_start,
                end=2.8,
                rotation=0.0,
                opacity=1.0,
                in_type="pop",
                out_type="none",
                legacy=False,
            )
        ],
    )
    prev_mp4 = tmp_path / "prev_offgrid.mp4"
    subprocess.run(
        build_render_command_v2(prev_spec, prev_mp4, window=PreviewWindow(w_start, 2.95)),
        check=True,
        timeout=60,
    )
    # [vc] has TB=1/30 so [vc]setpts=PTS+w_start/TB quantizes w_start*30 ticks via floor toward zero.
    base_tick = int(math.floor(w_start * 30.0 + 1e-6))
    for n in (4, 5, 6, 7, 9):
        width_1080 = measure_green_width(prev_mp4, n, "prev") * 2
        t = (base_tick + n) / 30.0
        exp = 400.0 * state_at("in", "pop", t - prev_start).scale
        assert width_1080 > 0, f"blank sticker at preview w={w_start} start={prev_start} n={n} t={t:.4f}"
        assert abs(width_1080 - exp) <= 4.0, (
            f"preview w={w_start} start={prev_start} n={n} t={t:.4f}: measured_1080={width_1080} vs expected {exp:.1f}"
        )


@pytest.mark.slow
def test_slow_sticker_anim_frame123_aligned(tmp_path: Path):
    import numpy as np
    from PIL import Image
    from app.domain.text_animation import state_at

    src = tmp_path / "src123.mp4"
    subprocess.run(
        [
            "ffmpeg", "-v", "error", "-y", "-f", "lavfi",
            "-i", "color=c=black:s=640x360:r=30:d=4.8",
            "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo", "-t", "4.8",
            "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", str(src),
        ],
        check=True,
        timeout=60,
    )
    png = _write_png(tmp_path / "g123.png", width=200, height=200, rgba=(0, 255, 0, 255))
    start = 4.1  # frame 123 (under old setpts=N/30/TB got truncated pts=122)
    out = render_clip_v2(
        RenderSpec(
            pieces=[PieceInput(src, 0.0, 4.8, 640, 360, True)],
            segments=[SegmentSpec(0.0, 4.8, 0, "fit_solid", {"y": 0.0, "scale": 1.0, "color": "#000000"})],
            png_overlays=[
                PngOverlay(
                    path=png, x=0.5, y=0.5, size=360, height=360,
                    start=start, end=4.7, rotation=0.0, opacity=1.0,
                    in_type="pop", out_type="none", legacy=False,
                )
            ],
        ),
        tmp_path / "out_stk123",
    )
    for n in (123, 124, 125, 126):
        f = tmp_path / f"stk_{n}.png"
        subprocess.run(
            ["ffmpeg", "-v", "error", "-y", "-i", str(out), "-vf", f"select=eq(n\\,{n})", "-frames:v", "1", str(f)],
            check=True,
            timeout=30,
        )
        arr = np.asarray(Image.open(f).convert("RGB")).astype(int)
        m = (arr[:, :, 1] > 50) & (arr[:, :, 0] < 100)
        xs = m.any(0).nonzero()[0]
        width = int(xs.max() - xs.min() + 1) if len(xs) else 0
        st = state_at("in", "pop", (n / 30.0) - start)
        if st.opacity > 0.15:
            exp = 360.0 * st.scale
            assert abs(width - exp) <= 4.0, f"n={n}: width={width} exp={exp:.1f}"
        else:
            assert width == 0


def test_backdrop_pads_and_burns_panel_ass_and_zoom_uses_picture_canvas():
    from app.domain.canvas import CANVASES
    from app.pipeline.render_v2 import Backdrop

    canvas = CANVASES["9:16"]
    spec = RenderSpec(
        pieces=[PieceInput(Path("s.mp4"), 0.0, 4.0, 1920, 1080, True)],
        segments=[SegmentSpec(0.0, 4.0, 0, "face_crop", {"x": 0.5, "zoom": 1.0})],
        ass_path=Path("subs.ass"),
        fonts_dir=Path("fonts"),
        logo=LogoInput(Path("logo.png"), anchor="top-right", size=120, opacity=1.0, top=414),
        video_fx=None,
        canvas=canvas,
        backdrop=Backdrop(ass_path=Path("panel.ass"), top=414),
    )
    fc = _fc(build_render_command_v2(spec, Path("out.partial.mp4")))
    assert "pad=1080:1920:0:414[vpad]" in fc
    assert "panel.ass" in fc
    assert "W-w-48:462" in fc
    assert fc.index("pad=1080:1920:0:414") < fc.index("panel.ass") < fc.index("[logo]") < fc.index("subs.ass")

    names_only = RenderSpec(
        pieces=[PieceInput(Path("s.mp4"), 0.0, 4.0, 1920, 1080, True)],
        segments=[SegmentSpec(0.0, 4.0, 0, "face_crop", {"x": 0.5, "zoom": 1.0})],
        ass_path=Path("subs.ass"),
        fonts_dir=Path("fonts"),
        canvas=canvas,
        backdrop=Backdrop(ass_path=Path("panel.ass"), top=0),
    )
    fc_names = _fc(build_render_command_v2(names_only, Path("out.partial.mp4")))
    assert "pad=" not in fc_names and "panel.ass" in fc_names

    # Zoom block runs on picture_canvas (1080x1506), before pad and panel.ass.
    from app.pipeline.render_v2 import VideoFx

    zoom_spec = RenderSpec(
        pieces=[PieceInput(Path("s.mp4"), 0.0, 4.0, 1920, 1080, True)],
        segments=[SegmentSpec(0.0, 4.0, 0, "face_crop", {"x": 0.5, "zoom": 1.0})],
        ass_path=Path("subs.ass"),
        fonts_dir=Path("fonts"),
        video_fx=VideoFx(effects=({"id": "z1", "type": "zoom", "start": 0.5, "end": 2.0, "scale": 1.5, "x": 0.5, "y": 0.5, "motion": "instant"},), transitions=()),
        canvas=canvas,
        backdrop=Backdrop(ass_path=Path("panel.ass"), top=414),
    )

    fc_zoom = _fc(build_render_command_v2(zoom_spec, Path("out.partial.mp4")))
    assert "crop=1080:1506:" in fc_zoom
    assert fc_zoom.index("crop=1080:1506:") < fc_zoom.index("pad=1080:1920:0:414") < fc_zoom.index("panel.ass")


