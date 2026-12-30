import { useEffect, useMemo, useState } from "react";
import type { OutputCanvas } from "../canvas";
import {
  computePreviewStageFx,
  effectPreviewKey,
  type EffectPreviewTarget,
  type PreviewStageFx,
} from "../effectPreview";
import { useReducedMotion } from "../useReducedMotion";

const MS_PER_S = 1000;

interface PreviewClockState {
  key: string | null;
  elapsedS: number;
}

const IDLE_CLOCK: PreviewClockState = { key: null, elapsedS: 0 };

/**
 * Drives a single transient requestAnimationFrame clock for live stage effect previews.
 */
export function useEffectPreviewStage(
  target: EffectPreviewTarget | null | undefined,
  outputCanvas: OutputCanvas,
): PreviewStageFx | null {
  const reducedMotion = useReducedMotion();
  const key = target ? effectPreviewKey(target) : null;
  const [clock, setClock] = useState<PreviewClockState>(IDLE_CLOCK);

  useEffect(() => {
    if (key === null || reducedMotion) {
      setClock((prev) => (prev.key === null && prev.elapsedS === 0 ? prev : IDLE_CLOCK));
      return;
    }

    setClock((prev) => (prev.key === key && prev.elapsedS === 0 ? prev : { key, elapsedS: 0 }));

    let frameId = 0;
    let originMs: number | null = null;
    let cancelled = false;

    const tick = (nowMs: number) => {
      if (cancelled) return;
      if (originMs === null) {
        originMs = nowMs;
      } else {
        setClock({ key, elapsedS: Math.max(0, (nowMs - originMs) / MS_PER_S) });
      }
      frameId = window.requestAnimationFrame(tick);
    };

    frameId = window.requestAnimationFrame(tick);
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(frameId);
    };
  }, [key, reducedMotion]);

  const elapsedS = key !== null && clock.key === key ? clock.elapsedS : 0;

  return useMemo(() => {
    if (!target) return null;
    return computePreviewStageFx(target, reducedMotion ? 0 : elapsedS, outputCanvas, reducedMotion);
  }, [target, reducedMotion, elapsedS, outputCanvas]);
}
