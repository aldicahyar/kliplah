import { describe, expect, it } from "vitest";
import casesData from "../../../shared/text_animation_cases.json";
import {
  ACTIVE_TYPES,
  IN_TYPES,
  OUT_TYPES,
  WORD_TYPES,
  fitInOut,
  stateAt,
} from "../editor/textAnimation";

describe("editor/textAnimation (shared/text_animation_cases.json)", () => {
  it("exports exact type lists matching Global Constraints", () => {
    expect(WORD_TYPES).toEqual([
      "pop",
      "bounce",
      "fade",
      "rise",
      "drop",
      "slide_left",
      "slide_right",
      "zoom",
      "blur",
      "typewriter",
    ]);
    expect(ACTIVE_TYPES).toEqual([
      "pop",
      "bounce",
      "zoom",
      "rise",
      "wiggle",
      "sweep",
      "dim",
    ]);
    expect(IN_TYPES).toEqual([
      "none",
      "fade",
      "pop",
      "bounce",
      "rise",
      "drop",
      "slide_left",
      "slide_right",
      "zoom",
      "typewriter",
    ]);
    expect(OUT_TYPES).toEqual([
      "none",
      "fade",
      "drop",
      "slide_left",
      "slide_right",
      "zoom",
    ]);
  });

  for (const c of casesData.cases) {
    it(c.name, () => {
      const st = stateAt(
        c.kind as "word" | "active" | "in" | "out",
        c.type,
        c.t,
        { chars: c.chars, gap: c.gap ?? undefined },
      );
      expect(st.scale).toBeCloseTo(c.expected.scale, 4);
      expect(st.dx).toBeCloseTo(c.expected.dx, 4);
      expect(st.dy).toBeCloseTo(c.expected.dy, 4);
      expect(st.rotate).toBeCloseTo(c.expected.rotate, 4);
      expect(st.opacity).toBeCloseTo(c.expected.opacity, 4);
      expect(st.blur).toBeCloseTo(c.expected.blur, 4);
      expect(st.chars).toBe(c.expected.chars);
      if (c.expected.sweep === null) {
        expect(st.sweep).toBeNull();
      } else {
        expect(st.sweep).toBeCloseTo(c.expected.sweep, 4);
      }
    });
  }

  for (const c of casesData.fit_in_out) {
    it(c.name, () => {
      const [dIn, dOut] = fitInOut(c.shown, c.in_type, c.out_type, c.in_chars);
      expect(dIn).toBeCloseTo(c.expected[0], 4);
      expect(dOut).toBeCloseTo(c.expected[1], 4);
      expect(dIn + dOut).toBeLessThanOrEqual(c.shown + 1e-6);
    });
  }
});
