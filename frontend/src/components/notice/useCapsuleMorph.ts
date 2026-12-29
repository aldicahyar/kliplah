import { useLayoutEffect, useRef, type RefObject } from "react";
import { prefersReducedMotion } from "../../lib/useTweenedNumber";
import type { NoticeId } from "./notice";

// Chosen by the owner: the shape moves first, the text follows, and closing runs in reverse.
const NOTICE_OPEN_MS = 420;
const NOTICE_CLOSE_MS = 320;
const NOTICE_TEXT_DELAY_MS = 320;
const NOTICE_TEXT_FADE_MS = 180;
const NOTICE_EASING = "cubic-bezier(0.4, 0, 0.2, 1)";
const NOTICE_SEED_PX = 40;
const MORPH_TIMING = { duration: NOTICE_OPEN_MS, easing: NOTICE_EASING };
const CLOSE_TIMING = {
  duration: NOTICE_CLOSE_MS,
  delay: NOTICE_TEXT_FADE_MS,
  easing: NOTICE_EASING,
  fill: "forwards",
} as const;

export interface CapsuleMorphInput {
  layerRef: RefObject<HTMLDivElement | null>;
  capsuleRef: RefObject<HTMLDivElement | null>;
  contentRef: RefObject<HTMLDivElement | null>;
  id: NoticeId | null;
  closing: boolean;
  onClosed: () => void;
}

/**
 * Puts the capsule layer on top for every new notice and animates it: the shape grows from a seed (or
 * morphs from the previous notice) and then shows its text; closing hides the text, then shrinks.
 * Without motion, everything is immediate.
 */
export function useCapsuleMorph({ layerRef, capsuleRef, contentRef, id, closing, onClosed }: CapsuleMorphInput): void {
  const isOpenRef = useRef(false);
  const widthRef = useRef<number | null>(null);
  const morphRef = useRef<Animation | null>(null);
  const textFadeRef = useRef<Animation | null>(null);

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
    const content = contentRef.current;
    if (id === null || !capsule || !content) {
      widthRef.current = null;
      return;
    }
    const canAnimate = typeof capsule.animate === "function" && !prefersReducedMotion();
    if (closing) {
      if (!canAnimate) {
        onClosed();
        return;
      }
      const textFade = content.animate([{ opacity: 1 }, { opacity: 0 }], {
        duration: NOTICE_TEXT_FADE_MS,
        fill: "forwards",
      });
      const shrink = capsule.animate(
        [
          { width: `${capsule.offsetWidth}px`, opacity: 1 },
          { width: `${NOTICE_SEED_PX}px`, opacity: 0 },
        ],
        CLOSE_TIMING,
      );
      shrink.onfinish = onClosed;
      return () => {
        textFade.cancel();
        shrink.cancel();
      };
    }
    // A morph still running holds the width: start from what is on screen, then measure without it.
    const from = morphRef.current ? capsule.offsetWidth : (widthRef.current ?? NOTICE_SEED_PX);
    morphRef.current?.cancel();
    morphRef.current = null;
    textFadeRef.current?.cancel();
    const to = capsule.offsetWidth;
    widthRef.current = to;
    if (!canAnimate) return;
    textFadeRef.current = content.animate([{ opacity: 0 }, { opacity: 1 }], {
      duration: NOTICE_TEXT_FADE_MS,
      delay: NOTICE_TEXT_DELAY_MS,
      fill: "backwards",
    });
    const morph = capsule.animate([{ width: `${from}px` }, { width: `${to}px` }], MORPH_TIMING);
    morph.onfinish = () => {
      if (morphRef.current === morph) morphRef.current = null;
    };
    morphRef.current = morph;
  }, [capsuleRef, contentRef, id, closing, onClosed]);
}
