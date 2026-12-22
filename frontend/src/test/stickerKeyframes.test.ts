import { describe, expect, it } from "vitest";
import casesData from "../../../shared/sticker_keyframe_cases.json";
import {
  DEFAULT_EASE,
  KEYFRAME_EASE_LABELS,
  KEYFRAME_EASES,
  MAX_KEYFRAMES,
  MIN_GAP_S,
  PLAYHEAD_TOL_S,
  type StickerKeyframe,
  keyframeAtPlayhead,
  keyframeState,
  stickerState,
} from "../editor/stickerKeyframes";
import type { Overlay } from "../lib/overlayEdit";

const TOL = casesData.tolerance;

describe("editor/stickerKeyframes (shared/sticker_keyframe_cases.json)", () => {
  it("exports constants from shared table", () => {
    expect(MAX_KEYFRAMES).toBe(20);
    expect(KEYFRAME_EASES).toEqual(["linear", "easeInOutSine"]);
    expect(DEFAULT_EASE).toBe("easeInOutSine");
    expect(KEYFRAME_EASE_LABELS).toEqual({
      linear: "Rata",
      easeInOutSine: "Halus",
    });
    expect(MIN_GAP_S).toBeCloseTo(1 / 30 - 0.001, 6);
    expect(PLAYHEAD_TOL_S).toBeCloseTo(1 / 30 - 0.001, 6);
  });

  it("stickerKeyframes fixture parity", () => {
    for (const c of casesData.cases) {
      const st = stickerState(c.overlay as unknown as Overlay, c.t);
      expect(Math.abs(st.cxPx - c.expected.cx_px)).toBeLessThanOrEqual(TOL);
      expect(Math.abs(st.cyPx - c.expected.cy_px)).toBeLessThanOrEqual(TOL);
      expect(Math.abs(st.sizePx - c.expected.size_px)).toBeLessThanOrEqual(TOL);
      expect(Math.abs(st.opacity - c.expected.opacity)).toBeLessThanOrEqual(TOL);
    }
  });

  it("matches hand-calculated anchor values", () => {
    const kfs: StickerKeyframe[] = [
      { t: 0, x: 0.2, y: 0.5, scale: 0.6, opacity: 1, ease: "easeInOutSine" },
      { t: 2, x: 0.8, y: 0.5, scale: 1.4, opacity: 1, ease: "easeInOutSine" },
    ];
    const mid = keyframeState(kfs, 1);
    expect(mid.x).toBeCloseTo(casesData.anchors.two_kf_smooth_mid_x, 6);
    expect(mid.x).toBeCloseTo(0.5, 6);
    expect(mid.scale).toBeCloseTo(casesData.anchors.two_kf_smooth_mid_scale, 6);
    expect(mid.scale).toBeCloseTo(1.0, 6);
  });

  it("throws on empty keyframes or unknown ease", () => {
    expect(() => keyframeState([], 0)).toThrow();
    const bad: StickerKeyframe[] = [
      { t: 0, x: 0.2, y: 0.5, scale: 1, opacity: 1, ease: "bounce" as "linear" },
      { t: 1, x: 0.8, y: 0.5, scale: 1, opacity: 1, ease: "linear" },
    ];
    expect(() => keyframeState(bad, 0.5)).toThrow();
  });

  it("keyframeAtPlayhead picks nearest within tolerance", () => {
    const ov = {
      id: "s1",
      type: "sticker",
      start: 1.0,
      end: 4.0,
      x: 0.5,
      y: 0.5,
      rotation: 0,
      source: { kind: "emoji", emoji: "😀" },
      style: {
        size: 160,
        opacity: 1,
        keyframes: [
          { t: 0.0, x: 0.2, y: 0.5, scale: 1, opacity: 1, ease: "easeInOutSine" },
          { t: 1.0, x: 0.8, y: 0.5, scale: 1, opacity: 1, ease: "easeInOutSine" },
        ],
      },
    } as unknown as Overlay;
    expect(keyframeAtPlayhead(ov, 1.02)).toBe(0);
    expect(keyframeAtPlayhead(ov, 1.98)).toBe(1);
    expect(keyframeAtPlayhead(ov, 2.0 + PLAYHEAD_TOL_S - 0.001)).toBe(1);
  });

  it("keyframeAtPlayhead returns null beyond tolerance", () => {
    const ov = {
      id: "s1",
      type: "sticker",
      start: 1.0,
      end: 4.0,
      x: 0.5,
      y: 0.5,
      rotation: 0,
      source: { kind: "emoji", emoji: "😀" },
      style: {
        size: 160,
        opacity: 1,
        keyframes: [
          { t: 0.0, x: 0.2, y: 0.5, scale: 1, opacity: 1, ease: "easeInOutSine" },
          { t: 1.0, x: 0.8, y: 0.5, scale: 1, opacity: 1, ease: "easeInOutSine" },
        ],
      },
    } as unknown as Overlay;
    expect(keyframeAtPlayhead(ov, 1.0 + PLAYHEAD_TOL_S + 0.005)).toBeNull();
    expect(keyframeAtPlayhead(ov, 1.5)).toBeNull();
  });
});
