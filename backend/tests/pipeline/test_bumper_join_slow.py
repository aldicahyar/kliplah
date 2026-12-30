"""V23: real joins. The clip has to come through untouched and its sound may not move."""
import subprocess
from pathlib import Path

import numpy as np
import pytest

from app.domain.bumper import TeaserBumper, VideoBumper
from app.domain.canvas import CANVASES
from app.pipeline.bumper_join import JoinPart, clip_part, join_parts, read_color_tags
from app.pipeline.bumper_segment import DEFAULT_TAGS, teaser_command, video_command
from app.pipeline.render_v2 import FINAL_VIDEO_ARGS
from tests.pipeline.test_video_import_slow import streams

pytestmark = pytest.mark.slow
CANVAS, SMALL = CANVASES["9:16"], (270, 480)
RATE = 48000
GAP_FRAMES = 2
CLICKS = (0.5, 1.5, 2.6)  # seconds in the clip


def ffmpeg(*args) -> None:
    subprocess.run(["ffmpeg", "-v", "error", "-y", *map(str, args)], check=True)


def clicks(gaps: str = "") -> str:
    at = "+".join(f"between(t,{t},{t}+0.002)" for t in CLICKS)
    return f"aevalsrc='0.8*({at})':s={RATE}:d=3{gaps}"


def main_clip(path: Path, tags: str = "", sound: str = clicks()) -> Path:
    look = f",{tags}" if tags else ""
    ffmpeg("-f", "lavfi", "-i", f"testsrc2=s={SMALL[0]}x{SMALL[1]}:r=30:d=3,format=yuv420p{look}", "-f", "lavfi", "-i",
           sound, *FINAL_VIDEO_ARGS, "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", path)
    return path


def bumper(path: Path, clip: Path, position: str, source: Path) -> Path:
    spec = VideoBumper(kind="video", asset_id="v", duration=1.0, volume=100)
    subprocess.run(video_command(source, spec, SMALL, CANVAS, path, position=position, tags=read_color_tags(clip),
                                 cover=None), check=True, capture_output=True)
    return path


@pytest.fixture(scope="module")
def imported(tmp_path_factory) -> Path:
    path = tmp_path_factory.mktemp("asset") / "asset.mp4"
    ffmpeg("-f", "lavfi", "-i", "color=c=#D3121B:s=640x360:r=30:d=2,setparams=range=tv:colorspace=bt709", "-f", "lavfi",
           "-i", "sine=440:r=48000:d=1.2", *FINAL_VIDEO_ARGS, "-c:a", "aac", path)
    return path


def join(tmp_path: Path, imported: Path, clip: Path) -> tuple[Path, list[Path]]:
    intro = bumper(tmp_path / "intro.mp4", clip, "intro", imported)
    outro = bumper(tmp_path / "outro.mp4", clip, "outro", imported)
    out = tmp_path / "final.mp4"
    join_parts([JoinPart(intro, 30), clip_part(clip, 0.03), JoinPart(outro, 30)], tmp_path, out)
    return out, [intro, clip, outro]


def frame_hashes(path: Path) -> list[str]:
    out = subprocess.run(["ffmpeg", "-v", "error", "-i", str(path), "-map", "0:v", "-f", "framemd5", "-"],
                         capture_output=True, text=True, check=True).stdout
    return [line.rsplit(",", 1)[1].strip() for line in out.splitlines() if not line.startswith("#")]


def packet_times(path: Path, stream: str) -> np.ndarray:
    out = subprocess.run(["ffprobe", "-v", "error", "-select_streams", stream, "-show_entries", "packet=pts_time",
                          "-of", "csv=p=0", str(path)], capture_output=True, text=True, check=True).stdout
    return np.sort([float(line.strip(",")) for line in out.split()])


def samples(path: Path) -> np.ndarray:
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", str(path), "-af", "aresample=async=1:min_hard_comp=0.001:first_pts=0", "-ac", "1",
                          "-ar", str(RATE), "-f", "f32le", "-"], capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.float32)


def click_positions(sound: np.ndarray, times) -> list[int]:
    """Sample where each click near ``times`` is loudest."""
    found = []
    for t in times:
        start = round((t - 0.05) * RATE)
        part = np.abs(sound[start : start + round(0.12 * RATE)])
        found.append(start + int(np.argmax(part > 0.4 * part.max())))
    return found


def test_the_clip_comes_through_untouched(tmp_path, imported):
    clip = main_clip(tmp_path / "clip.mp4")
    out, parts = join(tmp_path, imported, clip)
    hashes = frame_hashes(out)
    assert len(hashes) == 150 and hashes[30:120] == frame_hashes(clip)
    assert np.allclose(np.diff(packet_times(out, "v")), 1 / 30, atol=1e-4)
    assert float(streams(out)["audio"]["duration"]) == pytest.approx(5.0, abs=0.03)
    assert float(streams(out)["video"]["start_time"]) == 0
    moved = np.subtract(click_positions(samples(out), [t + 1 for t in CLICKS]), click_positions(samples(clip), CLICKS))
    assert np.abs(moved - RATE).max() <= 1
    sound = samples(out)
    inside = np.abs(np.diff(samples(clip))).max()
    for seam in (RATE, 4 * RATE):
        assert np.abs(np.diff(sound[seam - 480 : seam + 480])).max() < inside


@pytest.mark.parametrize("with_outro", [False, True])
def test_a_clip_of_several_pieces_keeps_its_real_length(tmp_path, imported, with_outro):
    """Between two pieces the picture may stand still for a frame or two: the clip is longer than its frames."""
    clip = main_clip(tmp_path / "clip.mp4", f"setpts='(N+{GAP_FRAMES}*gte(N,45))/30/TB'")
    intro = bumper(tmp_path / "intro.mp4", clip, "intro", imported)
    parts = [JoinPart(intro, 30), clip_part(clip)]
    if with_outro:
        parts.append(JoinPart(bumper(tmp_path / "outro.mp4", clip, "outro", imported), 30))
    out = tmp_path / "final.mp4"
    join_parts(parts, tmp_path, out)
    times = packet_times(out, "v")
    assert np.allclose(times[30:120] - 1, packet_times(clip, "v"), atol=1e-3)
    if with_outro:
        assert times[120] == pytest.approx(1 + (90 + GAP_FRAMES) / 30, abs=1e-3)
    assert float(streams(out)["audio"]["duration"]) == pytest.approx(times[-1] + 1 / 30, abs=0.03)


@pytest.mark.parametrize("gap", [0.06, 0.4])
def test_audio_gaps_keep_their_length(tmp_path, imported, gap):
    gaps = f",aselect='not(between(t,1.0,{1.0 + gap}))'"
    clip = main_clip(tmp_path / "clip.mp4", sound=clicks(gaps))
    out, _parts = join(tmp_path, imported, clip)
    moved = np.subtract(click_positions(samples(out), [t + 1 for t in CLICKS]), click_positions(samples(clip), CLICKS))
    assert np.abs(moved - RATE).max() <= RATE / 1000
    assert np.diff(packet_times(out, "a")).max() < 0.03


@pytest.mark.parametrize("tags", [
    "", "setparams=range=tv:colorspace=smpte170m:color_trc=smpte170m:color_primaries=smpte170m",
    "setparams=range=tv:colorspace=bt709:color_trc=bt709:color_primaries=bt709:chroma_location=left",
    "setparams=range=pc:colorspace=bt709:color_trc=bt709:color_primaries=bt709",
])
def test_color_tags_follow_the_clip(tmp_path, imported, tags):
    clip = main_clip(tmp_path / "clip.mp4", tags)
    _out, parts = join(tmp_path, imported, clip)
    headers = {subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v", "-show_entries", "stream=extradata",
                               "-show_data", "-of", "csv=p=0", str(part)], capture_output=True, check=True).stdout
               for part in parts}
    assert len(headers) == 1


def test_a_teaser_looks_like_the_clip(tmp_path):
    clip = main_clip(tmp_path / "clip.mp4", "setparams=range=tv:colorspace=bt709:color_trc=bt709:color_primaries=bt709")
    out = tmp_path / "teaser.mp4"
    spec = TeaserBumper(kind="cuplikan", project_id="p", source_t=0.0, duration=1.0, transition="potong")
    small = CANVAS.__class__(**{**CANVAS.__dict__, "width": SMALL[0], "height": SMALL[1]})
    subprocess.run(teaser_command(clip, 1.0, spec, out, canvas=small, tags=read_color_tags(clip), cover=None), check=True)

    def picture(path, at):
        raw = subprocess.run(["ffmpeg", "-v", "error", "-i", str(path), "-vf", f"select=eq(n\\,{at})", "-frames:v", "1",
                              "-f", "rawvideo", "-pix_fmt", "yuv420p", "-"], capture_output=True, check=True).stdout
        return np.frombuffer(raw, np.uint8).astype(int)

    assert len(frame_hashes(out)) == 30
    assert np.abs(picture(out, 10) - picture(clip, 40)).mean() < 2
    assert np.abs(picture(out, 10) - picture(clip, 41)).mean() > np.abs(picture(out, 10) - picture(clip, 40)).mean()


@pytest.mark.parametrize("x, dominant", [(0.0, 0), (1.0, 2)])
def test_an_imported_video_fills_a_tall_canvas(tmp_path, x, dominant):
    source, out = tmp_path / "wide.mp4", tmp_path / "o.mp4"
    ffmpeg("-f", "lavfi", "-i", "color=red:s=640x360:r=30:d=1.5,drawbox=x=iw/2:w=iw/2:h=ih:color=blue:t=fill,"
           "scale=out_color_matrix=bt709,setparams=range=tv:colorspace=bt709", *FINAL_VIDEO_ARGS, source)
    spec = VideoBumper(kind="video", asset_id="v", duration=2.0, volume=0, x=x)
    subprocess.run(video_command(source, spec, SMALL, CANVAS, out, position="outro", tags=DEFAULT_TAGS, cover=None),
                   check=True)
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", str(out), "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
                         capture_output=True, check=True).stdout
    shown = np.frombuffer(raw, np.uint8).reshape(-1, SMALL[1], SMALL[0], 3)
    assert len(shown) == 60 and int(np.argmax(shown[50].mean((0, 1)))) == dominant and shown[50].mean() > 60
    assert np.abs(samples(out)).max() < 1e-4


def test_the_clicks_after_a_gap_are_where_they_were_made(tmp_path):
    """The measuring itself: a gap in the timestamps may not be closed while reading."""
    clip = main_clip(tmp_path / "clip.mp4", sound=clicks(",aselect='not(between(t,1.0,1.06))'"))
    assert np.abs(np.subtract(click_positions(samples(clip), CLICKS), np.multiply(CLICKS, RATE))).max() <= RATE / 100
