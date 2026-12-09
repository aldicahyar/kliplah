import { useQuery } from "@tanstack/react-query";
import { apiFetch } from "./client";
import type { components } from "./schema";

export type ActivityOut = components["schemas"]["ActivityOut"];
export type ActivityActive = components["schemas"]["ActivityActiveOut"];

export function useProjectActivity() {
  return useQuery({
    queryKey: ["projects", "activity"],
    queryFn: ({ signal }) => apiFetch<ActivityOut>("/api/projects/activity", { signal }),
    refetchInterval: (q) => (q.state.data?.active?.length ? 3000 : 15000),
    refetchIntervalInBackground: true,
  });
}
