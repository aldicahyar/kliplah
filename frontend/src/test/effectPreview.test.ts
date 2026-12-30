import { describe, expect, it } from "vitest";
import { DEFAULT_CANVAS, type OutputCanvas } from "../editor/canvas";
import {
  PREVIEW_SECOND_SHOT_TRANSFORM,
  PREVIEW_TRANS_CYCLE_S,
  PREVIEW_ZOOM_CYCLE_S,
  TRANSITION_PREVIEW_META,
  ZOOM_PREVIEW_META,
  computePreviewStageFx,
  effectPreviewKey,
  evaluateEffectPreview,
} from "../editor/effectPreview";
import {
  TABLE,
  TRANSITION_DEFAULT_DURATION,
  TRANSITION_LABELS,
  TRANSITION_TYPES,
  ZOOM_MOTIONS,
  ZOOM_MOTION_LABELS,
  type SegmentWithTransitionLike,
  type TransitionType,
  type ZoomEffect,
  type ZoomMotion,
  videoEffectState,
  zoomBlockScale,
  zoomWindow,
} from "../editor/videoEffects";

const EXPECTED_ZOOM_SUBLABELS: Record<ZoomMotion, string> = {
  instant: "lompat 1,3×",
  smooth: "ramp 0,25 dtk",
  slow: "sine 2,0 dtk",
  zoom_out: "1,3× → 1,0×",
  breathe: "naik-turun sine",
  crash: "ramp 0,10 dtk",
  pulse: "cepat → surut",
};

const EXPECTED_TRANSITION_SUBLABELS: Record<TransitionType, string> = {
  dip_black: "0,40 dtk",
  dip_white: "0,40 dtk",
  flash: "0,20 dtk",
  zoom_through: "0,40 dtk",
  flash_zoom: "0,40 dtk",
  double_flash: "0,35 dtk",
  warm_flash: "0,35 dtk",
  dip_snap: "0,35 dtk",
  blur_through: "0,45 dtk",
  glitch: "0,30 dtk",
};

const SQUARE_CANVAS: OutputCanvas = {
  ...DEFAULT_CANVAS,
  id: "1:1",
  width: 1080,
  height: 1080,
};

describe("editor/effectPreview", () => {
  it("exports expected cycle constants and second-shot transform", () => {
    expect(PREVIEW_ZOOM_CYCLE_S).toBe(2.6);
    expect(PREVIEW_TRANS_CYCLE_S).toBe(1.6);
    expect(PREVIEW_SECOND_SHOT_TRANSFORM).toBe("translate(-10%, -2%) scale(1.22)");
  });

  it("defines non-empty metadata and exact sub-labels for all 7 zoom motions", () => {
    expect(ZOOM_MOTIONS).toHaveLength(7);
    for (const motion of ZOOM_MOTIONS) {
      const meta = ZOOM_PREVIEW_META[motion];
      expect(meta.subLabel).toBe(EXPECTED_ZOOM_SUBLABELS[motion]);
      expect(meta.badgeMeta.length).toBeGreaterThan(0);
      expect(meta.stillScale).toBeGreaterThanOrEqual(1);
      expect(meta.stillScale).toBeLessThanOrEqual(TABLE.zoom.scale_max);
      expect(meta.stillColor).toBeNull();
      expect(meta.stillAlpha).toBe(0);
      expect(meta.stillBlur).toBe(0);
      expect(meta.stillGlitch).toBe(0);
    }
  });

  it("defines non-empty metadata and exact sub-labels for all 10 transitions", () => {
    expect(TRANSITION_TYPES).toHaveLength(10);
    for (const type of TRANSITION_TYPES) {
      const meta = TRANSITION_PREVIEW_META[type];
      expect(meta.subLabel).toBe(EXPECTED_TRANSITION_SUBLABELS[type]);
      expect(meta.badgeMeta.length).toBeGreaterThan(0);
      expect(meta.stillScale).toBeGreaterThanOrEqual(1);
      expect(meta.stillScale).toBeLessThanOrEqual(TABLE.zoom.scale_max);
      expect(meta.stillAlpha).toBeGreaterThanOrEqual(0);
      expect(meta.stillAlpha).toBeLessThanOrEqual(1);
      expect(meta.stillBlur).toBeGreaterThanOrEqual(0);
      expect(meta.stillBlur).toBeLessThanOrEqual(TABLE.transition.blur_through.blur_max_px);
      expect(meta.stillGlitch).toBeGreaterThanOrEqual(0);
      expect(meta.stillGlitch).toBeLessThanOrEqual(1);
    }
    expect(TRANSITION_PREVIEW_META.warm_flash.stillColor).toBe("#FFE8B5");
    expect(TRANSITION_PREVIEW_META.blur_through.stillBlur).toBeGreaterThan(0);
    expect(TRANSITION_PREVIEW_META.glitch.stillGlitch).toBeGreaterThan(0);
  });

  it("evaluates zoom previews by reusing zoomBlockScale with a 1.9s block from 0.25s in a 2.6s cycle", () => {
    const sampleTimes = [0, 0.24, 0.25, 0.4, 1.2, 2.14, 2.15, 2.85, -0.45];
    for (const motion of ZOOM_MOTIONS) {
      const refEffect: ZoomEffect = {
        id: "preview-zoom",
        type: "zoom",
        start: 0.25,
        end: 2.15,
        scale: TABLE.zoom.default_scale,
        x: 0.5,
        y: 0.5,
        motion,
      };
      for (const elapsedS of sampleTimes) {
        const wrapped = ((elapsedS % PREVIEW_ZOOM_CYCLE_S) + PREVIEW_ZOOM_CYCLE_S) % PREVIEW_ZOOM_CYCLE_S;
        const expectedScale = zoomBlockScale(refEffect, wrapped);
        const [expectedX0, expectedY0] = zoomWindow(expectedScale, 0.5, 0.5, SQUARE_CANVAS);
        const sample = evaluateEffectPreview({ kind: "zoom", motion }, elapsedS, SQUARE_CANVAS);

        expect(sample.scale).toBeCloseTo(expectedScale, 6);
        expect(sample.x0).toBeCloseTo(expectedX0, 6);
        expect(sample.y0).toBeCloseTo(expectedY0, 6);
        expect(sample.color).toBeNull();
        expect(sample.alpha).toBe(0);
        expect(sample.blur).toBe(0);
        expect(sample.glitch).toBe(0);
        expect(sample.secondShot).toBe(false);
        expect(sample.progress).toBeCloseTo(wrapped / PREVIEW_ZOOM_CYCLE_S, 6);
      }
    }
  });

  it("evaluates transition previews with cut at 0.8s inside a 1.6s cycle and flips secondShot at 0.8s", () => {
    const sampleTimes = [0, 0.7, 0.79, 0.8, 0.85, 1.5, 2.4];
    for (const type of TRANSITION_TYPES) {
      const segs: SegmentWithTransitionLike[] = [
        { start: 0, end: 0.8 },
        {
          start: 0.8,
          end: PREVIEW_TRANS_CYCLE_S,
          transition: { type, duration: TRANSITION_DEFAULT_DURATION[type] },
        },
      ];
      for (const elapsedS of sampleTimes) {
        const wrapped =
          ((elapsedS % PREVIEW_TRANS_CYCLE_S) + PREVIEW_TRANS_CYCLE_S) % PREVIEW_TRANS_CYCLE_S;
        const expected = videoEffectState(wrapped, [], segs, DEFAULT_CANVAS);
        const sample = evaluateEffectPreview({ kind: "transition", type }, elapsedS);

        expect(sample.scale).toBeCloseTo(expected.scale, 6);
        expect(sample.x0).toBeCloseTo(expected.x0, 6);
        expect(sample.y0).toBeCloseTo(expected.y0, 6);
        expect(sample.color).toBe(expected.color);
        expect(sample.alpha).toBeCloseTo(expected.alpha, 6);
        expect(sample.blur).toBeCloseTo(expected.blur, 6);
        expect(sample.glitch).toBeCloseTo(expected.glitch, 6);
        expect(sample.secondShot).toBe(wrapped >= 0.8);
        expect(sample.progress).toBeCloseTo(wrapped / PREVIEW_TRANS_CYCLE_S, 6);
      }
    }
  });

  it("returns static meta-matched representative state with progress=0 when reducedMotion is true", () => {
    const elapsedVariants = [0, 0.5, 0.8, 1.9, 10.2];
    for (const motion of ZOOM_MOTIONS) {
      const meta = ZOOM_PREVIEW_META[motion];
      const [expectedX0, expectedY0] = zoomWindow(meta.stillScale, 0.5, 0.5, DEFAULT_CANVAS);
      for (const elapsedS of elapsedVariants) {
        const sample = evaluateEffectPreview({ kind: "zoom", motion }, elapsedS, DEFAULT_CANVAS, true);
        expect(sample.scale).toBeCloseTo(meta.stillScale, 6);
        expect(sample.x0).toBeCloseTo(expectedX0, 6);
        expect(sample.y0).toBeCloseTo(expectedY0, 6);
        expect(sample.color).toBe(meta.stillColor);
        expect(sample.alpha).toBe(meta.stillAlpha);
        expect(sample.blur).toBe(meta.stillBlur);
        expect(sample.glitch).toBe(meta.stillGlitch);
        expect(sample.secondShot).toBe(false);
        expect(sample.progress).toBe(0);
      }
    }
    for (const type of TRANSITION_TYPES) {
      const meta = TRANSITION_PREVIEW_META[type];
      const [expectedX0, expectedY0] = zoomWindow(meta.stillScale, 0.5, 0.5, DEFAULT_CANVAS);
      for (const elapsedS of elapsedVariants) {
        const sample = evaluateEffectPreview({ kind: "transition", type }, elapsedS, DEFAULT_CANVAS, true);
        expect(sample.scale).toBeCloseTo(meta.stillScale, 6);
        expect(sample.x0).toBeCloseTo(expectedX0, 6);
        expect(sample.y0).toBeCloseTo(expectedY0, 6);
        expect(sample.color).toBe(meta.stillColor);
        expect(sample.alpha).toBeCloseTo(meta.stillAlpha, 6);
        expect(sample.blur).toBeCloseTo(meta.stillBlur, 6);
        expect(sample.glitch).toBeCloseTo(meta.stillGlitch, 6);
        expect(sample.secondShot).toBe(false);
        expect(sample.progress).toBe(0);
      }
    }
  });

  it("computes stage preview styles, filters, badges, and centered transform origins", () => {
    const zoomFx = computePreviewStageFx({ kind: "zoom", motion: "instant" }, 0.5);
    expect(zoomFx.badgeText).toBe(`Pratinjau sementara · ${ZOOM_MOTION_LABELS.instant}`);
    expect(zoomFx.badgeMeta).toBe("lompat 1,3×");
    expect(zoomFx.wrapStyle?.transformOrigin).toBe("50% 50%");
    expect(zoomFx.wrapStyle?.transform).toContain("scale(1.3)");
    expect(zoomFx.filter).toBeUndefined();
    expect(zoomFx.colorStyle).toBeNull();
    expect(zoomFx.glitch).toBe(0);

    const idleTrans = computePreviewStageFx({ kind: "transition", type: "dip_black" }, 0);
    expect(idleTrans.wrapStyle).toBeUndefined();
    expect(idleTrans.filter).toBeUndefined();
    expect(idleTrans.colorStyle).toBeNull();
    expect(idleTrans.secondShot).toBe(false);

    const secondShotFx = computePreviewStageFx({ kind: "transition", type: "dip_black" }, 0.9);
    expect(secondShotFx.secondShot).toBe(true);
    expect(secondShotFx.wrapStyle?.transformOrigin).toBe("50% 50%");
    expect(secondShotFx.wrapStyle?.transform).toContain(PREVIEW_SECOND_SHOT_TRANSFORM);

    const warmFx = computePreviewStageFx({ kind: "transition", type: "warm_flash" }, 0.8);
    expect(warmFx.badgeText).toBe(`Pratinjau sementara · ${TRANSITION_LABELS.warm_flash}`);
    expect(warmFx.badgeMeta).toBe("0,35 dtk");
    expect(warmFx.colorStyle?.backgroundColor).toBe("#FFE8B5");
    expect(warmFx.colorStyle?.opacity).toBeCloseTo(TABLE.transition.warm_flash_alpha_peak, 6);

    const blurFx = computePreviewStageFx({ kind: "transition", type: "blur_through" }, 0.8);
    expect(blurFx.badgeText).toBe(`Pratinjau sementara · ${TRANSITION_LABELS.blur_through}`);
    expect(blurFx.filter).toMatch(/^blur\(\d+\.\d{2}px\)$/);
    expect(blurFx.filter).toBe(`blur(${TABLE.transition.blur_through.blur_max_px.toFixed(2)}px)`);

    const glitchFx = computePreviewStageFx({ kind: "transition", type: "glitch" }, 0.8);
    expect(glitchFx.badgeText).toBe(`Pratinjau sementara · ${TRANSITION_LABELS.glitch}`);
    expect(glitchFx.glitch).toBeGreaterThan(0);
    expect(glitchFx.colorStyle?.backgroundColor).toBe("#FFFFFF");

    const glitchReducedA = computePreviewStageFx({ kind: "transition", type: "glitch" }, 0.1, DEFAULT_CANVAS, true);
    const glitchReducedB = computePreviewStageFx({ kind: "transition", type: "glitch" }, 1.2, DEFAULT_CANVAS, true);
    expect(glitchReducedA).toEqual(glitchReducedB);
    expect(glitchReducedA.progress).toBe(0);
    expect(glitchReducedA.glitch).toBe(TRANSITION_PREVIEW_META.glitch.stillGlitch);
  });

  it("generates unique stable keys via effectPreviewKey", () => {
    const keys = [
      ...ZOOM_MOTIONS.map((motion) => effectPreviewKey({ kind: "zoom", motion })),
      ...TRANSITION_TYPES.map((type) => effectPreviewKey({ kind: "transition", type })),
    ];
    expect(new Set(keys).size).toBe(17);
    expect(effectPreviewKey({ kind: "zoom", motion: "crash" })).toBe(
      effectPreviewKey({ kind: "zoom", motion: "crash" }),
    );
    expect(effectPreviewKey({ kind: "transition", type: "glitch" })).toBe(
      effectPreviewKey({ kind: "transition", type: "glitch" }),
    );
  });

  it("adds overscan scale whenever glitch shiftPx is non-zero to avoid black edge seams", () => {
    const shot1Glitch = computePreviewStageFx({ kind: "transition", type: "glitch" }, 0.72);
    expect(shot1Glitch.glitch).toBeGreaterThan(0);
    expect(shot1Glitch.wrapStyle?.transform).toMatch(/^translateX\(-?[1-9]\d*px\) scale\(1\.\d+\)/);

    const shot2Glitch = computePreviewStageFx({ kind: "transition", type: "glitch" }, 0.86);
    expect(shot2Glitch.secondShot).toBe(true);
    expect(shot2Glitch.wrapStyle?.transform).toContain(PREVIEW_SECOND_SHOT_TRANSFORM);
    expect(shot2Glitch.wrapStyle?.transform).toMatch(/^translateX\(-?[1-9]\d*px\) scale\(1\.\d+\) /);
  });
});
