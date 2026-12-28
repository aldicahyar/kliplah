import { useEffect, useRef } from "react";
import type { NoticeId } from "./notice";

/** Expiry timer for the active notice; pausing keeps the time that is left. */
export function useNoticeTimer(
  id: NoticeId | null,
  durationMs: number,
  paused: boolean,
  onExpire: (id: NoticeId) => void,
): void {
  const leftRef = useRef<{ id: NoticeId; ms: number } | null>(null);

  useEffect(() => {
    if (id === null) return;
    if (leftRef.current?.id !== id) leftRef.current = { id, ms: durationMs };
    if (paused) return;
    // Held in the closure: by the time cleanup runs the ref may already belong to the next notice.
    const left = leftRef.current;
    const startedAt = Date.now();
    const timer = window.setTimeout(() => onExpire(id), left.ms);
    return () => {
      window.clearTimeout(timer);
      left.ms -= Date.now() - startedAt;
    };
  }, [id, durationMs, paused, onExpire]);
}
