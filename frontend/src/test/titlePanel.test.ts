import { describe, expect, it } from "vitest";
import cases from "../../../shared/title_panel_cases.json";
import { canvasFor, pictureCanvas } from "../editor/canvas";
import {
  TITLE_PANEL_LOOK_LIST,
  edgeDepthPx,
  readTitlePanel,
  titlePanelLayout,
} from "../lib/titlePanel";

describe("lib/titlePanel", () => {
  it("matches every shared row-layout case from title_panel_cases.json", () => {
    for (const row of cases.rows) {
      const got = titlePanelLayout(
        row.title,
        readTitlePanel({ title_panel: row.panel }),
        canvasFor(row.aspect),
        row.language,
        row.has_marks,
      );
      expect(got).not.toBeNull();
      if (!got || !row.expected) continue;
      expect(got.size).toBe(row.expected.size);
      expect(got.height).toBe(row.expected.height);
      expect(got.rowStep).toBeCloseTo(row.expected.row_step, 6);
      expect(got.rows.length).toBe(row.expected.rows.length);
      row.expected.rows.forEach((expRow, idx) => {
        expect(got.rows[idx].text).toBe(expRow.text);
        expect(got.rows[idx].firstChar).toBe(expRow.first_char);
        expect(got.rows[idx].accent).toBe(expRow.accent);
        expect(got.rows[idx].centerY).toBeCloseTo(expRow.center_y, 6);
      });
    }
  });

  it("loads all 10 looks and returns null when disabled or empty/braces", () => {
    expect(TITLE_PANEL_LOOK_LIST).toHaveLength(10);
    const canvas = canvasFor("9:16");
    expect(titlePanelLayout("Halo", readTitlePanel({}), canvas, "id", false)).toBeNull();
    expect(titlePanelLayout("{}", readTitlePanel({ title_panel: { enabled: true } }), canvas, "id", false)).toBeNull();
    expect(edgeDepthPx("torn", canvas)).toBe(36);
    expect(edgeDepthPx("slanted", canvas)).toBe(44);
    expect(pictureCanvas(canvasFor("1:1"), 0)).toBe(canvasFor("1:1"));
    expect(pictureCanvas(canvasFor("1:1"), 200).full).toBe(canvasFor("1:1"));
  });
});
