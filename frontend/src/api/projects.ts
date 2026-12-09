import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ProjectTranscript } from "../lib/clipPreview";
import { apiFetch, apiText, apiUpload } from "./client";
import type { components } from "./schema";

export type ProjectSummary = components["schemas"]["ProjectSummaryOut"];
export type ProjectDetail = components["schemas"]["ProjectDetailOut"];
export type ProjectCreated = components["schemas"]["ProjectCreatedOut"];
export type ProjectCreateInput = components["schemas"]["ProjectCreate"];
export type ProbeInput = components["schemas"]["ProbeRequest"];
export type ProbeResult = components["schemas"]["ProbeOut"];
export type ProbeResolutionOption = components["schemas"]["ProbeResolutionOut"];
export type LocalProbeResult = components["schemas"]["LocalProbeOut"];
export type MomentsPart = components["schemas"]["MomentsPartOut"];
export type MomentsImportResult = components["schemas"]["MomentsImportOut"];
export type ClipBoundsPatchInput = components["schemas"]["ClipBoundsPatchIn"];
export type ReanalyzeMomentsResult = components["schemas"]["ReanalyzeMomentsOut"];
export type ApplyFrameModeResult = components["schemas"]["ApplyFrameModeOut"];
export type Job = components["schemas"]["JobOut"];
export type CurrentStep = components["schemas"]["CurrentStepOut"];
export type JobStep = components["schemas"]["JobStepOut"];
export type StageSteps = components["schemas"]["StageStepsOut"];
export type ProjectSteps = components["schemas"]["ProjectStepsOut"];

export const PROJECT_KEYS = {
  all: ["projects"] as const,
  detail: (projectId: string) => ["projects", projectId] as const,
  momentsExport: (projectId: string) => ["projects", projectId, "moments-export"] as const,
  clips: (projectId: string) => ["projects", projectId, "clips"] as const,
  transcript: (projectId: string) => ["projects", projectId, "transcript"] as const,
  steps: (projectId: string, stage?: string | null) =>
    ["projects", projectId, "steps", stage ?? "all"] as const,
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

/** Fetch persisted `job_step` rows for one stage (or all stages) of a project; polls every 2s while `opts.live` is true. */
export function useProjectSteps(
  projectId: string,
  stage: string | null,
  opts: { live: boolean },
) {
  return useQuery({
    queryKey: PROJECT_KEYS.steps(projectId, stage),
    queryFn: ({ signal }) =>
      apiFetch<ProjectSteps>(
        `/api/projects/${projectId}/steps?stage=${encodeURIComponent(stage ?? "")}`,
        { signal },
      ),
    enabled: Boolean(projectId) && Boolean(stage),
    refetchInterval: opts.live ? 2000 : false,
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

export type FocusSource =
  | "transkrip_manual"
  | "transkrip_otomatis"
  | "transkrip_terjemahan_youtube"
  | "bab"
  | "deskripsi"
  | "judul"
  | "kosong";

export const FOCUS_SOURCE_NOTE: Record<Exclude<FocusSource, "kosong">, string> = {
  transkrip_manual: "Dari subtitel video",
  transkrip_otomatis: "Dari subtitel otomatis; ejaan bisa meleset",
  transkrip_terjemahan_youtube: "Dari subtitel terjemahan YouTube; ejaan bisa meleset",
  bab: "Dari bab video",
  deskripsi: "Dari deskripsi video",
  judul: "Dari judul video",
};

export interface SuggestFocusInput {
  url?: string | null;
  title: string;
  description?: string | null;
  chapters?: Array<Record<string, unknown>>;
  subtitles?: Record<string, string[]> | null;
  content_type?: string;
  language?: string | null;
}

export interface SuggestFocusResult {
  suggestions: string[];
  source: FocusSource;
  needs_translation: boolean;
  language: string | null;
}

export function useSuggestFocus() {
  return useMutation({
    mutationFn: (input: SuggestFocusInput) =>
      apiFetch<SuggestFocusResult>("/api/projects/suggest-focus", {
        method: "POST",
        body: JSON.stringify(input),
      }),
  });
}

export interface TranslateFocusInput {
  suggestions: string[];
  language: string;
}

export interface TranslateFocusResult {
  suggestions: string[];
  translated: boolean;
}

export function useTranslateFocus() {
  return useMutation({
    mutationFn: (input: TranslateFocusInput) =>
      apiFetch<TranslateFocusResult>("/api/projects/suggest-focus/translate", {
        method: "POST",
        body: JSON.stringify(input),
      }),
  });
}

export function useProbeLocalFile() {
  return useMutation({
    mutationFn: (file: File) => {
      const formData = new FormData();
      formData.append("file", file);
      return apiUpload<LocalProbeResult>("/api/projects/probe-file", formData);
    },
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

export function useProjectTranscript(projectId: string | null | undefined, enabled: boolean) {
  return useQuery({
    queryKey: PROJECT_KEYS.transcript(projectId ?? ""),
    queryFn: ({ signal }) =>
      apiFetch<ProjectTranscript>(`/api/projects/${projectId}/transcript`, { signal }),
    enabled: Boolean(projectId) && enabled,
    staleTime: 5 * 60 * 1000,
  });
}

export function useUpdateClipBounds() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      projectId,
      min_clip_sec,
      max_clip_sec,
    }: ClipBoundsPatchInput & { projectId: string }) =>
      apiFetch<components["schemas"]["ProjectOut"]>(
        `/api/projects/${projectId}/clip-bounds`,
        {
          method: "PATCH",
          body: JSON.stringify({ min_clip_sec, max_clip_sec }),
        },
      ),
    onSuccess: (_data, variables) =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: PROJECT_KEYS.all }),
        queryClient.invalidateQueries({ queryKey: PROJECT_KEYS.detail(variables.projectId) }),
      ]),
  });
}

/** V3 item 5: re-lay every unrendered clip with a frame mode now, without a new AI analysis. */
export function useApplyFrameMode() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ projectId, frameMode }: { projectId: string; frameMode: string }) =>
      apiFetch<ApplyFrameModeResult>(`/api/projects/${projectId}/apply-frame-mode`, {
        method: "POST",
        body: JSON.stringify({ frame_mode: frameMode }),
      }),
    onSuccess: (_data, { projectId }) =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: PROJECT_KEYS.all }),
        queryClient.invalidateQueries({ queryKey: PROJECT_KEYS.detail(projectId) }),
        queryClient.invalidateQueries({ queryKey: ["clips"] }),
      ]),
  });
}

export function useReanalyzeMoments() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (arg: string | { projectId: string; frameMode?: string }) => {
      const projectId = typeof arg === "string" ? arg : arg.projectId;
      const frameMode = typeof arg === "string" ? undefined : arg.frameMode;
      return apiFetch<ReanalyzeMomentsResult>(`/api/projects/${projectId}/reanalyze-moments`, {
        method: "POST",
        body: frameMode ? JSON.stringify({ frame_mode: frameMode }) : undefined,
      });
    },
    onSuccess: (_data, arg) => {
      const projectId = typeof arg === "string" ? arg : arg.projectId;
      return Promise.all([
        queryClient.invalidateQueries({ queryKey: PROJECT_KEYS.all }),
        queryClient.invalidateQueries({ queryKey: PROJECT_KEYS.detail(projectId) }),
        queryClient.invalidateQueries({ queryKey: ["clips"] }),
      ]);
    },
  });
}

export type ProjectCancelResult = components["schemas"]["ProjectCancelOut"];

export function useCancelProject() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (projectId: string) =>
      apiFetch<ProjectCancelResult>(`/api/projects/${projectId}/cancel`, {
        method: "POST",
      }),
    onSettled: (_data, _err, projectId) =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: PROJECT_KEYS.all }),
        queryClient.invalidateQueries({ queryKey: PROJECT_KEYS.detail(projectId) }),
      ]),
  });
}

export type BurnedSubtitles = components["schemas"]["BurnedSubtitlesOut"];

/** V2 P-17: whether the source already shows subtitles in its lower part (checked once, cached by the API). */
export function useBurnedSubtitles(projectId: string | null | undefined, enabled: boolean) {
  return useQuery({
    queryKey: ["projects", projectId ?? "", "burned-subtitles"] as const,
    queryFn: ({ signal }) =>
      apiFetch<BurnedSubtitles>(`/api/projects/${projectId}/burned-subtitles`, { signal }),
    enabled: enabled && Boolean(projectId),
    staleTime: Infinity,
    retry: false,
  });
}

/** V2 P-17: move the project's subtitles up (bottom offset in px of the 1920 px tall frame). */
export function useSetSubtitleOffset() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ projectId, offsetY }: { projectId: string; offsetY: number }) =>
      apiFetch<unknown>(`/api/projects/${projectId}`, {
        method: "PATCH",
        body: JSON.stringify({ style: { subtitle: { position: { offset_y: offsetY } } } }),
      }),
    onSuccess: (_data, { projectId }) =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: PROJECT_KEYS.all }),
        queryClient.invalidateQueries({ queryKey: ["projects", projectId, "burned-subtitles"] }),
        queryClient.invalidateQueries({ queryKey: ["clips"] }),
      ]),
  });
}
