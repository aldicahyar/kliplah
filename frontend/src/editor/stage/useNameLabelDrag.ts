import { useCallback, useEffect, useRef, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import { clamp, r4 } from "../../lib/framing";
import type { OutputCanvas } from "../canvas";
import type { BoxRect } from "../textBox";

export type NameLabelDragCallback = (x: number, y: number, done: boolean) => void;

export interface NameLabelDragSession {
  startX: number;
  startY: number;
  startRect: BoxRect;
  region: BoxRect;
  canvasRect: DOMRect;
  cleanup: () => void;
}

/** Drag handler keeping a person-name label clamped inside its own region as 0..1 fractions. */
export function useNameLabelDrag(
  svgRef: RefObject<SVGSVGElement | null>,
  canvas: OutputCanvas,
  enabled: boolean,
  onDrag: NameLabelDragCallback | undefined,
  onSelect: (() => void) | undefined,
) {
  const sessionRef = useRef<NameLabelDragSession | null>(null);
  const latestRef = useRef({ canvas, enabled, onDrag, onSelect });
  latestRef.current = { canvas, enabled, onDrag, onSelect };

  const stop = useCallback(() => {
    const active = sessionRef.current;
    if (!active) return;
    sessionRef.current = null;
    active.cleanup();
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
        const maxX = Math.max(region.x, region.x + region.w - startRect.w);
        const maxY = Math.max(region.y, region.y + region.h - startRect.h);
        const clampedX = clamp(startRect.x + dx, region.x, maxX);
        const clampedY = clamp(startRect.y + dy, region.y, maxY);
        return {
          x: r4(clamp((clampedX - region.x) / Math.max(1, region.w), 0, 1)),
          y: r4(clamp((clampedY - region.y) / Math.max(1, region.h), 0, 1)),
        };
      };

      const onMove = (ev: PointerEvent) => {
        const pos = compute(ev.clientX, ev.clientY);
        latestRef.current.onDrag?.(pos.x, pos.y, false);
      };
      const onUp = (ev: PointerEvent) => {
        const pos = compute(ev.clientX, ev.clientY);
        stop();
        latestRef.current.onDrag?.(pos.x, pos.y, true);
      };
      const onCancel = () => {
        stop();
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onCancel);
      sessionRef.current = {
        startX,
        startY,
        startRect,
        region,
        canvasRect,
        cleanup: () => {
          window.removeEventListener("pointermove", onMove);
          window.removeEventListener("pointerup", onUp);
          window.removeEventListener("pointercancel", onCancel);
        },
      };
    },
    [svgRef, stop],
  );
}
