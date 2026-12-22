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
    expect(ZOOM_MOTIONS).toEqual(["instant", "smooth", "slow"]);
    expect(TRANSITION_TYPES).toEqual(["dip_black", "dip_white", "flash", "zoom_through"]);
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
});
