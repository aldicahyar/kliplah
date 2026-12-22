import { describe, expect, it } from "vitest";
import {
  addKeyframeAt,
  applyZoomPanPatch,
  clearAllKeyframes,
  moveKeyframeTime,
  setKeyframeAt,
  setKeyframeEase,
  setZoomPan,
  shiftRightSplitKeyframes,
  splitZoomPair,
} from "../editor/stickerKeyframeEdit";
import { MAX_KEYFRAMES, MIN_GAP_S, keyframeState, readStickerKeyframes } from "../editor/stickerKeyframes";
import type { Overlay } from "../lib/overlayEdit";
import { zoomCenter, type ZoomEffect } from "../editor/videoEffects";

function makeSticker(overrides: Partial<Overlay> = {}, styleExtra: Record<string, unknown> = {}): Overlay {
  return {
    id: "stk-1",
    type: "sticker",
    start: 1.0,
    end: 5.0,
    x: 0.4,
    y: 0.6,
    rotation: 0,
    source: { kind: "emoji", emoji: "😀" },
    style: {
      size: 200,
      opacity: 0.9,
      animation: { in: "none", out: "none" },
      ...styleExtra,
    },
    ...overrides,
  };
}

describe("editor/stickerKeyframeEdit", () => {
  it("add keyframe captures current state", () => {
    const base = makeSticker();
    const first = addKeyframeAt(base, 1.5);
    expect(readStickerKeyframes(first)).toEqual([
      { t: 0.5, x: 0.4, y: 0.6, scale: 1, opacity: 1, ease: "easeInOutSine" },
    ]);

    const withTwo = setKeyframeAt(first, 3.5, { x: 0.8, y: 0.2, scale: 1.4, opacity: 0.5 });
    const mid = addKeyframeAt(withTwo, 2.5);
    const kfs = readStickerKeyframes(mid);
    expect(kfs).toHaveLength(3);
    expect(kfs[1].t).toBe(1.5);
    expect(kfs[1].x).toBeCloseTo(0.6, 3);
    expect(kfs[1].scale).toBeCloseTo(1.2, 3);
  });

  it("drag near keyframe updates it instead of adding", () => {
    const withKf = addKeyframeAt(makeSticker(), 2.0); // t=1.0, abs=2.0
    const updated = setKeyframeAt(withKf, 2.02, { x: 0.75, y: 0.25 });
    const kfs = readStickerKeyframes(updated);
    expect(kfs).toHaveLength(1);
    expect(kfs[0].t).toBe(1.0);
    expect(kfs[0].x).toBe(0.75);
    expect(kfs[0].y).toBe(0.25);
  });

  it("limit 20 leaves doc unchanged", () => {
    const twenty = Array.from({ length: MAX_KEYFRAMES }, (_, i) => ({
      t: Number((i * 0.1).toFixed(3)),
      x: 0.5,
      y: 0.5,
      scale: 1,
      opacity: 1,
      ease: "easeInOutSine" as const,
    }));
    const full = makeSticker({}, { keyframes: twenty });
    expect(addKeyframeAt(full, 4.5)).toBe(full);
    expect(setKeyframeAt(full, 4.5, { x: 0.9 })).toBe(full);
  });

  it("move keyframe clamps to block and neighbours", () => {
    const ov = makeSticker({}, {
      keyframes: [
        { t: 0.5, x: 0.2, y: 0.5, scale: 1, opacity: 1, ease: "linear" },
        { t: 1.5, x: 0.5, y: 0.5, scale: 1, opacity: 1, ease: "linear" },
        { t: 2.5, x: 0.8, y: 0.5, scale: 1, opacity: 1, ease: "linear" },
      ],
    });
    const tooLeft = moveKeyframeTime(ov, 1, 0.1);
    expect(readStickerKeyframes(tooLeft)[1].t).toBeGreaterThanOrEqual(0.5 + MIN_GAP_S - 0.001);
    const tooRight = moveKeyframeTime(ov, 1, 3.8);
    expect(readStickerKeyframes(tooRight)[1].t).toBeLessThanOrEqual(2.5 - MIN_GAP_S + 0.001);
    const firstPastStart = moveKeyframeTime(ov, 0, -0.5);
    expect(readStickerKeyframes(firstPastStart)[0].t).toBe(0);
    const lastPastEnd = moveKeyframeTime(ov, 2, 10);
    expect(readStickerKeyframes(lastPastEnd)[2].t).toBe(4.0);
  });

  it("removing last keyframe folds state into base", () => {
    const ov = makeSticker(
      { start: 1.0, end: 5.0, x: 0.5, y: 0.5 },
      {
        size: 200,
        opacity: 0.8,
        keyframes: [
          { t: 0.0, x: 0.2, y: 0.3, scale: 1.5, opacity: 0.5, ease: "linear" },
          { t: 2.0, x: 0.8, y: 0.7, scale: 1.5, opacity: 0.5, ease: "linear" },
        ],
      },
    );
    const oneLeft = {
      ...ov,
      style: {
        ...ov.style,
        keyframes: [{ t: 1.0, x: 0.25, y: 0.75, scale: 1.5, opacity: 0.5, ease: "linear" as const }],
      },
    };
    const cleared = clearAllKeyframes(oneLeft, 2.0);
    expect(cleared.x).toBe(0.25);
    expect(cleared.y).toBe(0.75);
    expect((cleared.style as { size: number }).size).toBe(300);
    expect((cleared.style as { opacity: number }).opacity).toBeCloseTo(0.4, 3);
    expect("keyframes" in cleared.style).toBe(false);
  });

  it("clear all folds at playhead and clamps size 24..1080", () => {
    const ov = makeSticker(
      { start: 1.0, end: 5.0 },
      {
        size: 600,
        opacity: 1.0,
        keyframes: [
          { t: 0.0, x: 0.2, y: 0.2, scale: 0.5, opacity: 1.0, ease: "linear" },
          { t: 2.0, x: 0.8, y: 0.8, scale: 2.5, opacity: 0.5, ease: "linear" },
        ],
      },
    );
    const cleared = clearAllKeyframes(ov, 2.0); // midpoint t=1.0 -> x=0.5, y=0.5, scale=1.5 -> size=900, opacity=0.75
    expect(cleared.x).toBeCloseTo(0.5, 4);
    expect(cleared.y).toBeCloseTo(0.5, 4);
    expect((cleared.style as { size: number }).size).toBe(900);
    expect((cleared.style as { opacity: number }).opacity).toBeCloseTo(0.75, 3);

    const clamped = clearAllKeyframes(ov, 4.0); // after last kf -> scale 2.5 * 600 = 1500 -> clamped 1080
    expect((clamped.style as { size: number }).size).toBe(1080);
  });

  it("setKeyframeEase updates only specified index", () => {
    const ov = makeSticker({}, {
      keyframes: [
        { t: 0.0, x: 0.2, y: 0.5, scale: 1, opacity: 1, ease: "easeInOutSine" },
        { t: 1.0, x: 0.8, y: 0.5, scale: 1, opacity: 1, ease: "easeInOutSine" },
      ],
    });
    const next = setKeyframeEase(ov, 0, "linear");
    expect(readStickerKeyframes(next)[0].ease).toBe("linear");
    expect(readStickerKeyframes(next)[1].ease).toBe("easeInOutSine");
  });

  it("shiftRightSplitKeyframes continues motion seamlessly", () => {
    const ov = makeSticker(
      { start: 1.0, end: 5.0 },
      {
        keyframes: [
          { t: 0.0, x: 0.2, y: 0.5, scale: 0.6, opacity: 1, ease: "linear" },
          { t: 4.0, x: 0.8, y: 0.5, scale: 1.4, opacity: 0.4, ease: "linear" },
        ],
      },
    );
    const right = shiftRightSplitKeyframes({ ...ov, id: "stk-2", start: 2.5 }, ov.start, 2.5);
    const leftSt = keyframeState(readStickerKeyframes(ov), 2.5 - ov.start);
    const rightSt = keyframeState(readStickerKeyframes(right), 0);
    expect(rightSt.x).toBeCloseTo(leftSt.x, 6);
    expect(rightSt.scale).toBeCloseTo(leftSt.scale, 6);
    expect(rightSt.opacity).toBeCloseTo(leftSt.opacity, 6);
  });

  it("set pan on offsets end by 0.2 and near right edge offsets -0.2", () => {
    const mid: ZoomEffect = { id: "z1", type: "zoom", start: 1, end: 3, scale: 1.3, x: 0.5, y: 0.5, motion: "smooth" };
    const on = setZoomPan(mid, true);
    expect(on.end_x).toBeCloseTo(0.7, 4);
    expect(on.end_y).toBeCloseTo(0.5, 4);
    const off = setZoomPan(on, false);
    expect("end_x" in off).toBe(false);
    expect("end_y" in off).toBe(false);

    const edge: ZoomEffect = { ...mid, x: 0.85 };
    const edgeOn = setZoomPan(edge, true);
    expect(edgeOn.end_x).toBeCloseTo(0.65, 4);
  });

  it("split panned zoom splits A-c-B", () => {
    const orig: ZoomEffect = {
      id: "z1",
      type: "zoom",
      start: 1.0,
      end: 5.0,
      scale: 1.4,
      x: 0.2,
      y: 0.3,
      end_x: 0.8,
      end_y: 0.7,
      motion: "smooth",
    };
    const [midX, midY] = zoomCenter(orig, 3.0);
    const [left, right] = splitZoomPair(orig, 3.0, "z2");
    expect(left.end_x).toBeCloseTo(midX, 4);
    expect(left.end_y).toBeCloseTo(midY, 4);
    expect(right.x).toBeCloseTo(midX, 4);
    expect(right.y).toBeCloseTo(midY, 4);
    expect(right.end_x).toBe(0.8);
    expect(right.end_y).toBe(0.7);
  });

  it("applyZoomPanPatch pairs missing end coordinate from start center when zoom has no pan", () => {
    const noPan: ZoomEffect = {
      id: "z1",
      type: "zoom",
      start: 1.0,
      end: 5.0,
      scale: 1.4,
      x: 0.3,
      y: 0.6,
      motion: "smooth",
    };
    expect(applyZoomPanPatch(noPan, { end_x: 0.8 })).toEqual({ end_x: 0.8, end_y: 0.6 });
    expect(applyZoomPanPatch(noPan, { end_y: 0.2 })).toEqual({ end_x: 0.3, end_y: 0.2 });
    expect(applyZoomPanPatch(noPan, { end_x: 1.5, end_y: -0.2 })).toEqual({ end_x: 1, end_y: 0 });
  });

  it("applyZoomPanPatch keeps single-axis update when zoom already has pan and ignores empty patch", () => {
    const withPan: ZoomEffect = {
      id: "z1",
      type: "zoom",
      start: 1.0,
      end: 5.0,
      scale: 1.4,
      x: 0.3,
      y: 0.6,
      end_x: 0.7,
      end_y: 0.4,
      motion: "smooth",
    };
    expect(applyZoomPanPatch(withPan, { end_x: 0.85 })).toEqual({ end_x: 0.85 });
    expect(applyZoomPanPatch(withPan, { end_y: 0.25 })).toEqual({ end_y: 0.25 });
    expect(applyZoomPanPatch(withPan, {})).toEqual({});
    expect(applyZoomPanPatch(withPan, { end_x: Number.NaN })).toEqual({});
  });
});
