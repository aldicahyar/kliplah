import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CanvasProvider } from "../editor/CanvasContext";
import { canvasFor } from "../editor/canvas";
import { ShapeProps } from "../editor/properties/ShapeProps";
import { StageShape } from "../editor/stage/StageShape";
import { StageSticker } from "../editor/stage/StageSticker";
import { StickerMotionPath } from "../editor/stage/StickerMotionPath";
import { TextBoxLayer } from "../editor/stage/TextBoxLayer";
import type { Overlay } from "../lib/overlayEdit";

describe("Task 2 canvas-aware components", () => {
  const shapeOverlay: Overlay = {
    id: "sh-1",
    type: "shape",
    start: 0,
    end: 5,
    x: 0.5,
    y: 0.5,
    rotation: 0,
    style: {
      shape: "rect",
      w: 960,
      h: 540,
      fill: "#FFD400",
      outline_color: "#FFFFFF",
      outline_width: 0,
      opacity: 1,
    },
  };

  it("StageShape uses CanvasProvider dimensions and keeps 9:16 default without provider", () => {
    const { container: withoutProvider } = render(
      <StageShape
        overlay={shapeOverlay}
        stageKey="overlay:sh-1"
        outTime={1}
        reducedMotion={true}
        isSelected={false}
        previewVisible={false}
        onKeyDown={vi.fn()}
      />,
    );
    const defaultEl = withoutProvider.querySelector("[data-stage-key='overlay:sh-1']") as HTMLElement;
    expect(defaultEl.style.width).toBe(`${(960 / 1080) * 100}%`);
    expect(defaultEl.style.height).toBe(`${(540 / 1920) * 100}%`);

    const { container: with169 } = render(
      <CanvasProvider value={canvasFor("16:9")}>
        <StageShape
          overlay={shapeOverlay}
          stageKey="overlay:sh-1"
          outTime={1}
          reducedMotion={true}
          isSelected={false}
          previewVisible={false}
          onKeyDown={vi.fn()}
        />
      </CanvasProvider>,
    );
    const wideEl = with169.querySelector("[data-stage-key='overlay:sh-1']") as HTMLElement;
    expect(wideEl.style.width).toBe("50%");
    expect(wideEl.style.height).toBe("50%");
  });

  it("TextBoxLayer, StageSticker, and StickerMotionPath follow CanvasProvider", () => {
    const stickerOverlay: Overlay = {
      id: "st-1",
      type: "sticker",
      start: 0,
      end: 5,
      x: 0.5,
      y: 0.5,
      rotation: 0,
      source: { kind: "emoji", emoji: "🔥" },
      style: {
        size: 192,
        opacity: 1,
        keyframes: [
          { t: 0, x: 0.25, y: 0.5, scale: 1, opacity: 1, ease: "linear" },
          { t: 2, x: 0.75, y: 0.5, scale: 1, opacity: 1, ease: "linear" },
        ],
      },
    };

    const { container } = render(
      <CanvasProvider value={canvasFor("16:9")}>
        <TextBoxLayer
          rects={[{ x: 0, y: 100, w: 1920, h: 120 }]}
          box={{
            enabled: true,
            color: "#000000",
            opacity: 0.7,
            padding: 16,
            radius: 0,
            width: "full",
            filled: true,
            outlineWidth: 0,
          }}
        />
        <StageSticker
          overlay={stickerOverlay}
          stageKey="overlay:st-1"
          outTime={1}
          reducedMotion={true}
          isSelected={false}
          previewVisible={false}
          onKeyDown={vi.fn()}
        />
        <StickerMotionPath overlay={stickerOverlay} outTime={1} />
      </CanvasProvider>,
    );

    const boxSvg = container.querySelector(".editor-text-box-layer");
    expect(boxSvg?.getAttribute("viewBox")).toBe("0 0 1920 1080");

    const stickerEl = container.querySelector("[data-stage-key='overlay:st-1']") as HTMLElement;
    expect(stickerEl.style.width).toBe("10%");
    expect(stickerEl.style.height).toBe(`${(192 / 1080) * 100}%`);

    const motionSvg = screen.getByTestId("sticker-motion-path");
    expect(motionSvg.getAttribute("viewBox")).toBe("0 0 1920 1080");
  });

  it("ShapeProps allows width up to 2580, clamps 3000 to 2580, and clamps height 3000 to 1920", () => {
    const preview = vi.fn();
    render(
      <ShapeProps
        overlay={shapeOverlay}
        locked={false}
        dispatch={vi.fn()}
        preview={preview}
        commit={vi.fn()}
        onSelect={vi.fn()}
      />,
    );

    const widthInput = screen.getByLabelText("Lebar") as HTMLInputElement;
    const heightInput = screen.getByLabelText("Tinggi") as HTMLInputElement;
    expect(widthInput.max).toBe("2580");
    expect(heightInput.max).toBe("1920");

    fireEvent.change(widthInput, { target: { value: "2580" } });
    fireEvent.blur(widthInput);
    expect(preview).toHaveBeenLastCalledWith({
      type: "updateOverlay",
      id: "sh-1",
      patch: { style: { ...shapeOverlay.style, w: 2580 } },
    });

    fireEvent.change(widthInput, { target: { value: "3000" } });
    fireEvent.blur(widthInput);
    expect(widthInput.value).toBe("2580");

    fireEvent.change(heightInput, { target: { value: "3000" } });
    fireEvent.blur(heightInput);
    expect(heightInput.value).toBe("1920");
  });
});
