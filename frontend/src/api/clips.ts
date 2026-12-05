import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiFetch } from "./client";
import { PROJECT_KEYS } from "./projects";
import type { components } from "./schema";

export type ClipCrossItem = components["schemas"]["ClipCrossItemOut"];
export type ClipCrossListResponse = components["schemas"]["ClipCrossListOut"];
export type ClipCounts = components["schemas"]["ClipCountsOut"];
export type ClipOut = components["schemas"]["ClipOut"];
export type ClipWithStyleOut = components["schemas"]["ClipWithStyleOut"];
export type BulkClipsAction = components["schemas"]["BulkClipsIn"]["action"];
export type BulkActionResult = components["schemas"]["BulkActionOut"];
export type RejectBelowResult = components["schemas"]["RejectBelowOut"];
export type PlatformName = components["schemas"]["PlatformUploadPatchIn"]["platform"];

export interface FetchClipsParams {
  status?: string | null;
  project_id?: string | null;
  min_score?: number | null;
  platform?: string | null;
  uploaded?: boolean | null;
  sort?: string;
  page?: number;
  page_size?: number;
}

export const CLIP_KEYS = {
  all: ["clips"] as const,
  list: (params: FetchClipsParams) => ["clips", "list", params] as const,
};

function buildClipsQueryString(params: FetchClipsParams): string {
  const search = new URLSearchParams();
  if (params.status) search.set("status", params.status);
  if (params.project_id) search.set("project_id", params.project_id);
  if (params.min_score !== undefined && params.min_score !== null && params.min_score > 0) {
    search.set("min_score", String(params.min_score));
  }
  if (params.platform) search.set("platform", params.platform);
  if (params.uploaded !== undefined && params.uploaded !== null) {
    search.set("uploaded", params.uploaded ? "true" : "false");
  }
  if (params.sort) search.set("sort", params.sort);
  if (params.page !== undefined) search.set("page", String(params.page));
  if (params.page_size !== undefined) search.set("page_size", String(params.page_size));
  const qs = search.toString();
  return qs ? `/api/clips?${qs}` : "/api/clips";
}

export async function fetchClips(
  params: FetchClipsParams = {},
  signal?: AbortSignal,
): Promise<ClipCrossListResponse> {
  return apiFetch<ClipCrossListResponse>(buildClipsQueryString(params), { signal });
}

export async function readyClip(clipId: string): Promise<ClipOut> {
  return apiFetch<ClipOut>(`/api/clips/${clipId}/ready`, { method: "POST" });
}

export async function rejectClip(clipId: string): Promise<ClipOut> {
  return apiFetch<ClipOut>(`/api/clips/${clipId}/reject`, { method: "POST" });
}

export async function restoreClip(clipId: string): Promise<ClipOut> {
  return apiFetch<ClipOut>(`/api/clips/${clipId}/restore`, { method: "POST" });
}

export async function renderClip(clipId: string): Promise<ClipOut> {
  return apiFetch<ClipOut>(`/api/clips/${clipId}/render`, { method: "POST" });
}

export async function bulkClips(
  clipIds: string[],
  action: BulkClipsAction,
): Promise<BulkActionResult> {
  return apiFetch<BulkActionResult>("/api/clips/bulk", {
    method: "POST",
    body: JSON.stringify({ ids: clipIds, action }),
  });
}

export async function rejectBelow(
  minScore: number,
  projectId?: string | null,
): Promise<RejectBelowResult> {
  const payload: components["schemas"]["RejectBelowIn"] = {
    min_score: minScore,
    ...(projectId ? { project_id: projectId } : {}),
  };
  return apiFetch<RejectBelowResult>("/api/clips/reject-below", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function updateClipHook(
  clipId: string,
  hookText: string,
): Promise<ClipWithStyleOut> {
  return apiFetch<ClipWithStyleOut>(`/api/clips/${clipId}`, {
    method: "PATCH",
    body: JSON.stringify({ hook_text: hookText }),
  });
}

export async function updatePlatformUpload(
  clipId: string,
  platform: PlatformName,
  uploaded: boolean,
): Promise<ClipOut> {
  return apiFetch<ClipOut>(`/api/clips/${clipId}/uploads`, {
    method: "PATCH",
    body: JSON.stringify({ platform, uploaded }),
  });
}

export function useClips(
  params: FetchClipsParams,
  options?: { refetchInterval?: number | false },
) {
  return useQuery({
    queryKey: CLIP_KEYS.list(params),
    queryFn: ({ signal }) => fetchClips(params, signal),
    refetchInterval: options?.refetchInterval,
  });
}

function useInvalidateClips() {
  const queryClient = useQueryClient();
  return () => {
    void queryClient.invalidateQueries({ queryKey: CLIP_KEYS.all });
    void queryClient.invalidateQueries({ queryKey: PROJECT_KEYS.all });
  };
}

export function useReadyClip() {
  const invalidate = useInvalidateClips();
  return useMutation({
    mutationFn: (clipId: string) => readyClip(clipId),
    onSuccess: invalidate,
  });
}

export function useRejectClip() {
  const invalidate = useInvalidateClips();
  return useMutation({
    mutationFn: (clipId: string) => rejectClip(clipId),
    onSuccess: invalidate,
  });
}

export function useRestoreClip() {
  const invalidate = useInvalidateClips();
  return useMutation({
    mutationFn: (clipId: string) => restoreClip(clipId),
    onSuccess: invalidate,
  });
}

export function useRenderClip() {
  const invalidate = useInvalidateClips();
  return useMutation({
    mutationFn: (clipId: string) => renderClip(clipId),
    onSuccess: invalidate,
  });
}

export function useBulkClips() {
  const invalidate = useInvalidateClips();
  return useMutation({
    mutationFn: ({ ids, action }: { ids: string[]; action: BulkClipsAction }) =>
      bulkClips(ids, action),
    onSuccess: invalidate,
  });
}

export function useRejectBelow() {
  const invalidate = useInvalidateClips();
  return useMutation({
    mutationFn: ({ minScore, projectId }: { minScore: number; projectId?: string | null }) =>
      rejectBelow(minScore, projectId),
    onSuccess: invalidate,
  });
}

export function useUpdateClipHook() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ clipId, hookText }: { clipId: string; hookText: string }) =>
      updateClipHook(clipId, hookText),
    onMutate: async ({ clipId, hookText }) => {
      await queryClient.cancelQueries({ queryKey: CLIP_KEYS.all });
      const entries = queryClient.getQueriesData<ClipCrossListResponse>({
        queryKey: ["clips", "list"],
      });
      const previousHooks = new Map<readonly unknown[], string>();
      for (const [key, data] of entries) {
        const match = data?.items.find((item) => item.id === clipId);
        if (match) {
          previousHooks.set(key, match.hook_text);
        }
      }
      queryClient.setQueriesData<ClipCrossListResponse>(
        { queryKey: ["clips", "list"] },
        (old) => {
          if (!old) return old;
          return {
            ...old,
            items: old.items.map((item) =>
              item.id === clipId ? { ...item, hook_text: hookText } : item,
            ),
          };
        },
      );
      return { previousHooks };
    },
    onError: (_err, vars, context) => {
      if (!context?.previousHooks) return;
      for (const [key, prevHook] of context.previousHooks.entries()) {
        queryClient.setQueryData<ClipCrossListResponse>(key, (old) => {
          if (!old) return old;
          return {
            ...old,
            items: old.items.map((item) =>
              item.id === vars.clipId ? { ...item, hook_text: prevHook } : item,
            ),
          };
        });
      }
    },
    onSuccess: (updated) => {
      queryClient.setQueriesData<ClipCrossListResponse>(
        { queryKey: ["clips", "list"] },
        (old) => {
          if (!old) return old;
          return {
            ...old,
            items: old.items.map((item) =>
              item.id === updated.id ? { ...item, hook_text: updated.hook_text } : item,
            ),
          };
        },
      );
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: PROJECT_KEYS.all });
      return queryClient.invalidateQueries({ queryKey: CLIP_KEYS.all });
    },
  });
}

export function useUpdatePlatformUpload() {
  const invalidate = useInvalidateClips();
  return useMutation({
    mutationFn: ({
      clipId,
      platform,
      uploaded,
    }: {
      clipId: string;
      platform: PlatformName;
      uploaded: boolean;
    }) => updatePlatformUpload(clipId, platform, uploaded),
    onSuccess: invalidate,
  });
}

/** V2 P-16: replace a clip's layout segments (review controls "Penuh" / "Wajah"). */
export function useUpdateClipLayout() {
  const invalidate = useInvalidateClips();
  return useMutation({
    mutationFn: ({ clipId, layoutSegments }: { clipId: string; layoutSegments: unknown[] }) =>
      apiFetch<ClipWithStyleOut>(`/api/clips/${clipId}`, {
        method: "PATCH",
        body: JSON.stringify({ layout_segments: layoutSegments }),
      }),
    onSuccess: invalidate,
  });
}
