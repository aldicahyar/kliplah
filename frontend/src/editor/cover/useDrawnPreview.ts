import { useCallback, useEffect, useRef, useState } from "react";
import { deepEqual } from "../doc";

export interface DrawnPreviewState<Preview> {
  /** The newest one there is; while `loading` it may still show older choices. */
  preview: Preview | null;
  loading: boolean;
  error: string | null;
  retry: () => void;
}

export interface DrawnPreviewArgs<Spec, Preview> {
  /** What the preview belongs to; one of another owner is never shown. */
  owner: string;
  spec: Spec | null;
  /** Changes with everything outside `spec` that the preview depends on. */
  revision: string;
  enabled: boolean;
  delayMs: number;
  failedText: string;
  ask: (spec: Spec, signal: AbortSignal) => Promise<Preview>;
}

const IDLE = { loading: false, error: null };

/** The same object for as long as the content is the same: every save brings an equal one back from the server. */
function useSameSpec<Spec>(spec: Spec): Spec {
  const [kept, setKept] = useState({ spec });
  if (deepEqual(kept.spec, spec)) return kept.spec;
  setKept({ spec });
  return spec;
}

/** Something the server draws, asked for once the user pauses; only the newest question counts. */
export function useDrawnPreview<Spec, Preview>({
  owner, spec: latest, revision, enabled, delayMs, failedText, ask,
}: DrawnPreviewArgs<Spec, Preview>): DrawnPreviewState<Preview> {
  const spec = useSameSpec(latest);
  const [shown, setShown] = useState<{ owner: string; preview: Preview } | null>(null);
  const [progress, setProgress] = useState<Pick<DrawnPreviewState<Preview>, "loading" | "error">>(IDLE);
  const [attempt, setAttempt] = useState(0);
  const askRef = useRef(ask);
  askRef.current = ask;
  const active = enabled && spec !== null;

  useEffect(() => {
    if (spec === null) setShown(null); // a removed one must not come back behind the next one
    if (!enabled || spec === null) return;
    const newer = new AbortController();
    const question = async () => {
      try {
        const preview = await askRef.current(spec, newer.signal);
        if (newer.signal.aborted) return;
        setShown({ owner, preview });
        setProgress(IDLE);
      } catch (err) {
        if (newer.signal.aborted) return;
        setProgress({ loading: false, error: err instanceof Error ? err.message : failedText });
      }
    };
    setProgress({ loading: true, error: null });
    const timer = setTimeout(() => void question(), delayMs);
    return () => {
      clearTimeout(timer);
      newer.abort();
    };
  }, [owner, spec, revision, enabled, delayMs, failedText, attempt]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  return {
    preview: active && shown?.owner === owner ? shown.preview : null,
    ...(active ? progress : IDLE),
    retry,
  };
}
