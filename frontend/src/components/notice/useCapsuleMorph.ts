import { useLayoutEffect, useRef, type RefObject } from "react";
import { prefersReducedMotion } from "../../lib/useTweenedNumber";
import type { NoticeId } from "./notice";

const NOTICE_MORPH_MS = 220;
const NOTICE_SEED_PX = 40;
const MORPH_TIMING = { duration: NOTICE_MORPH_MS, easing: "cubic-bezier(0.22, 1, 0.36, 1)" };

export interface CapsuleMorphInput {
  layerRef: RefObject<HTMLDivElement | null>;
  capsuleRef: RefObject<HTMLDivElement | null>;
  id: NoticeId | null;
  closing: boolean;
  onClosed: () => void;
}

/**
 * Puts the capsule layer on top for every new notice and animates the shape: it grows from a seed,
 * morphs between two notices and shrinks away. Without motion, everything is immediate.
 */
export function useCapsuleMorph({ layerRef, capsuleRef, id, closing, onClosed }: CapsuleMorphInput): void {
  const isOpenRef = useRef(false);
  const widthRef = useRef<number | null>(null);
  const morphRef = useRef<Animation | null>(null);

  // A modal dialog opened later sits above us in the top layer, so each notice re-enters it.
  useLayoutEffect(() => {
    const layer = layerRef.current;
    if (!layer || typeof layer.showPopover !== "function") return;
    if (isOpenRef.current) layer.hidePopover();
    isOpenRef.current = id !== null;
    if (id !== null) layer.showPopover();
  }, [layerRef, id]);

  useLayoutEffect(() => {
    const capsule = capsuleRef.current;
    if (id === null || !capsule) {
      widthRef.current = null;
      return;
    }
    const canAnimate = typeof capsule.animate === "function" && !prefersReducedMotion();
    if (closing) {
      if (!canAnimate) {
        onClosed();
        return;
      }
      const animation = capsule.animate(
        [
          { width: `${capsule.offsetWidth}px`, opacity: 1 },
          { width: `${NOTICE_SEED_PX}px`, opacity: 0 },
        ],
        { ...MORPH_TIMING, fill: "forwards" },
      );
      animation.onfinish = onClosed;
      return () => animation.cancel();
    }
    // A morph still running holds the width: start from what is on screen, then measure without it.
    const from = morphRef.current ? capsule.offsetWidth : (widthRef.current ?? NOTICE_SEED_PX);
    morphRef.current?.cancel();
    morphRef.current = null;
    const to = capsule.offsetWidth;
    widthRef.current = to;
    if (!canAnimate) return;
    const morph = capsule.animate([{ width: `${from}px` }, { width: `${to}px` }], MORPH_TIMING);
    morph.onfinish = () => {
      if (morphRef.current === morph) morphRef.current = null;
    };
    morphRef.current = morph;
  }, [capsuleRef, id, closing, onClosed]);
}
