import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { canvasFor } from "../editor/canvas";
import { TITLE_PANEL_LOOK_LIST, readTitlePanel, titlePanelLayout } from "../lib/titlePanel";
import { TitlePanelLayer } from "../editor/stage/TitlePanelLayer";

describe("editor/stage/TitlePanelLayer", () => {
  it("renders SVG with canvas viewBox across all 8 edge styles", () => {
    const canvas = canvasFor("9:16");
    for (const look of TITLE_PANEL_LOOK_LIST) {
      const panel = readTitlePanel({ title_panel: { enabled: true, look: look.id } });
      const layout = titlePanelLayout("Kenapa dokter susah komunikasi?", panel, canvas, "id", false);
      if (!layout) throw new Error(`Expected layout for ${look.id}`);
      const { unmount } = render(
        <TitlePanelLayer layout={layout} panel={panel} markRanges={[]} canvas={canvas} />,
      );
      const svg = screen.getByTestId("title-panel-layer");
      expect(svg).toHaveAttribute("viewBox", "0 0 1080 1920");
      expect(svg).toHaveAttribute("data-panel-look", look.id);
      expect(svg.querySelectorAll("text").length).toBe(layout.rows.length);
      if (look.edge === "torn" || look.edge === "slanted") {
        expect(svg.querySelector("path")).not.toBeNull();
      }
      if (look.edge === "band") {
        expect(svg.querySelector('[data-panel-part="band"]')).not.toBeNull();
      }
      if (look.edge === "tags") {
        expect(svg.querySelectorAll('[data-panel-part="tag"]').length).toBe(layout.rows.length);
      }
      if (look.edge === "accent_line") {
        expect(svg.querySelector('[data-panel-part="accent-line"]')).not.toBeNull();
      }
      if (look.edge === "double_line") {
        expect(svg.querySelectorAll('[data-panel-part="double-line"]').length).toBe(2);
      }
      unmount();
    }
  });

  it("colors marked words and draws highlight boxes behind marked ranges only", () => {
    const canvas = canvasFor("9:16");
    const panel = readTitlePanel({ title_panel: { enabled: true, look: "stabilo" } });
    const layout = titlePanelLayout("Kenapa dokter", panel, canvas, "id", true);
    if (!layout) throw new Error("Expected stabilo layout");
    const { container, rerender } = render(
      <TitlePanelLayer layout={layout} panel={panel} markRanges={[[6, 12]]} canvas={canvas} />,
    );
    expect(container.querySelectorAll('[data-panel-part="highlight"]')).toHaveLength(1);

    const bandPanel = readTitlePanel({ title_panel: { enabled: true, look: "dua-pita" } });
    const bandLayout = titlePanelLayout("Kenapa dokter", bandPanel, canvas, "id", true);
    if (!bandLayout) throw new Error("Expected dua-pita layout");
    rerender(
      <TitlePanelLayer layout={bandLayout} panel={bandPanel} markRanges={[[6, 12]]} canvas={canvas} />,
    );
    const markedSpan = container.querySelector('[data-marked="true"]');
    expect(markedSpan).toHaveAttribute("fill", "#FFD21F");
  });
});
