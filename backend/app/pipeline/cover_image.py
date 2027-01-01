"""One cover picture with ffmpeg: take a frame, or flatten an own picture, then compose the JPEG."""
import logging
import os
import struct
import subprocess
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING
from uuid import uuid4

from app.core.errors import AppError
from app.domain.canvas import Canvas
from app.domain.color_filter import lutyuv_filter
from app.domain.cover import CONTAIN_BG_BRIGHTNESS
from app.domain.fonts import FONTS_DIR
from app.domain.framing import PixelRect
from app.pipeline.hdr import hdr_to_sdr
from app.pipeline.render import escape_filter_path
from app.pipeline.subtitles import fmt_num
from app.pipeline.text_box import BoxRect

if TYPE_CHECKING:
    import numpy as np

    from app.pipeline.render_v2 import LogoInput  # render_v2 itself needs cover_overlay

log = logging.getLogger(__name__)

IMAGE_TIMEOUT_S = 60
COVER_FAILED = "Sampul gagal dibuat. Coba lagi."
HD_MIN_HEIGHT = 720  # from here on video without a color tag is bt709, below it bt601
JPEG_QUALITY = 2  # ffmpeg scale: 2 is the best useful one
SHADE_STEPS = 256
SHADE_MIN_SPREAD = 0.22  # of the canvas height
SHADE_SPREAD_PER_TEXT = 1.3
COVER_FRAMES = 3  # at the start of the video, too short to notice while it plays
SEEK_MARGIN_S = 0.001  # a frame exactly at the asked time counts as shown
_BACKDROP_SHRINK, _BACKDROP_BLUR = 8, 5  # match bumper_art.blurred_backdrop
_PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"
_PNG_HEADER_BYTES = 24


@dataclass(frozen=True)
class ComposeInput:
    """``block`` is the main text, which gets a darker background; ``out_size`` may be smaller than the canvas."""

    base: Path
    crop: PixelRect
    canvas: Canvas
    dim: int
    block: BoxRect | None
    ass_path: Path
    logo: "LogoInput | None"
    logo_box: BoxRect | None
    out_size: tuple[int, int]
    free_crop: PixelRect | None = None


def shown_frame_seek(t: float, start: float, probed: dict) -> float:
    """Where to seek for the frame on screen at ``t`` in a piece that begins at ``start``.

    ffmpeg gives the first frame from there on, a player shows the last one up to ``t``: at a cut that is another scene.
    ``probed`` is what ffprobe says about the file; without a frame rate the time stays as it is.
    """
    video = next((stream for stream in probed.get("streams", []) if stream.get("codec_type") == "video"), {})
    frames, _, seconds = str(video.get("avg_frame_rate", "")).partition("/")
    if not (frames.isdecimal() and seconds.isdecimal() and int(frames) and int(seconds)):
        return t
    return max(start, t - int(seconds) / int(frames) + SEEK_MARGIN_S)


def frame_command(
    source: Path, local_t: float, height: int, color: dict | None, out: Path, hdr_transfer: str | None = None
) -> list[str]:
    """One video frame as RGB, in the colors the rendered video has."""
    # The first conversion equals the one before the color filter in render_v2; without it full-range video differs.
    filters = [hdr_to_sdr(hdr_transfer)] if hdr_transfer else []
    filters += ["scale=out_range=tv", "format=yuv420p"]
    if color is not None:
        filters.append(lutyuv_filter(color))
    if hdr_transfer or height >= HD_MIN_HEIGHT:  # converted video is bt709 at any size
        filters.append("scale=in_color_matrix=bt709")
    filters.append("format=rgb24")
    return [
        "ffmpeg", "-v", "error", "-y", "-ss", fmt_num(local_t), "-i", str(source), "-frames:v", "1",
        "-vf", ",".join(filters), str(out),
    ]


def picture_command(source: Path, out: Path) -> list[str]:
    """An own picture with anything transparent on black."""
    flatten = (
        "format=rgba,split[back][front];[back]drawbox=c=black:t=fill:replace=1[black];"
        "[black][front]overlay=format=rgb,format=rgb24"
    )
    return ["ffmpeg", "-v", "error", "-y", "-i", str(source), "-frames:v", "1", "-vf", flatten, str(out)]


def shade_alpha(dim: int, block: BoxRect | None, canvas: Canvas) -> str:
    """Alpha (0-255) per row ``Y`` of a 256-row black layer: ``dim``, and more behind the main text."""
    share = dim / 100
    if block is None:
        return fmt_num(255 * share)
    centre = (block.y + block.h / 2) / canvas.height
    spread = max(SHADE_MIN_SPREAD, block.h / canvas.height * SHADE_SPREAD_PER_TEXT)
    return (
        f"255*({fmt_num(share)}+{fmt_num((1 - share) * 0.5)}"
        f"*exp(-pow((Y/{SHADE_STEPS - 1}-{fmt_num(centre)})/{fmt_num(spread)},2)))"
    )


def _picture_chain(inp: ComposeInput) -> str:
    size = f"{inp.canvas.width}:{inp.canvas.height}"
    if inp.free_crop is None:
        crop = inp.crop
        return f"[0:v]crop={crop.w}:{crop.h}:{crop.x}:{crop.y},scale={size}:flags=lanczos,setsar=1,format=gbrp[picture]"
    fc = inp.free_crop
    blur_w, blur_h = max(1, inp.canvas.width // _BACKDROP_SHRINK), max(1, inp.canvas.height // _BACKDROP_SHRINK)
    bright = fmt_num(CONTAIN_BG_BRIGHTNESS)
    # Match blurred_backdrop's RGB scaling (not YUV eq offset) so OpenCV and FFmpeg darken identically.
    return (
        f"[0:v]crop={fc.w}:{fc.h}:{fc.x}:{fc.y},format=gbrp,split[bgsrc][fgsrc];"
        f"[bgsrc]scale={blur_w}:{blur_h}:force_original_aspect_ratio=increase:flags=area,"
        f"crop={blur_w}:{blur_h},gblur=sigma={_BACKDROP_BLUR},"
        f"scale={size}:flags=bicubic,setsar=1,colorchannelmixer=rr={bright}:gg={bright}:bb={bright}[bg];"
        f"[fgsrc]scale={size}:force_original_aspect_ratio=decrease:flags=lanczos,setsar=1[fg];"
        "[bg][fg]overlay=(W-w)/2:(H-h)/2:format=rgb,format=gbrp[picture]"
    )


def compose_command(inp: ComposeInput, out: Path) -> list[str]:
    """Crop to the canvas, darken, add the logo, then the text on top."""
    size = f"{inp.canvas.width}:{inp.canvas.height}"
    cmd = ["ffmpeg", "-v", "error", "-y", "-i", str(inp.base)]
    # Everything stays RGB until the JPEG, so no color matrix can shift the picture.
    parts = [
        _picture_chain(inp),
        f"color=c=black:s=2x{SHADE_STEPS}:d=1,format=rgba,"
        f"geq=r=0:g=0:b=0:a='{shade_alpha(inp.dim, inp.block, inp.canvas)}',scale={size},setsar=1[shade]",
        "[picture][shade]overlay=format=rgb[shaded]",
    ]
    last = "shaded"
    if inp.logo is not None and inp.logo_box is not None:
        cmd += ["-i", str(inp.logo.path)]
        box = inp.logo_box
        parts.append(
            f"[1:v]scale={round(box.w)}:{round(box.h)},format=rgba,"
            f"colorchannelmixer=aa={fmt_num(inp.logo.opacity)}[logo]"
        )
        parts.append(f"[{last}][logo]overlay={round(box.x)}:{round(box.y)}:format=rgb[branded]")
        last = "branded"
    parts.append(
        f"[{last}]ass=filename={escape_filter_path(inp.ass_path)}:fontsdir={escape_filter_path(FONTS_DIR)},"
        f"scale={inp.out_size[0]}:{inp.out_size[1]}:flags=area,format=yuvj420p[cover]"
    )
    return [
        *cmd, "-filter_complex", ";".join(parts), "-map", "[cover]", "-frames:v", "1", "-q:v", str(JPEG_QUALITY),
        str(out),
    ]


def write_image(command: Callable[[Path], list[str]], target: Path, failure: str = COVER_FAILED) -> bool:
    """Run ``command(path)`` and put its picture at ``target``; ``False`` when ffmpeg ended without one.

    A picture that another request made meanwhile is kept: Windows cannot replace a file that is being sent.
    """
    temporary = target.with_name(f"tmp_{uuid4().hex}{target.suffix}")
    try:
        subprocess.run(
            command(temporary), capture_output=True, text=True, encoding="utf-8", errors="replace", check=True,
            timeout=IMAGE_TIMEOUT_S,
        )
        if not temporary.is_file():
            return False
        if not target.is_file():
            os.replace(temporary, target)
        return True
    except (OSError, subprocess.SubprocessError) as exc:
        log.exception("Gambar %s gagal dibuat: %s", target.name, getattr(exc, "stderr", None) or exc)
        raise AppError("UNKNOWN", failure, status=500) from exc
    finally:
        temporary.unlink(missing_ok=True)


def read_picture(path: Path) -> "np.ndarray":
    """A BGR picture without transparency. ``cv2.imread`` cannot open folders with letters such as Japanese ones."""
    import cv2
    import numpy as np

    try:
        picture = cv2.imdecode(np.fromfile(path, np.uint8), cv2.IMREAD_COLOR)
    except cv2.error as exc:  # an empty file, or more pixels than OpenCV accepts
        log.warning("Gambar %s ditolak OpenCV: %s", path.name, exc)
        picture = None
    if picture is None:
        raise AppError("VALIDATION", "Gambar tidak bisa dibaca; unggah ulang.", status=422)
    return picture


def picture_size(path: Path) -> tuple[int, int]:
    """Width and height; a PNG tells them in its header, other formats have to be decoded."""
    with path.open("rb") as file:
        header = file.read(_PNG_HEADER_BYTES)
    if len(header) == _PNG_HEADER_BYTES and header.startswith(_PNG_SIGNATURE):
        width, height = struct.unpack(">II", header[16:])
        return width, height
    height, width = read_picture(path).shape[:2]
    return width, height


def cover_overlay(input_idx: int, base: str, out: str, canvas: Canvas) -> list[str]:
    """Graph parts that show the finished cover on top of ``[base]`` in the first frames of the video."""
    return [
        f"[{input_idx}:v]scale={canvas.width}:{canvas.height}:out_color_matrix=bt709:out_range=tv,format=yuv420p[cv]",
        f"[{base}][cv]overlay=enable='lt(n,{COVER_FRAMES})'[{out}]",
    ]
