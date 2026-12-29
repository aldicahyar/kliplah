import { describe, expect, it } from "vitest";
import cases from "../../../shared/source_label_cases.json";
import defaults from "../../../shared/style_default.json";
import { canvasFor } from "../editor/canvas";
import {
  SOURCE_PLATFORMS,
  isLookActive,
  keepSourceLabel,
  readSourceLabel,
  sourceLabelDisplayText,
  sourceLabelLayout,
  sourceLabelWindow,
} from "../editor/sourceLabel";

describe("sourceLabelLayout", () => {
  it.each(cases)("matches the renderer: $name", ({ text, style, aspect, expected }) => {
    const { size, rect } = sourceLabelLayout(text, readSourceLabel({ source_label: style }), canvasFor(aspect));
    expect(size).toBe(expected.size);
    for (const key of ["x", "y", "w", "h"] as const) expect(Math.abs(rect[key] - expected[key])).toBeLessThan(0.01);
  });
});

describe("sourceLabelWindow", () => {
  it("covers the clip or its last three seconds", () => {
    expect(sourceLabelWindow("full", 12)).toEqual({ start: 0, end: 12 });
    expect(sourceLabelWindow("end", 12)).toEqual({ start: 9, end: 12 });
    expect(sourceLabelWindow("end", 2.5)).toEqual({ start: 0, end: 2.5 });
  });
});

describe("readSourceLabel", () => {
  it("falls back to the project style, then to the built-in look", () => {
    const builtIn = defaults.source_label;
    expect(readSourceLabel({})).toMatchObject({
      fontFamily: builtIn.font_family, size: builtIn.size, color: builtIn.color, opacity: builtIn.opacity,
      shadow: null, x: null, y: null, timing: "full",
      box: { enabled: true, opacity: builtIn.box.opacity, padding: builtIn.box.padding, radius: builtIn.box.radius },
    });
    const read = readSourceLabel(
      { source_label: { color: "#111111", box: { radius: 60 } } },
      { source_label: { color: "#222222", size: 50, box: { radius: 8, padding: 30 }, shadow: { enabled: true, softness: 5 } } },
    );
    expect(read).toMatchObject({ color: "#111111", size: 50, box: { radius: 60, padding: 30, opacity: 0.55 } });
    expect(read.shadow).toMatchObject({ distance: 2, softness: 0 });
  });
});

describe("isLookActive", () => {
  const look = { color: "#FFFFFF", box: { radius: 60 } };
  const label = { color: "#FFFFFF", box: { radius: 60 } };

  it("ignores size, place and time", () => {
    expect(isLookActive(readSourceLabel({ source_label: { ...label, size: 90, x: 0.2, timing: "end" } }), look)).toBe(true);
    expect(isLookActive(readSourceLabel({ source_label: { ...label, color: "#FF0000" } }), look)).toBe(false);
    expect(isLookActive(readSourceLabel({ source_label: { ...label, shadow: { enabled: true } } }), look)).toBe(false);
  });

  it("ignores the letter case of the box and shadow colors", () => {
    const colored = (color: string) => ({ box: { color }, shadow: { enabled: true, color } });
    const active = (color: string) => isLookActive(readSourceLabel({ source_label: colored(color) }), colored("#D7261E"));
    expect(active("#d7261e")).toBe(true);
    expect(active("#d7261f")).toBe(false);
  });
});

it("draws the same characters as the renderer", () => {
  expect(sourceLabelDisplayText(" YT: {A}\\B\nC ")).toBe("YT: A/B C");
});

it("lists the four platforms", () => {
  expect(SOURCE_PLATFORMS.map((p) => p.name)).toEqual(["YouTube", "TikTok", "Instagram", "Lainnya"]);
});

describe("keepSourceLabel", () => {
  const current = { font_family: "A", source_label: { color: "#111111" } };

  it("an old template keeps the label look", () => {
    expect(keepSourceLabel({ font_family: "B" }, current)).toEqual({ font_family: "B", source_label: { color: "#111111" } });
  });

  it("a template with a label look brings its own", () => {
    const template = { font_family: "B", source_label: { color: "#222222" } };
    expect(keepSourceLabel(template, current)).toEqual(template);
    expect(keepSourceLabel({ font_family: "B" }, {})).toEqual({ font_family: "B" });
  });
});
