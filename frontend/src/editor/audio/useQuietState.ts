import { useCallback, useMemo } from "react";
import type { useVoiceLoudness } from "../../api/clips";
import type { QuietPart, QuietState } from "./autoLevel";

const NO_PARTS: readonly QuietPart[] = [];

type VoiceLoudnessQuery = Pick<
  ReturnType<typeof useVoiceLoudness>,
  "data" | "isError" | "isFetching" | "isPlaceholderData" | "refetch"
>;

/**
 * Quiet parts of the clip on screen. While a trim (or its undo) is saved or measured again the old parts would sit in the wrong
 * place, so there are none until the new ones arrive.
 */
export function useQuietState(query: VoiceLoudnessQuery, piecesChanging: boolean): QuietState {
  const { data, isError, isFetching, isPlaceholderData, refetch } = query;
  const retry = useCallback(() => {
    void refetch();
  }, [refetch]);
  const measured = piecesChanging || isPlaceholderData ? undefined : data?.quiet;
  const failed = isError && !isFetching;
  return useMemo(() => {
    if (measured) return { parts: measured, status: "ready", retry };
    return { parts: NO_PARTS, status: failed ? "error" : "loading", retry };
  }, [measured, failed, retry]);
}
