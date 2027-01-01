import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ClipPiece } from "./clips";
import { apiFetch } from "./client";
import { POLL_MS, RETRY_MS } from "./cover";
import type { components } from "./schema";

export type SplitShot = components["schemas"]["SplitShotOut"];
export type SplitShots = components["schemas"]["SplitShotsOut"];
type SplitPeople = components["schemas"]["SplitPeopleOut"];

const splitPath = (clipId: string) => `/api/clips/${encodeURIComponent(clipId)}/split`;
/** The pieces are part of the key: what was found before a trim says nothing about the clip after it. */
const shotsKey = (clipId: string, pieces: ClipPiece[]) =>
  ["split-shots", clipId, pieces.map((p) => [p.project_id, p.start, p.end])] as const;

/** The camera pictures of a clip, asked for again while the server is still searching. */
export function useSplitShots(clipId: string, pieces: ClipPiece[]) {
  return useQuery({
    queryKey: shotsKey(clipId, pieces),
    queryFn: ({ signal }) => apiFetch<SplitShots>(`${splitPath(clipId)}/shots`, { signal }),
    refetchInterval: ({ state }) => {
      if (state.status === "error") return RETRY_MS;
      return state.data?.state === "running" ? POLL_MS : false;
    },
  });
}

export function useStartSplitShots(clipId: string, pieces: ClipPiece[]) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => apiFetch<SplitShots>(`${splitPath(clipId)}/shots`, { method: "POST" }),
    onSuccess: async (shots) => {
      // A question asked before the search started would answer "idle" and stop the polling.
      await queryClient.cancelQueries({ queryKey: shotsKey(clipId, pieces) });
      queryClient.setQueryData<SplitShots>(shotsKey(clipId, pieces), shots);
    },
  });
}

/** Hints for where people are on the source picture `key`, the last part of its `source_url`. */
export function useSplitPeople(clipId: string, key: string) {
  return useQuery({
    queryKey: ["split-people", clipId, key],
    queryFn: ({ signal }) =>
      apiFetch<SplitPeople>(`${splitPath(clipId)}/people`, { method: "POST", body: JSON.stringify({ key }), signal }),
    staleTime: Infinity,
    retry: false,
  });
}
