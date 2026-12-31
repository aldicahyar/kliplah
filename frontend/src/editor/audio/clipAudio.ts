import table from "../../../../shared/audio_mix.json";
import type { ClipOut } from "../../api/clips";
import type { components } from "../../api/schema";

type SchemaClipMusic = components["schemas"]["ClipMusic"];
type SchemaClipSfx = components["schemas"]["ClipSfx"];
type SchemaClipAudio = components["schemas"]["ClipAudio"];

export interface MusicTrack extends Omit<SchemaClipMusic, "end"> {
  end: number | null;
}

export type SfxItem = SchemaClipSfx;

export interface ClipAudio extends Omit<SchemaClipAudio, "music" | "sfx"> {
  music: MusicTrack | null;
  sfx: SfxItem[];
}

export const AUDIO_MIX_TABLE = table;
export const MAX_SFX = table.limits.sfx_max;
export const AUDIO_STEP_S = table.step_s;
export const SFX_END_MARGIN_S = table.limits.sfx_end_margin;
export const MUSIC_MIN_LEN_S = table.limits.music_min_len;
export const SONG_MIN_LEFT_S = table.limits.song_min_left;
export const VOLUME_MAX = table.limits.volume_max;
export const FADE_MAX_S = table.limits.fade_max;
export const DEFAULT_FADE_IN_S = table.defaults.fade_in;
export const DEFAULT_FADE_OUT_S = table.defaults.fade_out;
export const DEFAULT_SFX_ITEM_VOLUME = table.defaults.sfx_item_volume;

export const DEFAULT_AUDIO: ClipAudio = {
  voice_volume: table.defaults.voice_volume,
  music_volume: table.defaults.music_volume,
  sfx_volume: table.defaults.sfx_volume,
  music: null,
  sfx: [],
};

export function audioFromClip(audio: ClipOut["audio"]): ClipAudio {
  if (!audio) {
    return {
      ...DEFAULT_AUDIO,
      music: null,
      sfx: [],
    };
  }
  const music: MusicTrack | null = audio.music
    ? {
        asset_id: audio.music.asset_id,
        start: audio.music.start,
        end: audio.music.end ?? null,
        offset: audio.music.offset,
        fade_in: audio.music.fade_in,
        fade_out: audio.music.fade_out,
        auto_level: audio.music.auto_level,
      }
    : null;
  const sfx: SfxItem[] = (audio.sfx ?? []).map((item) => ({
    id: item.id,
    source: item.source,
    sound_id: item.sound_id,
    start: item.start,
    volume: item.volume,
    auto: item.auto,
  }));
  return {
    voice_volume: audio.voice_volume ?? DEFAULT_AUDIO.voice_volume,
    music_volume: audio.music_volume ?? DEFAULT_AUDIO.music_volume,
    sfx_volume: audio.sfx_volume ?? DEFAULT_AUDIO.sfx_volume,
    music,
    sfx,
  };
}

export function musicEnd(music: MusicTrack, duration: number): number {
  return music.end ?? duration;
}

export function soundKeyOf(source: SfxItem["source"] | "music", soundId: string): string {
  return source === "music" ? `asset:${soundId}` : `${source}:${soundId}`;
}
