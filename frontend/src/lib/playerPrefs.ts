export type PlaybackRate = 1 | 1.5 | 2;

export interface PlayerPrefs {
  volume: number;
  muted: boolean;
  rate: PlaybackRate;
}

export const PLAYER_PREFS_KEY = "kliplah.player.prefs";
export const PLAYBACK_RATES: PlaybackRate[] = [1, 1.5, 2];
export const DEFAULT_PLAYER_PREFS: PlayerPrefs = { volume: 1, muted: false, rate: 1 };

export function readPlayerPrefs(): PlayerPrefs {
  try {
    const raw = localStorage.getItem(PLAYER_PREFS_KEY);
    if (!raw) return { ...DEFAULT_PLAYER_PREFS };
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") return { ...DEFAULT_PLAYER_PREFS };
    const volume =
      typeof parsed.volume === "number" &&
      Number.isFinite(parsed.volume) &&
      parsed.volume >= 0 &&
      parsed.volume <= 1
        ? parsed.volume
        : DEFAULT_PLAYER_PREFS.volume;
    const muted = typeof parsed.muted === "boolean" ? parsed.muted : DEFAULT_PLAYER_PREFS.muted;
    const rate = PLAYBACK_RATES.includes(parsed.rate as PlaybackRate)
      ? (parsed.rate as PlaybackRate)
      : DEFAULT_PLAYER_PREFS.rate;
    return { volume, muted, rate };
  } catch {
    return { ...DEFAULT_PLAYER_PREFS };
  }
}

export function writePlayerPrefs(prefs: PlayerPrefs): void {
  try {
    localStorage.setItem(PLAYER_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Abaikan galat penyimpanan agar pemutar tetap berjalan.
  }
}
