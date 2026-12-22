import type { ZoomMotion } from "./videoEffects";

/**
 * Monochrome inline SVG curve icon distinguishing instant / smooth / slow zoom motion.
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
      {motion === "instant" ? (
        <path d="M2 15 H7 V5 H13 V15 H18" />
      ) : motion === "smooth" ? (
        <path d="M2 15 C5 15 6 5 9 5 H11 C14 5 15 15 18 15" />
      ) : (
        <path d="M2 15 C7 15 12 6 16 5 V15 H18" />
      )}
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
