import { describe, expect, it } from "vitest";
import boxCasesData from "../../../shared/text_box_cases.json";
import {
  boxContours,
  boxSvgPath,
  rowCenterYs,
  textBoxRects,
  unionBounds,
  type TextRow,
} from "../editor/textBox";

function round3(n: number): number {
  return Math.round(n * 1000) / 1000 + 0;
}

describe("editor/textBox (shared/text_box_cases.json)", () => {
  for (const c of boxCasesData.cases) {
    it(`textBox: ${c.name}`, () => {
      const rows: TextRow[] = c.rows.map((r) => ({
        text: r.text,
        size: r.size,
        centerY: r.center_y,
      }));
      const rects = textBoxRects(
        rows,
        c.family,
        c.padding,
        c.width_mode as "text" | "full",
        c.center_x,
      );
      expect(
        rects.map((r) => ({
          x: round3(r.x),
          y: round3(r.y),
          w: round3(r.w),
          h: round3(r.h),
        })),
      ).toEqual(c.expected_rects);

      const contours = boxContours(rects, c.radius, c.filled, c.outline_width);
      expect(contours).toEqual(c.expected_contours);

      const d = boxSvgPath(rects, c.radius, c.filled, c.outline_width);
      if (c.radius > 0) {
        expect(d).toContain("C ");
      } else {
        expect(d).not.toContain("C ");
      }
      expect(d.endsWith(" Z")).toBe(true);

      const bounds = unionBounds(rects);
      expect(bounds.x).toBeCloseTo(Math.min(...rects.map((r) => r.x)), 3);
      expect(bounds.y).toBeCloseTo(Math.min(...rects.map((r) => r.y)), 3);
      expect(bounds.x + bounds.w).toBeCloseTo(Math.max(...rects.map((r) => r.x + r.w)), 3);
      expect(bounds.y + bounds.h).toBeCloseTo(Math.max(...rects.map((r) => r.y + r.h)), 3);
    });
  }

  it("handles empty rows safely", () => {
    expect(textBoxRects([], "Montserrat ExtraBold", 16, "text")).toEqual([]);
    expect(textBoxRects([], "Montserrat ExtraBold", 16, "full")).toEqual([]);
    expect(boxContours([], 12, true, 4)).toEqual([]);
    expect(boxSvgPath([], 12, true, 4)).toBe("");
  });

  for (const c of boxCasesData.row_center_ys_cases) {
    it(`rowCenterYs: ${c.name}`, () => {
      const got = rowCenterYs(c.n_rows, c.family, c.size, c.anchor, c.offset_y).map((y) =>
        round3(y),
      );
      expect(got).toEqual(c.expected);
    });
  }
});
