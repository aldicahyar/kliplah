import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DocContext, EditDoc } from "../editor/doc";
import type { Selection } from "../editor/selection";
import { EditorTimeline, TIMELINE_MODE_KEY } from "../editor/timeline/EditorTimeline";
import type { TimelineView } from "../editor/timelineMath";

function makeDoc(): EditDoc {
  return {
    pieces: [
      { project_id: "p1", start: 0, end: 10 },
      { project_id: "p1", start: 20, end: 30 },
    ],
    hook_text: "Judul hook",
    subtitles: [
      { id: 1, start: 0.5, end: 3.0, text: "Baris satu" },
      { id: 2, start: 4.0, end: 7.0, text: "Baris dua" },
    ],
    overlays: [
      {
        id: "lbl-1",
        type: "label",
        start: 7.0,
        end: 10.0,
        x: 0.5,
        y: 0.35,
        rotation: 0,
        text: "Teks baru",
        style: {},
      },
    ],
    layout_segments: [
      {
        start: 0,
        end: 10,
        layout: "fit_blur",
        params: { y: 0, scale: 1 },
        piece_index: 0,
        user_override: true,
      },
      {
        start: 10,
        end: 20,
        layout: "face_crop",
        params: { x: 0.5, zoom: 1 },
        piece_index: 1,
        user_override: true,
      },
    ],
    style: {
      hook: { enabled: true, duration: 3 },
      logo: { enabled: true, asset_id: "logo-1", anchor: "top-right", size: 160, opacity: 0.9 },
    },
  };
}

const defaultCtx: DocContext = {
  duration: 20,
  language: "id",
  boundaries: [10],
  hasFacecam: false,
  autoLayout: null,
};

const defaultView: TimelineView = {
  pxPerSec: 40,
  scrollLeft: 0,
  width: 800,
};

describe("editor/EditorTimeline", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    localStorage.clear();
  });

  it("renders 5 lanes in Lengkap mode, hides Bingkai/Video/Logo in Sederhana, and persists mode in localStorage", () => {
    const onMode = vi.fn();
    const { rerender } = render(
      <EditorTimeline
        doc={makeDoc()}
        ctx={defaultCtx}
        view={defaultView}
        onView={vi.fn()}
        playerTime={2}
        playing={false}
        seek={vi.fn()}
        selection={null}
        onSelect={vi.fn()}
        mode="lengkap"
        onMode={onMode}
      />,
    );

    expect(screen.getByText("Teks")).toBeInTheDocument();
    expect(screen.getByText("Subtitel")).toBeInTheDocument();
    expect(screen.getByText("Bingkai")).toBeInTheDocument();
    expect(screen.getByText("Video")).toBeInTheDocument();
    expect(document.querySelector('.editor-timeline-track[data-lane="logo"]')).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Sederhana" }));
    expect(onMode).toHaveBeenCalledWith("sederhana");
    expect(localStorage.getItem(TIMELINE_MODE_KEY)).toBe("sederhana");

    rerender(
      <EditorTimeline
        doc={makeDoc()}
        ctx={defaultCtx}
        view={defaultView}
        onView={vi.fn()}
        playerTime={2}
        playing={false}
        seek={vi.fn()}
        selection={null}
        onSelect={vi.fn()}
        mode="sederhana"
        onMode={onMode}
      />,
    );
    expect(screen.queryByText("Bingkai")).toBeNull();
    expect(screen.queryByText("Video")).toBeNull();
    expect(screen.queryByText("Logo")).toBeNull();
  });

  it("selects block on click, clears on empty space, and supports keyboard focus + Left/Right navigation", () => {
    const onSelect = vi.fn();
    const { container } = render(
      <EditorTimeline
        doc={makeDoc()}
        ctx={defaultCtx}
        view={defaultView}
        onView={vi.fn()}
        playerTime={2}
        playing={false}
        seek={vi.fn()}
        selection={{ kind: "overlay", id: "lbl-1" } satisfies Selection}
        onSelect={onSelect}
        mode="lengkap"
        onMode={vi.fn()}
      />,
    );

    const lblBlock = screen.getByRole("button", {
      name: "Label: Teks baru, 00:07,00 sampai 00:10,00",
    });
    expect(lblBlock.classList.contains("is-selected")).toBe(true);
    expect(lblBlock).toHaveAttribute("data-lane", "teks");
    expect(lblBlock).toHaveAttribute("data-kind", "overlay");
    expect(lblBlock).toHaveAttribute("data-id", "lbl-1");

    const subBlock1 = container.querySelector(
      '[data-lane="subtitel"][data-kind="line"][data-id="1"]',
    ) as HTMLElement;
    const subBlock2 = container.querySelector(
      '[data-lane="subtitel"][data-kind="line"][data-id="2"]',
    ) as HTMLElement;
    fireEvent.click(subBlock1);
    expect(onSelect).toHaveBeenCalledWith({ kind: "line", id: 1 });

    subBlock1.focus();
    fireEvent.keyDown(subBlock1, { key: "ArrowRight" });
    expect(document.activeElement).toBe(subBlock2);

    const track = container.querySelector(".editor-timeline-lanes") as HTMLElement;
    fireEvent.click(track);
    expect(onSelect).toHaveBeenCalledWith(null);
  });

  it("seeks when clicking ruler and supports zoom +/- and Ctrl+wheel", () => {
    const seek = vi.fn();
    const onView = vi.fn();
    const { container } = render(
      <EditorTimeline
        doc={makeDoc()}
        ctx={defaultCtx}
        view={defaultView}
        onView={onView}
        playerTime={2}
        playing={false}
        seek={seek}
        selection={null}
        onSelect={vi.fn()}
        mode="lengkap"
        onMode={vi.fn()}
      />,
    );

    const ruler = container.querySelector(".editor-timeline-ruler") as HTMLElement;
    vi.spyOn(ruler, "getBoundingClientRect").mockReturnValue({
      left: 0,
      top: 0,
      width: 800,
      height: 24,
      right: 800,
      bottom: 24,
      x: 0,
      y: 0,
      toJSON: () => {},
    });
    fireEvent(ruler, new MouseEvent("pointerdown", { bubbles: true, clientX: 200 }));
    expect(seek).toHaveBeenCalledWith(5);

    fireEvent.click(screen.getByRole("button", { name: "Perbesar zoom" }));
    expect(onView).toHaveBeenCalled();

    const lanes = container.querySelector(".editor-timeline-scroll") as HTMLElement;
    fireEvent.wheel(lanes, { deltaY: -100, ctrlKey: true });
    expect(onView).toHaveBeenCalledTimes(2);
  });

  it("Penting 6 & Minor 6: ResizeObserver updates view.width and clamps zoom, and playhead drag seeks", () => {
    let resizeCb: ResizeObserverCallback | null = null;
    const observeMock = vi.fn();
    const disconnectMock = vi.fn();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(cb: ResizeObserverCallback) {
          resizeCb = cb;
        }
        observe = observeMock;
        disconnect = disconnectMock;
        unobserve = vi.fn();
      },
    );

    const onView = vi.fn();
    const seek = vi.fn();
    const { container } = render(
      <EditorTimeline
        doc={makeDoc()}
        ctx={defaultCtx}
        view={{ pxPerSec: 40, scrollLeft: 0, width: 800 }}
        onView={onView}
        playerTime={2}
        playing={false}
        seek={seek}
        selection={null}
        onSelect={vi.fn()}
        mode="lengkap"
        onMode={vi.fn()}
      />,
    );

    expect(observeMock).toHaveBeenCalled();
    actResize(resizeCb, 1200);
    expect(onView).toHaveBeenCalledWith(
      expect.objectContaining({ width: 1200, pxPerSec: 60 }),
    );

    const ruler = container.querySelector(".editor-timeline-ruler") as HTMLElement;
    vi.spyOn(ruler, "getBoundingClientRect").mockReturnValue({
      left: 0,
      top: 0,
      width: 1200,
      height: 24,
      right: 1200,
      bottom: 24,
      x: 0,
      y: 0,
      toJSON: () => {},
    });
    const playhead = container.querySelector(".editor-timeline-playhead") as HTMLElement;
    fireEvent(playhead, new MouseEvent("pointerdown", { bubbles: true, clientX: 400 }));
    expect(seek).toHaveBeenCalledWith(10);

    vi.unstubAllGlobals();
  });
});

function actResize(cb: ResizeObserverCallback | null, width: number) {
  if (!cb) return;
  cb([{ contentRect: { width } } as ResizeObserverEntry], {} as ResizeObserver);
}
