import { describe, expect, it } from "vitest";
import cases from "../../../shared/source_label_cases.json";
import table from "../../../shared/source_label.json";
import windowCases from "../../../shared/source_label_windows.json";
import defaults from "../../../shared/style_default.json";
import { canvasFor } from "../editor/canvas";
import {
  SOURCE_LABEL_MIN_DURATION_S,
  SOURCE_PLATFORMS,
  isLookActive,
  isSourceLabelWindowHidden,
  keepSourceLabel,
  readSourceLabel,
  sourceLabelDisplayText,
  sourceLabelLayout,
  sourceLabelWindow,
  type SourceLabelTiming,
} from "../editor/sourceLabel";
import { buildSourceBlocks } from "../editor/timeline/sourceBlocks";

function toTiming(value: string): SourceLabelTiming {
  expect(["full", "start", "end", "custom", "outro"]).toContain(value);
  if (value === "start" || value === "end" || value === "custom" || value === "outro") return value;
  return "full";
}

describe("sourceLabelLayout", () => {
  it.each(cases)("matches the renderer: $name", ({ text, style, aspect, expected }) => {
    const { size, rect } = sourceLabelLayout(text, readSourceLabel({ source_label: style }), canvasFor(aspect));
    expect(size).toBe(expected.size);
    for (const key of ["x", "y", "w", "h"] as const) expect(Math.abs(rect[key] - expected[key])).toBeLessThan(0.01);
  });
});

describe("sourceLabelWindow", () => {
  it.each(windowCases)(
    "matches shared window case: $name",
    ({ timing, duration, start, end, expected_start, expected_end }) => {
      const win = sourceLabelWindow({ timing: toTiming(timing), start, end }, duration);
      expect(win.start).toBeCloseTo(expected_start, 6);
      expect(win.end).toBeCloseTo(expected_end, 6);
    },
  );

  it("exposes minimum duration from shared table", () => {
    expect(SOURCE_LABEL_MIN_DURATION_S).toBe(table.min_duration_s);
  });
});

describe("isSourceLabelWindowHidden", () => {
  it("hides empty or trimmed-past custom windows", () => {
    expect(isSourceLabelWindowHidden({ timing: "custom", start: 10, end: 14 }, 8)).toBe(true);
    expect(isSourceLabelWindowHidden({ timing: "custom", start: 5, end: 5.00005 }, 12)).toBe(true);
    expect(isSourceLabelWindowHidden({ timing: "full", start: null, end: null }, 0)).toBe(true);
    expect(isSourceLabelWindowHidden({ timing: "custom", start: 2, end: 5 }, 12)).toBe(false);
    expect(isSourceLabelWindowHidden({ timing: "start", start: null, end: null }, 12)).toBe(false);
  });
});

describe("readSourceLabel", () => {
  it("falls back to the project style, then to the built-in look", () => {
    const builtIn = defaults.source_label;
    expect(readSourceLabel({})).toMatchObject({
      fontFamily: builtIn.font_family, size: builtIn.size, color: builtIn.color, opacity: builtIn.opacity,
      shadow: null, x: null, y: null, timing: "full", start: null, end: null,
      animation: { in: "none", out: "none" },
      box: { enabled: true, opacity: builtIn.box.opacity, padding: builtIn.box.padding, radius: builtIn.box.radius },
    });
    const read = readSourceLabel(
      { source_label: { color: "#111111", box: { radius: 60 } } },
      { source_label: { color: "#222222", size: 50, box: { radius: 8, padding: 30 }, shadow: { enabled: true, softness: 5 } } },
    );
    expect(read).toMatchObject({ color: "#111111", size: 50, box: { radius: 60, padding: 30, opacity: 0.55 } });
    expect(read.shadow).toMatchObject({ distance: 2, softness: 0 });
  });

  it("reads timing start/custom, bounds, and animation with safe fallbacks", () => {
    expect(readSourceLabel({ source_label: { timing: "start" } })).toMatchObject({
      timing: "start", start: null, end: null, animation: { in: "none", out: "none" },
    });
    expect(
      readSourceLabel({
        source_label: {
          timing: "custom",
          start: 2.5,
          end: 7.5,
          animation: { in: "fade", out: "pop" },
        },
      }),
    ).toMatchObject({
      timing: "custom", start: 2.5, end: 7.5, animation: { in: "fade", out: "pop" },
    });
    expect(
      readSourceLabel({
        source_label: { timing: "unknown", start: Number.NaN, end: Number.POSITIVE_INFINITY, animation: "bad" },
      }),
    ).toMatchObject({
      timing: "full", start: null, end: null, animation: { in: "none", out: "none" },
    });
  });
});

describe("isLookActive", () => {
  const look = { color: "#FFFFFF", box: { radius: 60 } };
  const label = { color: "#FFFFFF", box: { radius: 60 } };

  it("ignores size, place, time and animation", () => {
    expect(
      isLookActive(
        readSourceLabel({
          source_label: {
            ...label,
            size: 90,
            x: 0.2,
            timing: "custom",
            start: 2,
            end: 6,
            animation: { in: "fade", out: "pop" },
          },
        }),
        look,
      ),
    ).toBe(true);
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

  it("keeps clip custom timing while adopting template look and animation", () => {
    const customCurrent = {
      font_family: "A",
      source_label: { color: "#111111", timing: "custom", start: 12, end: 18 },
    };
    const template = {
      font_family: "B",
      source_label: { color: "#FFD21F", timing: "full", animation: { in: "fade", out: "none" } },
    };
    expect(keepSourceLabel(template, customCurrent)).toEqual({
      font_family: "B",
      source_label: {
        color: "#FFD21F",
        timing: "custom",
        start: 12,
        end: 18,
        animation: { in: "fade", out: "none" },
      },
    });
    const zeroStart = { source_label: { timing: "custom", start: 0, end: 3 } };
    expect(keepSourceLabel(template, zeroStart)).toEqual({
      font_family: "B",
      source_label: {
        color: "#FFD21F",
        timing: "custom",
        start: 0,
        end: 3,
        animation: { in: "fade", out: "none" },
      },
    });
    expect(keepSourceLabel({ font_family: "B" }, customCurrent)).toEqual({
      font_family: "B",
      source_label: customCurrent.source_label,
    });
  });
});

describe("buildSourceBlocks", () => {
  it("uses the computed window and hides blocks past the clip duration", () => {
    const startDoc = { source_label_on: true, style: { source_label: { timing: "start" } } };
    expect(buildSourceBlocks(startDoc, undefined, "YT: Demo", 12)).toMatchObject([{ start: 0, end: 3, label: "YT: Demo" }]);

    const customDoc = { source_label_on: true, style: { source_label: { timing: "custom", start: 2.5, end: 7.5 } } };
    expect(buildSourceBlocks(customDoc, undefined, "YT: Demo", 12)).toMatchObject([{ start: 2.5, end: 7.5 }]);

    const trimmedDoc = { source_label_on: true, style: { source_label: { timing: "custom", start: 10, end: 14 } } };
    expect(buildSourceBlocks(trimmedDoc, undefined, "YT: Demo", 8)).toEqual([]);
  });

  it("returns empty when turned off or text is empty", () => {
    const doc = { source_label_on: false, style: { source_label: { timing: "full" } } };
    expect(buildSourceBlocks(doc, undefined, "YT: Demo", 12)).toEqual([]);
    expect(buildSourceBlocks({ ...doc, source_label_on: true }, undefined, "", 12)).toEqual([]);
  });
});
