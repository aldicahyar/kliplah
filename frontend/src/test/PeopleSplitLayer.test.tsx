import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { canvasFor } from "../editor/canvas";
import { PeopleSplitLayer, type PeopleSplitLayerProps } from "../editor/stage/PeopleSplitLayer";
import { loadFakeVideo, mockCanvas2d } from "./splitStageHelpers";

const TWO = [{ x: 0.25, y: 0.4, zoom: 1.5 }, { x: 0.75, y: 0.4, zoom: 2 }];
const OTHER = [{ x: 0.5, y: 0.4, zoom: 3 }, { x: 0.75, y: 0.4, zoom: 2 }];
const HD = { width: 1920, height: 1080 };

function setup(overrides: Partial<PeopleSplitLayerProps> = {}) {
  const { drawImage, clearRect } = mockCanvas2d();
  const video = document.createElement("video");
  const state = loadFakeVideo(video);
  const props: PeopleSplitLayerProps = {
    videoRef: { current: video },
    people: TWO,
    sourceSize: HD,
    outputCanvas: canvasFor("9:16"),
    playing: false,
    filter: null,
    ...overrides,
  };
  const view = render(<PeopleSplitLayer {...props} />);
  const change = (next: Partial<PeopleSplitLayerProps>) => view.rerender(<PeopleSplitLayer {...props} {...next} />);
  return { drawImage, clearRect, video, state, change, view };
}

describe("editor/stage/PeopleSplitLayer", () => {
  afterEach(() => vi.restoreAllMocks());

  it("is a hidden canvas of half the output size with the colour filter of the video", () => {
    setup({ filter: "url(#warna)" });
    const layer = screen.getByTestId("people-split-layer");
    expect(layer).toHaveAttribute("aria-hidden", "true");
    expect(layer).toHaveAttribute("width", "540");
    expect(layer).toHaveAttribute("height", "960");
    expect(layer.style.filter).toContain("url(");
  });

  it("draws once per person at once, and again after a seek", () => {
    const { drawImage, video } = setup();
    expect(drawImage).toHaveBeenCalledTimes(2);
    fireEvent(video, new Event("seeked"));
    fireEvent(video, new Event("loadeddata"));
    expect(drawImage).toHaveBeenCalledTimes(6);
  });

  it("is emptied instead of keeping the old picture while the video is on its way to another part", () => {
    const { drawImage, clearRect, state, video, change } = setup();
    drawImage.mockClear();
    clearRect.mockClear();
    state.seeking = true;
    change({ people: OTHER });
    expect(clearRect).toHaveBeenCalledWith(0, 0, 540, 960);
    expect(drawImage).not.toHaveBeenCalled();
    state.seeking = false;
    fireEvent(video, new Event("seeked"));
    expect(drawImage).toHaveBeenCalledTimes(2);
    // Zoom 3 of the new person: a 404 px wide crop of the 1920 px source, in the 854 px video.
    expect(drawImage.mock.calls[0][3]).toBeCloseTo((404 * 854) / 1920, 6);
  });

  it("is emptied until the size of a new source is known", () => {
    const { drawImage, clearRect, change } = setup();
    drawImage.mockClear();
    clearRect.mockClear();
    change({ sourceSize: null });
    expect(clearRect).toHaveBeenCalled();
    expect(drawImage).not.toHaveBeenCalled();
  });

  it("draws every frame while playing and stops with it", () => {
    vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
    try {
      const { drawImage, change, view } = setup({ playing: true });
      drawImage.mockClear();
      act(() => vi.advanceTimersToNextFrame());
      act(() => vi.advanceTimersToNextFrame());
      expect(drawImage).toHaveBeenCalledTimes(4);
      change({ playing: false });
      drawImage.mockClear();
      act(() => vi.advanceTimersToNextFrame());
      expect(drawImage).not.toHaveBeenCalled();
      view.unmount();
    } finally {
      vi.useRealTimers();
    }
  });
});
