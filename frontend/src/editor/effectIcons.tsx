import type { ZoomMotion } from "./videoEffects";

const ZOOM_MOTION_ICON_PATHS: Readonly<Record<ZoomMotion, string>> = {
  instant: "M2 15 H7 V5 H13 V15 H18",
  smooth: "M2 15 C5 15 6 5 9 5 H11 C14 5 15 15 18 15",
  slow: "M2 15 C7 15 12 6 16 5 V15 H18",
  zoom_out: "M2 5 C6 5 10 15 18 15",
  breathe: "M2 15 C5 15 7 5 10 5 C13 5 15 15 18 15",
  crash: "M2 15 C3.5 15 4 2 5.5 2 C6.5 2 7 6 8.5 6 H14 C16 6 16.5 15 18 15",
  pulse: "M2 15 C3.5 15 4.5 5 6 5 C10 5 13 15 18 15",
};

/**
 * Monochrome inline SVG curve icon distinguishing all 7 zoom motions.
 */
export function ZoomMotionIcon({ motion, size = 12 }: { motion: ZoomMotion; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="square"
      strokeLinejoin="miter"
      className="editor-fx-icon"
      aria-hidden="true"
    >
      <path d={ZOOM_MOTION_ICON_PATHS[motion]} />
    </svg>
  );
}

/**
 * Monochrome inline arrow icon marking zoom blocks that pan from A to B.
 */
export function ZoomPanIcon({ size = 11 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="square"
      strokeLinejoin="miter"
      className="editor-fx-icon"
      data-testid="zoom-pan-icon"
      aria-label="Geser pusat"
    >
      <path d="M2 8 H13 M9 4 L13 8 L9 12" />
    </svg>
  );
}
