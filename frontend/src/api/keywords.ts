import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiFetch } from "./client";
import { POLL_MS, RETRY_MS } from "./cover";
import type { components } from "./schema";

export type KeywordTexts = components["schemas"]["KeywordTextsIn"];
export type KeywordSuggestion = components["schemas"]["KeywordSuggestionOut"];

/** Words the rules would mark in these texts. Nothing is stored. */
export function suggestKeywords(clipId: string, texts: KeywordTexts, signal?: AbortSignal): Promise<KeywordSuggestion> {
  return apiFetch<KeywordSuggestion>(`/api/clips/${encodeURIComponent(clipId)}/keywords/suggest`, {
    method: "POST",
    body: JSON.stringify(texts),
    signal,
  });
}

export type KeywordAiState = components["schemas"]["KeywordAiOut"];

const keywordAiKey = (clipId: string) => ["keyword-ai", clipId] as const;
const keywordAiPath = (clipId: string) => `/api/clips/${encodeURIComponent(clipId)}/keywords/ai`;

/** The AI search of a clip and its last result, asked for again while the server is still searching. */
export function useKeywordAi(clipId: string) {
  return useQuery({
    queryKey: keywordAiKey(clipId),
    queryFn: ({ signal }) => apiFetch<KeywordAiState>(keywordAiPath(clipId), { signal }),
    refetchInterval: ({ state }) => {
      if (state.status === "error") return RETRY_MS;
      return state.data?.state === "running" ? POLL_MS : false;
    },
  });
}

/** Starts a search in the given texts; `null` cancels the running one, or throws the result away when none runs. */
export function useChangeKeywordAi(clipId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    // One at a time, so an older answer never lands on top of a newer one.
    scope: { id: `keyword-ai-${clipId}` },
    mutationFn: (texts: KeywordTexts | null) =>
      apiFetch<KeywordAiState>(
        keywordAiPath(clipId),
        texts ? { method: "POST", body: JSON.stringify(texts) } : { method: "DELETE" },
      ),
    onSuccess: async (state) => {
      // A question asked before the change would answer with the old state and stop the polling.
      await queryClient.cancelQueries({ queryKey: keywordAiKey(clipId) });
      queryClient.setQueryData<KeywordAiState>(keywordAiKey(clipId), state);
    },
  });
}
