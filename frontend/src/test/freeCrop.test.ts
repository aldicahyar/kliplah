import { describe, expect, it } from "vitest";
import {
  MIN_CROP_SHARE,
  computeContainLayout,
  dragCropRect,
  resizeCropRect,
  slotAspectForPreset,
  type CropHandle,
} from "../editor/cover/freeCrop";

const BOX = { x0: 0.2, y0: 0.1, x1: 0.7, y1: 0.8 };

describe("dragCropRect", () => {
  it("moves the box by dx and dy while preserving exact width and height", () => {
    const moved = dragCropRect(BOX, 0.1, -0.05);
    expect(moved.x0).toBeCloseTo(0.3, 10);
    expect(moved.x1).toBeCloseTo(0.8, 10);
    expect(moved.y0).toBeCloseTo(0.05, 10);
    expect(moved.y1).toBeCloseTo(0.75, 10);
    expect(moved.x1 - moved.x0).toBeCloseTo(BOX.x1 - BOX.x0, 10);
    expect(moved.y1 - moved.y0).toBeCloseTo(BOX.y1 - BOX.y0, 10);
  });

  it("clamps within [0, 1] on all four borders without shrinking", () => {
    const topLeft = dragCropRect(BOX, -0.9, -0.9);
    expect(topLeft.x0).toBe(0);
    expect(topLeft.y0).toBe(0);
    expect(topLeft.x1).toBeCloseTo(0.5, 10);
    expect(topLeft.y1).toBeCloseTo(0.7, 10);

    const bottomRight = dragCropRect(BOX, 0.9, 0.9);
    expect(bottomRight.x1).toBeCloseTo(1, 10);
    expect(bottomRight.y1).toBeCloseTo(1, 10);
    expect(bottomRight.x0).toBeCloseTo(0.5, 10);
    expect(bottomRight.y0).toBeCloseTo(0.3, 10);
  });
});

describe("resizeCropRect", () => {
  it("dragging w changes only x0", () => {
    const next = resizeCropRect(BOX, "w", 0.05, 0.25);
    expect(next).toEqual({ x0: 0.25, y0: BOX.y0, x1: BOX.x1, y1: BOX.y1 });
  });

  it("dragging e changes only x1", () => {
    const next = resizeCropRect(BOX, "e", 0.1, -0.2);
    expect(next.x0).toBe(BOX.x0);
    expect(next.y0).toBe(BOX.y0);
    expect(next.x1).toBeCloseTo(0.8, 10);
    expect(next.y1).toBe(BOX.y1);
  });

  it("dragging n changes only y0", () => {
    const next = resizeCropRect(BOX, "n", 0.3, 0.05);
    expect(next.x0).toBe(BOX.x0);
    expect(next.y0).toBeCloseTo(0.15, 10);
    expect(next.x1).toBe(BOX.x1);
    expect(next.y1).toBe(BOX.y1);
  });

  it("dragging s changes only y1", () => {
    const next = resizeCropRect(BOX, "s", -0.3, -0.1);
    expect(next.x0).toBe(BOX.x0);
    expect(next.y0).toBe(BOX.y0);
    expect(next.x1).toBe(BOX.x1);
    expect(next.y1).toBeCloseTo(0.7, 10);
  });

  it.each<[CropHandle, number, number, typeof BOX]>([
    ["nw", -0.05, 0.1, { x0: 0.15, y0: 0.2, x1: 0.7, y1: 0.8 }],
    ["ne", 0.1, -0.05, { x0: 0.2, y0: 0.05, x1: 0.8, y1: 0.8 }],
    ["sw", 0.1, 0.1, { x0: 0.3, y0: 0.1, x1: 0.7, y1: 0.9 }],
    ["se", -0.1, -0.1, { x0: 0.2, y0: 0.1, x1: 0.6, y1: 0.7 }],
  ])("dragging corner %s adjusts only its two sides independently", (handle, dx, dy, expected) => {
    const next = resizeCropRect(BOX, handle, dx, dy);
    expect(next.x0).toBeCloseTo(expected.x0, 10);
    expect(next.y0).toBeCloseTo(expected.y0, 10);
    expect(next.x1).toBeCloseTo(expected.x1, 10);
    expect(next.y1).toBeCloseTo(expected.y1, 10);
  });

  it("enforces MIN_CROP_SHARE when shrinking past the minimum", () => {
    const fromWest = resizeCropRect(BOX, "w", 0.9, 0);
    expect(fromWest.x1).toBe(BOX.x1);
    expect(fromWest.x1 - fromWest.x0).toBeCloseTo(MIN_CROP_SHARE, 10);

    const fromEast = resizeCropRect(BOX, "e", -0.9, 0);
    expect(fromEast.x0).toBe(BOX.x0);
    expect(fromEast.x1 - fromEast.x0).toBeCloseTo(MIN_CROP_SHARE, 10);

    const fromNorth = resizeCropRect(BOX, "n", 0, 0.9);
    expect(fromNorth.y1).toBe(BOX.y1);
    expect(fromNorth.y1 - fromNorth.y0).toBeCloseTo(MIN_CROP_SHARE, 10);

    const fromSouth = resizeCropRect(BOX, "s", 0, -0.9);
    expect(fromSouth.y0).toBe(BOX.y0);
    expect(fromSouth.y1 - fromSouth.y0).toBeCloseTo(MIN_CROP_SHARE, 10);
  });

  it("clamps outer bounds to [0, 1]", () => {
    expect(resizeCropRect(BOX, "nw", -1, -1)).toEqual({ x0: 0, y0: 0, x1: BOX.x1, y1: BOX.y1 });
    expect(resizeCropRect(BOX, "se", 1, 1)).toEqual({ x0: BOX.x0, y0: BOX.y0, x1: 1, y1: 1 });
  });
});

describe("computeContainLayout", () => {
  it("fits a tall crop inside a 1:1 slot without distortion or clipping and covers backdrop", () => {
    const layout = computeContainLayout(124, 275, 300, 300);
    expect(layout.drawH).toBeCloseTo(300, 6);
    expect(layout.drawW).toBeCloseTo((124 * 300) / 275, 6);
    expect(layout.drawW / layout.drawH).toBeCloseTo(124 / 275, 10);
    expect(layout.offsetX).toBeCloseTo((300 - layout.drawW) / 2, 6);
    expect(layout.offsetY).toBe(0);
    expect(layout.fullW).toBeCloseTo(300, 6);
    expect(layout.fullH).toBeCloseTo((275 * 300) / 124, 6);
    expect(layout.fullW).toBeGreaterThanOrEqual(300);
    expect(layout.fullH).toBeGreaterThanOrEqual(300);
  });

  it("fits a wide crop inside a tall slot centered vertically", () => {
    const layout = computeContainLayout(400, 200, 100, 300);
    expect(layout.drawW).toBeCloseTo(100, 6);
    expect(layout.drawH).toBeCloseTo(50, 6);
    expect(layout.offsetX).toBe(0);
    expect(layout.offsetY).toBeCloseTo(125, 6);
    expect(layout.fullH).toBeCloseTo(300, 6);
    expect(layout.fullW).toBeCloseTo(600, 6);
  });

  it("returns zeroes for degenerate dimensions without NaN or Infinity", () => {
    expect(computeContainLayout(0, 100, 300, 300)).toEqual({
      drawW: 0, drawH: 0, fullW: 0, fullH: 0, offsetX: 0, offsetY: 0,
    });
    expect(computeContainLayout(100, 100, -10, 300)).toEqual({
      drawW: 0, drawH: 0, fullW: 0, fullH: 0, offsetX: 0, offsetY: 0,
    });
  });
});

describe("slotAspectForPreset", () => {
  const tall = { width: 1080, height: 1920 };
  const square = { width: 1080, height: 1080 };
  const wide = { width: 1920, height: 1080 };

  it("returns canvas aspect for klasik and full-frame presets", () => {
    for (const preset of ["klasik", "foto_penuh", "zoom_wajah", "dua_warna", "majalah", "lingkar_sorot", "kotak_pesan", "polos_warna", "polos_buram", "stiker_orang", "teks_belakang", "part_dua"] as const) {
      expect(slotAspectForPreset(preset, tall)).toBeCloseTo(9 / 16, 4);
      expect(slotAspectForPreset(preset, wide)).toBeCloseTo(16 / 9, 4);
    }
  });

  it("matches backend collage slot ratios across tall, square, and wide canvases", () => {
    expect(slotAspectForPreset("kumpulan_momen", tall)).toBeCloseTo(513 / 511, 3);
    expect(slotAspectForPreset("kumpulan_momen", square)).toBeCloseTo(513 / 308, 3);
    expect(slotAspectForPreset("kumpulan_momen", wide)).toBeCloseTo(453 / 513, 3);

    expect(slotAspectForPreset("tiga_momen", tall)).toBeCloseTo(1080 / 378, 3);
    expect(slotAspectForPreset("tiga_momen", tall)).toBeGreaterThan(2);
    expect(slotAspectForPreset("tiga_momen", square)).toBeCloseTo(348 / 1080, 3);
    expect(slotAspectForPreset("tiga_momen", wide)).toBeCloseTo(628 / 1080, 3);

    expect(slotAspectForPreset("belah_dua", tall)).toBeCloseTo(1080 / 1097, 3);
    expect(slotAspectForPreset("belah_dua", square)).toBeCloseTo(608 / 1080, 3);
    expect(slotAspectForPreset("belah_dua", wide)).toBeCloseTo(1080 / 1080, 3);

    expect(slotAspectForPreset("kutipan", tall)).toBeCloseTo(1080 / 998, 3);
    expect(slotAspectForPreset("kutipan", square)).toBeCloseTo(1080 / 508, 3);
    expect(slotAspectForPreset("kutipan", wide)).toBeCloseTo(960 / 1080, 3);

    expect(slotAspectForPreset("tonton_lengkap", tall)).toBeCloseTo(16 / 9, 2);
    expect(slotAspectForPreset("tonton_lengkap", wide)).toBeCloseTo(16 / 9, 2);

    const polaroidRatio = 1.24 / (1.12 * (1 + 2 * 0.062) - 0.062);
    expect(slotAspectForPreset("polaroid", tall)).toBeCloseTo(polaroidRatio, 2);
    expect(slotAspectForPreset("polaroid", square)).toBeCloseTo(polaroidRatio, 2);
    expect(slotAspectForPreset("polaroid", wide)).toBeCloseTo(polaroidRatio, 2);
  });

  it("handles degenerate canvas dimensions safely", () => {
    expect(slotAspectForPreset("foto_penuh", { width: 0, height: 1080 })).toBe(1);
    expect(slotAspectForPreset("kumpulan_momen", { width: 1080, height: -1 })).toBe(1);
  });
});
