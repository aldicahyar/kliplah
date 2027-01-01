import { useCallback, useEffect, useRef, type RefObject } from "react";
import type { SourceSize } from "../../lib/framing";
import { panPerson, partIndexAt, personCuts, samePeople, splitParts, zoomPerson, type SplitPerson } from "../../lib/peopleSplit";
import type { OutputCanvas } from "../canvas";
import type { EditAction } from "../doc";

/** One notch of the wheel, and the pause after which the enlargement is saved. */
export const WHEEL_ZOOM_STEP = 0.05;
export const WHEEL_COMMIT_MS = 400;

export interface PeopleSplitGesturesInput {
  canvasRef: RefObject<HTMLElement | null>;
  /** The part under the playhead is a split one, selected, and may be changed. */
  active: boolean;
  index: number;
  people: SplitPerson[];
  sourceSize: SourceSize | null;
  outputCanvas: OutputCanvas;
  preview?: (action: EditAction) => void;
  commit?: () => void;
}

export interface PeopleSplitGestures {
  active: boolean;
  /** Call on press; the returned function takes the pointer's place and tells whether nobody moved. */
  beginDrag: (clientX: number, clientY: number) => (px: number, py: number) => boolean;
  /** Save an enlargement that still waits for the wheel to stop. */
  flush: () => void;
}

/** Drag and Ctrl+wheel on the people of a split part, straight on the stage. */
export function usePeopleSplitGestures(input: PeopleSplitGesturesInput): PeopleSplitGestures {
  const inputRef = useRef(input);
  inputRef.current = input;
  const { canvasRef } = input;
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Several wheel events can arrive before the change comes back through props. */
  const wheeledRef = useRef(new Map<number, SplitPerson>());
  const wheeledPartRef = useRef(input.index);

  const flush = useCallback(() => {
    if (timerRef.current === null) return;
    clearTimeout(timerRef.current);
    timerRef.current = null;
    wheeledRef.current.clear();
    inputRef.current.commit?.();
  }, []);

  const beginDrag = useCallback(
    (clientX: number, clientY: number) => {
      flush();
      // Everything is fixed on press: the part under the playhead may change during the drag.
      const { index, people, sourceSize, outputCanvas } = inputRef.current;
      const box = canvasRef.current?.getBoundingClientRect();
      if (!box || box.width <= 0 || box.height <= 0 || !sourceSize || people.length === 0) return () => true;
      const fullCanvas = outputCanvas.full ?? outputCanvas;
      const topOffset = outputCanvas.full ? outputCanvas.full.height - outputCanvas.height : 0;
      const toCanvasX = fullCanvas.width / box.width;
      const toCanvasY = fullCanvas.height / box.height;
      const person = partIndexAt(
        (clientX - box.left) * toCanvasX,
        (clientY - box.top) * toCanvasY - topOffset,
        people.length,
        outputCanvas,
      );
      const start = people[person];
      const part = splitParts(people.length, fullCanvas)[person];
      const shown = outputCanvas.full && sourceSize ? personCuts(people, sourceSize, outputCanvas)[person] : undefined;
      return (px: number, py: number) => {
        const dx = (px - clientX) * toCanvasX;
        const dy = (py - clientY) * toCanvasY;
        const value = dx === 0 && dy === 0 ? start : panPerson(start, dx, dy, part, sourceSize, shown);
        inputRef.current.preview?.({ type: "setSplitPerson", index, person, value });
        return samePeople([value], [start]);
      };
    },
    [canvasRef, flush],
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      const { active, index, people, sourceSize, outputCanvas, preview } = inputRef.current;
      if (!active || !sourceSize) return;
      const box = canvas.getBoundingClientRect();
      if (box.width <= 0 || box.height <= 0) return;
      e.preventDefault();
      // What waits belongs to the part it was made on.
      if (wheeledPartRef.current !== index) flush();
      wheeledPartRef.current = index;
      const fullCanvas = outputCanvas.full ?? outputCanvas;
      const topOffset = outputCanvas.full ? outputCanvas.full.height - outputCanvas.height : 0;
      const x = ((e.clientX - box.left) / box.width) * fullCanvas.width;
      const y = ((e.clientY - box.top) / box.height) * fullCanvas.height - topOffset;
      const person = partIndexAt(x, y, people.length, outputCanvas);
      const current = wheeledRef.current.get(person) ?? people[person];
      const step = e.deltaY < 0 ? WHEEL_ZOOM_STEP : -WHEEL_ZOOM_STEP;
      const value = zoomPerson(current, current.zoom + step);
      if (value.zoom === current.zoom) return;
      wheeledRef.current.set(person, value);
      preview?.({ type: "setSplitPerson", index, person, value });
      if (timerRef.current !== null) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(flush, WHEEL_COMMIT_MS);
    };
    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      canvas.removeEventListener("wheel", onWheel);
      flush();
    };
  }, [canvasRef, flush]);

  return { active: input.active, beginDrag, flush };
}
