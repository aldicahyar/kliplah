import canvasTable from "../../../shared/canvas_aspects.json";

export interface SafeAreaPct {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export interface OutputCanvas {
  id: string;
  width: number;
  height: number;
  label: string;
  note: string;
  safeAreaPct: SafeAreaPct;
  legacyFraming: boolean;
  full?: OutputCanvas;
}

const CAPTION_SIDE_MARGIN_PX = 60;

export const REFERENCE_HEIGHT: number = canvasTable.reference_height;
export const NARROW_FOCUS_Y: number = canvasTable.framing.narrow_focus_y;
export const NARROW_TOLERANCE: number = canvasTable.framing.narrow_tolerance;

export const CANVASES: readonly OutputCanvas[] = canvasTable.aspects.map((row) => ({
  id: row.id,
  width: row.width,
  height: row.height,
  label: row.label,
  note: row.note,
  safeAreaPct: {
    top: row.safe_area_pct.top,
    bottom: row.safe_area_pct.bottom,
    left: row.safe_area_pct.left,
    right: row.safe_area_pct.right,
  },
  legacyFraming: row.legacy_framing,
}));

const CANVAS_BY_ID: ReadonlyMap<string, OutputCanvas> = new Map(
  CANVASES.map((c) => [c.id, c]),
);

const foundDefault = CANVAS_BY_ID.get(canvasTable.default);
if (!foundDefault) {
  throw new Error(`Rasio bawaan '${canvasTable.default}' tidak ada di shared/canvas_aspects.json.`);
}

export const DEFAULT_CANVAS: OutputCanvas = foundDefault;
export const MAX_CANVAS_WIDTH: number = Math.max(...CANVASES.map((c) => c.width));

/** Return the canvas for an aspect id; empty falls back silently, unknown logs and falls back. */
export function canvasFor(aspect: string | null | undefined): OutputCanvas {
  if (aspect == null || aspect === "") return DEFAULT_CANVAS;
  const match = CANVAS_BY_ID.get(aspect);
  if (match) return match;
  console.error("Rasio keluaran tidak dikenal: %s. Memakai bawaan %s.", aspect, DEFAULT_CANVAS.id);
  return DEFAULT_CANVAS;
}

export function captionMaxWidth(outputCanvas: OutputCanvas = DEFAULT_CANVAS): number {
  return outputCanvas.width - 2 * CAPTION_SIDE_MARGIN_PX;
}

export function roundHalfUp(value: number): number {
  return Math.floor(value + 0.5);
}

/** Convert a stored offset (px on the 1920 px tall reference canvas) into px on `outputCanvas`. */
export function toCanvasOffset(
  offsetY: number,
  outputCanvas: OutputCanvas = DEFAULT_CANVAS,
): number {
  return roundHalfUp((offsetY * outputCanvas.height) / REFERENCE_HEIGHT);
}

export function isWideCanvas(canvas: OutputCanvas): boolean {
  const base = canvas.full ?? canvas;
  return base.width > base.height;
}

/** Shorter canvas below a title panel of height `top`, remembering the full canvas for orientation rules. */
export function pictureCanvas(canvas: OutputCanvas, top: number): OutputCanvas {
  if (top === 0) return canvas;
  return {
    ...canvas,
    height: Math.max(2, canvas.height - top),
    legacyFraming: false,
    full: canvas,
  };
}

/** Convert a canvas-px offset back into px on the 1920 px tall reference canvas. */
export function toReferenceOffset(
  offsetPx: number,
  outputCanvas: OutputCanvas = DEFAULT_CANVAS,
): number {
  return roundHalfUp((offsetPx * REFERENCE_HEIGHT) / outputCanvas.height);
}
