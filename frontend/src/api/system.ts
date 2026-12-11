import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiFetch, apiUpload } from "./client";
import type { components } from "./schema";

export interface UploadedAsset {
  id: string;
  type: string;
  url: string;
}

export function uploadAsset(file: File): Promise<UploadedAsset> {
  const formData = new FormData();
  formData.append("file", file);
  return apiUpload<UploadedAsset>("/api/assets", formData);
}

export type HealthStatus = components["schemas"]["HealthOut"];
export type ProfileInfo = components["schemas"]["ProfileItemOut"];
export type LanguageItem = components["schemas"]["LanguageItemOut"];
export type LanguagesResponse = components["schemas"]["LanguagesOut"];
export type StyleTemplate = components["schemas"]["StyleTemplateOut"];
export type RenderQueueStatus = components["schemas"]["RenderQueueStatusOut"];
export type SystemSettings = components["schemas"]["SettingsOut"];
export type SystemSettingsUpdate = Partial<
  Pick<
    SystemSettings,
    | "moment_source"
    | "max_clips"
    | "content_type"
    | "cookies_browser"
    | "encode_threads"
    | "default_download_height"
    | "range_max_height"
    | "whisper_model"
  >
> &
  Record<string, unknown>;
export type AiProviderStatus = components["schemas"]["AiProviderStatusOut"];
export type AiProvidersResponse = components["schemas"]["AiProvidersOut"];
export type AiRoutingUpdate = components["schemas"]["AiRoutingIn"];
export type PlatformLimitEntry = components["schemas"]["PlatformLimitEntryOut"];
export type PlatformLimitEntryInput = components["schemas"]["PlatformLimitEntryIn"];
export type PlatformLimits = components["schemas"]["PlatformLimitsOut"];
export type PlatformLimitsUpdate = components["schemas"]["PlatformLimitsIn"];
export type StageRate = components["schemas"]["StageRateOut"];
export type StageRatesResponse = components["schemas"]["StageRatesOut"];

export const SYSTEM_KEYS = {
  health: ["system", "health"] as const,
  profiles: ["system", "profiles"] as const,
  languages: ["system", "languages"] as const,
  styleTemplates: ["styles"] as const,
  fonts: ["system", "fonts"] as const,
  renderQueue: ["system", "render-queue"] as const,
  settings: ["system", "settings"] as const,
  aiProviders: ["system", "ai-providers"] as const,
  platformLimits: ["system", "platform-limits"] as const,
  stageRates: ["system", "stage-rates"] as const,
};

export async function fetchSettings(signal?: AbortSignal): Promise<SystemSettings> {
  return apiFetch<SystemSettings>("/api/system/settings", { signal });
}

export async function updateSettings(payload: SystemSettingsUpdate): Promise<SystemSettings> {
  return apiFetch<SystemSettings>("/api/system/settings", {
    method: "PUT",
    body: JSON.stringify(payload),
  });
}

export async function fetchAiProviders(signal?: AbortSignal): Promise<AiProvidersResponse> {
  return apiFetch<AiProvidersResponse>("/api/system/ai-providers", { signal });
}

export async function updateAiProviders(payload: AiRoutingUpdate): Promise<AiProvidersResponse> {
  return apiFetch<AiProvidersResponse>("/api/system/ai-providers", {
    method: "PUT",
    body: JSON.stringify(payload),
  });
}

export async function fetchPlatformLimits(signal?: AbortSignal): Promise<PlatformLimits> {
  return apiFetch<PlatformLimits>("/api/system/platform-limits", { signal });
}

export async function updatePlatformLimits(payload: PlatformLimitsUpdate): Promise<PlatformLimits> {
  return apiFetch<PlatformLimits>("/api/system/platform-limits", {
    method: "PUT",
    body: JSON.stringify(payload),
  });
}

export async function fetchRenderQueue(signal?: AbortSignal): Promise<RenderQueueStatus> {
  return apiFetch<RenderQueueStatus>("/api/system/render-queue", { signal });
}

export async function pauseRenderQueue(): Promise<RenderQueueStatus> {
  return apiFetch<RenderQueueStatus>("/api/system/render-queue/pause", {
    method: "POST",
  });
}

export async function resumeRenderQueue(): Promise<RenderQueueStatus> {
  return apiFetch<RenderQueueStatus>("/api/system/render-queue/resume", {
    method: "POST",
  });
}

export function useHealth() {
  return useQuery({
    queryKey: SYSTEM_KEYS.health,
    queryFn: ({ signal }) => apiFetch<HealthStatus>("/api/system/health", { signal }),
    staleTime: 30_000,
    retry: false,
  });
}

export function useProfiles() {
  return useQuery({
    queryKey: SYSTEM_KEYS.profiles,
    queryFn: ({ signal }) => apiFetch<Record<string, ProfileInfo>>("/api/system/profiles", { signal }),
    staleTime: 60_000,
  });
}

export function useLanguages() {
  return useQuery({
    queryKey: SYSTEM_KEYS.languages,
    queryFn: ({ signal }) => apiFetch<LanguagesResponse>("/api/system/languages", { signal }),
    staleTime: 60_000,
  });
}

export interface FontOption {
  family: string;
  file: string;
  fallback?: boolean;
  file_url: string;
  ass_em_scale?: number;
}

export function useFonts() {
  return useQuery({
    queryKey: SYSTEM_KEYS.fonts,
    queryFn: async ({ signal }) => {
      const res = await apiFetch<{ fonts?: FontOption[] } | FontOption[]>("/api/system/fonts", {
        signal,
      });
      return Array.isArray(res) ? res : (res.fonts ?? []);
    },
    staleTime: 5 * 60_000,
  });
}

export function useStyleTemplates() {
  return useQuery({
    queryKey: SYSTEM_KEYS.styleTemplates,
    queryFn: ({ signal }) => apiFetch<StyleTemplate[]>("/api/style-templates", { signal }),
    staleTime: 60_000,
  });
}

export function useRenderQueue(options?: { refetchInterval?: number | false }) {
  return useQuery({
    queryKey: SYSTEM_KEYS.renderQueue,
    queryFn: ({ signal }) => fetchRenderQueue(signal),
    refetchInterval: options?.refetchInterval ?? 3000,
  });
}

export function usePauseRenderQueue() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => pauseRenderQueue(),
    onSuccess: (data) => {
      queryClient.setQueryData(SYSTEM_KEYS.renderQueue, data);
    },
  });
}

export function useResumeRenderQueue() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => resumeRenderQueue(),
    onSuccess: (data) => {
      queryClient.setQueryData(SYSTEM_KEYS.renderQueue, data);
    },
  });
}

export function useSystemSettings() {
  return useQuery({
    queryKey: SYSTEM_KEYS.settings,
    queryFn: ({ signal }) => fetchSettings(signal),
    staleTime: 30_000,
  });
}

export function useUpdateSystemSettings() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: SystemSettingsUpdate) => updateSettings(payload),
    onSuccess: (data) => {
      queryClient.setQueryData(SYSTEM_KEYS.settings, data);
      void queryClient.invalidateQueries({ queryKey: SYSTEM_KEYS.settings });
      void queryClient.invalidateQueries({ queryKey: SYSTEM_KEYS.health });
    },
  });
}

export function useAiProviders() {
  return useQuery({
    queryKey: SYSTEM_KEYS.aiProviders,
    queryFn: ({ signal }) => fetchAiProviders(signal),
    staleTime: 30_000,
  });
}

export function useUpdateAiProviders() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: AiRoutingUpdate) => updateAiProviders(payload),
    onSuccess: (data) => {
      queryClient.setQueryData(SYSTEM_KEYS.aiProviders, data);
      void queryClient.invalidateQueries({ queryKey: SYSTEM_KEYS.aiProviders });
    },
  });
}

export function usePlatformLimits() {
  return useQuery({
    queryKey: SYSTEM_KEYS.platformLimits,
    queryFn: ({ signal }) => fetchPlatformLimits(signal),
    staleTime: 30_000,
  });
}

export function useUpdatePlatformLimits() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: PlatformLimitsUpdate) => updatePlatformLimits(payload),
    onSuccess: (data) => {
      queryClient.setQueryData(SYSTEM_KEYS.platformLimits, data);
      void queryClient.invalidateQueries({ queryKey: SYSTEM_KEYS.platformLimits });
    },
  });
}

export function useStageRates() {
  return useQuery({
    queryKey: SYSTEM_KEYS.stageRates,
    queryFn: ({ signal }) => apiFetch<StageRatesResponse>("/api/system/stage-rates", { signal }),
    staleTime: 30_000,
  });
}
