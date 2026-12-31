import { describe, expect, it } from "vitest";
import {
  applyPresetToStyle,
  isPresetActive,
  presetWordsPerLine,
} from "../editor/stylePresets";

const PRESET = {
  font_family: "Anton",
  subtitle: {
    size: 90,
    words_per_line: 3,
    box: { enabled: false, color: "#000000" },
    animation: { mode: "word", type: "pop" },
  },
};

describe("applyPresetToStyle", () => {
  it("merges nested values, turns an old box off and keeps other keys without mutating", () => {
    const style = {
      font_family: "Poppins Black",
      logo: null,
      subtitle: { size: 50, language_mode: "bilingual", box: { enabled: true, color: "#FFFFFF" } },
    };
    const before = structuredClone(style);
    expect(applyPresetToStyle(style, PRESET)).toEqual({
      font_family: "Anton",
      logo: null,
      subtitle: { ...PRESET.subtitle, language_mode: "bilingual" },
    });
    expect(style).toEqual(before);
  });

  it("replaces instead of merging when one side is not an object", () => {
    expect(applyPresetToStyle({ a: { b: 1 }, c: null, d: [1, 2] }, { a: null, c: { e: 1 }, d: [3] })).toEqual({
      a: null,
      c: { e: 1 },
      d: [3],
    });
  });

  it("gives a copy of the preset for an empty style", () => {
    const result = applyPresetToStyle({}, PRESET);
    expect(result).toEqual(PRESET);
    expect(result.subtitle).not.toBe(PRESET.subtitle);
  });
});

describe("isPresetActive", () => {
  it("is true only while every preset value is still in place", () => {
    const applied = applyPresetToStyle({ subtitle: { enabled: false } }, PRESET);
    expect(isPresetActive(applied, PRESET)).toBe(true);
    const changed = applyPresetToStyle(applied, { subtitle: { animation: { type: "fade" } } });
    expect(isPresetActive(changed, PRESET)).toBe(false);
    expect(isPresetActive({}, PRESET)).toBe(false);
  });
});

describe("isPresetActive with keys that older styles lack", () => {
  const preset = { hook: { mark_color: null }, subtitle: { highlight_box: { colors: [] } } };

  it("treats a missing key like null and an empty list", () => {
    expect(isPresetActive({ hook: {}, subtitle: { highlight_box: {} } }, preset)).toBe(true);
    expect(isPresetActive({ hook: { mark_color: "#E53935" }, subtitle: { highlight_box: {} } }, preset)).toBe(false);
  });

  it("compares lists by content", () => {
    const colored = { colors: ["#FFD21F", "#FF8FC7"] };
    expect(isPresetActive({ colors: ["#FFD21F", "#FF8FC7"] }, colored)).toBe(true);
    expect(isPresetActive({ colors: ["#FF8FC7", "#FFD21F"] }, colored)).toBe(false);
    expect(isPresetActive({}, colored)).toBe(false);
  });
});

describe("presetWordsPerLine", () => {
  it.each([
    [3, 3],
    [1, 1],
    [0, null],
    [2.5, null],
    ["3", null],
    [undefined, null],
  ])("%s -> %s", (value, expected) => {
    expect(presetWordsPerLine({ subtitle: { words_per_line: value } })).toBe(expected);
  });

  it("is null without a subtitle section", () => {
    expect(presetWordsPerLine({})).toBeNull();
  });
});
