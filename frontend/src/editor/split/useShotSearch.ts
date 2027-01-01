import { useCallback, useEffect, useRef } from "react";
import type { ClipPiece } from "../../api/clips";
import { useSplitShots, useStartSplitShots, type SplitShot } from "../../api/split";

export interface ShotSearch {
  /** `null` until the clip has been searched. */
  shots: SplitShot[] | null;
  error: string | null;
  retry: () => void;
}

/** The camera pictures of the clip; opening the window searches them when that was not done yet. */
export function useShotSearch(clipId: string, pieces: ClipPiece[]): ShotSearch {
  const { data, error: askError, isError, refetch } = useSplitShots(clipId, pieces);
  const { mutate: start, error: startError, isPending } = useStartSplitShots(clipId, pieces);
  const wasStartedRef = useRef(false);

  useEffect(() => {
    if (!data || data.shots !== null || data.state === "running") return;
    // A search that failed in this window waits for "Coba lagi"; an older failure does not count.
    if (data.state === "failed" && wasStartedRef.current) return;
    wasStartedRef.current = true;
    start();
  }, [data, start]);

  const retry = useCallback(() => {
    if (isError) void refetch();
    else start();
  }, [isError, refetch, start]);

  const failure = startError?.message ?? askError?.message ?? (data?.state === "failed" ? data.message : null);
  const shots = data?.shots ?? null;
  return { shots, error: shots === null && !isPending ? failure : null, retry };
}
