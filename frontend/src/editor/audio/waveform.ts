import { musicEnd, type MusicTrack } from "./clipAudio";
import { musicState } from "./mixMath";

export const PEAKS_PER_S = 20;
const EPS = 1e-6;

/** Downsamples PCM channel arrays into peak amplitudes `[0..1]` at `PEAKS_PER_S`. */
export function peaksOf(channels: Float32Array[], sampleRate: number): number[] {
  if (channels.length === 0 || sampleRate <= 0) return [];
  const totalSamples = channels[0].length;
  if (totalSamples === 0) return [];
  const step = Math.max(1, sampleRate / PEAKS_PER_S);
  const binCount = Math.max(1, Math.ceil(totalSamples / step));
  const out = new Array<number>(binCount).fill(0);
  for (let b = 0; b < binCount; b += 1) {
    const start = Math.floor(b * step);
    const end = Math.min(totalSamples, Math.floor((b + 1) * step));
    let peak = 0;
    for (let ch = 0; ch < channels.length; ch += 1) {
      const data = channels[ch];
      for (let i = start; i < end; i += 1) {
        const amp = Math.abs(data[i] ?? 0);
        if (amp > peak) peak = amp;
      }
    }
    out[b] = peak > 1 ? 1 : peak;
  }
  return out;
}

/** Builds a closed symmetric SVG polygon path centered vertically at `height / 2`. */
export function wavePath(values: number[], width: number, height: number): string {
  if (values.length === 0 || width <= 0 || height <= 0) return "";
  const mid = height / 2;
  const maxAmp = mid * 0.92;
  const count = values.length;
  const parts: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const x = count === 1 ? width / 2 : (i / (count - 1)) * width;
    const amp = Math.max(0, Math.min(1, values[i])) * maxAmp;
    const y = mid - amp;
    parts.push(`${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`);
  }
  for (let i = count - 1; i >= 0; i -= 1) {
    const x = count === 1 ? width / 2 : (i / (count - 1)) * width;
    const amp = Math.max(0, Math.min(1, values[i])) * maxAmp;
    const y = mid + amp;
    parts.push(`L${x.toFixed(1)},${y.toFixed(1)}`);
  }
  parts.push("Z");
  return parts.join(" ");
}

/** Samples song peaks across the music block including repeats from `offset` and linear fades. */
export function musicWave(
  peaks: number[],
  music: MusicTrack,
  clipDuration: number,
  songDuration: number,
  points: number,
): number[] {
  const n = Math.max(0, Math.floor(points));
  if (n === 0 || peaks.length === 0 || songDuration <= 0) return [];
  const end = Math.min(clipDuration, musicEnd(music, clipDuration));
  const len = end - music.start;
  if (len <= 0) return [];
  const out = new Array<number>(n).fill(0);
  const denom = n === 1 ? 1 : n - 1;
  for (let i = 0; i < n; i += 1) {
    const frac = i / denom;
    const t = Math.min(end - EPS, music.start + frac * len);
    const state = musicState(t, {
      start: music.start,
      end,
      offset: music.offset,
      fadeIn: music.fade_in,
      fadeOut: music.fade_out,
      songDuration,
    });
    if (!state) continue;
    const rawIdx = Math.floor((state.songT / songDuration) * peaks.length);
    const idx = Math.max(0, Math.min(peaks.length - 1, rawIdx));
    out[i] = peaks[idx] * state.gain;
  }
  return out;
}

/** Clip seconds strictly inside `(start, end)` where the song wraps back to `offset`. */
export function loopMarks(
  music: MusicTrack,
  clipDuration: number,
  songDuration: number,
): number[] {
  const end = Math.min(clipDuration, musicEnd(music, clipDuration));
  const span = songDuration - music.offset;
  if (span <= EPS || end - music.start <= span + EPS) return [];
  const marks: number[] = [];
  for (let t = music.start + span; t < end - EPS; t += span) {
    marks.push(Math.round(t * 1000) / 1000);
  }
  return marks;
}
