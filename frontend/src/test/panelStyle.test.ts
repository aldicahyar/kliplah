import { describe, expect, it } from "vitest";
import { keepPanel, withPanelLook } from "../editor/panelStyle";

describe("editor/panelStyle", () => {
  it("switches panel and label look together while keeping label x/y, and null only disables panel", () => {
    const base = { name_label: { look: "krem-merah", font_family: "Rubik Bold", size: 76, background: "#FFFFFF", color: "#111111", accent: "#D7261E", x: 0.4, y: 0.3 } };
    const first = withPanelLook(base, "kuning-komik");
    expect(first.title_panel).toMatchObject({ enabled: true, look: "kuning-komik", font_family: "Bangers", background: "#FFD21F" });
    expect(first.name_label).toMatchObject({ look: "kuning-komik", background: "#111111", color: "#FFD21F", x: 0.4, y: 0.3 });

    const second = withPanelLook(first, "koran");
    expect(second.title_panel).toMatchObject({ enabled: true, look: "koran", font_family: "DM Serif Display Italic", background: "#F3F0E8" });

    const off = withPanelLook(second, null);
    expect(off.title_panel).toMatchObject({ enabled: false, look: "koran" });
    expect(off.name_label).toEqual(second.name_label);
  });

  it("keeps current panel and label when applying a template whose panel is off", () => {
    const current = withPanelLook({ name_label: { x: 0.25, y: 0.5 } }, "label-tempel");
    expect(keepPanel({ font_family: "Anton" }, current)).toMatchObject({
      font_family: "Anton",
      title_panel: current.title_panel,
      name_label: current.name_label,
    });
    expect(keepPanel({ font_family: "Anton", title_panel: { enabled: false } }, current)).toMatchObject({
      title_panel: current.title_panel,
      name_label: current.name_label,
    });
    const enabledTpl = {
      font_family: "Anton",
      title_panel: { enabled: true, look: "koran" },
      name_label: { look: "koran", color: "#F3F0E8" },
    };
    expect(keepPanel(enabledTpl, current)).toMatchObject({
      title_panel: enabledTpl.title_panel,
      name_label: { look: "koran", color: "#F3F0E8", x: 0.25, y: 0.5 },
    });
  });
});
