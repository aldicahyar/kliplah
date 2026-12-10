import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useRef, useState } from "react";
import {
  CLIP_KEYS,
  type ClipPatch,
  type ClipWithStyleOut,
  fetchClip,
  patchClip,
  replaceClipInLists,
} from "../api/clips";

export type SaveJobKind = "trim" | "other";

export function useClipSaveQueue(clipId: string) {
  const queryClient = useQueryClient();
  const tailRef = useRef<Promise<unknown>>(Promise.resolve());
  const pendingRef = useRef(0);
  const trimRef = useRef(0);
  const [pending, setPending] = useState(false);
  const [trimPending, setTrimPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const enqueue = useCallback(
    (
      build: (latest: ClipWithStyleOut) => ClipPatch | null,
      opts?: { kind?: SaveJobKind },
    ): Promise<ClipWithStyleOut | null> => {
      const isTrim = opts?.kind === "trim";
      pendingRef.current += 1;
      setPending(true);
      if (isTrim) {
        trimRef.current += 1;
        setTrimPending(true);
      }

      const run = async (): Promise<ClipWithStyleOut | null> => {
        try {
          let latest = queryClient.getQueryData<ClipWithStyleOut>(CLIP_KEYS.detail(clipId));
          if (!latest) {
            latest = await queryClient.fetchQuery({
              queryKey: CLIP_KEYS.detail(clipId),
              queryFn: ({ signal }) => fetchClip(clipId, signal),
            });
          }
          if (!latest) return null;
          const patch = build(latest);
          if (patch === null) return null;
          setError(null);
          const updated = await patchClip(clipId, patch);
          replaceClipInLists(queryClient, updated);
          return updated;
        } catch (err) {
          const message = err instanceof Error ? err.message : "Gagal menyimpan perubahan.";
          setError(message);
          await queryClient.invalidateQueries({ queryKey: CLIP_KEYS.detail(clipId) });
          return null;
        } finally {
          pendingRef.current = Math.max(0, pendingRef.current - 1);
          setPending(pendingRef.current > 0);
          if (isTrim) {
            trimRef.current = Math.max(0, trimRef.current - 1);
            setTrimPending(trimRef.current > 0);
          }
        }
      };

      const next = tailRef.current.then(run, run);
      tailRef.current = next.then(
        () => undefined,
        () => undefined,
      );
      return next;
    },
    [clipId, queryClient],
  );

  return { enqueue, pending, trimPending, error };
}
