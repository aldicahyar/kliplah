import type { SoundInfo } from "./soundCatalog";

export const AUDIO_SFX_MIME = "application/x-kliplah-sfx";

export interface SfxDragPayload {
  source: "builtin" | "asset";
  soundId: string;
}

export function encodeSfxDrag(sound: Pick<SoundInfo, "source" | "id">): string {
  const payload: SfxDragPayload = { source: sound.source, soundId: sound.id };
  return JSON.stringify(payload);
}

export function parseSfxDrag(raw: string): SfxDragPayload | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const obj = parsed as Record<string, unknown>;
    if ((obj.source !== "builtin" && obj.source !== "asset") || typeof obj.soundId !== "string" || !obj.soundId) {
      return null;
    }
    return { source: obj.source, soundId: obj.soundId };
  } catch {
    return null;
  }
}

export function formatSeconds(sec: number): string {
  const safe = Number.isFinite(sec) ? Math.max(0, sec) : 0;
  return `${safe.toFixed(1).replace(".", ",")} dtk`;
}
