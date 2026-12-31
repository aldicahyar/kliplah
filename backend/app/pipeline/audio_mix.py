"""ffmpeg graph that mixes the clip's own sound with music and sound effects (V17)."""
from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

from app.domain.auto_level import FALL_S, RISE_S, QuietPart, falls_at, rises_at

AUDIO_RATE = 48000
_READ = f"aresample={AUDIO_RATE},aformat=channel_layouts=stereo"
_LEVEL_SAMPLES = 64  # the volume changes once per block: small enough that the slopes have no audible steps
_SLOPES_PER_FILTER = 40  # ffmpeg refuses an expression with hundreds of terms
_LOOP_SAMPLES = 2_000_000_000  # larger than any song: aloop repeats everything it received
# Limits at -2 dBFS and 192 kHz, so that the true peak stays below -1 dBTP after AAC encoding. ``level=disabled``
# matters: by default the limiter raises everything back to full scale and the volume sliders would do nothing.
_LIMITER = (f"aresample=192000,alimiter=limit=0.7943:attack=5:release=50:level=disabled:latency=1,"
            f"aresample={AUDIO_RATE}")


@dataclass(frozen=True)
class MusicInput:
    """One song on the clip timeline; ``file_index`` points into ``AudioMix.files``."""

    file_index: int
    start: float
    end: float
    offset: float
    gain: float
    fade_in: float
    fade_out: float
    quiet: tuple[QuietPart, ...] = ()  # where the music gets ``boost`` times louder, in seconds of the clip
    boost: float = 1.0
    clip_duration: float = 0.0


@dataclass(frozen=True)
class SfxInput:
    file_index: int
    start: float
    gain: float


@dataclass(frozen=True)
class AudioMix:
    voice_gain: float
    files: tuple[Path, ...]
    music: MusicInput | None
    sfx: tuple[SfxInput, ...]


def _num(value: float) -> str:
    return f"{value:.6f}".rstrip("0").rstrip(".") or "0"


def _delay(start: float) -> str:
    return f"adelay={round(start * 1000)}:all=1"


def _slope(part: QuietPart, music: MusicInput) -> str:
    """0 to 1 and back over one quiet part; ``t`` counts from the start of the music."""
    start, end = part[0] - music.start, part[1] - music.start
    since = f"t-{_num(start)}" if start >= 0 else f"t+{_num(-start)}"
    rise = f"({since})/{_num(RISE_S)}" if rises_at(part) else "1"
    fall = f"({_num(end)}-t)/{_num(FALL_S)}" if falls_at(part, music.clip_duration) else "1"
    return f"max(0,min(1,min({rise},{fall})))"


def _level_filters(music: MusicInput) -> list[str]:
    """Same level as ``auto_level_gain``. Quiet parts never overlap: at any moment at most one term, and one filter, is not neutral."""
    parts = [part for part in music.quiet if part[1] > music.start and part[0] < music.end]
    if not parts:
        return []
    terms = [f"+{_num(music.boost - 1.0)}*{_slope(part, music)}" for part in parts]
    groups = ["".join(terms[i:i + _SLOPES_PER_FILTER]) for i in range(0, len(terms), _SLOPES_PER_FILTER)]
    return [f"asetnsamples=n={_LEVEL_SAMPLES}:p=0", *(f"volume='1{g}':eval=frame:precision=float" for g in groups)]


def _music_filter(music: MusicInput, input_index: int) -> str:
    length = music.end - music.start
    fade_in, fade_out = min(music.fade_in, length), min(music.fade_out, length)
    chain = [_READ, f"atrim=start={_num(music.offset)}", "asetpts=PTS-STARTPTS", f"aloop=loop=-1:size={_LOOP_SAMPLES}",
             "asetpts=N/SR/TB", f"atrim=duration={_num(length)}", f"volume={_num(music.gain)}"]
    if fade_in > 0:
        chain.append(f"afade=t=in:st=0:d={_num(fade_in)}")
    if fade_out > 0:
        chain.append(f"afade=t=out:st={_num(length - fade_out)}:d={_num(fade_out)}")
    return f"[{input_index}:a]{','.join([*chain, *_level_filters(music), _delay(music.start)])}[amm]"


def _sfx_filters(mix: AudioMix, first_input: int) -> list[str]:
    by_file: dict[int, list[int]] = {}
    for i, item in enumerate(mix.sfx):
        by_file.setdefault(item.file_index, []).append(i)
    parts: list[str] = []
    for file_index, items in by_file.items():
        labels = [f"[amf{file_index}_{copy}]" for copy in range(len(items))]
        split = f",asplit={len(items)}" if len(items) > 1 else ""
        parts.append(f"[{first_input + file_index}:a]{_READ}{split}{''.join(labels)}")
        parts += [f"{label}volume={_num(mix.sfx[i].gain)},{_delay(mix.sfx[i].start)}[am{i}]"
                  for label, i in zip(labels, items)]
    return parts


def audio_mix_filters(mix: AudioMix, first_input: int, source: str, out: str) -> list[str]:
    """Graph parts from ``[source]`` (the clip's own sound) to ``[out]``; ``mix.files`` start at ``first_input``."""
    parts = [f"[{source}]volume={_num(mix.voice_gain)}[amv]"]
    labels = ["[amv]"]  # first, because duration=first ties the length to the clip's own sound
    if mix.music is not None:
        parts.append(_music_filter(mix.music, first_input + mix.music.file_index))
        labels.append("[amm]")
    parts += _sfx_filters(mix, first_input)
    labels += [f"[am{i}]" for i in range(len(mix.sfx))]
    join = f"amix=inputs={len(labels)}:duration=first:normalize=0," if len(labels) > 1 else ""
    parts.append(f"{''.join(labels)}{join}{_LIMITER}[{out}]")
    return parts
