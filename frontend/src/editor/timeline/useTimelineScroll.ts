import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { wheelDeltaPx, type TimelineView } from "../timelineMath";

const ZOOM_IN_FACTOR = 1.15;
const ZOOM_OUT_FACTOR = 0.85;
// Keep the playhead this far from the right edge before the view follows it.
const FOLLOW_MARGIN_PX = 40;
// After following, the playhead sits this fraction of the width from the left edge.
const FOLLOW_LEAD_RATIO = 0.25;

interface TimelineScrollOptions {
  scrollRef: RefObject<HTMLDivElement | null>;
  headersInnerRef: RefObject<HTMLDivElement | null>;
  viewRef: RefObject<TimelineView>;
  setZoom: (nextPxPerSec: number) => void;
  onView: (next: TimelineView) => void;
  playing: boolean;
  playerTime: number;
  leadPx: number;
  /** Changes whenever lane heights change (mode, row counts), so labels are realigned. */
  layoutKey: string;
}

/**
 * Wheel, label alignment, and playhead-follow behaviour of the timeline scroll container.
 * Returns the scroll handler for the container.
 */
export function useTimelineScroll({
  scrollRef,
  headersInnerRef,
  viewRef,
  setZoom,
  onView,
  playing,
  playerTime,
  leadPx,
  layoutKey,
}: TimelineScrollOptions): (scrollEl: HTMLDivElement) => void {
  const syncHeaders = useCallback(
    (scrollTop: number) => {
      const inner = headersInnerRef.current;
      // The label column lives outside the scroll container, so it is moved by hand to match.
      if (inner) inner.style.transform = `translateY(-${scrollTop}px)`;
    },
    [headersInnerRef],
  );

  useLayoutEffect(() => {
    syncHeaders(scrollRef.current?.scrollTop ?? 0);
  }, [layoutKey, scrollRef, syncHeaders]);

  useTimelineWheel(scrollRef, viewRef, setZoom);
  useFollowPlayhead({ scrollRef, viewRef, onView, playing, playerTime, leadPx });

  return useCallback(
    (scrollEl: HTMLDivElement) => {
      syncHeaders(scrollEl.scrollTop);
      onView({ ...viewRef.current, scrollLeft: scrollEl.scrollLeft });
    },
    [onView, syncHeaders, viewRef],
  );
}

function useTimelineWheel(
  scrollRef: RefObject<HTMLDivElement | null>,
  viewRef: RefObject<TimelineView>,
  setZoom: (nextPxPerSec: number) => void,
): void {
  // Native non-passive listener: React wheel handlers are passive and cannot preventDefault.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey) {
        e.preventDefault();
        const factor = e.deltaY < 0 ? ZOOM_IN_FACTOR : ZOOM_OUT_FACTOR;
        setZoom(viewRef.current.pxPerSec * factor);
        return;
      }
      if (e.shiftKey) {
        // Chrome and Firefox on Windows report Shift+wheel as deltaX with deltaY 0.
        e.preventDefault();
        el.scrollTop += wheelDeltaPx(e.deltaY || e.deltaX, e.deltaMode, el.clientHeight);
        return;
      }
      // A sideways trackpad swipe already scrolls horizontally on its own.
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
      e.preventDefault();
      el.scrollLeft += wheelDeltaPx(e.deltaY, e.deltaMode, el.clientWidth);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [scrollRef, setZoom, viewRef]);
}

type FollowPlayheadOptions = Pick<
  TimelineScrollOptions,
  "scrollRef" | "viewRef" | "onView" | "playing" | "playerTime" | "leadPx"
>;

function useFollowPlayhead({ scrollRef, viewRef, onView, playing, playerTime, leadPx }: FollowPlayheadOptions): void {
  const leadPxRef = useRef(leadPx);
  leadPxRef.current = leadPx;
  const prevPlayerTimeRef = useRef(playerTime);
  // Follow the playhead while playing, and after a seek while paused (Home/End). Zoom and manual
  // scrolling do not change playerTime, so they never pull the view back.
  useEffect(() => {
    const timeChanged = prevPlayerTimeRef.current !== playerTime;
    prevPlayerTimeRef.current = playerTime;
    const el = scrollRef.current;
    // clientWidth 0 means the container is not laid out yet (hidden or not mounted in a browser).
    if (!el || el.clientWidth <= 0 || (!playing && !timeChanged)) return;
    const view = viewRef.current;
    const playheadX = leadPxRef.current + playerTime * view.pxPerSec;
    if (playheadX >= el.scrollLeft && playheadX <= el.scrollLeft + el.clientWidth - FOLLOW_MARGIN_PX) return;
    const nextLeft = Math.max(0, playheadX - el.clientWidth * FOLLOW_LEAD_RATIO);
    el.scrollLeft = nextLeft;
    onView({ ...view, scrollLeft: nextLeft });
  }, [playing, playerTime, scrollRef, viewRef, onView]);
}
