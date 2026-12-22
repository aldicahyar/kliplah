import { keyframeAtPlayhead, readStickerKeyframes } from "../stickerKeyframes";
import type { Overlay } from "../../lib/overlayEdit";
import { CANVAS_H, CANVAS_W } from "../stageGeometry";

export interface StickerMotionPathProps {
  overlay: Overlay | null;
  outTime: number;
}

/**
 * Non-interactive SVG motion path drawn on the stage for the selected sticker with >= 2 keyframes.
 */
export function StickerMotionPath({ overlay, outTime }: StickerMotionPathProps) {
  if (!overlay || overlay.type !== "sticker") return null;
  const kfs = readStickerKeyframes(overlay);
  if (kfs.length < 2) return null;

  const activeIdx = keyframeAtPlayhead(overlay, outTime);
  const points = kfs
    .map((kf) => `${(kf.x * CANVAS_W).toFixed(1)},${(kf.y * CANVAS_H).toFixed(1)}`)
    .join(" ");

  return (
    <svg
      data-testid="sticker-motion-path"
      className="editor-stage-motion-path"
      viewBox={`0 0 ${CANVAS_W} ${CANVAS_H}`}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <polyline
        points={points}
        fill="none"
        stroke="var(--ink-soft)"
        strokeWidth="3"
      />
      {kfs.map((kf, idx) => (
        <circle
          key={`${idx}-${kf.t}`}
          data-testid={`sticker-motion-point-${idx}`}
          data-active={idx === activeIdx ? "true" : "false"}
          cx={kf.x * CANVAS_W}
          cy={kf.y * CANVAS_H}
          r={idx === activeIdx ? 12 : 9}
          fill={idx === activeIdx ? "var(--ink)" : "var(--ink-soft)"}
        />
      ))}
    </svg>
  );
}
