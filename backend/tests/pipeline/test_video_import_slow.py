"""V23: real uploads end up as one kind of file, upright and with their picture and sound in step."""
import json
import subprocess
from pathlib import Path

import numpy as np
import pytest

from app.core.errors import AppError
from app.pipeline.video_import import import_video

pytestmark = pytest.mark.slow
LEFT_RED = "color=red:s={w}x{h}:r={fps}:d={d},drawbox=x=iw/2:w=iw/2:h=ih:color=blue:t=fill"
X264 = ("-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p")


def ffmpeg(*args: object) -> None:
    subprocess.run(["ffmpeg", "-v", "error", "-y", *map(str, args)], check=True)


def make(path: Path, *codec: str, w=640, h=360, fps=30, d=2, sound="sine=440:r=44100", extra="") -> Path:
    inputs = ["-f", "lavfi", "-i", LEFT_RED.format(w=w, h=h, fps=fps, d=d) + extra]
    if sound:
        inputs += ["-f", "lavfi", "-t", d, "-i", sound]
    ffmpeg(*inputs, *codec, path)
    return path


def streams(path: Path) -> dict[str, dict]:
    out = subprocess.run(["ffprobe", "-v", "error", "-count_frames", "-show_streams", "-of", "json", str(path)],
                         capture_output=True, check=True).stdout
    return {s["codec_type"]: s for s in json.loads(out)["streams"]}


def frame(path: Path, w: int, h: int) -> np.ndarray:
    out = subprocess.run(["ffmpeg", "-v", "error", "-i", str(path), "-frames:v", "1", "-f", "rawvideo", "-pix_fmt",
                          "rgb24", "-"], capture_output=True, check=True).stdout
    return np.frombuffer(out, np.uint8).reshape(h, w, 3)


def assert_standard(path: Path, w: int, h: int) -> None:
    info = streams(path)
    video, audio = info["video"], info["audio"]
    assert (video["codec_name"], video["pix_fmt"], video["r_frame_rate"]) == ("h264", "yuv420p", "30/1")
    assert (video["width"], video["height"], video.get("sample_aspect_ratio", "1:1")) == (w, h, "1:1")
    assert (video["color_space"], video["color_transfer"], video["color_primaries"], video["color_range"]) == (
        "bt709", "bt709", "bt709", "tv")
    assert (audio["codec_name"], audio["sample_rate"], audio["channels"]) == ("aac", "48000", 2)
    assert float(audio["duration"]) == pytest.approx(float(video["duration"]), abs=0.05)
    assert "tags" not in info["video"] or "rotate" not in info["video"]["tags"]


@pytest.mark.parametrize("name, codec, options, size", [
    ("a.mp4", X264, {}, (640, 360)),
    ("60fps.mov", X264, {"fps": 60}, (640, 360)),
    ("diam.mp4", X264, {"sound": ""}, (640, 360)),
    ("vp9.webm", ("-c:v", "libvpx-vp9", "-cpu-used", "8", "-c:a", "libopus"), {}, (640, 360)),
    ("444.mp4", ("-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv444p"), {}, (640, 360)),
    ("sar.mp4", X264, {"w": 720, "h": 576, "extra": ",setsar=16/11"}, (1046, 576)),
    ("4k.mp4", X264, {"w": 3840, "h": 2160, "d": 1, "extra": ",scale=out_color_matrix=bt709"}, (1920, 1080)),
])
def test_every_kind_becomes_the_same(tmp_path, name, codec, options, size):
    raw = make(tmp_path / name, *codec, **options)
    result = import_video(raw, tmp_path / "out.mp4")
    assert (result.width, result.height) == size
    assert result.duration_s == pytest.approx(options.get("d", 2), abs=0.04)
    assert_standard(tmp_path / "out.mp4", *size)
    picture = frame(tmp_path / "out.mp4", *size).astype(int)
    left, right = picture[size[1] // 2, size[0] // 8], picture[size[1] // 2, -size[0] // 8]
    assert np.abs(left - (254, 0, 0)).max() <= 12 and np.abs(right - (0, 0, 254)).max() <= 12


def test_a_phone_video_stands_upright(tmp_path):
    flat = make(tmp_path / "flat.mp4", *X264)
    ffmpeg("-display_rotation", "90", "-i", flat, "-c", "copy", tmp_path / "putar.mov")
    assert import_video(tmp_path / "putar.mov", tmp_path / "out.mp4").height == 640
    assert_standard(tmp_path / "out.mp4", 360, 640)
    picture = frame(tmp_path / "out.mp4", 360, 640).astype(int)
    assert {int(picture[80, 180].argmax()), int(picture[560, 180].argmax())} == {0, 2}


def test_sound_is_levelled_and_stays_in_step(tmp_path):
    """The beep starts at 1.0 s in the file although its sound track only begins there."""
    beep = tmp_path / "beep.wav"
    ffmpeg("-f", "lavfi", "-i", "sine=880:r=48000:d=1", "-af", "volume=-30dB", beep)
    picture = make(tmp_path / "gambar.mp4", *X264, sound="")
    raw = tmp_path / "telat.mov"
    ffmpeg("-i", picture, "-itsoffset", "1", "-i", beep, "-c:v", "copy", "-c:a", "pcm_s16le", raw)
    import_video(raw, tmp_path / "out.mp4")
    out = subprocess.run(["ffmpeg", "-v", "error", "-i", str(tmp_path / "out.mp4"), "-ac", "1", "-f", "f32le", "-"],
                         capture_output=True, check=True).stdout
    sound = np.abs(np.frombuffer(out, np.float32))
    assert np.argmax(sound > 0.05) / 48000 == pytest.approx(1.0, abs=0.03)
    assert sound.max() > 0.1  # it was 30 dB softer


def test_folder_with_other_letters(tmp_path):
    folder = tmp_path / "Видео ékstra"
    folder.mkdir()
    raw = make(folder / "a.mp4", *X264, d=1)
    assert import_video(raw, folder / "keluar.mp4").duration_s == pytest.approx(1.0, abs=0.04)


def test_real_files_that_are_no_video(tmp_path):
    picture, song = tmp_path / "c.png", tmp_path / "lagu.m4a"
    ffmpeg("-f", "lavfi", "-i", "color=red:s=64x64", "-frames:v", "1", picture)
    ffmpeg("-f", "lavfi", "-i", "sine=440:d=3", "-i", picture, "-map", "0", "-map", "1", "-c:v", "copy",
           "-disposition:v", "attached_pic", song)
    text = tmp_path / "teks.mp4"
    text.write_text("bukan video", encoding="utf-8")
    long = make(tmp_path / "panjang.mp4", *X264, w=64, h=64, d=31)
    for raw, message in ((song, "Berkas ini tidak berisi gambar bergerak."),
                         (picture, "Video harus berupa MP4, MOV, atau WEBM."),
                         (text, "Video harus berupa MP4, MOV, atau WEBM."),
                         (long, "Panjang video harus 1 sampai 30 detik.")):
        with pytest.raises(AppError) as exc:
            import_video(raw, tmp_path / "out.mp4")
        assert exc.value.message == message


def test_a_damaged_picture_is_not_called_a_disk_problem(tmp_path):
    whole = make(tmp_path / "raw.mp4", *X264, sound=None)
    data = bytearray(whole.read_bytes())
    start = data.index(b"mdat") + 4
    end = data.index(b"moov") - 4 if data.index(b"moov") > start else len(data)
    data[start:end] = bytes(end - start)
    whole.write_bytes(data)
    with pytest.raises(AppError) as error:
        import_video(whole, tmp_path / "out.mp4")
    assert (error.value.status, error.value.message) == (422, "Video ini rusak dan tidak bisa dibaca. Unduh atau ekspor ulang, lalu coba lagi.")


def test_only_the_picture_has_to_be_short_enough(tmp_path):
    raw = tmp_path / "suara_panjang.mp4"
    ffmpeg("-f", "lavfi", "-i", LEFT_RED.format(w=320, h=180, fps=30, d=2), "-f", "lavfi", "-t", 32, "-i",
           "sine=440:r=44100", *X264, raw)
    assert import_video(raw, tmp_path / "out.mp4").duration_s == pytest.approx(2, abs=0.04)


@pytest.mark.parametrize("transfer", ["arib-std-b67", "smpte2084"])
def test_an_hdr_video_keeps_its_contrast(tmp_path, transfer):
    """White, grey and black stay apart; reading HDR numbers as normal ones makes everything pale."""
    raw = tmp_path / "hdr.mov"
    bars = ("color=black:s=640x360:r=30:d=1,drawbox=w=iw/3:h=ih:color=white:t=fill,"
            "drawbox=x=iw/3:w=iw/3:h=ih:color=0x808080:t=fill,format=gbrp")
    ffmpeg("-f", "lavfi", "-i", f"{bars},zscale=tin=bt709:pin=bt709:min=gbr:rin=pc:t={transfer}:p=bt2020:m=bt2020nc"
           ":r=tv:npl=203,format=yuv420p10le", "-c:v", "libx265", "-x265-params", "log-level=error", "-color_trc",
           transfer, "-color_primaries", "bt2020", "-colorspace", "bt2020nc", "-color_range", "tv", raw)
    import_video(raw, tmp_path / "out.mp4")
    assert_standard(tmp_path / "out.mp4", 640, 360)
    white, grey, black = (int(frame(tmp_path / "out.mp4", 640, 360)[180, x].mean()) for x in (106, 320, 533))
    assert white > 205 and 85 < grey < 160 and black < 8
