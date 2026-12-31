import { useCallback } from "react";
import { type QueryClient, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useVersionDelete } from "../components/clipGroup/VersionDeleteProvider";
import type { ClipAudio } from "../editor/audio/clipAudio";
import type { ZoomEffect } from "../editor/videoEffects";
import { beforeClipWrite } from "../lib/clipWriteGate";
import { hideFromGroup, hideFromList } from "../lib/pendingVersion";
import { apiFetch } from "./client";
import { PROJECT_KEYS } from "./projects";
import type { components } from "./schema";
import { SYSTEM_KEYS, type StyleTemplate } from "./system";

export type ClipCrossItem = components["schemas"]["ClipCrossItemOut"];
export type ClipCrossListResponse = components["schemas"]["ClipCrossListOut"];
export type ClipCounts = components["schemas"]["ClipCountsOut"];
export type ClipOut = components["schemas"]["ClipOut"];
export type ClipWithStyleOut = components["schemas"]["ClipWithStyleOut"];
export type BulkClipsAction = components["schemas"]["BulkClipsIn"]["action"];
export type BulkActionResult = components["schemas"]["BulkActionOut"];
export type RejectBelowResult = components["schemas"]["RejectBelowOut"];
export type PlatformName = components["schemas"]["PlatformUploadPatchIn"]["platform"];
export type VoiceLoudnessOut = components["schemas"]["VoiceLoudnessOut"];

export interface ClipPiece {
  project_id: string;
  start: number;
  end: number;
  [key: string]: unknown;
}

export interface SubtitleWord {
  w: string;
  start: number;
  end: number;
  prob?: number | null;
  approx?: boolean;
}

export interface CaptionAnimation {
  mode: "none" | "word" | "active";
  type: string;
}

export interface InOutAnimation {
  in: string;
  out: string;
}

export interface SubtitleLine {
  id: number;
  start: number;
  end: number;
  text: string;
  edited?: boolean;
  source?: "whisper" | "youtube_manual" | "youtube_auto" | "translated";
  text_original?: string | null;
  speaker_emoji?: string | null;
  words?: SubtitleWord[];
  animation?: CaptionAnimation | null;
  /** Shared by the parts a style preset cut out of one line. */
  split_group?: number | null;
  /** Words that stand out in keyword mode; the key is missing when there are none. */
  marks?: components["schemas"]["TextMark"][];
  /** Text color of this line only; the key is missing when the line follows the style. */
  color?: string;
  [key: string]: unknown;
}

export type ClipPatch = Partial<{
  aspect: string;
  subtitles: SubtitleLine[];
  style_override: Record<string, unknown>;
  pieces: ClipPiece[];
  hook_text: string;
  hook_marks: components["schemas"]["TextMark"][];
  layout_segments: unknown[];
  overlays: unknown[];
  effects: ZoomEffect[];
  audio: ClipAudio;
  source_label_on: boolean;
  source_credit_on: boolean;
  cover: (components["schemas"]["ClassicCoverSpec"] | components["schemas"]["CardCoverSpec"]) | null;
  bumpers: components["schemas"]["Bumpers"] | null;
}>;

export type ClipCaptionsPatch = Partial<
  Record<PlatformName, Partial<{ title: string; caption: string; hashtags: string[] }>>
>;

export interface FetchClipsParams {
  status?: string | null;
  project_id?: string | null;
  min_score?: number | null;
  platform?: string | null;
  uploaded?: boolean | null;
  sort?: string;
  page?: number;
  page_size?: number;
  grouped?: boolean;
}

export const CLIP_KEYS = {
  all: ["clips"] as const,
  list: (params: FetchClipsParams) => ["clips", "list", params] as const,
  detail: (id: string) => ["clips", "detail", id] as const,
  voiceLoudness: (id: string, piecesKey: string) =>
    ["clips", "voice-loudness", id, piecesKey] as const,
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
  if (params.grouped === true) search.set("grouped", "true");
  const qs = search.toString();
  return qs ? `/api/clips?${qs}` : "/api/clips";
}

export async function fetchClips(
  params: FetchClipsParams = {},
  signal?: AbortSignal,
): Promise<ClipCrossListResponse> {
  return apiFetch<ClipCrossListResponse>(buildClipsQueryString(params), { signal });
}

export async function fetchClip(clipId: string, signal?: AbortSignal): Promise<ClipWithStyleOut> {
  return apiFetch<ClipWithStyleOut>(`/api/clips/${clipId}`, { signal });
}

function clipWrite<T>(path: string, init: RequestInit): Promise<T> {
  const pending = beforeClipWrite();
  if (pending) {
    return pending.then(() => apiFetch<T>(path, init));
  }
  return apiFetch<T>(path, init);
}

export async function patchClip(clipId: string, patch: ClipPatch): Promise<ClipWithStyleOut> {
  return clipWrite<ClipWithStyleOut>(`/api/clips/${clipId}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
}

export async function saveClipAsTemplate(clipId: string, name: string): Promise<StyleTemplate> {
  return clipWrite<StyleTemplate>(`/api/clips/${clipId}/save-as-template`, {
    method: "POST",
    body: JSON.stringify({ name }),
  });
}

export async function readyClip(clipId: string): Promise<ClipOut> {
  return clipWrite<ClipOut>(`/api/clips/${clipId}/ready`, { method: "POST" });
}

export async function rejectClip(clipId: string): Promise<ClipOut> {
  return clipWrite<ClipOut>(`/api/clips/${clipId}/reject`, { method: "POST" });
}

export async function restoreClip(clipId: string): Promise<ClipOut> {
  return clipWrite<ClipOut>(`/api/clips/${clipId}/restore`, { method: "POST" });
}

export async function renderClip(clipId: string): Promise<ClipOut> {
  return clipWrite<ClipOut>(`/api/clips/${clipId}/render`, { method: "POST" });
}

export async function deleteVersion(clipId: string): Promise<void> {
  return apiFetch<void>(`/api/clips/${clipId}`, {
    method: "DELETE",
    keepalive: true,
  });
}

export async function cancelClipRender(
  clipId: string,
): Promise<components["schemas"]["CancelRenderOut"]> {
  return apiFetch<components["schemas"]["CancelRenderOut"]>(
    `/api/clips/${clipId}/cancel-render`,
    { method: "POST" },
  );
}

export async function duplicateClip(
  clipId: string,
  aspect: string,
): Promise<ClipWithStyleOut> {
  return clipWrite<ClipWithStyleOut>(`/api/clips/${clipId}/duplicate`, {
    method: "POST",
    body: JSON.stringify({ aspect }),
  });
}

export async function bulkClips(
  clipIds: string[],
  action: BulkClipsAction,
): Promise<BulkActionResult> {
  return clipWrite<BulkActionResult>("/api/clips/bulk", {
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
  return clipWrite<RejectBelowResult>("/api/clips/reject-below", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function updateClipHook(
  clipId: string,
  hookText: string,
): Promise<ClipWithStyleOut> {
  return clipWrite<ClipWithStyleOut>(`/api/clips/${clipId}`, {
    method: "PATCH",
    body: JSON.stringify({ hook_text: hookText }),
  });
}

export async function updateClipPieces(
  clipId: string,
  pieces: ClipPiece[],
): Promise<ClipWithStyleOut> {
  return clipWrite<ClipWithStyleOut>(`/api/clips/${clipId}`, {
    method: "PATCH",
    body: JSON.stringify({ pieces }),
  });
}

export async function updateClipCaptions(
  clipId: string,
  captions: ClipCaptionsPatch,
): Promise<ClipWithStyleOut> {
  return clipWrite<ClipWithStyleOut>(`/api/clips/${clipId}`, {
    method: "PATCH",
    body: JSON.stringify({ captions }),
  });
}

export async function regenerateMaterials(clipId: string): Promise<ClipWithStyleOut> {
  return clipWrite<ClipWithStyleOut>(`/api/clips/${clipId}/materials`, {
    method: "POST",
  });
}

export type ClipPreview = {
  state: "running" | "ready" | "failed" | "cancelled";
  key: string;
  window_start: number;
  window_end: number;
  url?: string;
  progress?: number;
  message?: string | null;
};

export async function requestClipPreview(
  clipId: string,
  at: number,
  signal?: AbortSignal,
): Promise<ClipPreview> {
  return apiFetch<ClipPreview>(`/api/clips/${clipId}/preview`, {
    method: "POST",
    body: JSON.stringify({ at }),
    ...(signal ? { signal } : {}),
  });
}

export async function getClipPreviewStatus(
  clipId: string,
  key: string,
  signal?: AbortSignal,
): Promise<Pick<ClipPreview, "state" | "progress" | "message">> {
  return apiFetch<Pick<ClipPreview, "state" | "progress" | "message">>(
    `/api/clips/${clipId}/preview/${key}`,
    signal ? { signal } : undefined,
  );
}

function piecesDurationSec(pieces: { [key: string]: unknown }[]): number | null {
  if (!Array.isArray(pieces) || pieces.length === 0) return null;
  let total = 0;
  for (const p of pieces) {
    const start =
      typeof p.start === "number" ? p.start : typeof p.start_sec === "number" ? p.start_sec : null;
    const end =
      typeof p.end === "number" ? p.end : typeof p.end_sec === "number" ? p.end_sec : null;
    if (start === null || end === null) return null;
    total += Math.max(0, end - start);
  }
  return total;
}

export function replaceClipInLists(
  queryClient: QueryClient,
  clip: ClipWithStyleOut | ClipOut,
): void {
  const computedDuration = piecesDurationSec(clip.pieces);
  if ("effective_style" in clip) {
    queryClient.setQueryData<ClipWithStyleOut>(CLIP_KEYS.detail(clip.id), clip);
  } else {
    queryClient.setQueryData<ClipWithStyleOut>(CLIP_KEYS.detail(clip.id), (old) =>
      old ? { ...old, ...clip } : old,
    );
  }
  queryClient.setQueriesData<ClipCrossListResponse>(
    { queryKey: ["clips", "list"] },
    (old) => {
      if (!old) return old;
      return {
        ...old,
        items: old.items.map((item) => {
          if (item.id !== clip.id) return item;
          return {
            ...item,
            ...clip,
            platform_uploads: item.platform_uploads,
            duration_sec:
              "duration_sec" in clip && typeof clip.duration_sec === "number"
                ? clip.duration_sec
                : (computedDuration ?? item.duration_sec),
          };
        }),
      };
    },
  );
}

export function materialsPollInterval(
  items: ClipCrossItem[],
  fallback: number | false,
): number | false {
  const hasRunning = items.some((item) => item.materials_status === "running");
  if (!hasRunning) return fallback;
  if (fallback === false || fallback > 5000) return 5000;
  return fallback;
}

export async function updatePlatformUpload(
  clipId: string,
  platform: PlatformName,
  uploaded: boolean,
): Promise<ClipOut> {
  return clipWrite<ClipOut>(`/api/clips/${clipId}/uploads`, {
    method: "PATCH",
    body: JSON.stringify({ platform, uploaded }),
  });
}

export function useClip(
  clipId: string | undefined,
  options?: { refetchInterval?: number | false },
) {
  const { hiddenIds } = useVersionDelete();
  const select = useCallback((clip: ClipWithStyleOut) => hideFromGroup(clip, hiddenIds), [hiddenIds]);
  return useQuery({
    queryKey: CLIP_KEYS.detail(clipId ?? ""),
    queryFn: ({ signal }) => fetchClip(clipId!, signal),
    enabled: Boolean(clipId),
    refetchInterval: options?.refetchInterval,
    select,
  });
}

export function useSaveClipAsTemplate() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ clipId, name }: { clipId: string; name: string }) =>
      saveClipAsTemplate(clipId, name),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: SYSTEM_KEYS.styleTemplates });
    },
  });
}

export function useClips(
  params: FetchClipsParams,
  options?: {
    refetchInterval?:
      | number
      | false
      | ((data: ClipCrossListResponse | undefined) => number | false);
  },
) {
  const intervalOpt = options?.refetchInterval;
  const { hiddenIds } = useVersionDelete();
  const select = useCallback(
    (list: ClipCrossListResponse) => hideFromList(list, hiddenIds),
    [hiddenIds],
  );
  return useQuery({
    queryKey: CLIP_KEYS.list(params),
    queryFn: ({ signal }) => fetchClips(params, signal),
    refetchInterval:
      typeof intervalOpt === "function"
        ? (q) => intervalOpt(q.state.data)
        : intervalOpt,
    select,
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

export function useDuplicateClip() {
  const invalidate = useInvalidateClips();
  return useMutation({
    mutationFn: ({ clipId, aspect }: { clipId: string; aspect: string }) =>
      duplicateClip(clipId, aspect),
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
      replaceClipInLists(queryClient, updated);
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
      clipWrite<ClipWithStyleOut>(`/api/clips/${clipId}`, {
        method: "PATCH",
        body: JSON.stringify({ layout_segments: layoutSegments }),
      }),
    onSuccess: invalidate,
  });
}

export function useUpdateClipPieces() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ clipId, pieces }: { clipId: string; pieces: ClipPiece[] }) =>
      updateClipPieces(clipId, pieces),
    onSuccess: (updated) => {
      replaceClipInLists(queryClient, updated);
    },
  });
}

export function useUpdateClipCaptions() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ clipId, captions }: { clipId: string; captions: ClipCaptionsPatch }) =>
      updateClipCaptions(clipId, captions),
    onSuccess: (updated) => {
      replaceClipInLists(queryClient, updated);
    },
  });
}

export function useRegenerateMaterials() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (clipId: string) => regenerateMaterials(clipId),
    onSuccess: (updated) => {
      replaceClipInLists(queryClient, updated);
    },
  });
}

export async function fetchVoiceLoudness(
  clipId: string,
  signal?: AbortSignal,
): Promise<VoiceLoudnessOut> {
  return apiFetch<VoiceLoudnessOut>(`/api/clips/${encodeURIComponent(clipId)}/voice-loudness`, {
    signal,
  });
}

/** Measures fixed voice gain for the SAVED clip's pieces (never the unsaved draft `doc`). */
export function useVoiceLoudness(clip: ClipWithStyleOut | undefined) {
  const clipId = clip?.id ?? "";
  const piecesKey = clip
    ? (clip.pieces ?? [])
        .map(
          (p) =>
            `${String(p.project_id ?? clip.project_id ?? "")}:${String(p.start ?? p.start_sec ?? 0)}-${String(p.end ?? p.end_sec ?? 0)}`,
        )
        .join("|")
    : "";
  return useQuery({
    queryKey: CLIP_KEYS.voiceLoudness(clipId, piecesKey),
    queryFn: ({ signal }) => fetchVoiceLoudness(clipId, signal),
    enabled: Boolean(clipId && piecesKey),
    // Without this the voice jumps to full volume while a trimmed clip is measured again.
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[2] === clipId ? previous : undefined,
    staleTime: Infinity,
    retry: false,
  });
}
