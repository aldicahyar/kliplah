import { AUDIO_MIX_TABLE, VOLUME_MAX } from "./clipAudio";

const TARGET_LUFS = AUDIO_MIX_TABLE.voice.target_lufs;
const GAIN_MIN_DB = AUDIO_MIX_TABLE.voice.gain_min_db;
const GAIN_MAX_DB = AUDIO_MIX_TABLE.voice.gain_max_db;

export interface MusicStateParams {
  start: number;
  end: number;
  offset: number;
  fadeIn: number;
  fadeOut: number;
  songDuration: number;
}

export interface MusicSample {
  songT: number;
  gain: number;
}

/** Fixed gain (dB) matching backend/app/domain/audio_mix.py `voice_gain_db`. */
export function voiceGainDb(lufs: number | null): number {
  if (lufs === null || !Number.isFinite(lufs)) return 0;
  const raw = TARGET_LUFS - lufs;
  return Math.max(GAIN_MIN_DB, Math.min(GAIN_MAX_DB, raw));
}

export function dbToGain(db: number): number {
  return 10 ** (db / 20);
}

/** Music song position and linear fade multiplier at clip time `t`, or `null` outside `[start, end)`. */
export function musicState(t: number, params: MusicStateParams): MusicSample | null {
  const { start, end, offset, fadeIn, fadeOut, songDuration } = params;
  if (t < start || t >= end) return null;
  const len = end - start;
  if (len <= 0) return null;
  const r = t - start;
  const span = songDuration - offset;
  const songT = span > 0 ? offset + (r % span) : offset;
  const inGain = fadeIn <= 0 ? 1 : Math.min(1, r / Math.min(fadeIn, len));
  const outGain = fadeOut <= 0 ? 1 : Math.min(1, (len - r) / Math.min(fadeOut, len));
  return { songT, gain: inGain * outGain };
}

export function sfxGain(sfxVolume: number, volume: number): number {
  return (sfxVolume / VOLUME_MAX) * (volume / VOLUME_MAX);
}

/** Scales the whole editor mix down when `gainDb > 0` because `<video>` volume cannot exceed 1. */
export function headroom(gainDb: number): number {
  return Math.min(1, 1 / dbToGain(gainDb));
}

/** Target `<video>` volume factor (always in `[0, 1]`) before multiplying by monitor volume. */
export function voiceLevel(gainDb: number, voiceVolume: number): number {
  const g = dbToGain(gainDb);
  const k = headroom(gainDb);
  return Math.max(0, Math.min(1, k * g * (voiceVolume / VOLUME_MAX)));
}
