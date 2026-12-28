import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { canvasFor } from "../editor/canvas";
import { useStageFraming } from "../editor/stage/useStageFraming";

const HD = { width: 1920, height: 1080 };

describe("editor/stage/useStageFraming", () => {
  it("computes absolute fill videoStyle percentages matching sourceBox", () => {
    const { result } = renderHook(() =>
      useStageFraming({
        layout: "face_crop",
        params: { x: 0.5, zoom: 1 },
        sourceSize: HD,
        outputCanvas: canvasFor("21:9"),
      }),
    );
    const { videoStyle } = result.current;
    expect(videoStyle.position).toBe("absolute");
    expect(videoStyle.objectFit).toBe("fill");
    expect(parseFloat(String(videoStyle.width))).toBeCloseTo(100, 3);
    expect(parseFloat(String(videoStyle.left))).toBeCloseTo(0, 3);
    expect(parseFloat(String(videoStyle.height))).toBeCloseTo(131.3869, 3);
    expect(parseFloat(String(videoStyle.top))).toBeCloseTo(-10.4623, 3);
  });

  it("drag returns only keys with spare room whose value changed", () => {
    const wide219 = renderHook(() =>
      useStageFraming({
        layout: "face_crop",
        params: { x: 0.5, zoom: 1 },
        sourceSize: HD,
        outputCanvas: canvasFor("21:9"),
      }),
    );
    expect(wide219.result.current.room).toEqual({ x: false, y: true });
    expect(wide219.result.current.drag(200, 0)).toEqual({});
    expect(wide219.result.current.drag(0, 50)).toEqual({
      focus_y: expect.closeTo(0.186, 3),
    });

    const portrait = renderHook(() =>
      useStageFraming({
        layout: "face_crop",
        params: { x: 0.5, zoom: 1 },
        sourceSize: HD,
        outputCanvas: canvasFor("9:16"),
      }),
    );
    expect(portrait.result.current.room).toEqual({ x: true, y: false });
    const pDrag = portrait.result.current.drag(100, 50);
    expect(pDrag).toHaveProperty("x");
    expect("focus_y" in pDrag).toBe(false);

    const zoom2 = renderHook(() =>
      useStageFraming({
        layout: "face_crop",
        params: { x: 0.5, zoom: 2 },
        sourceSize: HD,
        outputCanvas: canvasFor("16:9"),
      }),
    );
    expect(zoom2.result.current.drag(192, 108)).toEqual({ x: 0.45, focus_y: 0.4 });

    const fitSame = renderHook(() =>
      useStageFraming({
        layout: "fit_solid",
        params: { y: -0.15, scale: 1 },
        sourceSize: HD,
        outputCanvas: canvasFor("16:9"),
      }),
    );
    expect(fitSame.result.current.room).toEqual({ x: false, y: false });
    expect(fitSame.result.current.drag(0, 80)).toEqual({});
  });

  it("handles null sourceSize safely without returning drag mutations", () => {
    const { result } = renderHook(() =>
      useStageFraming({
        layout: "face_crop",
        params: { x: 0.5, zoom: 1 },
        sourceSize: null,
        outputCanvas: canvasFor("16:9"),
      }),
    );
    expect(result.current.room).toEqual({ x: false, y: false });
    expect(result.current.drag(50, 50)).toEqual({});
  });
});
