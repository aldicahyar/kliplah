import table from "../../../../shared/audio_mix.json";
import type { FadeRamp } from "./audioPlan";
import { musicEnd, VOLUME_MAX, type ClipAudio, type MusicTrack } from "./clipAudio";

/** A part of the clip where its own sound is quiet, in seconds of the clip. */
export interface QuietPart {
  start: number;
  end: number;
}

export interface QuietState {
  parts: readonly QuietPart[];
  status: "loading" | "ready" | "error";
  retry: () => void;
}

const { boost: BOOST, rise_s: RISE_S, fall_s: FALL_S, edge_s: EDGE_S } = table.auto_level;

/** How many times louder the music gets; the result never passes full volume. */
export function autoLevelBoost(musicVolume: number): number {
  return musicVolume <= 0 ? 1 : Math.min(BOOST, VOLUME_MAX / musicVolume);
}

/** 1 when the music of this clip stays level. */
export function musicBoost(audio: ClipAudio): number {
  return audio.music?.auto_level && audio.voice_volume > 0 ? autoLevelBoost(audio.music_volume) : 1;
}

/** Factor on the music volume at clip time `t`; the same level as `auto_level_gain` in the renderer. */
export function autoLevelGain(t: number, quiet: readonly QuietPart[], duration: number, boost: number): number {
  const part = quiet.find((q) => q.start <= t && t <= q.end);
  if (!part) return 1;
  const rise = part.start > EDGE_S ? (t - part.start) / RISE_S : 1;
  const fall = part.end < duration - EDGE_S ? (part.end - t) / FALL_S : 1;
  return 1 + (boost - 1) * Math.min(1, rise, fall);
}

/**
 * The level from `fromT` to `toT` as straight lines, in seconds since `fromT`.
 * A quiet part is longer than both slopes together, so its corners are these four points.
 */
export function autoLevelRamp(
  fromT: number,
  toT: number,
  quiet: readonly QuietPart[],
  duration: number,
  boost: number,
): FadeRamp {
  const corners = quiet
    .flatMap((q) => [q.start, q.start + RISE_S, q.end - FALL_S, q.end])
    .filter((t) => t > fromT && t < toT);
  return [fromT, ...corners, toT].map((t) => [t - fromT, autoLevelGain(t, quiet, duration, boost)]);
}

/** Quiet parts that the music plays through. */
export function quietPartsUnder(
  music: MusicTrack,
  quiet: readonly QuietPart[],
  clipDuration: number,
): QuietPart[] {
  const end = musicEnd(music, clipDuration);
  return quiet
    .filter((q) => q.end > music.start && q.start < end)
    .map((q) => ({ start: Math.max(q.start, music.start), end: Math.min(q.end, end) }));
}
