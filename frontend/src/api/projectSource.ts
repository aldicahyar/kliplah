import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiFetch } from "./client";
import { PROJECT_KEYS, type ProjectDetail } from "./projects";
import type { components } from "./schema";

export type SourceInfo = components["schemas"]["SourceInfoOut"];
export type SourceName = components["schemas"]["SourceNameOut"];
export type SourceLabelPreset = components["schemas"]["SourceLabelPresetOut"];
type Project = components["schemas"]["ProjectOut"];

export interface SourcePatch {
  source_platform?: SourceInfo["platform"];
  source_name?: string | null;
}

const SOURCE_KEYS = {
  names: ["source-names"] as const,
  presets: ["system", "source-label-presets"] as const,
};

/** Changes the name or platform of a project's source; every clip of the project shows it at once. */
export function useSaveProjectSource(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    // One at a time, so an older answer never lands on top of a newer one.
    scope: { id: `project-source-${projectId}` },
    mutationFn: (patch: SourcePatch) =>
      apiFetch<Project>(`/api/projects/${projectId}`, { method: "PATCH", body: JSON.stringify(patch) }),
    onSuccess: (project) => {
      queryClient.setQueryData<ProjectDetail>(PROJECT_KEYS.detail(projectId), (prev) =>
        prev ? { ...prev, project } : prev,
      );
      void queryClient.invalidateQueries({ queryKey: PROJECT_KEYS.all, exact: true });
      void queryClient.invalidateQueries({ queryKey: PROJECT_KEYS.clips(projectId) });
      void queryClient.invalidateQueries({ queryKey: ["clips", "list"] });
      void queryClient.invalidateQueries({ queryKey: ["clips", "detail"] });
      void queryClient.invalidateQueries({ queryKey: SOURCE_KEYS.names });
    },
  });
}

export function useSourceNames(enabled: boolean) {
  return useQuery({
    queryKey: SOURCE_KEYS.names,
    queryFn: async ({ signal }) =>
      (await apiFetch<{ names?: SourceName[] }>("/api/projects/source-names", { signal })).names ?? [],
    enabled,
  });
}

/** Built-in presets only change with the app itself, so one fetch is enough. */
export function useSourceLabelPresets() {
  return useQuery({
    queryKey: SOURCE_KEYS.presets,
    queryFn: async ({ signal }) =>
      (await apiFetch<{ presets?: SourceLabelPreset[] }>("/api/system/source-label-presets", { signal })).presets ?? [],
    staleTime: Infinity,
  });
}
