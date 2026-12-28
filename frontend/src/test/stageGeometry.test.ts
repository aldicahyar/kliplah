import { describe, expect, it } from "vitest";
import { canvasFor } from "../editor/canvas";
import {
  canvasToScreen,
  guideSnap,
  hitStack,
  logoAnchorStyle,
  nearestLogoAnchor,
  nextInStack,
  resizeBox,
  resizeSize,
  rotationFromPointer,
  screenToCanvas,
  verticalPosition,
  type StageBox,
} from "../editor/stageGeometry";

const BOX: StageBox = { left: 100, top: 50, width: 360, height: 640 };

describe("editor/stageGeometry", () => {
  it("converts screen <-> canvas coordinates and clamps to 0..1", () => {
    const mid = canvasToScreen(0.5, 0.25, BOX);
    expect(mid).toEqual({ x: 280, y: 210 });
    expect(screenToCanvas(mid.x, mid.y, BOX)).toEqual({ nx: 0.5, ny: 0.25 });

    // Out-of-bounds clamped (Review Focus 3)
    expect(screenToCanvas(0, 0, BOX)).toEqual({ nx: 0, ny: 0 });
    expect(screenToCanvas(900, 900, BOX)).toEqual({ nx: 1, ny: 1 });
  });

  it("snaps logo to nearest of the 5 LOGO_ANCHOR_OPTIONS (Review Focus 5)", () => {
    expect(nearestLogoAnchor(0.1, 0.1)).toBe("top-left");
    expect(nearestLogoAnchor(0.9, 0.1)).toBe("top-right");
    expect(nearestLogoAnchor(0.5, 0.1)).toBe("top-center");
    expect(nearestLogoAnchor(0.5, 0.5)).toBe("top-center");
    expect(nearestLogoAnchor(0.1, 0.9)).toBe("bottom-left");
    expect(nearestLogoAnchor(0.9, 0.9)).toBe("bottom-right");
  });

  it("computes verticalPosition for top, middle, and bottom without jumping (Review Focus 8)", () => {
    // Top third: center < 640
    expect(verticalPosition(200, 100)).toEqual({ anchor: "top", offset_y: 200 });

    // Middle third: 640 <= center <= 1280 -> matches ass_v2: 960 + offset_y == center
    const mid = verticalPosition(910, 100); // center = 960
    expect(mid).toEqual({ anchor: "middle", offset_y: 0 });

    const midLow = verticalPosition(1000, 100); // center = 1050 -> 960 + 90
    expect(midLow).toEqual({ anchor: "middle", offset_y: 90 });

    // Element straddling the top/middle boundary (center = 640, top = 590, height = 100)
    const boundary = verticalPosition(590, 100);
    expect(boundary).toEqual({ anchor: "middle", offset_y: -320 });
    expect(960 + boundary.offset_y).toBe(640);

    // Bottom third: center > 1280 -> offset_y = 1920 - bottom
    expect(verticalPosition(1500, 120)).toEqual({ anchor: "bottom", offset_y: 300 });

    // Clamping inside canvas
    expect(verticalPosition(-50, 100)).toEqual({ anchor: "top", offset_y: 0 });
    expect(verticalPosition(1880, 100)).toEqual({ anchor: "bottom", offset_y: 0 });
  });

  it("snaps guide lines within 8 px screen distance and ignores >= 9 px", () => {
    // Center of BOX is (280, 370). Element 80x40 at left=247, top=350 -> center=(287, 370), dx=-7 (<=8)
    const snapIn = guideSnap(
      { left: 247, top: 350, right: 327, bottom: 390, width: 80, height: 40 },
      BOX,
      false,
    );
    expect(snapIn.dx).toBe(-7);
    expect(snapIn.dy).toBe(0);
    expect(snapIn.guides).toContain("vcenter");
    expect(snapIn.guides).toContain("hcenter");

    // 9 px away from vcenter -> no snap
    const snapOut = guideSnap(
      { left: 249, top: 200, right: 329, bottom: 240, width: 80, height: 40 },
      BOX,
      false,
    );
    expect(snapOut.dx).toBe(0);
    expect(snapOut.dy).toBe(0);
    expect(snapOut.guides).toEqual([]);

    // Safe area: top = 50 + 0.08 * 640 = 101.2; right = 100 + 0.88 * 360 = 416.8
    const safeSnap = guideSnap(
      { left: 332, top: 105, right: 412, bottom: 145, width: 80, height: 40 },
      BOX,
      true,
    );
    expect(safeSnap.dy).toBeCloseTo(101.2 - 105, 5);
    expect(safeSnap.dx).toBeCloseTo(416.8 - 412, 5);
    expect(safeSnap.guides).toContain("safe-top");
    expect(safeSnap.guides).toContain("safe-right");
  });

  it("clamps resizeSize per element kind", () => {
    expect(resizeSize("label", 50, 100, 10)).toBe(16);
    expect(resizeSize("label", 50, 100, 600)).toBe(200);
    expect(resizeSize("logo", 100, 100, 10)).toBe(24);
    expect(resizeSize("logo", 100, 100, 900)).toBe(600);
    expect(resizeSize("hook", 64, 100, 400)).toBe(160);
    expect(resizeSize("hook", 64, 100, 10)).toBe(20);
    expect(resizeSize("subtitle", 56, 100, 400)).toBe(140);
    expect(resizeSize("arrow", 160, 100, 500)).toBe(400);
    expect(resizeSize("emoji", 160, 100, 5)).toBe(16);
  });

  it("computes rotation in render convention (CCW on screen = positive) and snaps to 15deg", () => {
    // Center (100, 100). Start handle directly above: (100, 50) -> atan2(-50, 0) = -PI/2
    const startAngle = Math.atan2(-50, 0);
    // Move pointer to the left (50, 100) -> CCW 90 deg on screen -> atan2(0, -50) = PI (or -PI)
    const rotCCW = rotationFromPointer(100, 100, 50, 100, 0, startAngle, false);
    expect(rotCCW).toBeCloseTo(90, 5);

    // Move pointer to the right (150, 100) -> CW 90 deg on screen -> rotation = -90
    const rotCW = rotationFromPointer(100, 100, 150, 100, 0, startAngle, false);
    expect(rotCW).toBeCloseTo(-90, 5);

    // Shift snaps to 15 degrees
    const angle22 = startAngle - (22 * Math.PI) / 180; // 22 deg CCW
    const px = 100 + 50 * Math.cos(angle22);
    const py = 100 + 50 * Math.sin(angle22);
    expect(rotationFromPointer(100, 100, px, py, 0, startAngle, true)).toBe(15);
  });

  it("computes hitStack and cycles through stacked elements", () => {
    const rects = [
      { key: "label-2", rect: { left: 10, top: 10, right: 110, bottom: 60, width: 100, height: 50 } },
      { key: "label-1", rect: { left: 10, top: 10, right: 110, bottom: 60, width: 100, height: 50 } },
      { key: "hook", rect: { left: 0, top: 0, right: 200, bottom: 200, width: 200, height: 200 } },
      { key: "subtitle", rect: { left: 0, top: 150, right: 200, bottom: 190, width: 200, height: 40 } },
    ];
    const stack = hitStack(50, 30, rects);
    expect(stack).toEqual(["label-2", "label-1", "hook"]);
    expect(nextInStack(stack, null)).toBe("label-2");
    expect(nextInStack(stack, "label-2")).toBe("label-1");
    expect(nextInStack(stack, "label-1")).toBe("hook");
    expect(nextInStack(stack, "hook")).toBe("label-2");
    expect(nextInStack([], null)).toBeNull();
  });

  it("V15c: clamps sticker resizeSize to [24, 1080] and resizeBox handles edges, rotation, Shift, and lines", () => {
    expect(resizeSize("sticker", 160, 100, 5)).toBe(24);
    expect(resizeSize("sticker", 160, 100, 1000)).toBe(1080);

    // Unrotated east edge +30px canvas -> width increases by 60, height stays same
    expect(resizeBox("e", 200, 100, 30, 0, 0)).toEqual({ w: 260, h: 100 });
    // Corner se with Shift -> proportional scale locked
    expect(resizeBox("se", 200, 100, 50, 0, 0, { keepAspect: true })).toEqual({ w: 300, h: 150 });
    // Rotated 90 deg CCW: local +x points UP (-y on screen), so dragging up (-30 y) grows w by 60
    expect(resizeBox("e", 200, 100, 0, -30, 90)).toEqual({ w: 260, h: 100 });
    // Line only adjusts width (clamped [8, 1920]) and preserves h (thickness)
    expect(resizeBox("e", 320, 8, 50, 20, 0, { lineOnly: true })).toEqual({ w: 420, h: 8 });
  });

  it("V20b: verticalPosition converts canvas px to reference 1920 px", () => {
    expect(verticalPosition(1080 - 236 - 100, 100, canvasFor("16:9"))).toEqual({
      anchor: "bottom",
      offset_y: 420,
    });
    expect(verticalPosition(200, 100, canvasFor("9:16"))).toEqual({
      anchor: "top",
      offset_y: 200,
    });
  });

  it("V20b: guideSnap snaps to safe-left only when left safe area is non-zero", () => {
    const wideBox: StageBox = { left: 0, top: 0, width: 1000, height: 500 };
    const snap169 = guideSnap(
      { left: 53, top: 100, right: 153, bottom: 140, width: 100, height: 40 },
      wideBox,
      true,
      canvasFor("16:9"),
    );
    expect(snap169.dx).toBeCloseTo(-3, 5);
    expect(snap169.guides).toContain("safe-left");

    const snap916 = guideSnap(
      { left: 3, top: 100, right: 103, bottom: 140, width: 100, height: 40 },
      wideBox,
      true,
      canvasFor("9:16"),
    );
    expect(snap916.guides).not.toContain("safe-left");
  });

  it("V20b: logoAnchorStyle scales 48 px margin against outputCanvas", () => {
    expect(logoAnchorStyle("top-left", canvasFor("16:9"))).toEqual({
      left: "2.500%",
      top: "4.444%",
    });
  });
});
