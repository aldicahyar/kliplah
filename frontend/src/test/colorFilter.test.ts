import { describe, expect, it } from "vitest";
import casesData from "../../../shared/color_filter_cases.json";
import tableData from "../../../shared/color_filters.json";
import {
  FILTER_KEYS,
  NEUTRAL,
  PRESETS,
  applyMatrix,
  colorMatrix,
  isNeutral,
  matchPreset,
  readClipFilter,
  resolveFilter,
  type ColorValues,
} from "../editor/colorFilter";

describe("editor/colorFilter (shared/color_filter_cases.json)", () => {
  it("exports preset list matching shared/color_filters.json", () => {
    expect(FILTER_KEYS).toEqual(["brightness", "contrast", "saturation", "temperature"]);
    expect(PRESETS).toEqual(tableData.presets);
  });

  it("colorMatrix matches shared fixture", () => {
    const unclipped = casesData.cases.filter((c) => !c.clipped);
    expect(unclipped.length).toBeGreaterThan(0);
    for (const c of unclipped) {
      const m = colorMatrix(c.values as ColorValues);
      expect(m).toHaveLength(20);
      const actual = applyMatrix(c.rgb_in as [number, number, number], m);
      for (let i = 0; i < 3; i += 1) {
        expect(Math.abs(actual[i] - c.rgb_out[i])).toBeLessThanOrEqual(1);
      }
    }
  });

  it("matchPreset finds presets and returns null for custom", () => {
    expect(matchPreset(NEUTRAL)).toBe("asli");
    for (const p of PRESETS) {
      expect(matchPreset(p.values)).toBe(p.id);
    }
    expect(matchPreset({ brightness: 1, contrast: 0, saturation: 0, temperature: 0 })).toBeNull();
  });

  it("resolveFilter rules", () => {
    const warm: ColorValues = { brightness: 5, contrast: 0, saturation: 10, temperature: 40 };
    expect(resolveFilter(undefined, warm)).toEqual(warm);
    expect(resolveFilter(null, warm)).toEqual(warm);
    expect(resolveFilter(null, NEUTRAL)).toBeNull();
    expect(resolveFilter({ mode: "none" }, warm)).toBeNull();
    expect(
      resolveFilter(
        { mode: "custom", brightness: 0, contrast: 15, saturation: -100, temperature: 0 },
        warm,
      ),
    ).toEqual({ brightness: 0, contrast: 15, saturation: -100, temperature: 0 });
    expect(
      resolveFilter(
        { mode: "custom", brightness: 0, contrast: 0, saturation: 0, temperature: 0 },
        warm,
      ),
    ).toBeNull();
    expect(isNeutral(NEUTRAL)).toBe(true);
    expect(isNeutral(warm)).toBe(false);
  });

  it("readClipFilter defaults to neutral", () => {
    expect(readClipFilter({})).toEqual(NEUTRAL);
    expect(readClipFilter({ color_filter: "invalid" })).toEqual(NEUTRAL);
    expect(readClipFilter({ color_filter: { brightness: 20 } })).toEqual({
      brightness: 20,
      contrast: 0,
      saturation: 0,
      temperature: 0,
    });
    expect(
      readClipFilter({
        color_filter: { brightness: 200, contrast: -200, saturation: 10.7, temperature: NaN },
      }),
    ).toEqual({
      brightness: 100,
      contrast: -100,
      saturation: 11,
      temperature: 0,
    });
  });

  it("readClipFilter falls back to projectStyle only when color_filter is missing, and preserves explicit zero override", () => {
    const projectStyle = {
      color_filter: { brightness: 5, contrast: 0, saturation: 10, temperature: 40 },
    };
    expect(readClipFilter({}, projectStyle)).toEqual({
      brightness: 5,
      contrast: 0,
      saturation: 10,
      temperature: 40,
    });
    expect(readClipFilter({ color_filter: { ...NEUTRAL } }, projectStyle)).toEqual(NEUTRAL);
  });
});
