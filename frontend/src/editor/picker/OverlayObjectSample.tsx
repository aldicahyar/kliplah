import type { Overlay } from "../../lib/overlayEdit";
import { StageShape } from "../stage/StageShape";
import { StageSticker } from "../stage/StageSticker";
import { SampleStage } from "./SampleStage";
import {
  sampleObjectOverlay,
  sampleObjectStageHeightPx,
  stillInOutElapsed,
  type SampleDirection,
} from "./animationSample";

// Same fallbacks as StageSticker and StageShape.
const STICKER_DEFAULT_SIZE = 160;
const SHAPE_DEFAULT_W = 260;
const SHAPE_DEFAULT_H = 160;

export interface OverlayObjectSampleProps {
  overlay: Overlay;
  direction: SampleDirection;
  type: string;
  timeS: number | null;
}

function numberOr(value: unknown, fallback: number): number {
  return typeof value === "number" ? value : fallback;
}

function objectStageHeightPx({ type, style, source }: Overlay): number {
  if (type === "sticker") {
    const width = numberOr(style.size, STICKER_DEFAULT_SIZE);
    return sampleObjectStageHeightPx(width, width / (source?.aspect || 1));
  }
  return sampleObjectStageHeightPx(
    numberOr(style.w, SHAPE_DEFAULT_W),
    numberOr(style.h, SHAPE_DEFAULT_H),
  );
}

function ignoreKey(): void {}

/** The selected sticker or shape itself, drawn by the stage components on a miniature stage. */
export function OverlayObjectSample({ overlay, direction, type, timeS }: OverlayObjectSampleProps) {
  const StageObject = overlay.type === "sticker" ? StageSticker : StageShape;
  return (
    <SampleStage heightPx={objectStageHeightPx(overlay)}>
      <StageObject
        overlay={sampleObjectOverlay(overlay, direction, type)}
        stageKey="sample"
        outTime={timeS ?? stillInOutElapsed(direction, type, 0)}
        reducedMotion={false}
        isSelected={false}
        previewVisible
        onKeyDown={ignoreKey}
      />
    </SampleStage>
  );
}
