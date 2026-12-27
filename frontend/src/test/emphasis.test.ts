import { describe, expect, it } from "vitest";
import casesData from "../../../shared/active_word_layout_cases.json";
import {
  activeInterval,
  activeWordLayout,
  emphasisSupported,
  resolveEmphasis,
  shadowOffset,
  widestActiveRow,
} from "../editor/emphasis";

describe("editor/emphasis (shared/active_word_layout_cases.json)", () => {
  for (const c of casesData.layout_cases) {
    it(`activeWordLayout cases: ${c.name}`, () => {
      const active = c.active ? { row: c.active[0], index: c.active[1] } : null;
      const hlFamily = "highlight_family" in c ? c.highlight_family : undefined;
      const got = activeWordLayout(
        c.rows, c.family, c.size, c.anchor, c.offset_y, c.glue, active, c.scale, hlFamily,
      );
      expect(got.map((row) => row.map((w) => w.text))).toEqual(c.rows);
      got.forEach((row, r) =>
        row.forEach((w, i) => {
          const [cx, cy, width, scale] = c.expected[r][i];
          expect(w.cx).toBeCloseTo(cx, 2);
          expect(w.cy).toBeCloseTo(cy, 2);
          expect(w.width).toBeCloseTo(width, 2);
          expect(w.scale).toBeCloseTo(scale, 6);
        }),
      );
      if ("expected_font" in c) {
        const expFont = c.expected_font;
        got.forEach((row, r) =>
          row.forEach((w, i) => {
            if (active && active.row === r && active.index === i && expFont != null) {
              expect(w.font).toEqual({ family: expFont[0], size: expFont[1] });
            } else {
              expect(w.font).toBeNull();
            }
          }),
        );
      }
    });
  }

  for (const c of casesData.widest_row_cases) {
    it(`widestActiveRow: ${c.name}`, () => {
      const hlFamily = "highlight_family" in c ? c.highlight_family : undefined;
      expect(widestActiveRow(c.row, c.family, c.size, c.glue, c.scale, hlFamily)).toBeCloseTo(
        c.expected,
        2,
      );
    });
  }

  for (const c of casesData.shadow_offset_cases) {
    it(`shadowOffset: ${c.distance}`, () => {
      expect(shadowOffset(c.distance)).toBe(c.expected);
    });
  }

  it.each([
    ["highlight_word", "none", "pop", true],
    ["highlight_word", "active", "pop", true],
    ["highlight_word", "active", "wiggle", true],
    ["highlight_word", "active", "sweep", false],
    ["highlight_word", "active", "dim", false],
    ["highlight_word", "word", "pop", false],
    ["line", "none", "pop", false],
    ["line", "active", "pop", false],
  ] as const)("emphasisSupported matches python: %s %s %s", (mode, animMode, type, expected) => {
    expect(emphasisSupported(mode, { mode: animMode, type })).toBe(expected);
  });

  it("resolveEmphasis needs a larger scale, an enabled box, or a second font", () => {
    const box = { enabled: false, color: "#FFD21F", opacity: 1, padding: 10, radius: 12, width: "text", filled: true, outlineWidth: 4 } as const;
    const none = { mode: "none", type: "pop" } as const;
    const base = { mode: "highlight_word", highlightScale: 1, highlightBox: box, highlightFont: null } as const;
    expect(resolveEmphasis(base, none)).toBeNull();
    expect(resolveEmphasis({ ...base, highlightScale: 1.4 }, none)).toEqual({ scale: 1.4, box, font: null });
    expect(resolveEmphasis({ ...base, highlightBox: { ...box, enabled: true } }, none)).not.toBeNull();
    expect(resolveEmphasis({ ...base, highlightFont: "Lilita One" }, none)).toEqual({ scale: 1, box, font: "Lilita One" });
    expect(resolveEmphasis({ ...base, highlightFont: "Lilita One" }, { mode: "word", type: "pop" })).toBeNull();
    expect(resolveEmphasis({ ...base, highlightScale: 1.4 }, { mode: "word", type: "pop" })).toBeNull();
  });

  it("activeInterval ends with the word, the next word, or the line", () => {
    const words = [
      { text: "a", start: 0.2, end: 0.6 },
      { text: "b", start: 1, end: 1.6 },
      { text: "c", start: 1.4, end: 3 },
    ];
    expect(activeInterval(words, 0, 0, 2)).toEqual([0.2, 0.6]);
    expect(activeInterval(words, 1, 0, 2)).toEqual([1, 1.4]);
    expect(activeInterval(words, 2, 0, 2)).toEqual([1.4, 2]);
  });
});
