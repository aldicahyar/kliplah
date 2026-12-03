import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiFetch, apiText, apiUpload } from "./client";
import type { components } from "./schema";

export type ProjectSummary = components["schemas"]["ProjectSummaryOut"];
export type ProjectDetail = components["schemas"]["ProjectDetailOut"];
export type ProjectCreated = components["schemas"]["ProjectCreatedOut"];
export type ProjectCreateInput = components["schemas"]["ProjectCreate"];
export type ProbeInput = components["schemas"]["ProbeRequest"];
export type ProbeResult = components["schemas"]["ProbeOut"];
export type MomentsPart = components["schemas"]["MomentsPartOut"];
export type MomentsImportResult = components["schemas"]["MomentsImportOut"];
export type Job = components["schemas"]["JobOut"];

export const PROJECT_KEYS = {
  all: ["projects"] as const,
  detail: (projectId: string) => ["projects", projectId] as const,
  momentsExport: (projectId: string) => ["projects", projectId, "moments-export"] as const,
  clips: (projectId: string) => ["projects", projectId, "clips"] as const,
};

export function useProjects(options?: { refetchInterval?: number | false }) {
  return useQuery({
    queryKey: PROJECT_KEYS.all,
    queryFn: ({ signal }) => apiFetch<ProjectSummary[]>("/api/projects", { signal }),
    refetchInterval: options?.refetchInterval ?? 2000,
  });
}

export function useProjectDetail(
  projectId: string | undefined,
  options?: { refetchInterval?: number | false },
) {
  return useQuery({
    queryKey: PROJECT_KEYS.detail(projectId ?? ""),
    queryFn: ({ signal }) => apiFetch<ProjectDetail>(`/api/projects/${projectId}`, { signal }),
    enabled: Boolean(projectId),
    refetchInterval: options?.refetchInterval,
  });
}

export function useProbeProject() {
  return useMutation({
    mutationFn: (input: ProbeInput) =>
      apiFetch<ProbeResult>("/api/projects/probe", {
        method: "POST",
        body: JSON.stringify(input),
      }),
  });
}

export function useCreateProject() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: ProjectCreateInput) =>
      apiFetch<ProjectCreated>("/api/projects", {
        method: "POST",
        body: JSON.stringify(input),
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: PROJECT_KEYS.all });
    },
  });
}

export function useUploadProject() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (formData: FormData) => apiUpload<ProjectCreated>("/api/projects/upload", formData),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: PROJECT_KEYS.all });
    },
  });
}

export function useRetryProject() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (projectId: string) =>
      apiFetch<ProjectCreated>(`/api/projects/${projectId}/retry`, {
        method: "POST",
      }),
    onSuccess: (_data, projectId) => {
      void queryClient.invalidateQueries({ queryKey: PROJECT_KEYS.all });
      void queryClient.invalidateQueries({ queryKey: PROJECT_KEYS.detail(projectId) });
    },
  });
}

export function useDeleteProject() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (projectId: string) =>
      apiFetch<void>(`/api/projects/${projectId}`, {
        method: "DELETE",
      }),
    onSuccess: (_data, projectId) => {
      void queryClient.invalidateQueries({ queryKey: PROJECT_KEYS.all });
      void queryClient.removeQueries({ queryKey: PROJECT_KEYS.detail(projectId) });
    },
  });
}

export function useMomentsExport(projectId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: PROJECT_KEYS.momentsExport(projectId ?? ""),
    queryFn: ({ signal }) =>
      apiFetch<MomentsPart[]>(`/api/projects/${projectId}/moments-export`, { signal }),
    enabled: Boolean(projectId) && enabled,
  });
}

export function useMomentsImport(projectId: string) {
  return useMutation({
    mutationFn: ({ part = 1, text }: { part?: number; text: string }) =>
      apiText<MomentsImportResult>(`/api/projects/${projectId}/moments-import?part=${part}`, text),
  });
}

export function useMomentsFinish(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ allowMissing = false }: { allowMissing?: boolean } = {}) =>
      apiFetch<Job>(
        `/api/projects/${projectId}/moments-finish?allow_missing=${allowMissing ? "true" : "false"}`,
        { method: "POST" },
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: PROJECT_KEYS.all });
      void queryClient.invalidateQueries({ queryKey: PROJECT_KEYS.detail(projectId) });
      void queryClient.invalidateQueries({ queryKey: PROJECT_KEYS.clips(projectId) });
    },
  });
}
