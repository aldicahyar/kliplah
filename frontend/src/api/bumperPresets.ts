import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { BumperPosition, BumperSpec } from "../editor/bumper/bumperDoc";
import { ApiError, apiFetch } from "./client";
import type { components } from "./schema";

export type SavedBumperPreset = components["schemas"]["BumperPresetOut"];
type SavedBumperPresets = components["schemas"]["BumperPresetsOut"];

const PATH = "/api/bumper-presets";
const KEY = ["bumper-presets"] as const;
const STALE_MS = 60_000;

export interface NewSavedBumper {
  name: string;
  position: BumperPosition;
  bumper: BumperSpec;
}

export interface SavedBumperChange {
  id: string;
  name?: string;
  bumper?: BumperSpec;
}

/** True when the server no longer has it, as after it was deleted in another tab. */
export function isSavedBumperGone(error: unknown): error is ApiError {
  return error instanceof ApiError && error.code === "NOT_FOUND";
}

export function useSavedBumpers() {
  return useQuery({
    queryKey: KEY,
    queryFn: async ({ signal }) => (await apiFetch<SavedBumperPresets>(PATH, { signal })).presets ?? [],
    staleTime: STALE_MS,
  });
}

/** Also after a failure, which may mean that the list on screen is old. */
function useReload() {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: KEY });
}

export function useCreateSavedBumper() {
  return useMutation({
    mutationFn: (bumper: NewSavedBumper) =>
      apiFetch<SavedBumperPreset>(PATH, { method: "POST", body: JSON.stringify(bumper) }),
    onSettled: useReload(),
  });
}

export function useUpdateSavedBumper() {
  return useMutation({
    mutationFn: ({ id, ...change }: SavedBumperChange) =>
      apiFetch<SavedBumperPreset>(`${PATH}/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(change) }),
    onSettled: useReload(),
  });
}

export function useDeleteSavedBumper() {
  return useMutation({
    mutationFn: (id: string) => apiFetch<void>(`${PATH}/${encodeURIComponent(id)}`, { method: "DELETE" }),
    onSettled: useReload(),
  });
}
