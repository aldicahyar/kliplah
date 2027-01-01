import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { CoverSpec } from "../editor/cover/coverDoc";
import { apiBlob, apiFetch } from "./client";
import type { components } from "./schema";

export type CoverMaterials = components["schemas"]["CoverMaterialsOut"];
export type CoverPreview = components["schemas"]["CoverPreviewOut"];
export type CoverCandidate = CoverMaterials["frames"]["items"][number];
export type FrameBase = components["schemas"]["FrameBase"];
export type CropRect = components["schemas"]["CropRect"];
export type CoverFrame = components["schemas"]["CoverFrameOut"];
export type CoverSource = components["schemas"]["CoverSourceOut"];
export type CoverFrameSave = components["schemas"]["CoverFrameSaveIn"];
export type CoverFramePin = components["schemas"]["CoverFramePinIn"];
export type CoverJob = "frames" | "texts" | "image-prompt";

export const POLL_MS = 1000;
/** After an error the last known answer may still say "running", so keep asking, only less often. */
export const RETRY_MS = 5000;
const FALLBACK_NAME = "sampul.jpg";

const coverPath = (clipId: string) => `/api/clips/${clipId}/cover`;

export const COVER_KEYS = {
  materials: (clipId: string) => ["cover-materials", clipId] as const,
};

function isWorking(materials: CoverMaterials | undefined): boolean {
  if (!materials) return false;
  return [materials.frames, materials.texts, materials.image_prompt].some((part) => part.state === "running");
}

/** Candidate frames and AI suggestions of a clip, asked for again while the server is still making them. */
export function useCoverMaterials(clipId: string, enabled: boolean) {
  return useQuery({
    queryKey: COVER_KEYS.materials(clipId),
    queryFn: ({ signal }) => apiFetch<CoverMaterials>(coverPath(clipId), { signal }),
    enabled,
    refetchInterval: ({ state }) => {
      if (state.status === "error") return RETRY_MS;
      return isWorking(state.data) ? POLL_MS : false;
    },
  });
}

export function useStartCoverJob(clipId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    // One at a time, so an older answer never lands on top of a newer one.
    scope: { id: `cover-job-${clipId}` },
    mutationFn: (job: CoverJob) => apiFetch<CoverMaterials>(`${coverPath(clipId)}/${job}`, { method: "POST" }),
    onSuccess: async (materials) => {
      // A question asked before the job started would answer "idle" and stop the polling.
      await queryClient.cancelQueries({ queryKey: COVER_KEYS.materials(clipId) });
      queryClient.setQueryData<CoverMaterials>(COVER_KEYS.materials(clipId), materials);
    },
  });
}

function mergeSavedCandidate(items: CoverCandidate[], saved: CoverCandidate): CoverCandidate[] {
  const others = items.filter((item) => item.id !== saved.id);
  const pinned = others.filter((item) => item.pinned);
  const unpinned = others.filter((item) => !item.pinned);
  return saved.pinned ? [saved, ...pinned, ...unpinned] : [...pinned, saved, ...unpinned];
}

function mergePinnedCandidate(items: CoverCandidate[], updated: CoverCandidate): CoverCandidate[] {
  const replaced = items.map((item) => (item.id === updated.id ? updated : item));
  return [...replaced.filter((item) => item.pinned), ...replaced.filter((item) => !item.pinned)];
}

/** The frame shown at `at` seconds of the clip, with its faces and uncropped source picture. */
export function useFrameAt(clipId: string) {
  return useMutation({
    mutationFn: (at: number) =>
      apiFetch<CoverFrame>(`${coverPath(clipId)}/frame`, { method: "POST", body: JSON.stringify({ at }) }),
  });
}

/** Ensures the uncropped source frame PNG exists and returns its URL and natural dimensions. */
export function fetchFrameSource(clipId: string, base: FrameBase, signal?: AbortSignal): Promise<CoverSource> {
  return apiFetch<CoverSource>(`${coverPath(clipId)}/source`, {
    method: "POST",
    body: JSON.stringify(base),
    signal,
  });
}

/** Saves a frame (with optional free crop) to the clip's candidate gallery and updates the cached list. */
export function useSaveFrame(clipId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    // Shares scope with usePinFrame so saves and pin toggles match the backend frames.json order.
    scope: { id: `cover-frames-${clipId}` },
    mutationFn: (base: FrameBase) =>
      apiFetch<CoverCandidate>(`${coverPath(clipId)}/frames/save`, {
        method: "POST",
        body: JSON.stringify({ base } satisfies CoverFrameSave),
      }),
    onSuccess: async (saved) => {
      // Cancel in-flight polls so an older candidate list does not overwrite the saved item.
      await queryClient.cancelQueries({ queryKey: COVER_KEYS.materials(clipId) });
      queryClient.setQueryData<CoverMaterials>(COVER_KEYS.materials(clipId), (current) =>
        current
          ? { ...current, frames: { ...current.frames, items: mergeSavedCandidate(current.frames.items, saved) } }
          : current,
      );
    },
  });
}

/** Pins or unpins a saved candidate and keeps pinned items first in the cached gallery. */
export function usePinFrame(clipId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    scope: { id: `cover-frames-${clipId}` },
    mutationFn: (input: CoverFramePin) =>
      apiFetch<CoverCandidate>(`${coverPath(clipId)}/frames/pin`, {
        method: "POST",
        body: JSON.stringify(input),
      }),
    onSuccess: async (updated) => {
      await queryClient.cancelQueries({ queryKey: COVER_KEYS.materials(clipId) });
      queryClient.setQueryData<CoverMaterials>(COVER_KEYS.materials(clipId), (current) =>
        current
          ? { ...current, frames: { ...current.frames, items: mergePinnedCandidate(current.frames.items, updated) } }
          : current,
      );
    },
  });
}

export function fetchCoverPreview(clipId: string, cover: CoverSpec, signal: AbortSignal): Promise<CoverPreview> {
  return apiFetch<CoverPreview>(`${coverPath(clipId)}/preview`, {
    method: "POST",
    body: JSON.stringify(cover),
    signal,
  });
}

function fileNameOf(response: Response): string {
  return /filename="([^"]+)"/.exec(response.headers.get("Content-Disposition") ?? "")?.[1] ?? FALLBACK_NAME;
}

/** Saves the finished cover as a file; an error of the server is thrown instead of being saved. */
export async function downloadCover(clipId: string): Promise<void> {
  const response = await apiBlob(`${coverPath(clipId)}/image`);
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement("a");
  link.href = url;
  link.download = fileNameOf(response);
  link.click();
  URL.revokeObjectURL(url);
}
