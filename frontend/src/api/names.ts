import { useQuery } from "@tanstack/react-query";
import { apiFetch } from "./client";
import type { components } from "./schema";

export type PersonNameEntry = components["schemas"]["PersonNameOut"];
export type PersonNamesResponse = components["schemas"]["PersonNamesOut"];

/** Distinct person names previously used across clips of `projectId`, most frequent first. */
export function useProjectPersonNames(projectId: string | null) {
  return useQuery({
    queryKey: ["project-person-names", projectId],
    queryFn: ({ signal }) =>
      apiFetch<PersonNamesResponse>(
        `/api/projects/${encodeURIComponent(projectId ?? "")}/person-names`,
        { signal },
      ),
    enabled: Boolean(projectId),
  });
}
