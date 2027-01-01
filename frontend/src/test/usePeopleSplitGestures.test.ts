import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { canvasFor } from "../editor/canvas";
import { usePeopleSplitGestures } from "../editor/stage/usePeopleSplitGestures";

const FIRST = [{ x: 0.3, y: 0.45, zoom: 2 }, { x: 0.7, y: 0.45, zoom: 2 }];
const SECOND = [{ x: 0.4, y: 0.5, zoom: 3 }, { x: 0.6, y: 0.5, zoom: 3 }];

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

it("Ctrl+wheel on the next part starts from that part's own people", () => {
  const canvas = document.createElement("div");
  vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 360, 640));
  const canvasRef = { current: canvas };
  const preview = vi.fn();
  const commit = vi.fn();
  const { rerender } = renderHook(
    ({ index, people }) =>
      usePeopleSplitGestures({
        canvasRef, active: true, index, people,
        sourceSize: { width: 1920, height: 1080 }, outputCanvas: canvasFor("9:16"), preview, commit,
      }),
    { initialProps: { index: 0, people: FIRST } },
  );
  const wheel = () =>
    canvas.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, ctrlKey: true, clientX: 180, clientY: 100 }));
  wheel();
  rerender({ index: 1, people: SECOND });
  wheel();
  expect(preview).toHaveBeenLastCalledWith({
    type: "setSplitPerson", index: 1, person: 0, value: { x: 0.4, y: 0.5, zoom: 3.05 },
  });
  // Each part is its own undo step.
  expect(commit).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(400);
  expect(commit).toHaveBeenCalledTimes(2);
});
