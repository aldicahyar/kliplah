import { describe, expect, it } from "vitest";
import {
  MAX_SHAPES,
  MAX_STICKERS,
  countShapes,
  countStickers,
  newAssetSticker,
  newEmojiSticker,
  newLabel,
  newShape,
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

  it("parseOverlays keeps shape and sticker fields and legacy round-trip untouched", () => {
    const raw = [
      { id: "e_old", type: "emoji", start: 0, end: 2, x: 0.2, y: 0.2, rotation: 10, emoji: "🔥", style: { size: 160 } },
      {
        id: "sh1",
        type: "shape",
        start: 1,
        end: 4,
        x: 0.5,
        y: 0.4,
        rotation: 0,
        style: { shape: "rect", w: 260, h: 160, fill: null, outline_color: "#FF3B3B", outline_width: 8, opacity: 1 },
      },
      {
        id: "st1",
        type: "sticker",
        start: 2,
        end: 5,
        x: 0.6,
        y: 0.5,
        rotation: 15,
        source: { kind: "emoji", emoji: "😂" },
        style: { size: 160, opacity: 0.8 },
      },
    ];
    const parsed = parseOverlays(raw);
    expect(parsed[0]).toEqual(raw[0]);
    expect("source" in parsed[0]).toBe(false);
    expect(parsed[1].type).toBe("shape");
    expect(parsed[2].type).toBe("sticker");
  });

  it("newShape, newEmojiSticker, newAssetSticker, and counters follow V15c caps and defaults", () => {
    const sh = newShape("check", 59, 60);
    expect(sh.type).toBe("shape");
    expect(sh.start).toBe(59);
    expect(sh.end).toBe(60);
    expect(sh.style).toMatchObject({ shape: "check", w: 220, h: 180, fill: "#22C55E", opacity: 1 });

    const em = newEmojiSticker("🔥", 2, 10);
    expect(em.type).toBe("sticker");
    expect(em.source).toEqual({ kind: "emoji", emoji: "🔥" });
    expect(em.style).toEqual({ size: 160, opacity: 1, animation: null });

    const bigImg = newAssetSticker({ id: "a1", width: 1200, height: 600 }, 1, 10);
    expect(bigImg.source).toEqual({ kind: "asset", asset_id: "a1", aspect: 2 });
    expect(bigImg.style).toEqual({ size: 480, opacity: 1, animation: null });

    const smallImg = newAssetSticker({ id: "a2", width: 320, height: 160 }, 1, 10);
    expect(smallImg.style).toEqual({ size: 320, opacity: 1, animation: null });

    expect(MAX_STICKERS).toBe(20);
    expect(MAX_SHAPES).toBe(30);
    const mix: Overlay[] = [
      { id: "e1", type: "emoji", start: 0, end: 2, x: 0.5, y: 0.5, rotation: 0, emoji: "🔥", style: {} },
      em,
      { id: "a_old", type: "arrow", start: 0, end: 2, x: 0.5, y: 0.5, rotation: 0, style: {} },
      sh,
      newLabel(0, 5),
    ];
    expect(countStickers(mix)).toBe(2);
    expect(countShapes(mix)).toBe(2);
  });

  it("places new shapes and stickers at horizontal and vertical center (x=0.5, y=0.5)", () => {
    const sh = newShape("ellipse", 1, 10);
    expect(sh.x).toBe(0.5);
    expect(sh.y).toBe(0.5);
    const em = newEmojiSticker("😂", 1, 10);
    expect(em.x).toBe(0.5);
    expect(em.y).toBe(0.5);
    const img = newAssetSticker({ id: "a1", width: 400, height: 600 }, 1, 10);
    expect(img.x).toBe(0.5);
    expect(img.y).toBe(0.5);
  });
});
