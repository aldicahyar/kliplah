import type { BumperPosition, BumperSpec, CardBumper, PresetId } from "../editor/bumper/bumperDoc";
import { apiFetch } from "./client";
import type { components } from "./schema";

export type BumperPreview = components["schemas"]["BumperPreviewOut"];
export type BumperPicture = components["schemas"]["BumperPictureOut"];

const bumperPath = (clipId: string) => `/api/clips/${clipId}/bumpers`;

/** A complete card for the preset; what the user chose in `current` stays. Nothing is saved. */
export function suggestCard(
  clipId: string, position: BumperPosition, preset: PresetId, current: CardBumper | null, signal: AbortSignal,
): Promise<CardBumper> {
  return apiFetch<CardBumper>(`${bumperPath(clipId)}/${position}/suggest`, {
    method: "POST",
    body: JSON.stringify({ preset, current }),
    signal,
  });
}

export function fetchBumperPreview(
  clipId: string, position: BumperPosition, bumper: BumperSpec, signal: AbortSignal,
): Promise<BumperPreview> {
  return apiFetch<BumperPreview>(`${bumperPath(clipId)}/${position}/preview`, {
    method: "POST",
    body: JSON.stringify(bumper),
    signal,
  });
}

/** `revision` changes with the clip, so the browser does not keep showing a sample of how it was. */
export function presetSampleUrl(clipId: string, preset: PresetId, revision: string): string {
  return `${bumperPath(clipId)}/samples/${preset}?v=${encodeURIComponent(revision)}`;
}
