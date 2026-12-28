import { describe, expect, it, vi } from "vitest";
import canvasCases from "../../../shared/canvas_cases.json";
import canvasTable from "../../../shared/canvas_aspects.json";
import {
  CANVASES,
  DEFAULT_CANVAS,
  MAX_CANVAS_WIDTH,
  canvasFor,
  captionMaxWidth,
  toCanvasOffset,
  toReferenceOffset,
} from "../editor/canvas";

describe("editor/canvas", () => {
  it("loads all aspects from shared/canvas_aspects.json in order", () => {
    expect(CANVASES.map((c) => c.id)).toEqual(canvasTable.aspects.map((a) => a.id));
    expect(DEFAULT_CANVAS.id).toBe(canvasTable.default);
    expect(MAX_CANVAS_WIDTH).toBe(Math.max(...canvasTable.aspects.map((a) => a.width)));
    expect(captionMaxWidth(canvasFor("9:16"))).toBe(960);
    expect(captionMaxWidth(canvasFor("16:9"))).toBe(1800);
    expect(canvasFor("9:16").legacyFraming).toBe(true);
    expect(canvasFor("16:9").legacyFraming).toBe(false);
    expect(canvasFor("9:16").safeAreaPct).toEqual({ top: 8, bottom: 20, left: 0, right: 12 });
  });

  it("canvasFor falls back to default for empty or unknown values and logs unknown ones", () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(canvasFor(null)).toBe(DEFAULT_CANVAS);
      expect(canvasFor(undefined)).toBe(DEFAULT_CANVAS);
      expect(canvasFor("")).toBe(DEFAULT_CANVAS);
      expect(errSpy).not.toHaveBeenCalled();

      expect(canvasFor("2:1")).toBe(DEFAULT_CANVAS);
      expect(errSpy).toHaveBeenCalledOnce();
    } finally {
      errSpy.mockRestore();
    }
  });

  it("matches every shared offset_y case", () => {
    for (const row of canvasCases.offset_y) {
      expect(toCanvasOffset(row.offset_y, canvasFor(row.aspect))).toBe(row.expected);
    }
  });

  it("reference offsets survive a round trip in every aspect within one step", () => {
    for (const c of CANVASES) {
      for (const o of [0, 146, 260, 420, 800]) {
        expect(Math.abs(toReferenceOffset(toCanvasOffset(o, c), c) - o)).toBeLessThanOrEqual(1);
      }
    }
  });
});
