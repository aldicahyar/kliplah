import { describe, expect, it } from "vitest";
import shapeCasesData from "../../../shared/shape_cases.json";
import shapesTable from "../../../shared/shapes.json";
import {
  HOLLOW_KINDS,
  SHAPE_DEFAULTS,
  SHAPE_KINDS,
  SHAPE_LABELS,
  legacyArrowContours,
  shapeContours,
  svgPath,
  type ShapeContour,
  type ShapeKind,
} from "../editor/shapes";

describe("editor/shapes", () => {
  it("exports defaults matching shared/shapes.json", () => {
    expect(SHAPE_KINDS).toEqual(["rect", "ellipse", "line", "arrow", "check", "cross", "star"]);
    expect(HOLLOW_KINDS).toEqual(["rect", "ellipse"]);
    expect(SHAPE_DEFAULTS).toEqual(shapesTable.defaults);
  });

  it("shapeContours matches shared fixture", () => {
    expect(shapeCasesData.cases.length).toBeGreaterThan(0);
    for (const c of shapeCasesData.cases) {
      const actual = shapeContours(c.kind as ShapeKind, c.w, c.h, {
        hollow: c.hollow,
        outlineWidth: c.outline_width,
      });
      expect(actual).toEqual(c.contours as ShapeContour[]);
      for (const contour of actual) {
        for (const cmd of contour) {
          for (let i = 1; i < cmd.length; i += 1) {
            expect(Number.isInteger(cmd[i])).toBe(true);
          }
        }
      }
    }
  });

  it("svgPath closes each contour", () => {
    const hollowRect = shapeContours("rect", 400, 260, { hollow: true, outlineWidth: 10 });
    const dRect = svgPath(hollowRect);
    expect(dRect).toBe("M 0 0 L 400 0 L 400 260 L 0 260 Z M 10 10 L 10 250 L 390 250 L 390 10 Z");

    const ellipse = shapeContours("ellipse", 320, 320, { hollow: false, outlineWidth: 0 });
    const dEllipse = svgPath(ellipse);
    expect(dEllipse.startsWith("M 160 0 C ")).toBe(true);
    expect(dEllipse.endsWith(" Z")).toBe(true);
    expect(dEllipse.match(/C /g)?.length).toBe(4);
  });

  it("labels cover all kinds", () => {
    for (const kind of SHAPE_KINDS) {
      expect(typeof SHAPE_LABELS[kind]).toBe("string");
      expect(SHAPE_LABELS[kind].length).toBeGreaterThan(0);
    }
    expect(SHAPE_LABELS).toEqual({
      rect: "Kotak",
      ellipse: "Lingkaran",
      line: "Garis",
      arrow: "Panah",
      check: "Centang",
      cross: "Silang",
      star: "Bintang",
    });
  });

  it("legacy arrow contours match backend", () => {
    const cases = (shapeCasesData as { legacy_arrows: Array<{ height: number; ass: string }> }).legacy_arrows;
    expect(cases.length).toBeGreaterThan(0);
    for (const c of cases) {
      const { contours } = legacyArrowContours(c.height);
      const pts = contours[0];
      const tail = pts.slice(1).map((cmd) => `${cmd[1]} ${cmd[2]}`).join(" ");
      const actualAss = `m ${pts[0][1]} ${pts[0][2]} l ${tail}`;
      expect(actualAss).toBe(c.ass);
    }
  });
});
