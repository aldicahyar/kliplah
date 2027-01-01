import { useCallback, useEffect, useRef, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import { clamp, r4 } from "../../lib/framing";
import type { OutputCanvas } from "../canvas";
import type { BoxRect } from "../textBox";

export type NameLabelDragCallback = (x: number, y: number, done: boolean) => void;

const DRAG_THRESHOLD_PX = 3;

export interface NameLabelDragHandlers {
  onDrag?: NameLabelDragCallback;
  /** The drag was stopped (Escape or a lost pointer): what it showed must be undone. */
  onDragCancel?: () => void;
  onSelect?: () => void;
}

/** Position of a label moved by `(dx, dy)` canvas pixels, as 0..1 fractions of the person's region it stays in. */
export function movedLabelPosition(rect: BoxRect, region: BoxRect, dx: number, dy: number): { x: number; y: number } {
  const maxX = Math.max(region.x, region.x + region.w - rect.w);
  const maxY = Math.max(region.y, region.y + region.h - rect.h);
  return {
    x: r4(clamp((clamp(rect.x + dx, region.x, maxX) - region.x) / Math.max(1, region.w), 0, 1)),
    y: r4(clamp((clamp(rect.y + dy, region.y, maxY) - region.y) / Math.max(1, region.h), 0, 1)),
  };
}

/** Drag handler keeping a person-name label clamped inside its own region as 0..1 fractions. */
export function useNameLabelDrag(
  svgRef: RefObject<SVGSVGElement | null>,
  canvas: OutputCanvas,
  enabled: boolean,
  handlers: NameLabelDragHandlers,
) {
  const cleanupRef = useRef<(() => void) | null>(null);
  const latestRef = useRef({ canvas, enabled, ...handlers });
  latestRef.current = { canvas, enabled, ...handlers };

  const stop = useCallback(() => {
    cleanupRef.current?.();
    cleanupRef.current = null;
  }, []);

  useEffect(() => stop, [stop]);

  return useCallback(
    (e: ReactPointerEvent<SVGGElement>, startRect: BoxRect, region: BoxRect) => {
      if (e.button !== 0 || !latestRef.current.enabled) return;
      e.stopPropagation();
      latestRef.current.onSelect?.();
      const cb = latestRef.current.onDrag;
      const svg = svgRef.current;
      if (!cb || !svg) return;
      const canvasRect = svg.getBoundingClientRect();
      if (canvasRect.width <= 0 || canvasRect.height <= 0) return;

      stop();
      const startX = e.clientX;
      const startY = e.clientY;
      const compute = (clientX: number, clientY: number) => {
        const curCanvas = latestRef.current.canvas;
        const dx = (clientX - startX) * (curCanvas.width / canvasRect.width);
        const dy = (clientY - startY) * (curCanvas.height / canvasRect.height);
        return movedLabelPosition(startRect, region, dx, dy);
      };

      // A plain click only selects: writing a position would end the automatic placement.
      let moved = false;
      const onMove = (ev: PointerEvent) => {
        if (!moved && Math.hypot(ev.clientX - startX, ev.clientY - startY) < DRAG_THRESHOLD_PX) return;
        moved = true;
        const pos = compute(ev.clientX, ev.clientY);
        latestRef.current.onDrag?.(pos.x, pos.y, false);
      };
      const onUp = (ev: PointerEvent) => {
        stop();
        if (!moved) return;
        const pos = compute(ev.clientX, ev.clientY);
        latestRef.current.onDrag?.(pos.x, pos.y, true);
      };
      const onCancel = () => {
        stop();
        if (moved) latestRef.current.onDragCancel?.();
      };
      const onEscape = (ev: KeyboardEvent) => {
        if (ev.key !== "Escape") return;
        ev.preventDefault();
        ev.stopPropagation();
        onCancel();
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onCancel);
      window.addEventListener("keydown", onEscape, { capture: true });
      cleanupRef.current = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onCancel);
        window.removeEventListener("keydown", onEscape, { capture: true });
      };
    },
    [svgRef, stop],
  );
}
