import { describe, expect, it } from "vitest";
import {
  clampZoom,
  fitPxPerSec,
  MAX_PX_PER_SEC,
  pxToSec,
  rulerTicks,
  secToPx,
  type TimelineView,
  WHEEL_LINE_PX,
  wheelDeltaPx,
} from "../editor/timelineMath";

describe("editor/timelineMath", () => {
  it("converts seconds <-> pixels round-trip with scrollLeft", () => {
    const view: TimelineView = { pxPerSec: 40, scrollLeft: 120, width: 800 };
    const px = secToPx(5.5, view);
    expect(px).toBe(5.5 * 40 - 120);
    expect(pxToSec(px, view)).toBeCloseTo(5.5, 5);
  });

  it("clamps zoom between fit-width and MAX_PX_PER_SEC (200)", () => {
    expect(MAX_PX_PER_SEC).toBe(200);
    const fit = fitPxPerSec(20, 800); // 40 px/s
    expect(fit).toBe(40);
    expect(clampZoom(10, 20, 800)).toBe(40);
    expect(clampZoom(300, 20, 800)).toBe(200);
    expect(clampZoom(100, 20, 800)).toBe(100);
  });

  it("adapts ruler tick spacing to zoom level", () => {
    const zoomedOut = rulerTicks({ pxPerSec: 15, scrollLeft: 0, width: 800 }, 60);
    const zoomedIn = rulerTicks({ pxPerSec: 160, scrollLeft: 0, width: 800 }, 10);
    expect(zoomedOut.length).toBeGreaterThan(0);
    expect(zoomedIn.length).toBeGreaterThan(0);
    // Zoomed-in ticks have smaller step between major ticks than zoomed-out ticks
    const outMajors = zoomedOut.filter((t) => t.major);
    const inMajors = zoomedIn.filter((t) => t.major);
    expect(inMajors[1].t - inMajors[0].t).toBeLessThan(outMajors[1].t - outMajors[0].t);
  });

  it("wheelDeltaPx converts pixel, line, and page delta modes", () => {
    expect(wheelDeltaPx(100, 0, 500)).toBe(100);
    expect(wheelDeltaPx(3, 1, 500)).toBe(3 * WHEEL_LINE_PX);
    expect(wheelDeltaPx(1, 2, 500)).toBe(500);
    expect(wheelDeltaPx(-2, 1, 500)).toBe(-2 * WHEEL_LINE_PX);
    expect(wheelDeltaPx(-1, 2, 640)).toBe(-640);
  });
});
