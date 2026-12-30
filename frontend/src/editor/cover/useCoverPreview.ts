import { useCallback, useEffect, useState } from "react";
import { fetchCoverPreview, type CoverPreview } from "../../api/cover";
import { deepEqual } from "../doc";
import type { CoverSpec } from "./coverDoc";

export const COVER_PREVIEW_DELAY_MS = 400;

export interface CoverPreviewState {
  /** The newest picture there is; while `loading` it may still show older choices. */
  preview: CoverPreview | null;
  loading: boolean;
  error: string | null;
  retry: () => void;
}

export interface CoverPreviewArgs {
  clipId: string;
  cover: CoverSpec | null;
  /** Changes with everything outside `cover` that the picture depends on. */
  revision: string;
  enabled: boolean;
}

const IDLE = { loading: false, error: null };

/** The same object for as long as the content is the same: every save brings an equal cover back from the server. */
function useSameCover(cover: CoverSpec | null): CoverSpec | null {
  const [kept, setKept] = useState(cover);
  if (deepEqual(kept, cover)) return kept;
  setKept(cover);
  return cover;
}

/** The cover as the server draws it, asked for once the user pauses; only the newest question counts. */
export function useCoverPreview({ clipId, cover: latest, revision, enabled }: CoverPreviewArgs): CoverPreviewState {
  const cover = useSameCover(latest);
  const [shown, setShown] = useState<{ clipId: string; preview: CoverPreview } | null>(null);
  const [progress, setProgress] = useState<Pick<CoverPreviewState, "loading" | "error">>(IDLE);
  const [attempt, setAttempt] = useState(0);
  const active = enabled && cover !== null;

  useEffect(() => {
    if (cover === null) setShown(null); // a removed cover must not come back behind the next one
    if (!enabled || cover === null) return;
    const newer = new AbortController();
    const ask = async () => {
      try {
        const preview = await fetchCoverPreview(clipId, cover, newer.signal);
        if (newer.signal.aborted) return;
        setShown({ clipId, preview });
        setProgress(IDLE);
      } catch (err) {
        if (newer.signal.aborted) return;
        setProgress({ loading: false, error: err instanceof Error ? err.message : "Sampul gagal disusun." });
      }
    };
    setProgress({ loading: true, error: null });
    const timer = setTimeout(() => void ask(), COVER_PREVIEW_DELAY_MS);
    return () => {
      clearTimeout(timer);
      newer.abort();
    };
  }, [clipId, cover, revision, enabled, attempt]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  return {
    preview: active && shown?.clipId === clipId ? shown.preview : null,
    ...(active ? progress : IDLE),
    retry,
  };
}
