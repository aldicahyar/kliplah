import { describe, expect, it } from "vitest";
import cases from "../../../shared/title_panel_cases.json";
import { canvasFor } from "../editor/canvas";
import { cornerPlaces, nameFloor } from "../lib/cornerPlaces";

describe("lib/cornerPlaces", () => {
  it("matches every shared corner case from title_panel_cases.json", () => {
    for (const row of cases.corners) {
      const got = cornerPlaces({
        canvas: canvasFor(row.aspect),
        panelHeight: row.panel_height,
        hasNames: row.has_names,
        titleBottom: row.title_bottom,
        sourceSize: row.source_size ? [row.source_size[0], row.source_size[1]] : null,
        logoAnchor: row.logo_anchor,
        logoHeight: row.logo_height,
      });
      expect(got.logoTop).toBe(row.expected.logo_top);
      expect(got.firstNameMinY).toBeCloseTo(row.expected.first_name_min_y, 6);
      if (row.expected.source === null) {
        expect(got.source).toBeNull();
      } else {
        expect(got.source).not.toBeNull();
        expect(got.source?.[0]).toBeCloseTo(row.expected.source[0], 6);
        expect(got.source?.[1]).toBeCloseTo(row.expected.source[1], 6);
      }
    }
  });

  it("matches every shared name floor: labels drop only when one meets the source label", () => {
    for (const row of cases.name_floors) {
      const places = {
        logoTop: 414,
        source: row.source ? ([row.source[0], row.source[1]] as const) : null,
        firstNameMinY: row.first_name_min_y,
      };
      const size = row.source_size ? ([row.source_size[0], row.source_size[1]] as const) : null;
      expect(nameFloor(places, size, row.labels)).toBeCloseTo(row.expected, 6);
    }
  });
});
