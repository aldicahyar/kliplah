import {
  AUDIO_STEP_S,
  DEFAULT_FADE_IN_S,
  DEFAULT_FADE_OUT_S,
  DEFAULT_SFX_ITEM_VOLUME,
  FADE_MAX_S,
  MAX_SFX,
  MUSIC_MIN_LEN_S,
  SFX_END_MARGIN_S,
  VOLUME_MAX,
  type ClipAudio,
  type MusicTrack,
  type SfxItem,
} from "./clipAudio";

export type AudioAction =
  | { type: "setAudioVolume"; target: "voice" | "music" | "sfx"; value: number }
  /** `volume` applies only when the clip had no music yet. */
  | { type: "setMusic"; assetId: string; volume?: number }
  | { type: "updateMusic"; patch: Partial<Pick<MusicTrack, "start" | "end" | "offset" | "fade_in" | "fade_out">> }
  | { type: "setMusicAutoLevel"; value: boolean }
  | { type: "fitMusic" }
  | { type: "removeMusic" }
  /** `busVolume` is the volume of all effects together; it applies only when the clip had none yet. */
  | { type: "addSfx"; id: string; source: SfxItem["source"]; soundId: string; t: number; busVolume?: number }
  | { type: "updateSfx"; id: string; patch: Partial<Pick<SfxItem, "start" | "volume">> }
  | { type: "duplicateSfx"; id: string; newId: string; start: number }
  | { type: "removeSfx"; id: string }
  | { type: "replaceAutoSfx"; items: SfxItem[]; busVolume?: number };

const END_EPS_S = 0.0005;

function r3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function clampVolume(v: number): number {
  return Math.round(clamp(v, 0, VOLUME_MAX));
}

/** The volume to use once a sound is placed: `offered` for the first one, the clip's own after that. */
function volumeOnPlacing(isFirst: boolean, current: number, offered: number | undefined): number {
  return isFirst && offered !== undefined && Number.isFinite(offered) ? clampVolume(offered) : current;
}

function clampSfxStart(t: number, duration: number): number {
  const maxStart = Math.max(0, r3(duration - SFX_END_MARGIN_S));
  return r3(clamp(t, 0, maxStart));
}

function roundToStep(t: number): number {
  return r3(Math.round(t / AUDIO_STEP_S) * AUDIO_STEP_S);
}

function sortSfx(items: SfxItem[]): SfxItem[] {
  return [...items].sort((a, b) => a.start - b.start || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

function sfxEqual(a: SfxItem, b: SfxItem): boolean {
  return (
    a.id === b.id &&
    a.source === b.source &&
    a.sound_id === b.sound_id &&
    a.start === b.start &&
    a.volume === b.volume &&
    a.auto === b.auto
  );
}

function sfxListEqual(a: SfxItem[], b: SfxItem[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (!sfxEqual(a[i], b[i])) return false;
  }
  return true;
}

function musicEqual(a: MusicTrack, b: MusicTrack): boolean {
  return (
    a.asset_id === b.asset_id &&
    a.start === b.start &&
    a.end === b.end &&
    a.offset === b.offset &&
    a.fade_in === b.fade_in &&
    a.fade_out === b.fade_out &&
    a.auto_level === b.auto_level
  );
}

function updateMusicTrack(
  cur: MusicTrack,
  patch: Partial<Pick<MusicTrack, "start" | "end" | "offset" | "fade_in" | "fade_out">>,
  duration: number,
): MusicTrack {
  const safeDur = Math.max(0, duration);
  const maxStart = Math.max(0, r3(safeDur - MUSIC_MIN_LEN_S));
  let start =
    typeof patch.start === "number" && Number.isFinite(patch.start)
      ? r3(clamp(patch.start, 0, maxStart))
      : cur.start;
  let end: number | null = cur.end;
  if ("end" in patch) {
    if (patch.end === null) {
      end = null;
    } else if (typeof patch.end === "number" && Number.isFinite(patch.end)) {
      if (patch.end >= safeDur - END_EPS_S) {
        end = null;
      } else {
        const minEnd = Math.min(safeDur, r3(start + MUSIC_MIN_LEN_S));
        end = r3(clamp(patch.end, minEnd, safeDur));
        if (end >= safeDur - END_EPS_S) end = null;
      }
    }
  }
  if (end !== null && end - start < MUSIC_MIN_LEN_S - END_EPS_S) {
    start = r3(Math.max(0, end - MUSIC_MIN_LEN_S));
  }
  const offset =
    typeof patch.offset === "number" && Number.isFinite(patch.offset)
      ? r3(Math.max(0, patch.offset))
      : cur.offset;
  const fade_in =
    typeof patch.fade_in === "number" && Number.isFinite(patch.fade_in)
      ? r3(clamp(patch.fade_in, 0, FADE_MAX_S))
      : cur.fade_in;
  const fade_out =
    typeof patch.fade_out === "number" && Number.isFinite(patch.fade_out)
      ? r3(clamp(patch.fade_out, 0, FADE_MAX_S))
      : cur.fade_out;
  return { ...cur, start, end, offset, fade_in, fade_out };
}

/** Pure reducer for clip audio edits. Returns the same object reference when nothing changes. */
export function applyAudioAction(audio: ClipAudio, action: AudioAction, duration: number): ClipAudio {
  switch (action.type) {
    case "setAudioVolume": {
      if (!Number.isFinite(action.value)) return audio;
      const val = clampVolume(action.value);
      if (action.target === "voice") {
        return audio.voice_volume === val ? audio : { ...audio, voice_volume: val };
      }
      if (action.target === "music") {
        return audio.music_volume === val ? audio : { ...audio, music_volume: val };
      }
      return audio.sfx_volume === val ? audio : { ...audio, sfx_volume: val };
    }
    case "setMusic": {
      if (!action.assetId) return audio;
      if (audio.music) {
        if (audio.music.asset_id === action.assetId && audio.music.offset === 0) return audio;
        return { ...audio, music: { ...audio.music, asset_id: action.assetId, offset: 0 } };
      }
      return {
        ...audio,
        music_volume: volumeOnPlacing(true, audio.music_volume, action.volume),
        music: {
          asset_id: action.assetId,
          start: 0,
          end: null,
          offset: 0,
          fade_in: DEFAULT_FADE_IN_S,
          fade_out: DEFAULT_FADE_OUT_S,
          auto_level: true,
        },
      };
    }
    case "updateMusic": {
      if (!audio.music) return audio;
      const next = updateMusicTrack(audio.music, action.patch, duration);
      return musicEqual(audio.music, next) ? audio : { ...audio, music: next };
    }
    case "setMusicAutoLevel": {
      if (!audio.music || audio.music.auto_level === action.value) return audio;
      return { ...audio, music: { ...audio.music, auto_level: action.value } };
    }
    case "fitMusic": {
      if (!audio.music || (audio.music.start === 0 && audio.music.end === null)) return audio;
      return { ...audio, music: { ...audio.music, start: 0, end: null } };
    }
    case "removeMusic": {
      return audio.music === null ? audio : { ...audio, music: null };
    }
    case "addSfx": {
      if (audio.sfx.length >= MAX_SFX || audio.sfx.some((s) => s.id === action.id)) return audio;
      if (!Number.isFinite(action.t)) return audio;
      const item: SfxItem = {
        id: action.id,
        source: action.source,
        sound_id: action.soundId,
        start: clampSfxStart(roundToStep(action.t), duration),
        volume: DEFAULT_SFX_ITEM_VOLUME,
        auto: false,
      };
      return {
        ...audio,
        sfx_volume: volumeOnPlacing(audio.sfx.length === 0, audio.sfx_volume, action.busVolume),
        sfx: sortSfx([...audio.sfx, item]),
      };
    }
    case "updateSfx": {
      const idx = audio.sfx.findIndex((s) => s.id === action.id);
      if (idx === -1) return audio;
      const cur = audio.sfx[idx];
      const nextStart =
        typeof action.patch.start === "number" && Number.isFinite(action.patch.start)
          ? clampSfxStart(action.patch.start, duration)
          : cur.start;
      const nextVol =
        typeof action.patch.volume === "number" && Number.isFinite(action.patch.volume)
          ? clampVolume(action.patch.volume)
          : cur.volume;
      if (nextStart === cur.start && nextVol === cur.volume) return audio;
      const updated: SfxItem = { ...cur, start: nextStart, volume: nextVol, auto: false };
      const nextSfx = sortSfx(audio.sfx.map((s, i) => (i === idx ? updated : s)));
      return { ...audio, sfx: nextSfx };
    }
    case "duplicateSfx": {
      if (audio.sfx.length >= MAX_SFX || audio.sfx.some((s) => s.id === action.newId)) return audio;
      const orig = audio.sfx.find((s) => s.id === action.id);
      if (!orig || !Number.isFinite(action.start)) return audio;
      const copy: SfxItem = {
        id: action.newId,
        source: orig.source,
        sound_id: orig.sound_id,
        start: clampSfxStart(action.start, duration),
        volume: orig.volume,
        auto: false,
      };
      return { ...audio, sfx: sortSfx([...audio.sfx, copy]) };
    }
    case "removeSfx": {
      const nextSfx = audio.sfx.filter((s) => s.id !== action.id);
      return nextSfx.length === audio.sfx.length ? audio : { ...audio, sfx: nextSfx };
    }
    case "replaceAutoSfx": {
      const manual = audio.sfx.filter((s) => !s.auto);
      const seen = new Set(manual.map((s) => s.id));
      const added: SfxItem[] = [];
      for (const item of action.items) {
        if (manual.length + added.length >= MAX_SFX) break;
        if (seen.has(item.id) || !Number.isFinite(item.start)) continue;
        seen.add(item.id);
        added.push({
          ...item,
          start: clampSfxStart(item.start, duration),
          volume: clampVolume(item.volume),
          auto: true,
        });
      }
      const nextSfx = sortSfx([...manual, ...added]);
      if (sfxListEqual(audio.sfx, nextSfx)) return audio;
      return {
        ...audio,
        sfx_volume: volumeOnPlacing(audio.sfx.length === 0, audio.sfx_volume, action.busVolume),
        sfx: nextSfx,
      };
    }
  }
}

export const AUDIO_ACTION_TYPES = new Set<AudioAction["type"]>([
  "setAudioVolume",
  "setMusic",
  "updateMusic",
  "setMusicAutoLevel",
  "fitMusic",
  "removeMusic",
  "addSfx",
  "updateSfx",
  "duplicateSfx",
  "removeSfx",
  "replaceAutoSfx",
]);
