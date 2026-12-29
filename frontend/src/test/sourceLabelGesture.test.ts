import { describe, expect, it } from "vitest";
import { canvasFor } from "../editor/canvas";
import { arrowPatch, dragPatch, dragSourceLabel } from "../editor/stage/sourceLabelGesture";

const CANVAS = canvasFor("9:16");
const AUTO = { x: 54, y: 153.6, w: 300, h: 60 };

describe("sourceLabelGesture", () => {
  it("does not jump when a drag starts from the automatic place", () => {
    expect(dragPatch(AUTO, 0, 0, CANVAS)).toEqual({ x: 0.05, y: 0.08 });
  });

  it("stores 4 decimals and keeps the whole label inside", () => {
    expect(dragPatch(AUTO, 100, 33, CANVAS)).toEqual({ x: 0.1426, y: 0.0972 });
    expect(dragPatch(AUTO, -9999, -9999, CANVAS)).toEqual({ x: 0, y: 0 });
    expect(dragPatch(AUTO, 9999, 9999, CANVAS)).toEqual({ x: 0.7222, y: 0.9688 });
    expect(dragPatch({ ...AUTO, w: 5000 }, 40, 0, CANVAS).x).toBe(0);
  });

  it("moves 1% per arrow, 5% with Shift, and ignores other keys", () => {
    expect(arrowPatch(AUTO, "ArrowRight", false, CANVAS)).toEqual({ x: 0.06, y: 0.08 });
    expect(arrowPatch(AUTO, "ArrowDown", true, CANVAS)).toEqual({ x: 0.05, y: 0.13 });
    expect(arrowPatch(AUTO, "ArrowUp", false, CANVAS)).toEqual({ x: 0.05, y: 0.07 });
    expect(arrowPatch(AUTO, "Enter", false, CANVAS)).toBeNull();
    expect(arrowPatch(AUTO, "toString", false, CANVAS)).toBeNull();
  });

  it("snaps the middle of the label to the middle of the canvas", () => {
    const drag = {
      rect: AUTO,
      screenRect: { left: 18, right: 118, top: 51.2, bottom: 71.2, width: 100, height: 20 },
      canvasBox: { left: 0, top: 0, width: 360, height: 640 },
      canvas: CANVAS,
      safeArea: false,
    };
    const { patch, guides } = dragSourceLabel(drag, 109, 100);
    expect(guides).toEqual(["vcenter"]);
    expect(patch.x).toBeCloseTo((1080 - 300) / 2 / 1080, 4);
  });
});
