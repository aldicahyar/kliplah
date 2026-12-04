import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiFetch } from "./client";
import type { components } from "./schema";

export type StorageReport = components["schemas"]["StorageReportOut"];
export type StorageSummary = components["schemas"]["StorageSummaryOut"];
export type StorageProject = components["schemas"]["StorageProjectOut"];
export type StorageOrphan = components["schemas"]["StorageOrphanOut"];
export type StorageLimits = components["schemas"]["StorageLimitsOut"];
export type StorageLimitsUpdate = components["schemas"]["StorageLimitsIn"];
export type CleanupResult = components["schemas"]["CleanupOut"];
export type ArchiveResult = components["schemas"]["ArchiveOut"];

export const STORAGE_KEYS = {
  all: ["storage"] as const,
  report: ["storage", "report"] as const,
  summary: ["storage", "summary"] as const,
};

const FIVE_MINUTES = 5 * 60_000;

export function useStorageReport() {
  return useQuery({
    queryKey: STORAGE_KEYS.report,
    queryFn: ({ signal }) => apiFetch<StorageReport>("/api/system/storage", { signal }),
    staleTime: 30_000,
  });
}

/** Light summary for the sidebar and the Project page; refreshed every 5 minutes. */
export function useStorageSummary() {
  return useQuery({
    queryKey: STORAGE_KEYS.summary,
    queryFn: ({ signal }) => apiFetch<StorageSummary>("/api/system/storage/summary", { signal }),
    staleTime: 60_000,
    refetchInterval: FIVE_MINUTES,
    retry: false,
  });
}

function useStorageMutation<TVars, TData>(fn: (vars: TVars) => Promise<TData>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: STORAGE_KEYS.all });
      void queryClient.invalidateQueries({ queryKey: ["projects"] });
    },
  });
}

export function useCleanupOrphans() {
  return useStorageMutation((names: string[]) =>
    apiFetch<CleanupResult>("/api/system/storage/cleanup-orphans", {
      method: "POST",
      body: JSON.stringify({ names }),
    }),
  );
}

export function useArchiveProject() {
  return useStorageMutation((projectId: string) =>
    apiFetch<ArchiveResult>(`/api/projects/${projectId}/archive`, { method: "POST" }),
  );
}

export function useUpdateStorageLimits() {
  return useStorageMutation((payload: StorageLimitsUpdate) =>
    apiFetch<StorageLimits>("/api/system/storage/limits", {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  );
}

const GB = 1024 ** 3;
const MB = 1024 ** 2;

/** `1,5 GB` with an Indonesian decimal comma. */
export function formatGb(bytes: number | null | undefined): string {
  return `${((bytes ?? 0) / GB).toFixed(1).replace(".", ",")} GB`;
}

/** Bytes as whole MB, or GB once it reaches 1 GB. */
export function formatSize(bytes: number): string {
  if (bytes >= GB) {
    return formatGb(bytes);
  }
  return `${Math.round(bytes / MB)} MB`;
}

export type RestoreEstimate = components["schemas"]["RestoreEstimateOut"];
export type RestoreResult = components["schemas"]["RestoreOut"];
export type RestoreCancelResult = components["schemas"]["RestoreCancelOut"];

/** Probe YouTube again for the download size; only runs while the restore dialog is open. */
export function useRestoreEstimate(projectId: string, enabled: boolean) {
  return useQuery({
    queryKey: ["storage", "restore-estimate", projectId],
    queryFn: ({ signal }) =>
      apiFetch<RestoreEstimate>(`/api/projects/${projectId}/restore-estimate`, { signal }),
    enabled,
    staleTime: 60_000,
    retry: false,
  });
}

export function useRestoreProject() {
  return useStorageMutation((projectId: string) =>
    apiFetch<RestoreResult>(`/api/projects/${projectId}/restore`, { method: "POST" }),
  );
}

export function useCancelRestore() {
  return useStorageMutation((projectId: string) =>
    apiFetch<RestoreCancelResult>(`/api/projects/${projectId}/restore/cancel`, { method: "POST" }),
  );
}
