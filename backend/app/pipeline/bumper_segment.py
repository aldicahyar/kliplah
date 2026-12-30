"""Pieces before and after a clip that can be joined to it without encoding the clip again (V23)."""
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

from app.domain.audio_mix import VOLUME_MAX, sfx_gain
from app.domain.bumper import FRAME_RATE, LIMITS, Position, TeaserBumper, Transition, VideoBumper, bumper_frames
from app.domain.canvas import Canvas
from app.pipeline.cover_image import cover_overlay
from app.pipeline.render_v2 import FINAL_VIDEO_ARGS
from app.pipeline.subtitles import fmt_num

VIDEO_ARGS = FINAL_VIDEO_ARGS
AUDIO_ARGS = ("-c:a", "aac", "-b:a", "160k", "-ar", "48000", "-ac", "2")
_CLICK_FREE_START_S = 0.002  # card sounds begin with their loudest moment; more would swallow a short "klik"
SILENCE = "anullsrc=channel_layout=stereo:sample_rate=48000"
_UNTAGGED = ("unknown", "unspecified")
_MATRIX_BY_SPACE = {"smpte170m": "bt601", "bt470bg": "bt601", "bt2020nc": "bt2020"}


@dataclass(frozen=True)
class ColorTags:
    """What a video says about its colors, in the words of ffprobe; ``unknown`` when it says nothing."""

    range: str
    space: str
    transfer: str
    primaries: str
    chroma: str


DEFAULT_TAGS = ColorTags(range="tv", space="bt709", transfer="bt709", primaries="bt709", chroma="left")


@dataclass(frozen=True)
class SoundInput:
    """``is_effect``: a short sound of a card, which would be over before a fade lets it through."""

    path: Path
    gain: float
    is_effect: bool = True


@dataclass(frozen=True)
class FadeSpec:
    """``kind`` says how the picture fades; a hard cut (``None``) only softens the ends of the sound."""

    kind: Literal["in", "out"] | None
    seconds: float


def fade_for(position: Position, transition: Transition) -> FadeSpec:
    """Only the side that touches the clip fades, so the clip itself stays untouched."""
    if transition == "potong":
        return FadeSpec(None, LIMITS["cut_fade_s"])
    return FadeSpec("out" if position == "intro" else "in", LIMITS["fade_s"])


def tagged(tags: ColorTags) -> str:
    return (f"setparams=range={tags.range}:colorspace={tags.space}:color_trc={tags.transfer}"
            f":color_primaries={tags.primaries}:chroma_location={tags.chroma}")


def _like_clip(tags: ColorTags, size: tuple[int, int]) -> str:
    """Filters that turn any tagged picture into frames with the size and colors of the clip."""
    matrix = _MATRIX_BY_SPACE.get(tags.space, "bt709")  # players read untagged HD video as bt709 as well
    span = "pc" if tags.range == "pc" else "tv"
    return (f"scale={size[0]}:{size[1]}:flags=bicubic:out_color_matrix={matrix}:out_range={span},setsar=1,"
            f"format=yuv420p,{tagged(tags)}")


def _like_card(tags: ColorTags) -> str:
    """The opposite: frames of the clip in the colors that fades and covers are made for."""
    space = "bt709" if tags.space in _UNTAGGED else tags.space  # ffmpeg itself would read it as bt601
    span = "pc" if tags.range == "pc" else "tv"
    return (f"setparams=range={span}:colorspace={space},scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,"
            f"{tagged(DEFAULT_TAGS)}")


def picture_fade(fade: FadeSpec, duration: float) -> str:
    if fade.kind is None:
        return "null"
    start = 0.0 if fade.kind == "in" else duration - fade.seconds
    return f"fade=t={fade.kind}:st={fmt_num(start)}:d={fmt_num(fade.seconds)}"


def _sound_filters(sound: SoundInput | None, fade: FadeSpec, duration: float) -> str:
    """Exactly ``duration`` seconds of stereo sound whose ends never click."""
    shortest = LIMITS["cut_fade_s"]
    first = fade.seconds if fade.kind == "in" else shortest
    if sound is not None and sound.is_effect:
        first = _CLICK_FREE_START_S
    final = fade.seconds if fade.kind == "out" else shortest
    length, gain = fmt_num(duration), 1.0 if sound is None else sound.gain
    return (f"aresample=48000:async=1:first_pts=0,aformat=channel_layouts=stereo,volume={fmt_num(gain)},"
            f"apad=whole_dur={length},atrim=duration={length},afade=t=in:st=0:d={fmt_num(first)},"
            f"afade=t=out:st={fmt_num(duration - final)}:d={fmt_num(final)}")


def sound_input(
    index: int, sound: SoundInput | None, fade: FadeSpec, duration: float
) -> tuple[list[str], str]:
    """Input ``index`` with the sound, or silence, and the graph part that makes ``[sound]`` from it."""
    source = ["-f", "lavfi", "-t", fmt_num(duration), "-i", SILENCE] if sound is None else ["-i", str(sound.path)]
    return source, f"[{index}:a]{_sound_filters(sound, fade, duration)}[sound]"


def last_steps(
    index: int, cover: Path | None, canvas: Canvas, tags: ColorTags, out_size: tuple[int, int]
) -> tuple[list[str], list[str]]:
    """Input ``index`` with the cover, if any, and the graph parts from ``[faded]`` to ``[v]``."""
    inputs = [] if cover is None else ["-i", str(cover)]
    parts = [] if cover is None else cover_overlay(index, "faded", "covered", canvas)
    return inputs, [*parts, f"[{'faded' if cover is None else 'covered'}]{_like_clip(tags, out_size)}[v]"]


def output_args(frames: int, out: Path) -> list[str]:
    return ["-map", "[v]", "-map", "[sound]", "-frames:v", str(frames), *VIDEO_ARGS, *AUDIO_ARGS,
            "-movflags", "+faststart", str(out)]


def _exact(frames: int) -> str:
    """The last picture stays when a file ends a moment early."""
    return f"fps={FRAME_RATE},tpad=stop=-1:stop_mode=clone,trim=end_frame={frames},setpts=PTS-STARTPTS"


def video_command(
    source: Path, spec: VideoBumper, size: tuple[int, int], canvas: Canvas, out: Path, *, position: Position,
    tags: ColorTags, cover: Path | None,
) -> list[str]:
    """A part of an imported video that fills the canvas; ``size`` is that of the result."""
    frames, fade = bumper_frames(spec), fade_for(position, spec.transition)
    trimmed = ["-ss", fmt_num(spec.trim_start), "-t", fmt_num(spec.duration)]
    sound = SoundInput(source, sfx_gain(VOLUME_MAX, spec.volume), is_effect=False) if spec.volume else None
    sound_args, sound_part = sound_input(1, sound, fade, spec.duration)
    cover_args, last_parts = last_steps(2, cover, canvas, tags, size)
    width, height = canvas.width, canvas.height
    picture = (f"[0:v]scale={width}:{height}:force_original_aspect_ratio=increase:flags=bicubic,"
               f"crop={width}:{height}:(iw-ow)*{fmt_num(spec.x)}:(ih-oh)*{fmt_num(spec.focus_y)},setsar=1,"
               f"format=yuv420p,{tagged(DEFAULT_TAGS)},{_exact(frames)},{picture_fade(fade, spec.duration)}[faded]")
    return ["ffmpeg", "-v", "error", "-y", *trimmed, "-i", str(source), *(trimmed if sound else []), *sound_args,
            *cover_args, "-filter_complex", ";".join([picture, sound_part, *last_parts]), *output_args(frames, out)]


def teaser_command(
    clip_video: Path, start: float, spec: TeaserBumper, out: Path, *, canvas: Canvas, tags: ColorTags,
    cover: Path | None,
) -> list[str]:
    """A part of the finished clip, with its texts and sounds."""
    frames, fade = bumper_frames(spec), fade_for("intro", spec.transition)
    trimmed = ["-ss", fmt_num(start), "-t", fmt_num(spec.duration)]
    sound_args, sound_part = sound_input(1, SoundInput(clip_video, 1.0, is_effect=False), fade, spec.duration)
    cover_args, last_parts = last_steps(2, cover, canvas, tags, (canvas.width, canvas.height))
    picture = f"[0:v]{_like_card(tags)},{_exact(frames)},{picture_fade(fade, spec.duration)}[faded]"
    return ["ffmpeg", "-v", "error", "-y", *trimmed, "-i", str(clip_video), *trimmed, *sound_args, *cover_args,
            "-filter_complex", ";".join([picture, sound_part, *last_parts]), *output_args(frames, out)]
