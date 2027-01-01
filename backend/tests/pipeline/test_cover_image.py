"""V22: the ffmpeg commands behind one cover picture, and what happens when ffmpeg gives nothing back."""
import subprocess
from pathlib import Path

import cv2
import numpy as np
import pytest

from app.core.errors import AppError
from app.domain.canvas import CANVASES
from app.domain.framing import PixelRect
from app.pipeline import cover_image
from app.pipeline.cover_image import (
    ComposeInput,
    compose_command,
    frame_command,
    picture_size,
    read_picture,
    shade_alpha,
    shown_frame_seek,
    write_image,
)
from app.pipeline.render_v2 import LogoInput
from app.pipeline.text_box import BoxRect

PORTRAIT = CANVASES["9:16"]
CONTRAST = {"brightness": 0, "contrast": 40, "saturation": 0, "temperature": 0}


def _filters(command: list[str]) -> str:
    return command[command.index("-filter_complex" if "-filter_complex" in command else "-vf") + 1]


def test_frame_keeps_the_colors_of_the_video():
    command = frame_command(Path("s.mp4"), 12.34, 1080, None, Path("o.png"))
    assert command[command.index("-ss") + 1] == "12.34" and command.index("-ss") < command.index("-i")
    assert _filters(command) == "scale=out_range=tv,format=yuv420p,scale=in_color_matrix=bt709,format=rgb24"
    filtered = _filters(frame_command(Path("s.mp4"), 0, 1080, CONTRAST, Path("o.png")))
    assert filtered.startswith("scale=out_range=tv,format=yuv420p,lutyuv=")
    assert "in_color_matrix" not in _filters(frame_command(Path("s.mp4"), 0, 480, None, Path("o.png")))


def test_an_hdr_frame_is_converted_before_the_color_filter():
    filters = _filters(frame_command(Path("s.mp4"), 0, 480, CONTRAST, Path("o.png"), "arib-std-b67"))
    assert filters.index("color_trc=arib-std-b67") < filters.index("tonemap") < filters.index("lutyuv")
    assert "scale=in_color_matrix=bt709" in filters  # converted video is bt709 at any size


@pytest.mark.parametrize("t, start, rate, seek", [
    (12.0, 10.0, "25/1", 11.961),  # one frame back, and a little on, so a frame exactly at ``t`` counts
    (10.02, 10.0, "25/1", 10.0),  # never before the piece starts
    (12.0, 10.0, "30000/1001", 11.96763),
    (12.0, 10.0, "0/0", 12.0),
    (12.0, 10.0, None, 12.0),
])
def test_seek_gives_the_frame_on_screen(t, start, rate, seek):
    video = {"codec_type": "video"} if rate is None else {"codec_type": "video", "avg_frame_rate": rate}
    probed = {"streams": [{"codec_type": "audio", "avg_frame_rate": "50/1"}, video]}
    assert shown_frame_seek(t, start, probed) == pytest.approx(seek, abs=1e-5)


def test_shade_is_even_without_text_and_centred_on_it_otherwise():
    assert (shade_alpha(0, None, PORTRAIT), shade_alpha(40, None, PORTRAIT)) == ("0", "102")
    block = BoxRect(140, 1296, 800, 384)
    assert shade_alpha(40, block, PORTRAIT) == "255*(0.4+0.3*exp(-pow((Y/255-0.775)/0.26,2)))"


def test_compose_puts_the_logo_below_the_text():
    logo = LogoInput(Path("logo.png"), "top-right", 200, 0.5)
    command = compose_command(ComposeInput(
        base=Path("b.png"), crop=PixelRect(608, 1080, 1040, 0), canvas=PORTRAIT, dim=25, block=None,
        ass_path=Path("t.ass"), logo=logo, logo_box=BoxRect(740, 240, 200, 80), out_size=(540, 960)), Path("o.jpg"))
    graph = _filters(command)
    assert [command[i + 1] for i, part in enumerate(command) if part == "-i"] == ["b.png", "logo.png"]
    assert "crop=608:1080:1040:0,scale=1080:1920" in graph and "scale=540:960" in graph
    assert "[1:v]scale=200:80,format=rgba,colorchannelmixer=aa=0.5[logo]" in graph
    assert graph.index("[logo]overlay=740:240") < graph.index("ass=filename")
    plain = compose_command(ComposeInput(Path("b.png"), PixelRect(608, 1080, 1040, 0), PORTRAIT, 25, None,
                                         Path("t.ass"), None, None, (1080, 1920)), Path("o.jpg"))
    assert plain.count("-i") == 1 and "[logo]" not in _filters(plain)
    assert "split" not in _filters(plain) and "gblur" not in _filters(plain)


def test_compose_with_free_crop_builds_contain_blur_filtergraph():
    logo = LogoInput(Path("logo.png"), "top-right", 200, 0.5)
    command = compose_command(
        ComposeInput(
            base=Path("b.png"),
            crop=PixelRect(608, 1080, 1040, 0),
            canvas=PORTRAIT,
            dim=25,
            block=None,
            ass_path=Path("t.ass"),
            logo=logo,
            logo_box=BoxRect(740, 240, 200, 80),
            out_size=(540, 960),
            free_crop=PixelRect(960, 540, 480, 270),
        ),
        Path("o.jpg"),
    )
    graph = _filters(command)
    assert "crop=960:540:480:270" in graph
    assert "split" in graph
    assert "force_original_aspect_ratio=increase" in graph
    assert "gblur=" in graph
    assert "colorchannelmixer=rr=0.45:gg=0.45:bb=0.45" in graph
    assert "force_original_aspect_ratio=decrease" in graph
    assert "overlay=(W-w)/2:(H-h)/2" in graph
    assert graph.index("overlay=(W-w)/2:(H-h)/2") < graph.index("[shade]")
    assert graph.index("[logo]overlay=740:240") < graph.index("ass=filename")


@pytest.fixture
def ffmpeg(monkeypatch):
    """Replace ffmpeg: ``reply(command)`` decides what one run does."""
    def install(reply) -> list[list[str]]:
        commands: list[list[str]] = []

        def run(command, **_options):
            commands.append(command)
            reply(command)
            return subprocess.CompletedProcess(command, 0, "", "")

        monkeypatch.setattr(cover_image.subprocess, "run", run)
        return commands

    return install


def _command(out: Path) -> list[str]:
    return ["ffmpeg", str(out)]


def test_picture_appears_only_when_complete(tmp_path, ffmpeg):
    target = tmp_path / "base_1.png"

    def reply(command):
        assert not target.exists() and Path(command[-1]).suffix == ".png"
        Path(command[-1]).write_bytes(b"gambar")

    ffmpeg(reply)
    assert write_image(_command, target) is True
    assert [path.name for path in tmp_path.iterdir()] == ["base_1.png"] and target.read_bytes() == b"gambar"


def test_a_picture_made_meanwhile_is_kept(tmp_path, ffmpeg):
    target = tmp_path / "base_1.png"

    def reply(command):
        target.write_bytes(b"pertama")
        Path(command[-1]).write_bytes(b"kedua")

    ffmpeg(reply)
    assert write_image(_command, target) is True
    assert target.read_bytes() == b"pertama" and len(list(tmp_path.iterdir())) == 1


def test_no_frame_is_reported_and_not_an_error(tmp_path, ffmpeg):
    ffmpeg(lambda command: None)
    assert write_image(_command, tmp_path / "base_1.png") is False


@pytest.mark.parametrize("problem", [
    subprocess.CalledProcessError(1, "ffmpeg", stderr="rincian teknis"), subprocess.TimeoutExpired("ffmpeg", 60),
    FileNotFoundError("ffmpeg"),
])
def test_failure_has_one_message_and_leaves_nothing(tmp_path, ffmpeg, caplog, problem):
    def reply(command):
        Path(command[-1]).write_bytes(b"separuh")
        raise problem

    ffmpeg(reply)
    with pytest.raises(AppError) as exc:
        write_image(_command, tmp_path / "base_1.png")
    assert exc.value.message == "Sampul gagal dibuat. Coba lagi."
    assert list(tmp_path.iterdir()) == []
    if isinstance(problem, subprocess.CalledProcessError):
        assert "rincian teknis" in caplog.text


def test_size_of_pictures_in_any_folder(tmp_path):
    folder = tmp_path / "データ"
    folder.mkdir()
    for suffix in (".png", ".jpg", ".webp"):
        cv2.imencode(suffix, np.zeros((30, 50, 3), np.uint8))[1].tofile(folder / f"x{suffix}")
        assert picture_size(folder / f"x{suffix}") == (50, 30)

@pytest.mark.parametrize("content", [b"", b"bukan gambar"])
def test_unreadable_picture_says_so(tmp_path, content):
    (tmp_path / "x.jpg").write_bytes(content)
    with pytest.raises(AppError) as exc:
        read_picture(tmp_path / "x.jpg")
    assert exc.value.message == "Gambar tidak bisa dibaca; unggah ulang."
