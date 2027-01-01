import { useMemo, useRef } from "react";
import { useOutputCanvas } from "../CanvasContext";
import type { EditAction, EditDoc } from "../doc";
import {
  readSourceLabel,
  sourceLabelDisplayText,
  sourceLabelLayout,
  type SourceLabelLayout,
  type SourceLabelStyle,
} from "../sourceLabel";
import { resizeSize, type DOMRectLike, type Guide, type StageBox } from "../stageGeometry";
import { arrowPatch, dragSourceLabel } from "./sourceLabelGesture";

/** One frame of a pointer gesture; true when nothing changed since it started. */
type GestureFrame = (clientX: number, clientY: number) => boolean;

export interface StageSourceLabelControls {
  text: string;
  style: SourceLabelStyle;
  drag: (
    startX: number,
    startY: number,
    place: { screenRect: DOMRectLike; canvasBox: StageBox; safeArea: boolean },
    onGuides: (guides: Guide[]) => void,
  ) => GestureFrame;
  resize: (centerX: number, centerY: number, startDist: number) => GestureFrame;
  /** Moves the label one step; `key` must be an arrow key. */
  nudge: (key: string, shift: boolean) => void;
}

/** Gestures of the source label on the stage. Each one starts from where the label is drawn at that moment. */
export function useStageSourceLabel(
  doc: EditDoc,
  labelText: string,
  projectStyle: Record<string, unknown> | undefined,
  preview: ((action: EditAction) => void) | undefined,
  autoPlace: readonly [number, number] | null = null,
): StageSourceLabelControls {
  const canvas = useOutputCanvas();
  const baseStyle = useMemo(() => readSourceLabel(doc.style, projectStyle), [doc.style, projectStyle]);
  const style = useMemo(
    () =>
      autoPlace && baseStyle.x === null && baseStyle.y === null
        ? { ...baseStyle, x: autoPlace[0] / canvas.width, y: autoPlace[1] / canvas.height }
        : baseStyle,
    [baseStyle, autoPlace, canvas.width, canvas.height],
  );
  const latestRef = useRef({ style, preview });
  latestRef.current = { style, preview };

  const layoutNow = (): SourceLabelLayout =>
    sourceLabelLayout(sourceLabelDisplayText(labelText), latestRef.current.style, canvas);
  const send = (patch: Record<string, unknown>) => latestRef.current.preview?.({ type: "setSourceLabel", patch });

  return {
    text: doc.source_label_on ? labelText : "",
    style,
    drag: (startX, startY, place, onGuides) => {
      const start = { ...place, rect: layoutNow().rect, canvas };
      return (x, y) => {
        const { patch, guides } = dragSourceLabel(start, x - startX, y - startY);
        onGuides(guides);
        send({ ...patch });
        return x === startX && y === startY;
      };
    },
    resize: (centerX, centerY, startDist) => {
      const startSize = layoutNow().size;
      return (x, y) => {
        const size = resizeSize("source", startSize, startDist, Math.hypot(x - centerX, y - centerY));
        send({ size });
        return size === startSize;
      };
    },
    nudge: (key, shift) => {
      const patch = arrowPatch(layoutNow().rect, key, shift, canvas);
      if (patch) send({ ...patch });
    },
  };
}
