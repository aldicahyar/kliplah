import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { BumperPosition, BumperSpec, CardBumper, PresetId, VideoBumper } from "../editor/bumper/bumperDoc";
import { apiFetch } from "./client";
import { POLL_MS, RETRY_MS } from "./cover";
import type { components } from "./schema";

export type BumperPreview = components["schemas"]["BumperPreviewOut"];
export type BumperPicture = components["schemas"]["BumperPictureOut"];

export type BumperVideoPrompts = components["schemas"]["BumperVideoPromptsOut"];

const bumperPath = (clipId: string) => `/api/clips/${clipId}/bumpers`;

/** A complete card for the preset; what the user chose in `current` stays. Nothing is saved. */
export function suggestCard(
  clipId: string,
  position: BumperPosition,
  preset: PresetId,
  current: CardBumper | null,
  signal: AbortSignal,
  inClipOnly?: boolean,
): Promise<CardBumper> {
  const body = inClipOnly ? { preset, current, in_clip_only: true } : { preset, current };
  return apiFetch<CardBumper>(`${bumperPath(clipId)}/${position}/suggest`, {
    method: "POST",
    body: JSON.stringify(body),
    signal,
  });
}

/** A card with a design that the neighbouring clips do not use, when there is one. Nothing is saved. */
export function randomCard(
  clipId: string,
  position: BumperPosition,
  current: CardBumper | null,
  signal: AbortSignal,
  inClipOnly?: boolean,
): Promise<CardBumper> {
  const body = inClipOnly ? { current, in_clip_only: true } : { current };
  return apiFetch<CardBumper>(`${bumperPath(clipId)}/${position}/random`, {
    method: "POST",
    body: JSON.stringify(body),
    signal,
  });
}

/** A copy from the collection, complete for this clip. Nothing is saved. */
export function savedBumperFor(
  clipId: string, position: BumperPosition, presetId: string, signal: AbortSignal,
): Promise<CardBumper | VideoBumper> {
  return apiFetch<CardBumper | VideoBumper>(`${bumperPath(clipId)}/${position}/from-saved`, {
    method: "POST",
    body: JSON.stringify({ preset_id: presetId }),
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

/** A saved card drawn with the pictures of this clip. */
export function savedSampleUrl(clipId: string, presetId: string, revision: string): string {
  return `${bumperPath(clipId)}/saved/${encodeURIComponent(presetId)}/sample?v=${encodeURIComponent(revision)}`;
}

const promptsKey = (clipId: string) => ["bumper-video-prompts", clipId] as const;

function isWriting(prompts: BumperVideoPrompts | undefined): boolean {
  return prompts?.intro.state === "running" || prompts?.outro.state === "running";
}

/** The prompts for the intro and outro of a clip, asked for again while the server is still writing one. */
export function useBumperVideoPrompts(clipId: string) {
  return useQuery({
    queryKey: promptsKey(clipId),
    queryFn: ({ signal }) => apiFetch<BumperVideoPrompts>(`${bumperPath(clipId)}/video-prompts`, { signal }),
    refetchInterval: ({ state }) => {
      if (state.status === "error") return RETRY_MS;
      return isWriting(state.data) ? POLL_MS : false;
    },
  });
}

export function useStartVideoPrompt(clipId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    // One at a time, so an older answer never lands on top of a newer one.
    scope: { id: `bumper-video-prompt-${clipId}` },
    mutationFn: (position: BumperPosition) =>
      apiFetch<BumperVideoPrompts>(`${bumperPath(clipId)}/${position}/video-prompt`, { method: "POST" }),
    onSuccess: async (prompts) => {
      // A question asked before the job started would answer "idle" and stop the polling.
      await queryClient.cancelQueries({ queryKey: promptsKey(clipId) });
      queryClient.setQueryData<BumperVideoPrompts>(promptsKey(clipId), prompts);
    },
  });
}
