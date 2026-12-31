"""Real renders of HDR sources: white, grey and black stay apart, alone and next to ordinary video."""
import json
import subprocess
from pathlib import Path

import numpy as np
import pytest

from app.pipeline.cover_image import frame_command
from app.pipeline.render_v2 import PieceInput, RenderSpec, SecondaryInput, SegmentSpec, render_clip_v2

pytestmark = pytest.mark.slow
W, H = 640, 360
BARS = (f"color=black:s={W}x{H}:r=30:d=2,drawbox=w=iw/3:h=ih:color=white:t=fill,"
        "drawbox=x=iw/3:w=iw/3:h=ih:color=0x808080:t=fill,format=gbrp")
BAR_X = (180, 540, 900)  # of a rendered canvas, 1080 px wide
VIDEO_MIDDLE_Y = 960


def ffmpeg(*args: object) -> bytes:
    return subprocess.run(["ffmpeg", "-v", "error", "-y", *map(str, args)], check=True, capture_output=True).stdout


def make_hdr(path: Path, transfer: str, tags: str = "") -> Path:
    ffmpeg("-f", "lavfi", "-i", f"{BARS},zscale=tin=bt709:pin=bt709:min=gbr:rin=pc:t={transfer}:p=bt2020:m=bt2020nc"
           f":r=tv:npl=203,format=yuv420p10le{tags}", "-f", "lavfi", "-t", 2, "-i", "sine=440", "-c:v", "libx265",
           "-preset", "ultrafast", "-x265-params", "log-level=error", path)
    return path


def make_sdr(path: Path) -> Path:
    ffmpeg("-f", "lavfi", "-i", f"color=red:s={W}x{H}:r=30:d=2", "-f", "lavfi", "-t", 2, "-i", "sine=440", "-c:v",
           "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", path)
    return path


def rgb(path: Path, width: int, *options: object) -> np.ndarray:
    raw = ffmpeg(*options, "-i", path, "-frames:v", 1, "-f", "rawvideo", "-pix_fmt", "rgb24", "-")
    return np.frombuffer(raw, np.uint8).reshape(-1, width, 3).astype(int)


def color_tags(path: Path) -> dict[str, str]:
    out = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                          "stream=color_space,color_transfer", "-of", "json", str(path)],
                         capture_output=True, check=True).stdout
    return json.loads(out)["streams"][0]


def assert_bars(white: int, grey: int, black: int) -> None:
    assert white > 205 and 85 < grey < 160 and black < 8


@pytest.mark.parametrize("transfer", ["arib-std-b67", "smpte2084"])
def test_a_clip_from_hdr_keeps_its_contrast(tmp_path, transfer):
    source = make_hdr(tmp_path / "hdr.mov", transfer)
    piece = PieceInput(source, 0.0, 1.5, W, H, hdr_transfer=transfer)
    out = render_clip_v2(RenderSpec([piece], segments=[SegmentSpec(0.0, 1.5, 0, "fit_solid")]), tmp_path / "out")
    picture = rgb(out, 1080, "-ss", 0.5)
    assert_bars(*(picture[VIDEO_MIDDLE_Y, x].mean() for x in BAR_X))
    assert color_tags(out).get("color_space") == "bt709"


def test_hdr_that_names_only_its_curve_is_converted_too(tmp_path):
    source = make_hdr(tmp_path / "hdr.mov", "smpte2084", ",setparams=color_primaries=unknown:colorspace=unknown")
    assert color_tags(source)["color_transfer"] == "smpte2084" and "color_space" not in color_tags(source)
    piece = PieceInput(source, 0.0, 1.5, W, H, hdr_transfer="smpte2084")
    out = render_clip_v2(RenderSpec([piece], segments=[SegmentSpec(0.0, 1.5, 0, "fit_solid")]), tmp_path / "out")
    assert_bars(*(rgb(out, 1080, "-ss", 0.5)[VIDEO_MIDDLE_Y, x].mean() for x in BAR_X))


def test_a_cover_frame_from_hdr_has_the_colors_of_the_video(tmp_path):
    source = make_hdr(tmp_path / "hdr.mov", "arib-std-b67")
    ffmpeg(*frame_command(source, 0.5, H, None, tmp_path / "f.png", "arib-std-b67")[1:])
    picture = rgb(tmp_path / "f.png", W)
    assert_bars(*(picture[H // 2, x].mean() for x in (106, 320, 533)))


def test_ordinary_video_next_to_hdr_keeps_its_colors(tmp_path):
    """The same red alone, before an HDR piece, and under an HDR second video."""
    hdr, sdr = make_hdr(tmp_path / "hdr.mov", "smpte2084"), make_sdr(tmp_path / "sdr.mp4")
    red = PieceInput(sdr, 0.0, 1.0, W, H)
    alone = render_clip_v2(RenderSpec([red], segments=[SegmentSpec(0.0, 1.0, 0, "fit_solid")]), tmp_path / "a")
    mixed = render_clip_v2(RenderSpec(
        [red, PieceInput(hdr, 0.0, 1.0, W, H, hdr_transfer="smpte2084")],
        segments=[SegmentSpec(0.0, 1.0, 0, "fit_solid"), SegmentSpec(1.0, 2.0, 1, "fit_solid")]), tmp_path / "b")
    stacked = render_clip_v2(RenderSpec(
        [red], [SecondaryInput(hdr, 0.0, W, H, hdr_transfer="smpte2084")],
        [SegmentSpec(0.0, 1.0, 0, "stack", secondary_index=0)]), tmp_path / "c")
    expected = stored_yuv(alone, 0.5)[VIDEO_MIDDLE_Y, 540]
    first = stored_yuv(mixed, 0.5)
    assert abs(first[VIDEO_MIDDLE_Y, 540] - expected).max() <= 2
    assert_bars(*(rgb(mixed, 1080, "-ss", 1.5)[VIDEO_MIDDLE_Y, x].mean() for x in BAR_X))
    halves = stored_yuv(stacked, 0.5)
    assert abs(halves[480, 540] - expected).max() <= 2
    assert rgb(stacked, 1080, "-ss", 0.5)[1440, 540].mean() == pytest.approx(128, abs=35)


def stored_yuv(path: Path, at: float) -> np.ndarray:
    """Stored Y, U and V of every pixel, whatever the file says about its colors."""
    raw = ffmpeg("-ss", at, "-i", path, "-frames:v", 1, "-vf", "format=yuv444p", "-f", "rawvideo", "-")
    return np.frombuffer(raw, np.uint8).reshape(3, 1920, 1080).transpose(1, 2, 0).astype(int)
