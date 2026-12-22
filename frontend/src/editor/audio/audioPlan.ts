import { musicEnd, soundKeyOf, type ClipAudio } from "./clipAudio";

export type FadeRamp = [number, number][];

export interface PlannedSound {
  key: string;
  soundKey: string;
  bus: "music" | "sfx";
  delay: number;
  bufferOffset: number;
  length: number;
  loopFrom: number | null;
  fadeIn: FadeRamp;
  fadeOut: FadeRamp;
}

const EPS = 1e-9;

function buildMusicFades(
  rStart: number,
  len: number,
  delay: number,
  fadeIn: number,
  fadeOut: number,
): { fadeIn: FadeRamp; fadeOut: FadeRamp } {
  const fi = fadeIn > 0 ? Math.min(fadeIn, len) : 0;
  const fo = fadeOut > 0 ? Math.min(fadeOut, len) : 0;

  let inRamp: FadeRamp = [];
  if (fi > 0 && rStart < fi - EPS) {
    inRamp = [
      [delay, rStart / fi],
      [delay + (fi - rStart), 1],
    ];
  }

  let outRamp: FadeRamp = [];
  if (fo > 0) {
    const outStartR = len - fo;
    const rem = len - rStart;
    if (rStart <= outStartR + EPS) {
      outRamp = [
        [delay + (outStartR - rStart), 1],
        [delay + rem, 0],
      ];
    } else {
      outRamp = [
        [delay, rem / fo],
        [delay + rem, 0],
      ];
    }
  }

  return { fadeIn: inRamp, fadeOut: outRamp };
}

/**
 * Pure sound scheduler anchored at clip time `fromT`.
 * Durations come from decoded `AudioBuffer`s (passed via `durationOf`); unknown sounds are skipped.
 */
export function planSounds(
  audio: ClipAudio,
  clipDuration: number,
  fromT: number,
  durationOf: (soundKey: string) => number | null,
): PlannedSound[] {
  const out: PlannedSound[] = [];
  const safeFrom = Math.max(0, fromT);
  const safeDur = Math.max(0, clipDuration);

  if (audio.music) {
    const m = audio.music;
    const end = Math.min(safeDur, musicEnd(m, safeDur));
    const len = end - m.start;
    const soundKey = soundKeyOf("music", m.asset_id);
    const songDur = durationOf(soundKey);
    if (len > EPS && safeFrom < end - EPS && songDur !== null && songDur > m.offset + EPS) {
      const startAt = Math.max(safeFrom, m.start);
      const delay = Math.max(0, m.start - safeFrom);
      const rStart = startAt - m.start;
      const length = end - startAt;
      const span = songDur - m.offset;
      const bufferOffset = m.offset + (rStart % span);
      const fades = buildMusicFades(rStart, len, delay, m.fade_in, m.fade_out);
      out.push({
        key: "music",
        soundKey,
        bus: "music",
        delay,
        bufferOffset,
        length,
        loopFrom: m.offset,
        fadeIn: fades.fadeIn,
        fadeOut: fades.fadeOut,
      });
    }
  }

  for (const s of audio.sfx) {
    const soundKey = soundKeyOf(s.source, s.sound_id);
    const sfxDur = durationOf(soundKey);
    if (sfxDur === null || sfxDur <= EPS) continue;
    const end = Math.min(safeDur, s.start + sfxDur);
    if (end <= s.start + EPS || safeFrom >= end - EPS) continue;
    const startAt = Math.max(safeFrom, s.start);
    const delay = Math.max(0, s.start - safeFrom);
    const bufferOffset = startAt - s.start;
    const length = end - startAt;
    out.push({
      key: s.id,
      soundKey,
      bus: "sfx",
      delay,
      bufferOffset,
      length,
      loopFrom: null,
      fadeIn: [],
      fadeOut: [],
    });
  }

  return out;
}

/** Structural key excluding all volume settings so slider drags never reschedule audio. */
export function scheduleKey(audio: ClipAudio): string {
  const m = audio.music
    ? [
        audio.music.asset_id,
        audio.music.start,
        audio.music.end ?? "null",
        audio.music.offset,
        audio.music.fade_in,
        audio.music.fade_out,
      ].join(",")
    : "none";
  const sfx = audio.sfx.map((s) => `${s.id}:${s.source}:${s.sound_id}@${s.start}`).join("|");
  return `m=${m};s=${sfx}`;
}
