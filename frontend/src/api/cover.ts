import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { CoverBase, CoverSpec } from "../editor/cover/coverDoc";
import { apiBlob, apiFetch } from "./client";
import type { components } from "./schema";

export type CoverMaterials = components["schemas"]["CoverMaterialsOut"];
export type CoverPreview = components["schemas"]["CoverPreviewOut"];
export type CoverCandidate = CoverMaterials["frames"]["items"][number];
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

/** The frame shown at `at` seconds of the clip, with the faces found on it. */
export function useFrameAt(clipId: string) {
  return useMutation({
    mutationFn: (at: number) =>
      apiFetch<CoverBase>(`${coverPath(clipId)}/frame`, { method: "POST", body: JSON.stringify({ at }) }),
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
