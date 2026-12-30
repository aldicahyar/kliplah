import { describe, expect, it } from "vitest";
import casesData from "../../../shared/video_effect_cases.json";
import {
  TABLE,
  TRANSITION_TYPES,
  TRANSITION_LABELS,
  ZOOM_MOTIONS,
  ZOOM_MOTION_LABELS,
  type SegmentWithTransitionLike,
  type ZoomEffect,
  ease,
  effectiveTransitions,
  isTransitionType,
  isZoomMotion,
  joinTime,
  videoEffectState,
  zoomBlockScale,
  zoomCenter,
  zoomWindow,
} from "../editor/videoEffects";

const TOL = casesData.tolerance;

type RawCase = (typeof casesData.cases)[number];

function toZoomEffects(raw: RawCase["effects"]): ZoomEffect[] {
  return raw.map((e) => {
    if (!isZoomMotion(e.motion)) {
      throw new Error(`Invalid fixture motion: ${e.motion}`);
    }
    return {
      id: e.id,
      type: "zoom",
      start: e.start,
      end: e.end,
      scale: e.scale,
      x: e.x,
      y: e.y,
      motion: e.motion,
      ...("end_x" in e && typeof e.end_x === "number" ? { end_x: e.end_x } : {}),
      ...("end_y" in e && typeof e.end_y === "number" ? { end_y: e.end_y } : {}),
    };
  });
}

function toSegments(raw: RawCase["segments"]): SegmentWithTransitionLike[] {
  return raw.map((s) => {
    const tr = "transition" in s ? s.transition : null;
    if (tr && !isTransitionType(tr.type)) {
      throw new Error(`Invalid fixture transition type: ${tr.type}`);
    }
    return {
      start: s.start,
      end: s.end,
      transition: tr && isTransitionType(tr.type) ? { type: tr.type, duration: tr.duration } : null,
    };
  });
}

function expectedNumber(obj: object, key: "blur" | "glitch"): number {
  const val = key in obj ? Reflect.get(obj, key) : undefined;
  return typeof val === "number" ? val : 0;
}

describe("editor/videoEffects (shared/video_effect_cases.json)", () => {
  for (const c of casesData.cases) {
    it(`videoEffectState matches shared fixture: ${c.name}`, () => {
      const st = videoEffectState(c.t, toZoomEffects(c.effects), toSegments(c.segments));
      expect(st.scale).toBeCloseTo(c.expected.scale, 6);
      expect(Math.abs(st.scale - c.expected.scale)).toBeLessThanOrEqual(TOL);
      expect(Math.abs(st.x0 - c.expected.x0)).toBeLessThanOrEqual(TOL);
      expect(Math.abs(st.y0 - c.expected.y0)).toBeLessThanOrEqual(TOL);
      expect(st.color).toBe(c.expected.color);
      expect(Math.abs(st.alpha - c.expected.alpha)).toBeLessThanOrEqual(TOL);
      expect(Math.abs(st.blur - expectedNumber(c.expected, "blur"))).toBeLessThanOrEqual(TOL);
      expect(Math.abs(st.glitch - expectedNumber(c.expected, "glitch"))).toBeLessThanOrEqual(TOL);
    });
  }

  it("anchor values match independent hand-calculated constants", () => {
    expect(ease("easeInOutSine", 0.25)).toBeCloseTo(casesData.anchors.easeInOutSine_0_25, 6);
    expect(ease("easeInOutSine", 0.25)).toBeCloseTo(0.1464466, 6);
    expect(ease("easeInCubic", 0.5)).toBeCloseTo(casesData.anchors.easeInCubic_0_5, 6);
    expect(ease("easeInCubic", 0.5)).toBeCloseTo(0.125, 6);
    expect(ease("easeOutCubic", 0.5)).toBeCloseTo(casesData.anchors.easeOutCubic_0_5, 6);
    expect(ease("easeOutCubic", 0.5)).toBeCloseTo(0.875, 6);
    const scale = zoomBlockScale(
      { id: "z", type: "zoom", start: 1, end: 3, scale: 1.3, x: 0.5, y: 0.5, motion: "smooth" },
      1.125,
    );
    expect(scale).toBeCloseTo(casesData.anchors.smooth_scale_at_half_ramp, 6);
    expect(scale).toBeCloseTo(1.2625, 6);
  });

  it("unknown easing throws", () => {
    expect(() => ease("unknown_curve", 0.5)).toThrow();
  });

  it("all shared TABLE.eases evaluate cleanly over [0, 1]", () => {
    for (const name of TABLE.eases) {
      expect(ease(name, 0)).toBeCloseTo(0, 6);
      expect(ease(name, 1)).toBeCloseTo(1, 6);
      const mid = ease(name, 0.5);
      expect(Number.isFinite(mid)).toBe(true);
      expect(mid).toBeGreaterThanOrEqual(0);
      expect(mid).toBeLessThanOrEqual(1);
    }
  });

  it("labels cover all types", () => {
    expect(ZOOM_MOTIONS).toEqual([
      "instant",
      "smooth",
      "slow",
      "zoom_out",
      "breathe",
      "crash",
      "pulse",
    ]);
    expect(TRANSITION_TYPES).toEqual([
      "dip_black",
      "dip_white",
      "flash",
      "zoom_through",
      "flash_zoom",
      "double_flash",
      "warm_flash",
      "dip_snap",
      "blur_through",
      "glitch",
    ]);
    for (const m of ZOOM_MOTIONS) {
      expect(typeof ZOOM_MOTION_LABELS[m]).toBe("string");
      expect(ZOOM_MOTION_LABELS[m].length).toBeGreaterThan(0);
    }
    for (const t of TRANSITION_TYPES) {
      expect(typeof TRANSITION_LABELS[t]).toBe("string");
      expect(TRANSITION_LABELS[t].length).toBeGreaterThan(0);
    }
  });

  it("joinTime matches shared half-up tie rule at 0.75 and 2.15", () => {
    expect(joinTime(0.75)).toBeCloseTo(23 / 30, 9);
    expect(joinTime(2.15)).toBeCloseTo(65 / 30, 9);
  });

  it("effectiveTransitions uses grid-aligned segment lengths for h", () => {
    const trs = effectiveTransitions(
      [
        { start: 0, end: 0.29 },
        { start: 0.29, end: 0.61, transition: { type: "dip_black", duration: 1.0 } },
        { start: 0.61, end: 1.2, transition: { type: "dip_white", duration: 1.0 } },
      ],
      [],
    );
    expect(trs).toHaveLength(2);
    expect(trs[0].h).toBeCloseTo(0.15, 9);
    expect(trs[1].h).toBeCloseTo(0.15, 9);
    expect(trs[0].j + trs[0].h).toBeLessThanOrEqual(trs[1].j - trs[1].h + 1e-9);
  });

  it("pan cases match shared fixture and zoomCenter handles with/without pan", () => {
    const panCases = casesData.cases.filter((c) => c.name.startsWith("pan_"));
    expect(panCases.length).toBeGreaterThan(0);
    for (const c of panCases) {
      const st = videoEffectState(c.t, toZoomEffects(c.effects), toSegments(c.segments));
      expect(Math.abs(st.scale - c.expected.scale)).toBeLessThanOrEqual(TOL);
      expect(Math.abs(st.x0 - c.expected.x0)).toBeLessThanOrEqual(TOL);
      expect(Math.abs(st.y0 - c.expected.y0)).toBeLessThanOrEqual(TOL);
      expect(st.color).toBe(c.expected.color);
      expect(Math.abs(st.alpha - c.expected.alpha)).toBeLessThanOrEqual(TOL);
    }

    const base: ZoomEffect = {
      id: "z",
      type: "zoom",
      start: 1,
      end: 3,
      scale: 1.4,
      x: 0.25,
      y: 0.75,
      motion: "smooth",
    };
    expect(zoomCenter(base, 2)).toEqual([0.25, 0.75]);
    const panned: ZoomEffect = { ...base, x: 0.3, y: 0.5, end_x: 0.7, end_y: 0.5 };
    const [cx, cy] = zoomCenter(panned, 2);
    expect(cx).toBeCloseTo(0.5, 6);
    expect(cy).toBeCloseTo(0.5, 6);
  });

  it("crash on 0.2s block with scale=2.0 stays clamped inside [1, 2]", () => {
    const block: ZoomEffect = {
      id: "zc",
      type: "zoom",
      start: 1.0,
      end: 1.2,
      scale: 2.0,
      x: 0.5,
      y: 0.5,
      motion: "crash",
    };
    expect(zoomBlockScale(block, 0.999)).toBe(1);
    expect(zoomBlockScale(block, 1.2)).toBe(1);
    for (let i = 0; i <= 40; i += 1) {
      const t = 1.0 + (0.2 * i) / 40;
      const sc = zoomBlockScale(block, t);
      expect(sc).toBeGreaterThanOrEqual(1);
      expect(sc).toBeLessThanOrEqual(2);
    }
    expect(zoomBlockScale(block, 1.05)).toBeCloseTo(2.0, 6);
  });

  it("double_flash produces two peaks separated by a valley", () => {
    const segs: SegmentWithTransitionLike[] = [
      { start: 0, end: 2 },
      { start: 2, end: 4, transition: { type: "double_flash", duration: 0.4 } },
    ];
    const j = 2.0;
    const h = 0.2;
    const p1 = videoEffectState(j - 0.48 * h, [], segs);
    const valley = videoEffectState(j, [], segs);
    const p2 = videoEffectState(j + 0.43 * h, [], segs);
    expect(p1.color).toBe("#FFFFFF");
    expect(p1.alpha).toBeCloseTo(1.0, 6);
    expect(p2.color).toBe("#FFFFFF");
    expect(p2.alpha).toBeCloseTo(0.92, 6);
    expect(valley.alpha).toBeLessThan(p1.alpha);
    expect(valley.alpha).toBeLessThan(p2.alpha);
  });

  it("dip_snap holds full black cut before join then decays with easeOutCubic", () => {
    const segs: SegmentWithTransitionLike[] = [
      { start: 0, end: 2 },
      { start: 2, end: 4, transition: { type: "dip_snap", duration: 0.4 } },
    ];
    const j = 2.0;
    const h = 0.2;
    const cutStart = j - h * TABLE.transition.dip_snap_cut_frac;
    expect(videoEffectState(cutStart - 0.001, [], segs).alpha).toBe(0);
    const atCut = videoEffectState(cutStart + 0.001, [], segs);
    expect(atCut.color).toBe("#000000");
    expect(atCut.alpha).toBe(1);
    const atJoin = videoEffectState(j, [], segs);
    expect(atJoin.color).toBe("#000000");
    expect(atJoin.alpha).toBe(1);
    const midDecay = videoEffectState(j + 0.5 * h, [], segs);
    expect(midDecay.color).toBe("#000000");
    expect(midDecay.alpha).toBeCloseTo(1 - ease("easeOutCubic", 0.5), 6);
  });

  it("warm_flash uses #FFE8B5 with warm peak alpha", () => {
    const segs: SegmentWithTransitionLike[] = [
      { start: 0, end: 2 },
      { start: 2, end: 4, transition: { type: "warm_flash", duration: 0.4 } },
    ];
    const peak = videoEffectState(2.0, [], segs);
    expect(peak.color).toBe("#FFE8B5");
    expect(peak.alpha).toBeCloseTo(TABLE.transition.warm_flash_alpha_peak, 6);
    const mid = videoEffectState(1.9, [], segs);
    expect(mid.color).toBe("#FFE8B5");
    expect(mid.alpha).toBeCloseTo(0.5 * TABLE.transition.warm_flash_alpha_peak, 6);
  });

  it("blur_through multiplies active zoom scale with clamped crop window", () => {
    const zoom: ZoomEffect = {
      id: "z1",
      type: "zoom",
      start: 1.0,
      end: 3.0,
      scale: 1.4,
      x: 0.95,
      y: 0.1,
      motion: "instant",
    };
    const segs: SegmentWithTransitionLike[] = [
      { start: 0, end: 2 },
      { start: 2, end: 4, transition: { type: "blur_through", duration: 0.4 } },
    ];
    const st = videoEffectState(2.0, [zoom], segs);
    const expectedScale = 1.4 * TABLE.transition.blur_through.scale_max;
    const [expectedX0, expectedY0] = zoomWindow(expectedScale, 0.95, 0.1);
    expect(st.scale).toBeCloseTo(expectedScale, 6);
    expect(st.blur).toBeCloseTo(TABLE.transition.blur_through.blur_max_px, 6);
    expect(st.x0).toBeCloseTo(expectedX0, 6);
    expect(st.y0).toBeCloseTo(expectedY0, 6);
    expect(st.color).toBeNull();
    expect(st.alpha).toBe(0);
  });

  it("flash_zoom fixes center via pickZoomThroughCenter and applies flash alpha", () => {
    const zoom: ZoomEffect = {
      id: "z1",
      type: "zoom",
      start: 2.02,
      end: 3.0,
      scale: 1.3,
      x: 0.2,
      y: 0.8,
      motion: "instant",
    };
    const segs: SegmentWithTransitionLike[] = [
      { start: 0, end: 2 },
      { start: 2, end: 4, transition: { type: "flash_zoom", duration: 0.4 } },
    ];
    const atJoin = videoEffectState(2.0, [zoom], segs);
    const expectedScale = TABLE.transition.zoom_through_scale;
    const [expectedX0, expectedY0] = zoomWindow(expectedScale, 0.2, 0.8);
    expect(atJoin.scale).toBeCloseTo(expectedScale, 6);
    expect(atJoin.x0).toBeCloseTo(expectedX0, 6);
    expect(atJoin.y0).toBeCloseTo(expectedY0, 6);
    expect(atJoin.color).toBe("#FFFFFF");
    expect(atJoin.alpha).toBeCloseTo(TABLE.transition.flash_zoom_alpha_peak, 6);
  });

  it("glitch triggers white flash only when intensity exceeds 0.72", () => {
    const segs: SegmentWithTransitionLike[] = [
      { start: 0, end: 2 },
      { start: 2, end: 4, transition: { type: "glitch", duration: 0.4 } },
    ];
    const j = 2.0;
    const h = 0.2;
    const belowThreshold = videoEffectState(j - h * (1 - 0.7), [], segs);
    expect(belowThreshold.glitch).toBeCloseTo(0.7, 6);
    expect(belowThreshold.alpha).toBe(0);
    expect(belowThreshold.color).toBeNull();

    const aboveThreshold = videoEffectState(j - h * (1 - 0.75), [], segs);
    expect(aboveThreshold.glitch).toBeCloseTo(0.75, 6);
    expect(aboveThreshold.alpha).toBeCloseTo(TABLE.transition.glitch.flash_alpha, 6);
    expect(aboveThreshold.color).toBe("#FFFFFF");
  });
});
