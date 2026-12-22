import { useCallback, useEffect, useRef, type PointerEvent as ReactPointerEvent } from "react";
import type { EditAction } from "../doc";

const DRAG_THRESHOLD_PX = 2;
const SNAP_PX = 6;

interface DragStartParams {
  event: ReactPointerEvent<HTMLButtonElement>;
  overlayId: string;
  index: number;
  ovStart: number;
  startT: number;
  pxPerSec: number;
  playerTime: number;
  snapEnabled: boolean;
}

interface ActiveDragSession {
  cleanup: () => void;
}

export interface UseKeyframeDiamondDragOptions {
  preview?: (action: EditAction) => void;
  commit?: () => void;
  cancel?: () => void;
}

/**
 * Manages safe pointer drag sessions for timeline keyframe diamonds:
 * handles pointercancel, capture-phase Escape, unmount cleanup, and post-drag click suppression.
 */
export function useKeyframeDiamondDrag({
  preview,
  commit,
  cancel,
}: UseKeyframeDiamondDragOptions) {
  const sessionRef = useRef<ActiveDragSession | null>(null);
  const suppressClickRef = useRef(false);
  const previewRef = useRef(preview);
  previewRef.current = preview;
  const commitRef = useRef(commit);
  commitRef.current = commit;
  const cancelRef = useRef(cancel);
  cancelRef.current = cancel;

  useEffect(() => {
    return () => {
      sessionRef.current?.cleanup();
      sessionRef.current = null;
    };
  }, []);

  const consumeSuppressedClick = useCallback(() => {
    if (!suppressClickRef.current) return false;
    suppressClickRef.current = false;
    return true;
  }, []);

  const startDrag = useCallback((params: DragStartParams) => {
    sessionRef.current?.cleanup();
    sessionRef.current = null;
    suppressClickRef.current = false;

    const {
      event,
      overlayId,
      index,
      ovStart,
      startT,
      pxPerSec,
      playerTime,
      snapEnabled,
    } = params;
    const captureTarget = event.currentTarget;
    const pointerId = event.pointerId;
    const startX = event.clientX;
    const safePx = Math.max(1, pxPerSec);
    let moved = false;

    try {
      captureTarget.setPointerCapture?.(pointerId);
    } catch {
      // Synthetic pointer events in tests may lack an active pointer id.
    }

    const session: ActiveDragSession = {
      cleanup: () => {},
    };

    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      if (!moved && Math.abs(dx) < DRAG_THRESHOLD_PX) return;
      moved = true;
      let nextT = startT + dx / safePx;
      if (snapEnabled) {
        const absNext = ovStart + nextT;
        if (Math.abs((absNext - playerTime) * safePx) <= SNAP_PX) {
          nextT = playerTime - ovStart;
        }
      }
      previewRef.current?.({
        type: "moveStickerKeyframe",
        id: overlayId,
        index,
        t: nextT,
      });
    };

    const finish = (cancelled: boolean) => {
      if (sessionRef.current !== session) return;
      session.cleanup();
      sessionRef.current = null;
      if (moved) {
        suppressClickRef.current = true;
      }
      if (cancelled) {
        cancelRef.current?.();
      } else if (moved) {
        commitRef.current?.();
      }
    };

    const onUp = () => finish(false);
    const onCancel = () => finish(true);
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        finish(true);
      }
    };

    session.cleanup = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("keydown", onKeyDown, { capture: true });
      try {
        captureTarget.releasePointerCapture?.(pointerId);
      } catch {
        // Ignore if element was detached or pointer capture was never acquired.
      }
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("keydown", onKeyDown, { capture: true });
    sessionRef.current = session;
  }, []);

  return { startDrag, consumeSuppressedClick };
}
