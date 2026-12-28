import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, apiFetch } from "./client";
import type { components } from "./schema";

export type UserStylePreset = components["schemas"]["UserStylePresetOut"];
export type UserStylePresetsResponse = components["schemas"]["UserStylePresetsOut"];

export const USER_PRESETS_KEY = ["style-presets"] as const;

export interface CreateUserPresetInput {
  name: string;
  style: Record<string, unknown>;
}

export interface UpdateUserPresetInput {
  id: string;
  name?: string;
  style?: Record<string, unknown>;
}

/** True when the server no longer has the preset, e.g. after it was deleted in another tab. */
export function isPresetGone(err: unknown): err is ApiError {
  return err instanceof ApiError && err.code === "NOT_FOUND";
}

export function useUserStylePresets() {
  return useQuery({
    queryKey: USER_PRESETS_KEY,
    queryFn: async ({ signal }) => {
      const res = await apiFetch<UserStylePresetsResponse>("/api/style-presets", { signal });
      return res.presets ?? [];
    },
    staleTime: 60_000,
  });
}

export function useCreateUserPreset() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: CreateUserPresetInput) =>
      apiFetch<UserStylePreset>("/api/style-presets", {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: USER_PRESETS_KEY }),
  });
}

export function useUpdateUserPreset() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, name, style }: UpdateUserPresetInput) => {
      const body: Record<string, unknown> = {};
      if (name !== undefined) body.name = name;
      if (style !== undefined) body.style = style;
      return apiFetch<UserStylePreset>(`/api/style-presets/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body: JSON.stringify(body),
      });
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: USER_PRESETS_KEY }),
  });
}

export function useDeleteUserPreset() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      apiFetch<void>(`/api/style-presets/${encodeURIComponent(id)}`, {
        method: "DELETE",
      }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: USER_PRESETS_KEY }),
  });
}
