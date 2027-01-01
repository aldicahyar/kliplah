import { describe, expect, it } from "vitest";
import cases from "../../../shared/title_panel_cases.json";
import { canvasFor, pictureCanvas } from "../editor/canvas";
import { nameLabelLayout, namedSpans, readNameLabel } from "../lib/nameLabel";

describe("lib/nameLabel", () => {
  it("matches every shared label case from title_panel_cases.json", () => {
    for (const row of cases.labels) {
      const got = nameLabelLayout(
        row.person,
        readNameLabel({ name_label: row.style }),
        row.region,
        row.min_y,
      );
      expect(got.size).toBe(row.expected.size);
      expect(got.roleSize).toBe(row.expected.role_size);
      expect(got.padH).toBe(row.expected.pad_h);
      expect(got.padV).toBe(row.expected.pad_v);
      expect(got.rect.x).toBeCloseTo(row.expected.rect.x, 6);
      expect(got.rect.y).toBeCloseTo(row.expected.rect.y, 6);
      expect(got.rect.w).toBeCloseTo(row.expected.rect.w, 6);
      expect(got.rect.h).toBeCloseTo(row.expected.rect.h, 6);
    }
  });

  it("matches every shared namedSpans case", () => {
    for (const row of cases.spans) {
      const canvas = canvasFor(row.aspect);
      const area = pictureCanvas(canvas, row.panel_height);
      const got = namedSpans(row.segments, canvas, area);
      expect(got.length).toBe(row.expected.length);
      row.expected.forEach((exp, idx) => {
        expect(got[idx].start).toBe(exp.start);
        expect(got[idx].end).toBe(exp.end);
        expect(got[idx].person).toEqual(exp.person);
        expect(got[idx].isFirst).toBe(exp.is_first);
        expect(got[idx].region.x).toBeCloseTo(exp.region.x, 6);
        expect(got[idx].region.y).toBeCloseTo(exp.region.y, 6);
        expect(got[idx].region.w).toBeCloseTo(exp.region.w, 6);
        expect(got[idx].region.h).toBeCloseTo(exp.region.h, 6);
      });
    }
  });
});
