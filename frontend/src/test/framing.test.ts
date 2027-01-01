import { describe, expect, it } from "vitest";
import canvasCases from "../../../shared/canvas_cases.json";
import cases from "../../../shared/title_panel_cases.json";
import { canvasFor, pictureCanvas } from "../editor/canvas";
import { areaCut, effectiveFocusY, panCrop, panFit, panRoom, renderSourceSize, sourceBox } from "../lib/framing";

const HD = { width: 1920, height: 1080 };

describe("lib/framing", () => {
  it("matches every shared framing case within 0.001 px", () => {
    for (const row of canvasCases.framing) {
      const box = sourceBox(
        row.layout,
        row.params,
        { width: row.src_w, height: row.src_h },
        canvasFor(row.aspect),
      );
      expect(box.x, `${row.aspect} ${row.layout} ${JSON.stringify(row.params)}`).toBeCloseTo(row.expected.x, 3);
      expect(box.y, `${row.aspect} ${row.layout} ${JSON.stringify(row.params)}`).toBeCloseTo(row.expected.y, 3);
      expect(box.width, `${row.aspect} ${row.layout} ${JSON.stringify(row.params)}`).toBeCloseTo(row.expected.w, 3);
      expect(box.height, `${row.aspect} ${row.layout} ${JSON.stringify(row.params)}`).toBeCloseTo(row.expected.h, 3);
    }
  });

  it("treats facecam and stack layouts as default fit_blur approximation", () => {
    const c = canvasFor("16:9");
    const expected = sourceBox("fit_blur", {}, HD, c);
    expect(sourceBox("facecam_gameplay", { split: 0.4 }, HD, c)).toEqual(expected);
    expect(sourceBox("facecam_full", {}, HD, c)).toEqual(expected);
    expect(sourceBox("stack", {}, HD, c)).toEqual(expected);
  });

  it("effectiveFocusY returns narrow default on narrow non-legacy crops and 0.5 otherwise", () => {
    expect(effectiveFocusY({}, HD, canvasFor("21:9"))).toBeCloseTo(0.3333, 4);
    expect(effectiveFocusY({}, HD, canvasFor("16:9"))).toBe(0.5);
    expect(effectiveFocusY({}, { width: 600, height: 1920 }, canvasFor("9:16"))).toBe(0.5);
    expect(effectiveFocusY({ focus_y: 0.1 }, HD, canvasFor("21:9"))).toBe(0.1);
  });

  it("drag moves the picture with the pointer", () => {
    expect(panCrop({ x: 0.5, zoom: 2 }, 192, 108, HD, canvasFor("16:9"))).toEqual({
      x: 0.45,
      focus_y: 0.4,
    });
    expect(panCrop({ x: 0.5, zoom: 1 }, 0, 50, HD, canvasFor("21:9")).focus_y).toBeCloseTo(
      0.186,
      3,
    );
  });

  it("fit drag starts from the visible position", () => {
    expect(panFit("fit_blur", { y: 0.5, scale: 1 }, -27, HD, canvasFor("4:3"))).toBe(0.1);
    expect(panFit("fit_solid", { y: -0.15, scale: 1 }, 40, HD, canvasFor("16:9"))).toBe(-0.15);
  });

  it.each([
    ["9:16", 1, { x: true, y: false }],
    ["9:16", 2, { x: true, y: true }],
    ["4:5", 1, { x: true, y: false }],
    ["16:9", 1, { x: false, y: false }],
    ["21:9", 1, { x: false, y: true }],
  ])("crop room in %s zoom %d", (id, zoom, room) => {
    expect(panRoom("face_crop", { x: 0.5, zoom }, HD, canvasFor(id))).toEqual(room);
  });

  it.each([
    ["9:16", true],
    ["16:9", false],
    ["2.39:1", false],
    ["4:3", true],
  ])("fit room in %s", (id, y) => {
    expect(panRoom("fit_solid", { y: -0.15, scale: 1 }, HD, canvasFor(id)).y).toBe(y);
  });

  it("takes the project's source size over the proxy that is playing", () => {
    expect(renderSourceSize({ width: 854, height: 480 }, HD)).toEqual(HD);
    expect(renderSourceSize({ width: 270, height: 480 }, { width: 1080, height: 1920 })).toEqual({
      width: 1080,
      height: 1920,
    });
  });

  it("ignores a recorded size whose shape differs from the video (rotated phone footage)", () => {
    expect(renderSourceSize({ width: 270, height: 480 }, HD)).toEqual({ width: 1080, height: 1920 });
  });

  it.each([
    ["1280x720", { width: 854, height: 480 }, { width: 1280, height: 720 }],
    ["1920x1080", { width: 854, height: 480 }, HD],
    ["3840x2160", { width: 854, height: 480 }, { width: 3840, height: 2160 }],
    ["1080x1920", { width: 270, height: 480 }, { width: 1080, height: 1920 }],
  ])("keeps crop edges within 5 px of a %s render when no source size is recorded", (_, proxy, source) => {
    const assumed = renderSourceSize(proxy, null);
    for (const id of ["9:16", "1:1", "16:9", "2.39:1"]) {
      const canvas = canvasFor(id);
      for (const x of [0.05, 0.5, 0.95]) {
        const params = { x, zoom: 1.7, focus_y: 0.1 };
        const real = sourceBox("face_crop", params, source, canvas);
        const shown = sourceBox("face_crop", params, assumed, canvas);
        const leftEdge = shown.x + (-real.x / real.width) * shown.width;
        const topEdge = shown.y + (-real.y / real.height) * shown.height;
        expect(Math.abs(leftEdge), `${id} x=${x}`).toBeLessThan(5);
        expect(Math.abs(topEdge), `${id} x=${x}`).toBeLessThan(5);
      }
    }
  });

  it("matches every shared areaCut case from title_panel_cases.json", () => {
    for (const row of cases.cuts) {
      const got = areaCut(
        { x: row.window.x, y: row.window.y, width: row.window.w, height: row.window.h },
        { x: row.bounds.x, y: row.bounds.y, width: row.bounds.w, height: row.bounds.h },
        { width: row.out_w, height: row.out_h },
      );
      expect(got).toEqual({
        crop: { x: row.expected.crop.x, y: row.expected.crop.y, width: row.expected.crop.w, height: row.expected.crop.h },
        box: { x: row.expected.box.x, y: row.expected.box.y, width: row.expected.box.w, height: row.expected.box.h },
      });
    }
  });

  it("panCrop moves the picture 100 px when dragged 100 px inside a picture area under a panel", () => {
    const area = pictureCanvas(canvasFor("9:16"), 414);
    const before = sourceBox("face_crop", { x: 0.5, zoom: 1.5 }, HD, area);
    const moved = panCrop({ x: 0.5, zoom: 1.5 }, 100, 0, HD, area);
    const after = sourceBox("face_crop", { ...moved, zoom: 1.5 }, HD, area);
    expect(after.x - before.x).toBeCloseTo(100, 0);
  });
});
