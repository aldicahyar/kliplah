import { describe, expect, it, vi } from "vitest";
import { canvasFor } from "../editor/canvas";
import { drawPeopleSplit } from "../editor/stage/peopleSplitDraw";

const HD = { width: 1920, height: 1080 };
const PEOPLE = [{ x: 0.25, y: 0.4, zoom: 1.5 }, { x: 0.75, y: 0.5, zoom: 2 }];

function drawnBoxes(
  people: typeof PEOPLE,
  aspect: string,
  picture: { width: number; height: number },
  target: { width: number; height: number },
) {
  const drawImage = vi.fn();
  const source = document.createElement("canvas");
  drawPeopleSplit({ drawImage }, { source, ...picture }, people, HD, canvasFor(aspect), target);
  expect(drawImage.mock.calls.every(([image]) => image === source)).toBe(true);
  return drawImage.mock.calls.map(([, ...box]) => box);
}

describe("editor/stage/peopleSplitDraw", () => {
  it("cuts each person from the source's own size and scales that to the small video", () => {
    const boxes = drawnBoxes(PEOPLE, "9:16", { width: 854, height: 480 }, { width: 540, height: 960 });
    // At 1920x1080 the crops are 810x720 at 75,72 and 608x540 at 1136,270.
    const sx = 854 / 1920;
    const sy = 480 / 1080;
    expect(boxes).toHaveLength(2);
    [75 * sx, 72 * sy, 810 * sx, 720 * sy, 0, 0, 540, 480].forEach((value, i) =>
      expect(boxes[0][i]).toBeCloseTo(value, 6),
    );
    [1136 * sx, 270 * sy, 608 * sx, 540 * sy, 0, 480, 540, 480].forEach((value, i) =>
      expect(boxes[1][i]).toBeCloseTo(value, 6),
    );
  });

  it("puts people side by side on a wide canvas", () => {
    const boxes = drawnBoxes(PEOPLE, "16:9", HD, { width: 960, height: 540 });
    expect(boxes.map((box) => box.slice(4))).toEqual([[0, 0, 480, 540], [480, 0, 480, 540]]);
  });

  it("leaves no gap between parts on a small canvas", () => {
    const three = [...PEOPLE, { x: 0.5, y: 0.5, zoom: 1 }];
    const boxes = drawnBoxes(three, "16:9", HD, { width: 240, height: 136 }).map((box) => box.slice(4));
    expect(boxes).toEqual([[0, 0, 80, 136], [80, 0, 80, 136], [160, 0, 80, 136]]);
    const odd = drawnBoxes(three, "4:5", HD, { width: 191, height: 239 }).map((box) => box.slice(4));
    expect(odd[0][3] + odd[1][3] + odd[2][3]).toBe(239);
    expect(odd.every((box) => box.every(Number.isInteger))).toBe(true);
  });
});
