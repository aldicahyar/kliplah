"""V23: the ffmpeg command of a card."""
from pathlib import Path

import pytest

from app.domain.bumper import VideoBumper
from app.domain.canvas import CANVASES
from app.pipeline.bumper_card import FadeSpec, SoundInput, card_command, still_command, write_scene
from app.pipeline.bumper_scenes import build_scene
from app.pipeline.bumper_segment import DEFAULT_TAGS, VIDEO_ARGS, ColorTags, video_command
from app.pipeline.render_v2 import FINAL_VIDEO_ARGS
from tests.pipeline.bumper_world import card_input

CANVAS = CANVASES["9:16"]
CUT = FadeSpec(None, 0.03)


@pytest.fixture
def files(tmp_path):
    return write_scene(build_scene(card_input("kotak_pesan", text="Halo dok")), tmp_path)


def command(files, **changes) -> list[str]:
    values = {"sound": None, "fade": CUT, "tags": DEFAULT_TAGS, "cover": None, "out_size": (1080, 1920), **changes}
    return card_command(files, CANVAS, 60, Path("out.mp4"), **values)


def graph(cmd: list[str]) -> str:
    return cmd[cmd.index("-filter_complex") + 1]


def test_exact_frames_and_the_encoder_of_the_clip(files):
    cmd = command(files)
    assert cmd[cmd.index("-frames:v") + 1] == "60"
    assert VIDEO_ARGS is FINAL_VIDEO_ARGS
    start = cmd.index("-c:v")
    assert tuple(cmd[start : start + len(FINAL_VIDEO_ARGS)]) == FINAL_VIDEO_ARGS


def test_cover_shows_in_the_first_frames_after_the_fade(files):
    assert "lt(n,3)" not in graph(command(files))
    cmd = command(files, cover=Path("cover.jpg"), fade=FadeSpec("in", 0.3))
    assert "cover.jpg" in cmd and graph(cmd).index("[faded]") < graph(cmd).index("lt(n,3)")


@pytest.mark.parametrize("kind, picture, sound", [
    ("out", "fade=t=out:st=1.7:d=0.3", "afade=t=out:st=1.7:d=0.3"),
    ("in", "fade=t=in:st=0:d=0.3", "afade=t=in:st=0:d=0.002"),
])
def test_fades_picture_and_sound(files, kind, picture, sound):
    text = graph(command(files, fade=FadeSpec(kind, 0.3), sound=SoundInput(Path("a.wav"), 0.5)))
    assert f"[card]{picture}[faded]" in text and sound in text


def test_the_sound_of_a_video_comes_up_with_its_picture():
    """A card sound is over before a slow fade lets it through; the sound of a video is not."""
    spec = VideoBumper(kind="video", asset_id="v", duration=2.0, volume=100)
    text = graph(video_command(Path("v.mp4"), spec, (270, 480), CANVAS, Path("o.mp4"), position="outro",
                               tags=DEFAULT_TAGS, cover=None))
    assert "afade=t=in:st=0:d=0.3," in text


def test_a_hard_cut_only_softens_the_ends_of_the_sound(files):
    text = graph(command(files, sound=SoundInput(Path("a.wav"), 0.5)))
    assert "[card]null[faded]" in text and "afade=t=out:st=1.97:d=0.03" in text


def test_silence_without_a_sound(files):
    assert any("anullsrc" in part for part in command(files))
    cmd = command(files, sound=SoundInput(Path("a.wav"), 0.5))
    assert not any("anullsrc" in part for part in cmd) and "volume=0.5" in graph(cmd)
    assert "apad=whole_dur=2" in graph(cmd) and "atrim=duration=2" in graph(cmd)


def test_the_colors_of_the_clip_are_taken_over(files):
    tags = ColorTags(range="tv", space="smpte170m", transfer="bt709", primaries="smpte170m", chroma="left")
    text = graph(command(files, tags=tags))
    assert "out_color_matrix=bt601" in text and "colorspace=smpte170m" in text


def test_a_still_has_no_clock_left(files):
    text = graph(still_command(files, CANVAS, 1.5, Path("s.jpg"), (240, 427)))
    assert "on/30" not in text and "clip((t-" not in text and "enable" not in text
