import json
import math
import struct
import subprocess
import zlib
from pathlib import Path

import pytest

from app.core.errors import AppError
from app.pipeline.render import RenderError
from app.pipeline.render_v2 import (
    LogoInput,
    PieceInput,
    PngOverlay,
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
        (["-loop", "1", "-t", "8"], "emoji1.png"),
        (["-loop", "1", "-t", "8"], "emoji2.png"),
    ]
    fc = _fc(cmd)

    # Logo scaling, opacity, anchor, and full-clip enable window
    assert "[1:v]scale=140:-1,format=rgba,colorchannelmixer=aa=0.8[logo]" in fc
    assert "overlay=W-w-48:48:enable='between(t,0,8)'" in fc

    # Overlay 0: centered at (0.5*1080, 0.25*1920) = (540, 480), no rotation
    assert "[2:v]scale=160:-1,format=rgba[ov0]" in fc
    assert "overlay=x=540-w/2:y=480-h/2:enable='between(t,1,3.5)'" in fc

    # Overlay 1: centered at (216, 1440), rotated by radians(15)
    rad15 = round(math.radians(15.0), 6)
    assert f"[3:v]scale=120:-1,format=rgba,rotate={rad15:g}:c=none:" in fc
    assert "overlay=x=216-w/2:y=1440-h/2:enable='between(t,4,6)'" in fc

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
