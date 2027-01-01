import type { CSSProperties } from "react";
import { useMemo } from "react";
import {
  areaCropCut,
  clamp,
  effectiveFocusY,
  FIT_SOLID_DEFAULT_Y,
  isCropLayout,
  isFitLayout,
  panCrop,
  panFit,
  panRoom,
  readNum,
  sourceBox,
  type SourceSize,
} from "../../lib/framing";
import { DEFAULT_CANVAS, type OutputCanvas } from "../canvas";

export interface StageFramingInput {
  layout: string;
  params: Record<string, unknown>;
  sourceSize: SourceSize | null;
  outputCanvas?: OutputCanvas;
}

export interface StageFramingResult {
  videoStyle: CSSProperties;
  room: { x: boolean; y: boolean };
  needsBlur: boolean;
  drag: (dxPx: number, dyPx: number) => Record<string, number>;
}

const NO_ROOM = { x: false, y: false };

function toPct(value: number, total: number): string {
  return `${((value / total) * 100).toFixed(4)}%`;
}

/** Compute exact video placement CSS, pan room, and canvas-px drag mutations for the stage. */
export function useStageFraming({
  layout,
  params,
  sourceSize,
  outputCanvas = DEFAULT_CANVAS,
}: StageFramingInput): StageFramingResult {
  return useMemo(() => {
    const isCrop = isCropLayout(layout);
    if (!sourceSize || sourceSize.width <= 0 || sourceSize.height <= 0) {
      return {
        videoStyle: { objectFit: isCrop ? "cover" : "contain" },
        room: NO_ROOM,
        needsBlur: false,
        drag: () => ({}),
      };
    }

    const box = sourceBox(layout, params, sourceSize, outputCanvas);
    const room = panRoom(layout, params, sourceSize, outputCanvas);
    const cut = isCrop ? areaCropCut(layout, params, sourceSize, outputCanvas) : null;
    const needsBlur = Boolean(cut && cut.box.width < outputCanvas.width);
    const videoStyle: CSSProperties = {
      position: "absolute",
      left: toPct(box.x, outputCanvas.width),
      top: toPct(box.y, outputCanvas.height),
      width: toPct(box.width, outputCanvas.width),
      height: toPct(box.height, outputCanvas.height),
      objectFit: "fill",
      maxWidth: "none",
      maxHeight: "none",
    };

    const drag = (dxPx: number, dyPx: number): Record<string, number> => {
      if (isCrop) {
        const patch: Record<string, number> = {};
        const next = panCrop(params, dxPx, dyPx, sourceSize, outputCanvas);
        const startX = clamp(readNum(params, "x", 0.5), 0, 1);
        const startFocusY = effectiveFocusY(params, sourceSize, outputCanvas.full ?? outputCanvas);
        if (room.x && dxPx !== 0 && next.x !== startX) {
          patch.x = next.x;
        }
        if (room.y && dyPx !== 0 && next.focus_y !== startFocusY) {
          patch.focus_y = next.focus_y;
        }
        return patch;
      }
      if (isFitLayout(layout)) {
        if (!room.y || dyPx === 0) return {};
        const defaultY = layout === "fit_solid" ? FIT_SOLID_DEFAULT_Y : 0;
        const startY = readNum(params, "y", defaultY);
        const nextY = panFit(layout, params, dyPx, sourceSize, outputCanvas);
        return nextY !== startY ? { y: nextY } : {};
      }
      return {};
    };

    return { videoStyle, room, needsBlur, drag };
  }, [layout, params, sourceSize, outputCanvas]);
}
