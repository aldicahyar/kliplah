import { describe, expect, it } from "vitest";
import {
  newLabel,
  nudgePosition,
  parseOverlays,
  removeOverlay,
  restoreOverlay,
  updateOverlay,
  type Overlay,
} from "../lib/overlayEdit";

describe("overlayEdit", () => {
  it("newLabel creates a label at t with end clamped to duration", () => {
    const lbl = newLabel(57, 58);
    expect(lbl.type).toBe("label");
    expect(lbl.text).toBe("Teks baru");
    expect(lbl.start).toBe(57);
    expect(lbl.end).toBe(58);
    expect(lbl.x).toBe(0.5);
    expect(lbl.y).toBe(0.35);
    expect(lbl.rotation).toBe(0);
    expect(lbl.id).toBeTruthy();
  });

  it("nudgePosition clamps x and y to [0, 1]", () => {
    const lbl: Overlay = {
      id: "l1",
      type: "label",
      start: 1,
      end: 4,
      x: 0.995,
      y: 0.005,
      rotation: 0,
      text: "Halo",
      style: {},
    };
    const moved = nudgePosition(lbl, 0.01, -0.02);
    expect(moved.x).toBe(1);
    expect(moved.y).toBe(0);
  });

  it("updateOverlay clamps time to [0, duration] with min length 0.2s", () => {
    const overlays: Overlay[] = [
      {
        id: "l1",
        type: "label",
        start: 2,
        end: 5,
        x: 0.5,
        y: 0.5,
        rotation: 0,
        text: "Halo",
        style: {},
      },
    ];
    const updated = updateOverlay(overlays, "l1", { start: 4.95, x: 1.5 }, 10);
    expect(updated[0].start).toBe(4.8);
    expect(updated[0].x).toBe(1);
  });

  it("removeOverlay and restoreOverlay preserve existing emoji/arrow and handle duplicate id", () => {
    const overlays = parseOverlays([
      { id: "e1", type: "emoji", start: 0, end: 2, x: 0.2, y: 0.2, rotation: 0, emoji: "🔥", style: {} },
      { id: "l1", type: "label", start: 1, end: 3, x: 0.5, y: 0.35, rotation: 0, text: "Satu", style: {} },
    ]);
    const { overlays: afterRemove, removed } = removeOverlay(overlays, "l1");
    expect(afterRemove).toHaveLength(1);
    expect(afterRemove[0].id).toBe("e1");
    expect(removed?.id).toBe("l1");

    const restored = restoreOverlay(afterRemove, removed!);
    expect(restored).toHaveLength(2);
    expect(restored.map((o) => o.id)).toContain("l1");

    // Restoring when id already exists is a no-op
    const noDup = restoreOverlay(restored, removed!);
    expect(noDup).toHaveLength(2);
  });

  it("parseOverlays preserves arrow/emoji overlays without clamping x/y or altering fields", () => {
    const raw = [
      { id: "a1", type: "arrow", start: 2, end: 5, x: 1.25, y: -0.1, to_x: 0.9, extra: "keep" },
      { id: "e1", type: "emoji", start: 0, end: 3, x: -0.05, y: 1.1, emoji: "🔥", scale: 2 },
    ];
    const parsed = parseOverlays(raw);
    expect(parsed[0]).toEqual(raw[0]);
    expect(parsed[1]).toEqual(raw[1]);
  });

  it("restoreOverlay inserts at original index without re-sorting the whole list", () => {
    const list: Overlay[] = [
      { id: "l2", type: "label", start: 5, end: 8, x: 0.5, y: 0.5, rotation: 0, text: "Dua", style: {} },
      { id: "l1", type: "label", start: 1, end: 3, x: 0.5, y: 0.35, rotation: 0, text: "Satu", style: {} },
      { id: "e1", type: "emoji", start: 2, end: 4, x: 0.2, y: 0.2, rotation: 0, emoji: "🔥", style: {} },
    ];
    const { overlays: afterRemove, removed, index } = removeOverlay(list, "l1");
    expect(index).toBe(1);
    const restored = restoreOverlay(afterRemove, removed!, index);
    expect(restored.map((o) => o.id)).toEqual(["l2", "l1", "e1"]);
  });
});
