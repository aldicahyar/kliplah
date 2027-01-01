import type { OutputCanvas } from "../canvas";
import { guideSnap, type DOMRectLike, type Guide, type StageBox } from "../stageGeometry";
import type { BoxRect } from "../textBox";

const ARROW_STEP = 0.01;
const ARROW_STEP_SHIFT = 0.05;
const ARROWS: ReadonlyMap<string, readonly [number, number]> = new Map([
  ["ArrowLeft", [-1, 0]],
  ["ArrowRight", [1, 0]],
  ["ArrowUp", [0, -1]],
  ["ArrowDown", [0, 1]],
]);

export interface SourceLabelPosition {
  x: number;
  y: number;
}

/** Fraction of the canvas with the whole label kept inside, stored with 4 decimals like every overlay. */
function fraction(startPx: number, sizePx: number, canvasPx: number): number {
  const inside = Math.min(Math.max(0, startPx), Math.max(0, canvasPx - sizePx));
  return Math.round((inside / canvasPx) * 10000) / 10000;
}

/** Position after moving the label from where it is drawn, which may be its automatic place. */
export function dragPatch(
  start: BoxRect,
  dxCanvas: number,
  dyCanvas: number,
  canvas: OutputCanvas,
): SourceLabelPosition {
  return {
    x: fraction(start.x + dxCanvas, start.w, canvas.width),
    y: fraction(start.y + dyCanvas, start.h, canvas.height),
  };
}

/** Canvas pixels one press of an arrow key moves a label, or null for any other key. */
export function arrowDelta(key: string, shift: boolean, canvas: OutputCanvas): readonly [number, number] | null {
  const direction = ARROWS.get(key);
  if (!direction) return null;
  const step = shift ? ARROW_STEP_SHIFT : ARROW_STEP;
  return [direction[0] * step * canvas.width, direction[1] * step * canvas.height];
}

export function arrowPatch(
  rect: BoxRect,
  key: string,
  shift: boolean,
  canvas: OutputCanvas,
): SourceLabelPosition | null {
  const delta = arrowDelta(key, shift, canvas);
  return delta ? dragPatch(rect, delta[0], delta[1], canvas) : null;
}

export interface SourceLabelDrag {
  /** Label on the canvas and on the screen when the drag started. */
  rect: BoxRect;
  screenRect: DOMRectLike;
  canvasBox: StageBox;
  canvas: OutputCanvas;
  safeArea: boolean;
}

/** One frame of a drag in screen pixels, pulled to the guides the way text labels are. */
export function dragSourceLabel(
  drag: SourceLabelDrag,
  dxScreen: number,
  dyScreen: number,
): { patch: SourceLabelPosition; guides: Guide[] } {
  const { rect, screenRect: s, canvasBox, canvas, safeArea } = drag;
  const moved: DOMRectLike = {
    left: s.left + dxScreen,
    right: s.right + dxScreen,
    top: s.top + dyScreen,
    bottom: s.bottom + dyScreen,
    width: s.width,
    height: s.height,
  };
  const snap = guideSnap(moved, canvasBox, safeArea, canvas);
  const patch = dragPatch(
    rect,
    ((dxScreen + snap.dx) / canvasBox.width) * canvas.width,
    ((dyScreen + snap.dy) / canvasBox.height) * canvas.height,
    canvas,
  );
  return { patch, guides: snap.guides };
}
