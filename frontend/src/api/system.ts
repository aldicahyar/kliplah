import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiFetch, apiUpload } from "./client";
import type { components } from "./schema";

export type AssetOut = components["schemas"]["AssetOut"];
export type UploadedAsset = AssetOut;

export function uploadAsset(
  file: File,
  type: "logo" | "image" | "music" | "sfx" | "video" = "logo",
): Promise<AssetOut> {
  const formData = new FormData();
  formData.append("file", file);
  if (type !== "logo") {
    formData.append("type", type);
  }
  return apiUpload<AssetOut>("/api/assets", formData);
}

export async function listAudioAssets(
  kind: "music" | "sfx",
  signal?: AbortSignal,
  includeHidden = false,
): Promise<AssetOut[]> {
  const qs = includeHidden ? `?type=${kind}&include_hidden=1` : `?type=${kind}`;
  const res = await apiFetch<{ assets?: AssetOut[] }>(`/api/assets${qs}`, { signal });
  return res.assets ?? [];
}

export async function listImageAssets(
  signal?: AbortSignal,
  includeHidden = false,
): Promise<AssetOut[]> {
  const qs = includeHidden ? "?type=image&include_hidden=1" : "?type=image";
  const res = await apiFetch<{ assets?: AssetOut[] }>(`/api/assets${qs}`, { signal });
  return res.assets ?? [];
}

/** Videos for intros and outros, with the hidden ones: a clip may still use those. */
async function listVideoAssets(signal?: AbortSignal): Promise<AssetOut[]> {
  const res = await apiFetch<{ assets?: AssetOut[] }>("/api/assets?type=video&include_hidden=1", { signal });
  return res.assets ?? [];
}

export async function hideAsset(id: string): Promise<void> {
  await apiFetch<void>(`/api/assets/${encodeURIComponent(id)}`, { method: "DELETE" });
}

/** URL for an uploaded asset file, including hidden assets still referenced by a clip. */
export function assetFileUrl(assetId: string): string {
  return `/api/assets/${encodeURIComponent(assetId)}/file`;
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
export type EmojiItem = components["schemas"]["EmojiItemOut"];
export type SfxItemOut = components["schemas"]["SfxItemOut"];
export type StylePreset = components["schemas"]["StylePresetOut"];

export const SYSTEM_KEYS = {
  health: ["system", "health"] as const,
  profiles: ["system", "profiles"] as const,
  languages: ["system", "languages"] as const,
  styleTemplates: ["styles"] as const,
  fonts: ["system", "fonts"] as const,
  stylePresets: ["system", "style-presets"] as const,
  emoji: ["system", "emoji"] as const,
  sfx: ["system", "sfx"] as const,
  audioAssets: (kind: "music" | "sfx", includeHidden = false) =>
    includeHidden
      ? (["system", "assets", kind, "all"] as const)
      : (["system", "assets", kind] as const),
  imageAssets: ["system", "assets", "image"] as const,
  imageAssetsAll: ["system", "assets", "image", "all"] as const,
  videoAssets: ["system", "assets", "video"] as const,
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

/** Built-in presets only change with the app itself, so one fetch is enough. */
export function useStylePresets() {
  return useQuery({
    queryKey: SYSTEM_KEYS.stylePresets,
    queryFn: async ({ signal }) => {
      const res = await apiFetch<{ presets?: StylePreset[] }>("/api/system/style-presets", {
        signal,
      });
      return res.presets ?? [];
    },
    staleTime: Infinity,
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

export async function listEmoji(signal?: AbortSignal): Promise<EmojiItem[]> {
  const res = await apiFetch<{ emoji?: EmojiItem[] }>("/api/system/emoji", { signal });
  return res.emoji ?? [];
}

export function useEmoji() {
  return useQuery({
    queryKey: SYSTEM_KEYS.emoji,
    queryFn: ({ signal }) => listEmoji(signal),
    staleTime: 5 * 60_000,
  });
}

export function useImageAssets(enabled = true, includeHidden = false) {
  return useQuery({
    queryKey: includeHidden ? SYSTEM_KEYS.imageAssetsAll : SYSTEM_KEYS.imageAssets,
    queryFn: ({ signal }) => listImageAssets(signal, includeHidden),
    staleTime: 60_000,
    enabled,
  });
}

export function useVideoAssets(enabled = true) {
  return useQuery({
    queryKey: SYSTEM_KEYS.videoAssets,
    queryFn: ({ signal }) => listVideoAssets(signal),
    staleTime: 60_000,
    enabled,
  });
}

export async function listBuiltinSfx(signal?: AbortSignal): Promise<SfxItemOut[]> {
  const res = await apiFetch<{ sfx?: SfxItemOut[] }>("/api/system/sfx", { signal });
  return res.sfx ?? [];
}

export function useBuiltinSfx(enabled = true) {
  return useQuery({
    queryKey: SYSTEM_KEYS.sfx,
    queryFn: ({ signal }) => listBuiltinSfx(signal),
    staleTime: 5 * 60_000,
    enabled,
  });
}

export function useAudioAssets(
  kind: "music" | "sfx",
  enabled = true,
  includeHidden = false,
) {
  return useQuery({
    queryKey: SYSTEM_KEYS.audioAssets(kind, includeHidden),
    queryFn: ({ signal }) => listAudioAssets(kind, signal, includeHidden),
    staleTime: 60_000,
    enabled,
  });
}
