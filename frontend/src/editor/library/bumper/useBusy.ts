import { useCallback, useRef, useState } from "react";

/** Runs one job at a time, however many steps it has; what is asked for meanwhile is dropped. */
export function useBusy() {
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false); // a second press may come before the first one is drawn
  const run = useCallback(async (job: () => Promise<void>) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      await job();
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, []);
  return { busy, run };
}
