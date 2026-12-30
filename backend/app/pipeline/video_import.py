"""Turn an uploaded video into one kind of file for intros and outros (V23): H.264, 30 fps, bt709, stereo sound.

Uploads are untrusted: every ffmpeg call that reads one only accepts plain video containers, because a file named
``.mp4`` may really be a playlist that makes ffmpeg open other files on this computer.
"""
from dataclasses import dataclass, replace
from pathlib import Path

from app.core.errors import AppError
from app.pipeline.audio_import import (
    LENGTH_TOLERANCE_S,
    SAMPLE_RATE,
    SAVE_STEP,
    StepMessages,
    channel_count,
    level_filter,
    measure_loudness,
    run_step,
)
from app.pipeline.cover_image import HD_MIN_HEIGHT

MIN_S, MAX_S = 1, 30
MAX_SIDE_PX = 1920
FRAME_RATE = 30
FORMATS = "mov,matroska"  # ffmpeg's names: MP4 and MOV share one reader, and so do WEBM and Matroska
UNSUPPORTED = "Video harus berupa MP4, MOV, atau WEBM."
WRONG_LENGTH = f"Panjang video harus {MIN_S} sampai {MAX_S} detik."
NO_PICTURE = "Berkas ini tidak berisi gambar bergerak."
MESSAGES = StepMessages(
    unsupported=UNSUPPORTED, too_slow="Memproses video terlalu lama. Coba lagi.",
    not_saved="Video tidak bisa disimpan. Periksa ruang disk lalu coba lagi.")
_DAMAGED = replace(
    MESSAGES, unsupported="Video ini rusak dan tidak bisa dibaca. Unduh atau ekspor ulang, lalu coba lagi.")
_HDR = ("arib-std-b67", "smpte2084")  # HLG and PQ, in the words of ffprobe
_HDR_WHITE_NITS = 203  # where ordinary white sits in HDR video (ITU-R BT.2408)
_BT709 = "setparams=range=tv:colorspace=bt709:color_primaries=bt709:color_trc=bt709"
# Keeps the sound in step with the picture: gaps become silence and a late start stays late.
_IN_STEP = f"aresample={SAMPLE_RATE}:async=1:min_hard_comp=0.001:first_pts=0"


@dataclass(frozen=True)
class ImportedVideo:
    duration_s: float
    width: int
    height: int


def _invalid(message: str) -> AppError:
    return AppError("VALIDATION", message, status=422)


def save_failed() -> AppError:
    return AppError("UNKNOWN", MESSAGES.not_saved, status=500)


def _seconds(claimed: str | None) -> float | None:
    try:
        return None if claimed is None else float(claimed)
    except ValueError:  # "N/A": recordings made by a browser do not store it
        return None


def _probe(path: Path) -> tuple[dict[str, str] | None, float | None]:
    """The first moving picture stream and the length the file claims for it; its sound may be longer."""
    out = run_step(
        ["ffprobe", "-v", "error", "-format_whitelist", FORMATS, "-show_entries",
         "stream=index,codec_type,width,height,color_space,color_transfer,duration:stream_disposition=attached_pic"
         ":format=duration",
         "-of", "compact", str(path)], "periksa", MESSAGES).stdout
    rows = [(line.partition("|")[0], dict(part.split("=", 1) for part in line.split("|")[1:] if "=" in part))
            for line in out.splitlines()]
    pictures = [row for kind, row in rows if kind == "stream" and row.get("codec_type") == "video"
                and row.get("disposition:attached_pic") != "1"]
    whole_file = next((row.get("duration") for kind, row in rows if kind == "format"), None)
    picture = pictures[0] if pictures else None
    return picture, _seconds((picture or {}).get("duration")) or _seconds(whole_file)


def _check_length(length: float) -> None:
    if not MIN_S - LENGTH_TOLERANCE_S <= length <= MAX_S + LENGTH_TOLERANCE_S:
        raise _invalid(WRONG_LENGTH)


def _from_hdr(transfer: str) -> str:
    """Bring HDR down to what an ordinary screen shows; its numbers taken as they are look pale."""
    return (f"zscale=tin={transfer}:pin=bt2020:min=bt2020nc:rin=tv:t=linear:npl={_HDR_WHITE_NITS},format=gbrpf32le,"
            "zscale=p=bt709,tonemap=mobius:desat=0,zscale=t=bt709:m=bt709:r=tv")


def _picture_filter(stream: dict[str, str]) -> str:
    """Square pixels, long side at most ``MAX_SIDE_PX``; ffmpeg turns a rotated video upright by itself."""
    untagged = stream.get("color_space", "unknown") in ("unknown", "N/A")
    matrix = ":in_color_matrix=bt709" if untagged and int(stream["height"]) >= HD_MIN_HEIGHT else ""
    transfer = stream.get("color_transfer")
    colors = f",{_from_hdr(transfer)}" if transfer in _HDR else f"{matrix}:out_color_matrix=bt709:out_range=tv"
    return (f"fps={FRAME_RATE}:start_time=0,scale=iw*sar:ih,scale=w='min(iw,{MAX_SIDE_PX})'"
            f":h='min(ih,{MAX_SIDE_PX})':force_original_aspect_ratio=decrease:force_divisible_by=2{colors}"
            f",setsar=1,format=yuv420p,{_BT709}")


def _sound_filter(raw: Path) -> str | None:
    """Filters that bring the sound to the level of the sound effects; ``None`` without any sound."""
    channels = channel_count(raw, FORMATS, MESSAGES)
    if channels is None:
        return None
    # ffmpeg's own mono to stereo conversion lowers the level by 3 dB; copying the channel does not.
    to_stereo = f"{'pan=stereo|c0=c0|c1=c0' if channels == 1 else 'aformat=channel_layouts=stereo'},{_IN_STEP}"
    loudness, _length = measure_loudness(raw, "sfx", to_stereo, FORMATS, MESSAGES)
    return None if loudness is None else f"{to_stereo},{level_filter('sfx', loudness)}"


def _read_args(raw: Path) -> list[str]:
    # One second above the limit is enough to know that a file is too long.
    return ["ffmpeg", "-hide_banner", "-nostats", "-y", "-format_whitelist", FORMATS, "-t", str(MAX_S + 1), "-i",
            str(raw)]


def _add_sound(raw: Path, picture: Path, duration: float, out_mp4: Path) -> None:
    """Sound exactly as long as the picture; ``-shortest`` in one step would leave the sound seconds too long."""
    levelled = _sound_filter(raw)
    sound = f"[0:a:0]{levelled}" if levelled else f"anullsrc=r={SAMPLE_RATE}:cl=stereo"
    chain = f"{sound},apad=whole_dur={duration},atrim=duration={duration}[a]"
    run_step([*_read_args(raw), "-i", str(picture), "-filter_complex", chain, "-map", "1:v:0", "-map", "[a]",
              "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-ar", str(SAMPLE_RATE), "-ac", "2",
              "-map_metadata", "-1", "-movflags", "+faststart", "-f", "mp4", str(out_mp4)], SAVE_STEP, MESSAGES)


def _convert_picture(raw: Path, stream: dict[str, str], picture: Path) -> None:
    source = [*_read_args(raw), "-map", f"0:{stream['index']}"]
    try:
        run_step([*source, "-vf", _picture_filter(stream), "-c:v", "libx264", "-preset", "veryfast", "-crf", "18",
                  "-pix_fmt", "yuv420p", "-map_metadata", "-1", "-f", "mp4", str(picture)], SAVE_STEP, MESSAGES)
    except AppError as exc:
        if exc.message == MESSAGES.not_saved:
            # The first step that decodes the picture: find out whether the file or the disk is to blame.
            run_step([source[0], "-xerror", *source[1:], "-f", "null", "-"], "baca", _DAMAGED)
        raise


def import_video(raw: Path, out_mp4: Path) -> ImportedVideo:
    """Write ``out_mp4``. Raises ``AppError`` with a message for the user."""
    stream, claimed = _probe(raw)
    if stream is None:
        raise _invalid(NO_PICTURE)
    if claimed is not None:
        _check_length(claimed)
    picture = out_mp4.with_suffix(".picture.mp4")
    try:
        _convert_picture(raw, stream, picture)
        made, _length = _probe(picture)
        if made is None:
            raise _invalid(NO_PICTURE)
        duration = float(made["duration"])
        _check_length(duration)
        _add_sound(raw, picture, duration, out_mp4)
    finally:
        picture.unlink(missing_ok=True)
    return ImportedVideo(round(duration, 3), int(made["width"]), int(made["height"]))
