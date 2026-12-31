import { DEFAULT_AUDIO, VOLUME_MAX } from "./clipAudio";

/** The volumes set last, given to the first song or effect of a clip. The voice is never remembered. */
export interface RememberedVolumes {
  music: number;
  sfx: number;
}

export const REMEMBERED_VOLUMES_KEY = "kliplah.audio.volumes";

const DEFAULT_VOLUMES: RememberedVolumes = {
  music: DEFAULT_AUDIO.music_volume,
  sfx: DEFAULT_AUDIO.sfx_volume,
};

function volumeOr(value: unknown, fallback: number): number {
  return typeof value === "number" && value >= 0 && value <= VOLUME_MAX ? Math.round(value) : fallback;
}

export function readRememberedVolumes(): RememberedVolumes {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(REMEMBERED_VOLUMES_KEY) ?? "null");
    if (typeof stored !== "object" || stored === null) return { ...DEFAULT_VOLUMES };
    return {
      music: volumeOr("music" in stored ? stored.music : undefined, DEFAULT_VOLUMES.music),
      sfx: volumeOr("sfx" in stored ? stored.sfx : undefined, DEFAULT_VOLUMES.sfx),
    };
  } catch {
    // Blocked or broken storage only means nothing is remembered; editing goes on with the defaults.
    return { ...DEFAULT_VOLUMES };
  }
}

export function rememberVolume(target: keyof RememberedVolumes, value: number): void {
  try {
    const next = { ...readRememberedVolumes(), [target]: value };
    localStorage.setItem(REMEMBERED_VOLUMES_KEY, JSON.stringify(next));
  } catch {
    // Same as above: the volume of this clip is already set, only the memory of it is lost.
  }
}
