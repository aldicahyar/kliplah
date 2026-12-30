"""Join intro, clip and outro. The picture is copied, so not one frame of the clip changes (V23)."""
import json
import logging
import os
import subprocess
import time
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path

from app.domain.bumper import FRAME_RATE
from app.pipeline.bumper_segment import AUDIO_ARGS, ColorTags
from app.pipeline.render import RenderError
from app.pipeline.subtitles import fmt_num

log = logging.getLogger(__name__)

JOIN_TIMEOUT_S = 300
_LENGTH_TOLERANCE_S = 0.05  # AAC adds at most one block of 21 ms
_TAG_NAMES = ("color_range", "color_space", "color_transfer", "color_primaries", "chroma_location")
# Fills gaps in the timestamps with silence, however short; numbering the samples again (asetpts=N/SR/TB) would close
# them instead, and all sound after a gap would come too early.
_IN_STEP = "aresample=48000:async=1:min_hard_comp=0.001:first_pts=0,aformat=channel_layouts=stereo"
# The sound of the first part starts just before zero, and that would push the whole picture back by 21 ms.
_FROM_ZERO = "setts=pts=PTS-STARTPTS:dts=DTS-STARTPTS"
_FAILED = "Intro atau outro gagal disambung ke klip. Coba render lagi."
_IN_USE = "Video lama sedang dipakai. Tutup pemutarnya lalu render lagi."
_REPLACE_TRIES, _REPLACE_WAIT_S = 10, 0.5


@dataclass(frozen=True)
class JoinPart:
    """``fade_out_s`` softens the end of the sound where another part follows. ``length_s`` is for a picture that
    stands still for a moment somewhere, which makes it longer than its frames."""

    path: Path
    frames: int
    fade_out_s: float = 0.0
    length_s: float | None = None

    @property
    def seconds(self) -> float:
        return self.frames / FRAME_RATE if self.length_s is None else self.length_s


def _ffprobe(video: Path, entries: str, *options: str) -> dict:
    found = subprocess.run(
        ["ffprobe", "-v", "error", *options, "-show_entries", entries, "-of", "json", str(video)],
        capture_output=True, text=True, encoding="utf-8", errors="replace")
    if found.returncode != 0:
        log.error("ffprobe gagal membaca %s: %s", video, found.stderr)
        raise RenderError("RENDER_FAILED", "Hasil render klip tidak bisa dibaca. Coba render lagi.")
    return json.loads(found.stdout)


def read_color_tags(video: Path) -> ColorTags:
    """What the clip says about its colors. Parts with other tags get another H.264 header, and then some players
    show them in wrong colors or not at all."""
    stream = _ffprobe(video, f"stream={','.join(_TAG_NAMES)}", "-select_streams", "v:0")["streams"][0]
    return ColorTags(*(stream.get(name, "unknown") for name in _TAG_NAMES))


def clip_part(video: Path, fade_out_s: float = 0.0) -> JoinPart:
    """The finished clip as a part. Between two of its pieces the picture may stand still for a frame or two."""
    packets = _ffprobe(video, "packet=pts_time", "-select_streams", "v:0")["packets"]
    times = [float(packet["pts_time"]) for packet in packets]
    return JoinPart(video, len(times), fade_out_s, max(times) - min(times) + 1 / FRAME_RATE)


def _list_line(path: Path) -> str:
    escaped = path.resolve().as_posix().replace("'", "'\\''")
    return f"file '{escaped}'"


def join_list(parts: Sequence[JoinPart]) -> str:
    """Without the durations every part would start one frame late: its sound is a little longer than its picture."""
    lines = ["ffconcat version 1.0"]
    for part in parts:
        lines += [_list_line(part.path), f"duration {part.seconds:.6f}"]
    return "\n".join(lines) + "\n"


def _sound(index: int, part: JoinPart) -> str:
    length = f"{part.seconds:.6f}"
    fade = ""
    if part.fade_out_s:
        fade = f",afade=t=out:st={fmt_num(part.seconds - part.fade_out_s)}:d={fmt_num(part.fade_out_s)}"
    return (f"[{index}:a]{_IN_STEP},apad=whole_dur={length},atrim=duration={length},asetpts=PTS-STARTPTS{fade}"
            f"[a{index}]")


def join_command(parts: Sequence[JoinPart], list_file: Path, out: Path) -> list[str]:
    inputs = [arg for part in parts for arg in ("-i", str(part.path))]
    graph = [_sound(i, part) for i, part in enumerate(parts, start=1)]
    names = "".join(f"[a{i}]" for i in range(1, len(parts) + 1))
    graph.append(f"{names}concat=n={len(parts)}:v=0:a=1[a]")
    return ["ffmpeg", "-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", str(list_file), *inputs,
            "-filter_complex", ";".join(graph), "-map", "0:v:0", "-map", "[a]", "-c:v", "copy",
            "-bsf:v", _FROM_ZERO, *AUDIO_ARGS, "-movflags", "+faststart", str(out)]


def _check(joined: Path, parts: Sequence[JoinPart]) -> None:
    frames, seconds = sum(part.frames for part in parts), sum(part.seconds for part in parts)
    streams = _ffprobe(joined, "stream=codec_type,nb_read_packets,duration", "-count_packets")["streams"]
    found = {stream["codec_type"]: stream for stream in streams}
    wrong = [kind for kind in ("video", "audio") if kind not in found or abs(
        float(found[kind].get("duration", 0)) - seconds) > _LENGTH_TOLERANCE_S]
    if wrong or int(found["video"]["nb_read_packets"]) != frames:
        log.error("Sambungan %s salah: %s, seharusnya %s frame, %.3f dtk", joined, streams, frames, seconds)
        raise RenderError("RENDER_FAILED", _FAILED)


def _publish(joined: Path, final: Path) -> None:
    """Windows refuses to replace a video that is being played or sent to the browser; that often ends soon."""
    for tries_left in reversed(range(_REPLACE_TRIES)):
        try:
            os.replace(joined, final)
            return
        except PermissionError as exc:
            if not tries_left:
                log.exception("Video lama %s tidak bisa diganti", final)
                raise RenderError("RENDER_FAILED", _IN_USE) from exc
            time.sleep(_REPLACE_WAIT_S)


def join_parts(parts: Sequence[JoinPart], work_dir: Path, final: Path) -> None:
    """Replace ``final`` with the joined parts, but only once the result has been checked."""
    list_file, joined = work_dir / "join.ffconcat", work_dir / "joined.mp4"
    try:
        list_file.write_text(join_list(parts), encoding="utf-8")
        subprocess.run(join_command(parts, list_file, joined), capture_output=True, text=True, encoding="utf-8",
                       errors="replace", check=True, timeout=JOIN_TIMEOUT_S)
        _check(joined, parts)
        _publish(joined, final)
    except (OSError, subprocess.SubprocessError) as exc:
        log.exception("Sambungan %s gagal: %s", final, getattr(exc, "stderr", None) or exc)
        raise RenderError("RENDER_FAILED", _FAILED) from exc
    finally:
        joined.unlink(missing_ok=True)
        list_file.unlink(missing_ok=True)
