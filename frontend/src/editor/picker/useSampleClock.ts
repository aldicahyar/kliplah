import { useEffect, useState } from "react";

/** Seconds since the clock started. One animation frame loop, only while `running`. */
export function useSampleClock(running: boolean): number {
  const [elapsedS, setElapsedS] = useState(0);
  useEffect(() => {
    if (!running) return;
    const startMs = performance.now();
    let frameId = 0;
    const tick = () => {
      setElapsedS((performance.now() - startMs) / 1000);
      frameId = window.requestAnimationFrame(tick);
    };
    frameId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(frameId);
  }, [running]);
  return elapsedS;
}
