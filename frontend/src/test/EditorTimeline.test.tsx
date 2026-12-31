import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_AUDIO } from "../editor/audio/clipAudio";
import type { DocContext, EditDoc } from "../editor/doc";
import type { Selection } from "../editor/selection";
import { EditorTimeline, TIMELINE_MODE_KEY } from "../editor/timeline/EditorTimeline";
import type { TimelineView } from "../editor/timelineMath";

function makeDoc(): EditDoc {
  return {
    aspect: "9:16",
    pieces: [
      { project_id: "p1", start: 0, end: 10 },
      { project_id: "p1", start: 20, end: 30 },
    ],
    hook_text: "Judul hook",
    hook_marks: [],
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
    effects: [],
    audio: DEFAULT_AUDIO,
    source_label_on: false,
    source_credit_on: false,
    cover: null,
    bumpers: null,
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

  it("Sumber lane takes the time from the project style when the clip has none of its own", () => {
    render(
      <EditorTimeline
        doc={{ ...makeDoc(), source_label_on: true, style: {} }}
        ctx={{ ...defaultCtx, projectStyle: { source_label: { timing: "end" } } }}
        view={defaultView}
        onView={vi.fn()}
        playerTime={2}
        playing={false}
        seek={vi.fn()}
        selection={null}
        onSelect={vi.fn()}
        mode="lengkap"
        onMode={vi.fn()}
        dispatch={vi.fn()}
        preview={vi.fn()}
        sourceLabelText="YT: Budi"
      />,
    );
    expect(screen.getByRole("button", { name: "Label sumber, 00:17,00 sampai 00:20,00" })).toBeInTheDocument();
  });

  it("Sumber lane follows the label's time, supports drag/Alt+Arrow, omits Potong/Duplikat/Hapus, and is empty without a label", () => {
    const base = makeDoc();
    const onSelect = vi.fn();
    const dispatch = vi.fn();
    const preview = vi.fn();
    const commit = vi.fn();
    const ui = (timing: string, on: boolean, text: string, mode: "lengkap" | "sederhana" = "lengkap") => (
      <EditorTimeline
        doc={{ ...base, source_label_on: on, style: { ...base.style, source_label: { timing } } }}
        ctx={defaultCtx}
        view={defaultView}
        onView={vi.fn()}
        playerTime={2}
        playing={false}
        seek={vi.fn()}
        selection={null}
        onSelect={onSelect}
        mode={mode}
        onMode={vi.fn()}
        dispatch={dispatch}
        preview={preview}
        commit={commit}
        sourceLabelText={text}
      />
    );
    const { container, rerender } = render(ui("full", true, "YT: Budi"));
    const lanes = Array.from(container.querySelectorAll(".editor-timeline-track[data-lane]"));
    expect(lanes.slice(-2).map((el) => el.getAttribute("data-lane"))).toEqual(["logo", "sumber"]);
    const full = screen.getByRole("button", { name: "Label sumber, 00:00,00 sampai 00:20,00" });
    expect(full).toHaveTextContent("YT: Budi");
    expect(full).toHaveAttribute("data-draggable", "move");
    expect(full.querySelector('[data-zone="start"]')).not.toBeNull();
    expect(full.querySelector('[data-zone="end"]')).not.toBeNull();

    fireEvent.click(full);
    expect(onSelect).toHaveBeenLastCalledWith({ kind: "source" });
    fireEvent.contextMenu(full, { clientX: 10, clientY: 10 });
    expect(screen.queryByRole("menuitem", { name: /Potong/i })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "Hapus" })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "Duplikat" })).toBeNull();

    vi.useFakeTimers();
    try {
      rerender(ui("end", true, "YT: Budi"));
      const endBlk = screen.getByRole("button", { name: "Label sumber, 00:17,00 sampai 00:20,00" });
      expect(endBlk).toHaveAttribute("data-draggable", "move");
      endBlk.focus();
      fireEvent.keyDown(endBlk, { key: "ArrowRight", altKey: true });
      expect(preview).not.toHaveBeenCalled();
      fireEvent.keyDown(endBlk, { key: "ArrowLeft", altKey: true });
      expect(preview).toHaveBeenLastCalledWith({
        type: "setSourceLabel",
        patch: { timing: "custom", start: 16.9, end: 19.9 },
      });
      fireEvent.keyDown(endBlk, { key: "ArrowLeft", altKey: true, shiftKey: true });
      expect(preview).toHaveBeenLastCalledWith({
        type: "setSourceLabel",
        patch: { timing: "custom", start: 16.9, end: 19.8 },
      });
      fireEvent.keyDown(endBlk, { key: "ArrowRight", altKey: true });
      expect(preview).toHaveBeenLastCalledWith({
        type: "setSourceLabel",
        patch: { timing: "custom", start: 17, end: 19.9 },
      });
      act(() => {
        vi.advanceTimersByTime(400);
      });
      expect(commit).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }

    rerender(ui("full", false, "YT: Budi"));
    expect(screen.queryByRole("button", { name: /^Label sumber/ })).toBeNull();
    rerender(ui("full", true, ""));
    expect(screen.queryByRole("button", { name: /^Label sumber/ })).toBeNull();
    rerender(ui("full", true, "YT: Budi", "sederhana"));
    expect(container.querySelector('.editor-timeline-track[data-lane="sumber"]')).toBeNull();
  });

  it("closes an open context menu when invoking context menu or Shift+F10 on Sumber", () => {
    const onSelect = vi.fn();
    render(
      <EditorTimeline
        doc={{ ...makeDoc(), source_label_on: true }}
        ctx={defaultCtx}
        view={defaultView}
        onView={vi.fn()}
        playerTime={8.5}
        playing={false}
        seek={vi.fn()}
        selection={null}
        onSelect={onSelect}
        mode="lengkap"
        onMode={vi.fn()}
        dispatch={vi.fn()}
        sourceLabelText="YT: Budi"
      />,
    );

    const labelBlock = screen.getByRole("button", { name: /Teks baru/i });
    const sourceBlock = screen.getByRole("button", { name: /^Label sumber/ });

    fireEvent.contextMenu(labelBlock, { clientX: 120, clientY: 80 });
    expect(screen.getByRole("menu")).toBeInTheDocument();
    fireEvent.contextMenu(sourceBlock, { clientX: 20, clientY: 20 });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(onSelect).toHaveBeenLastCalledWith({ kind: "source" });

    onSelect.mockClear();
    fireEvent.contextMenu(labelBlock, { clientX: 120, clientY: 80 });
    expect(screen.getByRole("menu")).toBeInTheDocument();
    sourceBlock.focus();
    fireEvent.keyDown(sourceBlock, { key: "F10", shiftKey: true });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(onSelect).toHaveBeenLastCalledWith({ kind: "source" });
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

  it("Minor 10: stacks overlapping blocks in Teks lane into separate rows and sets --rows", () => {
    const doc = makeDoc();
    doc.overlays = [
      {
        id: "lbl-overlap",
        type: "label",
        start: 0,
        end: 3,
        x: 0.5,
        y: 0.35,
        rotation: 0,
        text: "Label tumpang",
        style: {},
      },
    ];
    const onSelect = vi.fn();
    const { container } = render(
      <EditorTimeline
        doc={doc}
        ctx={defaultCtx}
        view={defaultView}
        onView={vi.fn()}
        playerTime={1}
        playing={false}
        seek={vi.fn()}
        selection={null}
        onSelect={onSelect}
        mode="lengkap"
        onMode={vi.fn()}
      />,
    );

    const hookBlk = container.querySelector('[data-lane="teks"][data-kind="hook"]') as HTMLElement;
    const lblBlk = container.querySelector('[data-lane="teks"][data-id="lbl-overlap"]') as HTMLElement;
    expect(hookBlk).toHaveAttribute("data-row", "0");
    expect(lblBlk).toHaveAttribute("data-row", "1");

    const teksTrack = container.querySelector('.editor-timeline-track[data-lane="teks"]') as HTMLElement;
    expect(teksTrack.style.getPropertyValue("--rows")).toBe("2");

    fireEvent.click(hookBlk);
    expect(onSelect).toHaveBeenCalledWith({ kind: "hook" });
    fireEvent.click(lblBlk);
    expect(onSelect).toHaveBeenCalledWith({ kind: "overlay", id: "lbl-overlap" });
  });

  it("drags overlay body, subtitle edges/body, part boundary, and hook end with rAF and snap", () => {
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      cb(0);
      return 1;
    });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());

    const preview = vi.fn();
    const commit = vi.fn();
    const cancel = vi.fn();
    const doc = makeDoc();
    // Add 2 segments in piece 0 so boundary 0 is draggable
    doc.layout_segments = [
      { start: 0, end: 5, layout: "fit_blur", params: { y: 0, scale: 1 }, piece_index: 0, user_override: true },
      { start: 5, end: 10, layout: "face_crop", params: { x: 0.5, zoom: 1 }, piece_index: 0, user_override: true },
      { start: 10, end: 20, layout: "fit_blur", params: { y: 0, scale: 1 }, piece_index: 1, user_override: true },
    ];

    const { container, rerender } = render(
      <EditorTimeline
        doc={doc}
        ctx={defaultCtx}
        view={defaultView}
        onView={vi.fn()}
        playerTime={2}
        playing={false}
        seek={vi.fn()}
        selection={null}
        onSelect={vi.fn()}
        mode="lengkap"
        onMode={vi.fn()}
        preview={preview}
        commit={commit}
        cancel={cancel}
        snapEnabled={true}
        onSnapEnabled={vi.fn()}
      />,
    );

    // 1. Drag label body +40px (+1s at 40 px/s) -> start 7->8, end 10->11
    const lbl = container.querySelector('[data-lane="teks"][data-id="lbl-1"]') as HTMLElement;
    mockRect(lbl, 280, 120);
    expect(lbl.querySelector('[data-zone="start"]')).not.toBeNull();
    expect(lbl.querySelector('[data-zone="end"]')).not.toBeNull();

    fireEvent(lbl, new MouseEvent("pointerdown", { bubbles: true, clientX: 340 }));
    fireEvent(lbl, new MouseEvent("pointermove", { bubbles: true, clientX: 380 }));
    expect(lbl).toHaveAttribute("data-dragging", "true");
    expect(preview).toHaveBeenLastCalledWith({
      type: "updateOverlay",
      id: "lbl-1",
      patch: { start: 8, end: 11 },
    });
    fireEvent(lbl, new MouseEvent("pointerup", { bubbles: true, clientX: 380 }));
    expect(commit).toHaveBeenCalledTimes(1);

    // 2. Subtitle right handle, left handle, body
    const sub1 = container.querySelector('[data-lane="subtitel"][data-id="1"]') as HTMLElement;
    mockRect(sub1, 20, 100);
    const sub1End = sub1.querySelector('[data-zone="end"]') as HTMLElement;
    fireEvent(sub1End, new MouseEvent("pointerdown", { bubbles: true, clientX: 118 }));
    fireEvent(sub1End, new MouseEvent("pointermove", { bubbles: true, clientX: 138 }));
    expect(preview).toHaveBeenLastCalledWith({ type: "updateLine", id: 1, end: 3.5 });
    fireEvent(sub1End, new MouseEvent("pointerup", { bubbles: true, clientX: 138 }));

    const sub1Start = sub1.querySelector('[data-zone="start"]') as HTMLElement;
    fireEvent(sub1Start, new MouseEvent("pointerdown", { bubbles: true, clientX: 22 }));
    fireEvent(sub1Start, new MouseEvent("pointermove", { bubbles: true, clientX: 42 }));
    expect(preview).toHaveBeenLastCalledWith({ type: "updateLine", id: 1, start: 1 });
    fireEvent(sub1Start, new MouseEvent("pointerup", { bubbles: true, clientX: 42 }));

    fireEvent(sub1, new MouseEvent("pointerdown", { bubbles: true, clientX: 70 }));
    fireEvent(sub1, new MouseEvent("pointermove", { bubbles: true, clientX: 90 }));
    expect(preview).toHaveBeenLastCalledWith({ type: "moveLine", id: 1, start: 1 });
    fireEvent(sub1, new MouseEvent("pointerup", { bubbles: true, clientX: 90 }));

    // 3. Part boundary: seg 0 end handle drags boundary 0; seg 1 end (seam) has no end handle
    const part0 = container.querySelector('[data-lane="bingkai"][data-id="0"]') as HTMLElement;
    const part1 = container.querySelector('[data-lane="bingkai"][data-id="1"]') as HTMLElement;
    expect(part1.querySelector('[data-zone="end"]')).toBeNull();
    mockRect(part0, 0, 200);
    const part0End = part0.querySelector('[data-zone="end"]') as HTMLElement;
    fireEvent(part0End, new MouseEvent("pointerdown", { bubbles: true, clientX: 198 }));
    fireEvent(part0End, new MouseEvent("pointermove", { bubbles: true, clientX: 238 }));
    expect(preview).toHaveBeenLastCalledWith({ type: "moveBoundary", index: 0, t: 6 });
    fireEvent(part0End, new MouseEvent("pointerup", { bubbles: true, clientX: 238 }));

    // 4. Hook right handle
    const hook = container.querySelector('[data-lane="teks"][data-kind="hook"]') as HTMLElement;
    mockRect(hook, 0, 120);
    const hookEnd = hook.querySelector('[data-zone="end"]') as HTMLElement;
    fireEvent(hookEnd, new MouseEvent("pointerdown", { bubbles: true, clientX: 118 }));
    fireEvent(hookEnd, new MouseEvent("pointermove", { bubbles: true, clientX: 158 }));
    expect(preview).toHaveBeenLastCalledWith({ type: "setStyle", path: ["hook", "duration"], value: 4 });
    fireEvent(hookEnd, new MouseEvent("pointerup", { bubbles: true, clientX: 158 }));

    // 5. Snap line appears when snapping, hidden with altKey or snapEnabled=false
    // Sub-1 is 0.5..3.0, playhead is at 2.0. Move lbl-1 (7..10) to 2.1 (clientX: 340 -> 340 - 4.9*40 = 144, within 8px of 140)
    fireEvent(lbl, new MouseEvent("pointerdown", { bubbles: true, clientX: 340 }));
    fireEvent(lbl, new MouseEvent("pointermove", { bubbles: true, clientX: 144 }));
    expect(container.querySelector(".editor-timeline-snapline")).not.toBeNull();
    // Alt disables snap
    fireEvent(lbl, new MouseEvent("pointermove", { bubbles: true, clientX: 144, altKey: true }));
    expect(container.querySelector(".editor-timeline-snapline")).toBeNull();
    fireEvent(lbl, new MouseEvent("pointerup", { bubbles: true, clientX: 144, altKey: true }));

    // snapEnabled=false never snaps
    rerender(
      <EditorTimeline
        doc={doc}
        ctx={defaultCtx}
        view={defaultView}
        onView={vi.fn()}
        playerTime={2}
        playing={false}
        seek={vi.fn()}
        selection={null}
        onSelect={vi.fn()}
        mode="lengkap"
        onMode={vi.fn()}
        preview={preview}
        commit={commit}
        cancel={cancel}
        snapEnabled={false}
        onSnapEnabled={vi.fn()}
      />,
    );
    fireEvent(lbl, new MouseEvent("pointerdown", { bubbles: true, clientX: 340 }));
    fireEvent(lbl, new MouseEvent("pointermove", { bubbles: true, clientX: 144 }));
    expect(container.querySelector(".editor-timeline-snapline")).toBeNull();
    fireEvent(lbl, new MouseEvent("pointerup", { bubbles: true, clientX: 144 }));

    vi.unstubAllGlobals();
  });

  it("Review Focus 1, 4, 5, 9: cancel on pointercancel/Esc, <3px click-only, noop returns cancel, locked ignores drag", () => {
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      cb(0);
      return 1;
    });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());

    const preview = vi.fn();
    const commit = vi.fn();
    const cancel = vi.fn();
    const onSelect = vi.fn();
    const doc = makeDoc();

    const { container, rerender } = render(
      <EditorTimeline
        doc={doc}
        ctx={defaultCtx}
        view={defaultView}
        onView={vi.fn()}
        playerTime={2}
        playing={false}
        seek={vi.fn()}
        selection={null}
        onSelect={onSelect}
        mode="lengkap"
        onMode={vi.fn()}
        preview={preview}
        commit={commit}
        cancel={cancel}
        snapEnabled={false}
      />,
    );

    const lbl = container.querySelector('[data-lane="teks"][data-id="lbl-1"]') as HTMLElement;
    mockRect(lbl, 280, 120);

    // <3px move: only selects, no preview/commit
    fireEvent(lbl, new MouseEvent("pointerdown", { bubbles: true, clientX: 340 }));
    fireEvent(lbl, new MouseEvent("pointermove", { bubbles: true, clientX: 342 }));
    fireEvent(lbl, new MouseEvent("pointerup", { bubbles: true, clientX: 342 }));
    expect(preview).not.toHaveBeenCalled();
    expect(commit).not.toHaveBeenCalled();
    expect(onSelect).toHaveBeenCalledWith({ kind: "overlay", id: "lbl-1" });

    // pointercancel reverts without commit and without clearing selection
    onSelect.mockClear();
    fireEvent(lbl, new MouseEvent("pointerdown", { bubbles: true, clientX: 340 }));
    fireEvent(lbl, new MouseEvent("pointermove", { bubbles: true, clientX: 380 }));
    fireEvent(lbl, new MouseEvent("pointercancel", { bubbles: true }));
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(commit).not.toHaveBeenCalled();
    expect(onSelect).not.toHaveBeenCalledWith(null);

    // Esc during drag cancels and stops propagation
    cancel.mockClear();
    fireEvent(lbl, new MouseEvent("pointerdown", { bubbles: true, clientX: 340 }));
    fireEvent(lbl, new MouseEvent("pointermove", { bubbles: true, clientX: 380 }));
    const esc = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    const bubbleSpy = vi.fn();
    window.addEventListener("keydown", bubbleSpy);
    window.dispatchEvent(esc);
    window.removeEventListener("keydown", bubbleSpy);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(commit).not.toHaveBeenCalled();
    expect(bubbleSpy).not.toHaveBeenCalled();

    // Drag right then back to start -> last preview restores start, pointerup calls cancel() not commit()
    preview.mockClear();
    cancel.mockClear();
    fireEvent(lbl, new MouseEvent("pointerdown", { bubbles: true, clientX: 340 }));
    fireEvent(lbl, new MouseEvent("pointermove", { bubbles: true, clientX: 380 }));
    fireEvent(lbl, new MouseEvent("pointermove", { bubbles: true, clientX: 340 }));
    expect(preview).toHaveBeenLastCalledWith({
      type: "updateOverlay",
      id: "lbl-1",
      patch: { start: 7, end: 10 },
    });
    fireEvent(lbl, new MouseEvent("pointerup", { bubbles: true, clientX: 340 }));
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(commit).not.toHaveBeenCalled();

    // Locked ignores drag
    preview.mockClear();
    rerender(
      <EditorTimeline
        doc={doc}
        ctx={defaultCtx}
        view={defaultView}
        onView={vi.fn()}
        playerTime={2}
        playing={false}
        seek={vi.fn()}
        selection={null}
        onSelect={onSelect}
        mode="lengkap"
        onMode={vi.fn()}
        locked={true}
        preview={preview}
        commit={commit}
        cancel={cancel}
      />,
    );
    fireEvent(lbl, new MouseEvent("pointerdown", { bubbles: true, clientX: 340 }));
    fireEvent(lbl, new MouseEvent("pointermove", { bubbles: true, clientX: 380 }));
    expect(preview).not.toHaveBeenCalled();

    vi.unstubAllGlobals();
  });

  it("Task 5: renders source areas per sourceContext, trims Video end with snap, and cancels on Esc", async () => {
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      cb(0);
      return 1;
    });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());

    const doc = makeDoc();
    doc.pieces = [{ project_id: "p1", start: 20, end: 30 }];
    const ctx10: DocContext = {
      duration: 10,
      language: "id",
      boundaries: [],
      hasFacecam: false,
      autoLayout: null,
    };
    const trim = vi.fn().mockResolvedValue({ status: "ok" });
    const seek = vi.fn();

    const { container, rerender } = render(
      <EditorTimeline
        doc={doc}
        ctx={ctx10}
        view={{ pxPerSec: 40, scrollLeft: 0, width: 800 }}
        onView={vi.fn()}
        playerTime={2}
        playing={false}
        seek={seek}
        selection={null}
        onSelect={vi.fn()}
        mode="lengkap"
        onMode={vi.fn()}
        trim={trim}
        sourceDuration={100}
        projectRanges={null}
        projectId="p1"
        sentences={[{ i: 0, start: 18, end: 32.1, text: "Kalimat" }]}
        snapEnabled={true}
      />,
    );

    // 15s lead and 15s trail at 40 px/s = 600px each
    const leadArea = container.querySelector(".editor-timeline-source-area.is-lead") as HTMLElement;
    const trailArea = container.querySelector(".editor-timeline-source-area.is-trail") as HTMLElement;
    expect(leadArea).not.toBeNull();
    expect(leadArea.style.width).toBe("600px");
    expect(trailArea).not.toBeNull();
    expect(trailArea.style.width).toBe("600px");

    // Drag Video end +80px (+2s) -> snaps to 32.1 (within 8px of 32.0 at 40 px/s)
    const piece0 = container.querySelector('[data-lane="video"][data-id="0"]') as HTMLElement;
    mockRect(piece0, 600, 400);
    const endHandle = piece0.querySelector('[data-zone="end"]') as HTMLElement;
    expect(endHandle).not.toBeNull();

    fireEvent(endHandle, new MouseEvent("pointerdown", { bubbles: true, clientX: 998 }));
    fireEvent(endHandle, new MouseEvent("pointermove", { bubbles: true, clientX: 1078 }));
    expect(container.querySelector(".editor-timeline-trim-ghost")).not.toBeNull();
    fireEvent(endHandle, new MouseEvent("pointerup", { bubbles: true, clientX: 1078 }));

    expect(trim).toHaveBeenCalledTimes(1);
    expect(trim).toHaveBeenCalledWith([{ project_id: "p1", start: 20, end: 32.1 }]);

    // Esc cancels trim without calling trim
    trim.mockClear();
    fireEvent(endHandle, new MouseEvent("pointerdown", { bubbles: true, clientX: 998 }));
    fireEvent(endHandle, new MouseEvent("pointermove", { bubbles: true, clientX: 1078 }));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(trim).not.toHaveBeenCalled();
    expect(container.querySelector(".editor-timeline-trim-ghost")).toBeNull();

    // projectRanges undefined -> no source area, cannot extend past 30
    rerender(
      <EditorTimeline
        doc={doc}
        ctx={ctx10}
        view={{ pxPerSec: 40, scrollLeft: 0, width: 800 }}
        onView={vi.fn()}
        playerTime={2}
        playing={false}
        seek={seek}
        selection={null}
        onSelect={vi.fn()}
        mode="lengkap"
        onMode={vi.fn()}
        trim={trim}
        sourceDuration={100}
        projectRanges={undefined}
        projectId="p1"
        snapEnabled={false}
      />,
    );
    expect(container.querySelector(".editor-timeline-source-area")).toBeNull();
    fireEvent(endHandle, new MouseEvent("pointerdown", { bubbles: true, clientX: 398 }));
    fireEvent(endHandle, new MouseEvent("pointermove", { bubbles: true, clientX: 478 }));
    fireEvent(endHandle, new MouseEvent("pointerup", { bubbles: true, clientX: 478 }));
    // Clamped to 30 -> same as original -> trim not called
    expect(trim).not.toHaveBeenCalled();

    // Locked / trimPending ignores video trim
    rerender(
      <EditorTimeline
        doc={doc}
        ctx={ctx10}
        view={{ pxPerSec: 40, scrollLeft: 0, width: 800 }}
        onView={vi.fn()}
        playerTime={2}
        playing={false}
        seek={seek}
        selection={null}
        onSelect={vi.fn()}
        mode="lengkap"
        onMode={vi.fn()}
        locked={true}
        trim={trim}
        sourceDuration={100}
        projectRanges={[[18, 32]]}
        projectId="p1"
      />,
    );
    fireEvent(endHandle, new MouseEvent("pointerdown", { bubbles: true, clientX: 478 }));
    fireEvent(endHandle, new MouseEvent("pointermove", { bubbles: true, clientX: 400 }));
    fireEvent(endHandle, new MouseEvent("pointerup", { bubbles: true, clientX: 400 }));
    expect(trim).not.toHaveBeenCalled();

    vi.unstubAllGlobals();
  });

  it("Task 6: toolbar Potong/Magnet and BlockMenu (contextmenu, Shift+F10, arrow nav, Enter, Esc, Hapus)", () => {
    const dispatch = vi.fn();
    const onSelect = vi.fn();
    const onSnapEnabled = vi.fn();
    const doc = makeDoc();

    const { container } = render(
      <EditorTimeline
        doc={doc}
        ctx={defaultCtx}
        view={defaultView}
        onView={vi.fn()}
        playerTime={8.5}
        playing={false}
        seek={vi.fn()}
        selection={{ kind: "overlay", id: "lbl-1" }}
        onSelect={onSelect}
        mode="lengkap"
        onMode={vi.fn()}
        dispatch={dispatch}
        snapEnabled={true}
        onSnapEnabled={onSnapEnabled}
      />,
    );

    // Toolbar Magnet (N) and Potong (S)
    const magnetBtn = screen.getByRole("button", { name: /Magnet/i });
    expect(magnetBtn).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(magnetBtn);
    expect(onSnapEnabled).toHaveBeenCalledWith(false);

    const potongBtn = screen.getByRole("button", { name: "Potong (S)" });
    fireEvent.click(potongBtn);
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ type: "splitOverlayAt", id: "lbl-1", t: 8.5 }),
    );

    // Right click opens exactly one menu
    const lbl = container.querySelector('[data-lane="teks"][data-id="lbl-1"]') as HTMLElement;
    fireEvent.contextMenu(lbl, { clientX: 120, clientY: 80 });
    expect(screen.getAllByRole("menu")).toHaveLength(1);
    expect(screen.getByRole("menuitem", { name: "Potong di playhead" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Duplikat" })).toBeInTheDocument();
    const hapusItem = screen.getByRole("menuitem", { name: "Hapus" });

    // Arrow navigation + Enter on Hapus
    fireEvent.keyDown(screen.getByRole("menu"), { key: "ArrowDown" });
    fireEvent.keyDown(hapusItem, { key: "Enter" });
    expect(dispatch).toHaveBeenCalledWith({ type: "removeOverlay", id: "lbl-1" });
    expect(screen.queryByRole("menu")).toBeNull();

    // Shift+F10 on focused block opens exactly one menu and prevents default, Esc closes and restores focus
    lbl.focus();
    const shiftF10 = new KeyboardEvent("keydown", {
      key: "F10",
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      lbl.dispatchEvent(shiftF10);
    });
    expect(shiftF10.defaultPrevented).toBe(true);
    expect(screen.getAllByRole("menu")).toHaveLength(1);

    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(lbl);
  });

  it("Task 7: Alt+Arrow / Alt+Shift+Arrow nudges focused block via preview, commits after 400ms and on unmount", () => {
    vi.useFakeTimers();
    const preview = vi.fn();
    const commit = vi.fn();
    const doc = makeDoc();
    doc.layout_segments = [
      { start: 0, end: 5, layout: "fit_blur", params: { y: 0, scale: 1 }, piece_index: 0, user_override: true },
      { start: 5, end: 10, layout: "face_crop", params: { x: 0.5, zoom: 1 }, piece_index: 0, user_override: true },
      { start: 10, end: 20, layout: "fit_blur", params: { y: 0, scale: 1 }, piece_index: 1, user_override: true },
    ];

    const { container, unmount } = render(
      <EditorTimeline
        doc={doc}
        ctx={defaultCtx}
        view={defaultView}
        onView={vi.fn()}
        playerTime={2}
        playing={false}
        seek={vi.fn()}
        selection={null}
        onSelect={vi.fn()}
        mode="lengkap"
        onMode={vi.fn()}
        preview={preview}
        commit={commit}
      />,
    );

    const lbl = container.querySelector('[data-lane="teks"][data-id="lbl-1"]') as HTMLElement;
    lbl.focus();
    fireEvent.keyDown(lbl, { key: "ArrowRight", altKey: true });
    expect(preview).toHaveBeenCalledWith({
      type: "updateOverlay",
      id: "lbl-1",
      patch: { start: 7.1, end: 10.1 },
    });
    expect(commit).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(commit).toHaveBeenCalledTimes(1);

    // Alt+Shift+ArrowRight on hook changes duration
    const hook = container.querySelector('[data-lane="teks"][data-kind="hook"]') as HTMLElement;
    hook.focus();
    fireEvent.keyDown(hook, { key: "ArrowRight", altKey: true }); // Alt alone on hook -> no-op
    expect(preview).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(hook, { key: "ArrowRight", altKey: true, shiftKey: true });
    expect(preview).toHaveBeenLastCalledWith({
      type: "setStyle",
      path: ["hook", "duration"],
      value: 3.1,
    });

    // Unmount while 400ms timer pending -> calls commit in cleanup
    unmount();
    expect(commit).toHaveBeenCalledTimes(2);

    vi.useRealTimers();
  });

  it("Penting 1: keeps scrollLeft when save returns new pieces array with same bounds, and preserves left-edge time on zoom", () => {
    const doc = makeDoc();
    doc.pieces = [{ project_id: "p1", start: 20, end: 30 }];
    const ctx10: DocContext = {
      duration: 10,
      language: "id",
      boundaries: [],
      hasFacecam: false,
      autoLayout: null,
    };
    const onView = vi.fn();
    const { container, rerender } = render(
      <EditorTimeline
        doc={doc}
        ctx={ctx10}
        view={{ pxPerSec: 80, scrollLeft: 0, width: 800 }}
        onView={onView}
        playerTime={2}
        playing={false}
        seek={vi.fn()}
        selection={null}
        onSelect={vi.fn()}
        mode="lengkap"
        onMode={vi.fn()}
        sourceDuration={100}
        projectRanges={null}
        projectId="p1"
      />,
    );

    const scrollEl = container.querySelector(".editor-timeline-scroll") as HTMLDivElement;
    // Initial mount sets scrollLeft = leadPx (15s * 80 = 1200)
    expect(scrollEl.scrollLeft).toBe(1200);

    // User scrolls to t = 5s (1200 + 5 * 80 = 1600)
    scrollEl.scrollLeft = 1600;
    fireEvent.scroll(scrollEl);
    onView.mockClear();

    // Save response returns new doc with new pieces array reference but identical start/end
    const savedDoc: EditDoc = {
      ...doc,
      pieces: [{ project_id: "p1", start: 20, end: 30 }],
    };
    rerender(
      <EditorTimeline
        doc={savedDoc}
        ctx={ctx10}
        view={{ pxPerSec: 80, scrollLeft: 1600, width: 800 }}
        onView={onView}
        playerTime={2}
        playing={false}
        seek={vi.fn()}
        selection={null}
        onSelect={vi.fn()}
        mode="lengkap"
        onMode={vi.fn()}
        sourceDuration={100}
        projectRanges={null}
        projectId="p1"
      />,
    );
    expect(scrollEl.scrollLeft).toBe(1600);

    // Zoom in (+ button: 80 * 1.25 = 100 px/s). Left-edge time was 5s -> new scrollLeft = 15*100 + 5*100 = 2000
    fireEvent.click(screen.getByRole("button", { name: "Perbesar zoom" }));
    expect(onView).toHaveBeenCalledWith(
      expect.objectContaining({ pxPerSec: 100, scrollLeft: 2000 }),
    );
    expect(scrollEl.scrollLeft).toBe(2000);
  });

  it("Penting 2: narrow 12px block moves when dragged in middle and trims start in left third", () => {
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      cb(0);
      return 1;
    });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());

    const preview = vi.fn();
    const commit = vi.fn();
    const doc = makeDoc();
    doc.subtitles = [{ id: 1, start: 2.0, end: 2.6, text: "Pendek" }];
    // At 20 px/s, 0.6s = 12px wide at left=40px
    const { container } = render(
      <EditorTimeline
        doc={doc}
        ctx={defaultCtx}
        view={{ pxPerSec: 20, scrollLeft: 0, width: 800 }}
        onView={vi.fn()}
        playerTime={1}
        playing={false}
        seek={vi.fn()}
        selection={null}
        onSelect={vi.fn()}
        mode="lengkap"
        onMode={vi.fn()}
        preview={preview}
        commit={commit}
        snapEnabled={false}
      />,
    );

    const sub = container.querySelector('[data-lane="subtitel"][data-id="1"]') as HTMLElement;
    mockRect(sub, 40, 12);
    // No 6px handle spans rendered under 18px
    expect(sub.querySelector('[data-zone="start"]')).toBeNull();
    expect(sub.querySelector('[data-zone="end"]')).toBeNull();

    // Middle (offset 6px of 12px) -> moveLine
    fireEvent(sub, new MouseEvent("pointerdown", { bubbles: true, clientX: 46 }));
    fireEvent(sub, new MouseEvent("pointermove", { bubbles: true, clientX: 66 }));
    expect(preview).toHaveBeenLastCalledWith({ type: "moveLine", id: 1, start: 3 });
    fireEvent(sub, new MouseEvent("pointerup", { bubbles: true, clientX: 66 }));

    // Left third (offset 2px of 12px) -> updateLine start
    fireEvent(sub, new MouseEvent("pointerdown", { bubbles: true, clientX: 42 }));
    fireEvent(sub, new MouseEvent("pointermove", { bubbles: true, clientX: 32 }));
    expect(preview).toHaveBeenLastCalledWith({ type: "updateLine", id: 1, start: 1.5 });
    fireEvent(sub, new MouseEvent("pointerup", { bubbles: true, clientX: 32 }));

    vi.unstubAllGlobals();
  });

  it("Penting 3 & Minor 4, 5: Shift+F10 on part -> ArrowRight into submenu -> Enter dispatches setPartLayout; Delete stops propagation; menu clamps to viewport", () => {
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      cb(0);
      return 1;
    });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());

    const dispatch = vi.fn();
    const doc = makeDoc();
    const { container } = render(
      <EditorTimeline
        doc={doc}
        ctx={defaultCtx}
        view={defaultView}
        onView={vi.fn()}
        playerTime={2}
        playing={false}
        seek={vi.fn()}
        selection={null}
        onSelect={vi.fn()}
        mode="lengkap"
        onMode={vi.fn()}
        dispatch={dispatch}
      />,
    );

    const part0 = container.querySelector('[data-lane="bingkai"][data-id="0"]') as HTMLElement;
    part0.focus();
    act(() => {
      part0.dispatchEvent(
        new KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true, cancelable: true }),
      );
    });

    const menu = screen.getByRole("menu", { name: "Aksi blok" });
    // Navigate down to "Ganti tata letak"
    const layoutBtn = screen.getByRole("menuitem", { name: "Ganti tata letak" });
    layoutBtn.focus();

    // Minor 4: Delete keydown inside menu does not bubble to window
    const winKeySpy = vi.fn();
    window.addEventListener("keydown", winKeySpy);
    fireEvent.keyDown(layoutBtn, { key: "Delete" });
    expect(winKeySpy).not.toHaveBeenCalled();
    window.removeEventListener("keydown", winKeySpy);

    // Penting 3: ArrowRight moves focus into submenu first item
    fireEvent.keyDown(layoutBtn, { key: "ArrowRight" });
    const subFirst = screen.getByRole("menuitem", { name: "Wajah" });
    expect(document.activeElement).toBe(subFirst);

    // Enter selects layout
    fireEvent.keyDown(subFirst, { key: "Enter" });
    expect(dispatch).toHaveBeenCalledWith({ type: "setPartLayout", index: 0, layout: "face_crop" });
    expect(screen.queryByRole("menu")).toBeNull();

    // Minor 5: menu clamps to viewport when opened near bottom-right
    const protoRect = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains("editor-block-menu")) {
        return { left: 950, top: 750, width: 200, height: 150, right: 1150, bottom: 900, x: 950, y: 750, toJSON: () => {} };
      }
      return protoRect.call(this);
    });
    Object.defineProperty(window, "innerWidth", { value: 1000, configurable: true });
    Object.defineProperty(window, "innerHeight", { value: 800, configurable: true });

    fireEvent.contextMenu(part0, { clientX: 950, clientY: 750 });
    const clampedMenu = screen.getByRole("menu", { name: "Aksi blok" });
    expect(parseFloat(clampedMenu.style.left)).toBeLessThanOrEqual(1000 - 200);
    expect(parseFloat(clampedMenu.style.top)).toBeLessThanOrEqual(800 - 150);

    fireEvent.keyDown(menu, { key: "Escape" });
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("Minor 1: finishDrag flushes pending rAF frame before deciding commit vs cancel", () => {
    const rafQueue: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());

    const preview = vi.fn();
    const commit = vi.fn();
    const cancel = vi.fn();
    const doc = makeDoc();

    const { container } = render(
      <EditorTimeline
        doc={doc}
        ctx={defaultCtx}
        view={defaultView}
        onView={vi.fn()}
        playerTime={2}
        playing={false}
        seek={vi.fn()}
        selection={null}
        onSelect={vi.fn()}
        mode="lengkap"
        onMode={vi.fn()}
        preview={preview}
        commit={commit}
        cancel={cancel}
        snapEnabled={false}
      />,
    );

    const lbl = container.querySelector('[data-lane="teks"][data-id="lbl-1"]') as HTMLElement;
    mockRect(lbl, 280, 120);

    // Drag +40px (+1s), flush that rAF, then move back to start and release WITHOUT flushing rAF
    fireEvent(lbl, new MouseEvent("pointerdown", { bubbles: true, clientX: 340 }));
    fireEvent(lbl, new MouseEvent("pointermove", { bubbles: true, clientX: 380 }));
    act(() => {
      rafQueue.shift()?.(16);
    });
    expect(preview).toHaveBeenLastCalledWith({
      type: "updateOverlay",
      id: "lbl-1",
      patch: { start: 8, end: 11 },
    });

    fireEvent(lbl, new MouseEvent("pointermove", { bubbles: true, clientX: 340 }));
    // Release before rAF runs -> finishDrag must flush the pending rAF and call cancel(), not commit()
    fireEvent(lbl, new MouseEvent("pointerup", { bubbles: true, clientX: 340 }));
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(commit).not.toHaveBeenCalled();

    vi.unstubAllGlobals();
  });

  it("Minor 2: pointerdown on block commits pending 400ms keyboard timer before starting drag", () => {
    vi.useFakeTimers();
    const preview = vi.fn();
    const commit = vi.fn();
    const doc = makeDoc();

    const { container } = render(
      <EditorTimeline
        doc={doc}
        ctx={defaultCtx}
        view={defaultView}
        onView={vi.fn()}
        playerTime={2}
        playing={false}
        seek={vi.fn()}
        selection={null}
        onSelect={vi.fn()}
        mode="lengkap"
        onMode={vi.fn()}
        preview={preview}
        commit={commit}
      />,
    );

    const lbl = container.querySelector('[data-lane="teks"][data-id="lbl-1"]') as HTMLElement;
    mockRect(lbl, 280, 120);
    lbl.focus();
    fireEvent.keyDown(lbl, { key: "ArrowRight", altKey: true });
    expect(commit).not.toHaveBeenCalled();

    // Start pointer drag immediately (before 400ms) -> commits keyboard nudge first
    fireEvent(lbl, new MouseEvent("pointerdown", { bubbles: true, clientX: 340 }));
    expect(commit).toHaveBeenCalledTimes(1);
    fireEvent(lbl, new MouseEvent("pointerup", { bubbles: true, clientX: 340 }));

    vi.useRealTimers();
  });

  it("V15c: stiker lane appears in both modes, stacks overlapping rows, and marks animated blocks", () => {
    const doc = makeDoc();
    doc.overlays = [
      ...doc.overlays,
      {
        id: "sh-1",
        type: "shape",
        start: 1,
        end: 5,
        x: 0.5,
        y: 0.4,
        rotation: 0,
        style: {
          shape: "rect",
          w: 200,
          h: 120,
          fill: null,
          outline_color: "#FF3B3B",
          outline_width: 8,
          opacity: 1,
          animation: { in: "pop", out: "none" },
        },
      },
      {
        id: "st-1",
        type: "sticker",
        start: 2,
        end: 6,
        x: 0.5,
        y: 0.5,
        rotation: 0,
        source: { kind: "emoji", emoji: "🔥" },
        style: { size: 160, opacity: 1, animation: null },
      },
    ];
    const { container, rerender } = render(
      <EditorTimeline
        doc={doc}
        ctx={defaultCtx}
        view={defaultView}
        onView={vi.fn()}
        playerTime={2}
        playing={false}
        seek={vi.fn()}
        selection={null}
        onSelect={vi.fn()}
        mode="sederhana"
        onMode={vi.fn()}
      />,
    );

    expect(screen.getByText("Stiker")).toBeInTheDocument();
    const track = container.querySelector('.editor-timeline-track[data-lane="stiker"]') as HTMLElement;
    expect(track).not.toBeNull();
    expect(track.style.getPropertyValue("--rows")).toBe("2");

    const shBlock = container.querySelector('[data-lane="stiker"][data-id="sh-1"]') as HTMLElement;
    expect(shBlock).not.toBeNull();
    expect(shBlock.querySelector(".editor-timeline-anim-dot")).not.toBeNull();
    expect(shBlock.textContent).toContain("Kotak");

    const stBlock = container.querySelector('[data-lane="stiker"][data-id="st-1"]') as HTMLElement;
    expect(stBlock).not.toBeNull();
    expect(stBlock.querySelector(".editor-timeline-anim-dot")).toBeNull();
    expect(stBlock.textContent).toContain("Emoji");

    rerender(
      <EditorTimeline
        doc={doc}
        ctx={defaultCtx}
        view={defaultView}
        onView={vi.fn()}
        playerTime={2}
        playing={false}
        seek={vi.fn()}
        selection={null}
        onSelect={vi.fn()}
        mode="lengkap"
        onMode={vi.fn()}
      />,
    );
    expect(container.querySelector('.editor-timeline-track[data-lane="stiker"]')).not.toBeNull();
  });

  it("shows truncated uploaded filename on sticker asset pill with Gambar fallback", () => {
    const doc = makeDoc();
    doc.overlays = [
      {
        id: "ast-known",
        type: "sticker",
        start: 0,
        end: 3,
        x: 0.5,
        y: 0.5,
        rotation: 0,
        source: { kind: "asset", asset_id: "a1", aspect: 1.5 },
        style: { size: 240, opacity: 1, animation: null },
      },
      {
        id: "ast-unknown",
        type: "sticker",
        start: 4,
        end: 7,
        x: 0.5,
        y: 0.5,
        rotation: 0,
        source: { kind: "asset", asset_id: "missing-id", aspect: 1 },
        style: { size: 240, opacity: 1, animation: null },
      },
    ];
    const { container } = render(
      <EditorTimeline
        doc={doc}
        ctx={defaultCtx}
        view={defaultView}
        onView={vi.fn()}
        playerTime={1}
        playing={false}
        seek={vi.fn()}
        selection={null}
        onSelect={vi.fn()}
        mode="sederhana"
        onMode={vi.fn()}
        imageAssetNames={{ a1: "foto_liburan_sangat_panjang_sekali.png" }}
      />,
    );
    const knownBlock = container.querySelector('[data-lane="stiker"][data-id="ast-known"]') as HTMLElement;
    expect(knownBlock).not.toBeNull();
    expect(knownBlock.textContent).not.toBe("Gambar");
    expect(knownBlock.textContent).toContain("foto_liburan");
    expect(knownBlock.textContent).toContain("…");
    const unknownBlock = container.querySelector('[data-lane="stiker"][data-id="ast-unknown"]') as HTMLElement;
    expect(unknownBlock.textContent).toContain("Gambar");
  });

  it("V15d: Efek lane visible in both modes above Bingkai with Zoom 1,3x label", () => {
    const doc: EditDoc = {
      ...makeDoc(),
      effects: [
        { id: "z1", type: "zoom", start: 1.0, end: 3.0, scale: 1.3, motion: "smooth", x: 0.5, y: 0.5 },
      ],
    };
    const { rerender } = render(
      <EditorTimeline
        doc={doc}
        ctx={defaultCtx}
        view={defaultView}
        onView={vi.fn()}
        playerTime={2}
        playing={false}
        seek={vi.fn()}
        selection={null}
        onSelect={vi.fn()}
        mode="lengkap"
        onMode={vi.fn()}
      />,
    );
    const efekGroup = screen.getByRole("group", { name: "Lajur Efek" });
    const bingkaiGroup = screen.getByRole("group", { name: "Lajur Bingkai" });
    expect(
      efekGroup.compareDocumentPosition(bingkaiGroup) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.getByText("Efek")).toBeInTheDocument();
    expect(screen.getByText("Zoom 1,3x")).toBeInTheDocument();

    rerender(
      <EditorTimeline
        doc={doc}
        ctx={defaultCtx}
        view={defaultView}
        onView={vi.fn()}
        playerTime={2}
        playing={false}
        seek={vi.fn()}
        selection={null}
        onSelect={vi.fn()}
        mode="sederhana"
        onMode={vi.fn()}
      />,
    );
    expect(screen.getByRole("group", { name: "Lajur Efek" })).toBeInTheDocument();
    expect(screen.getByText("Zoom 1,3x")).toBeInTheDocument();
  });

  it("V15d: zoom block move and resize stop at neighbours", () => {
    const doc: EditDoc = {
      ...makeDoc(),
      effects: [
        { id: "z1", type: "zoom", start: 1.0, end: 3.0, scale: 1.3, motion: "smooth", x: 0.5, y: 0.5 },
        { id: "z2", type: "zoom", start: 4.0, end: 6.0, scale: 1.4, motion: "instant", x: 0.5, y: 0.5 },
        { id: "z3", type: "zoom", start: 8.0, end: 10.0, scale: 1.5, motion: "slow", x: 0.5, y: 0.5 },
      ],
    };
    const preview = vi.fn();
    const commit = vi.fn();
    render(
      <EditorTimeline
        doc={doc}
        ctx={defaultCtx}
        view={defaultView}
        onView={vi.fn()}
        playerTime={5}
        playing={false}
        seek={vi.fn()}
        selection={{ kind: "effect", id: "z2" }}
        onSelect={vi.fn()}
        mode="lengkap"
        onMode={vi.fn()}
        snapEnabled={false}
        preview={preview}
        commit={commit}
      />,
    );
    const z2 = screen.getByRole("button", { name: "Zoom 1,4x, punch-in" });
    mockRect(z2, 160, 80);

    // Move z2 +200px (+5.0s at 40 px/sec) -> clamps end at z3.start=8.0 -> [6.0, 8.0]
    fireEvent(z2, new MouseEvent("pointerdown", { bubbles: true, clientX: 200, button: 0 }));
    fireEvent(window, new MouseEvent("pointermove", { bubbles: true, clientX: 400 }));
    fireEvent(window, new MouseEvent("pointerup", { bubbles: true, clientX: 400 }));
    expect(preview).toHaveBeenCalledWith({ type: "setZoomTimes", id: "z2", start: 6, end: 8 });
    expect(commit).toHaveBeenCalledTimes(1);

    // Resize left edge of z2 leftward (-120px = -3.0s) -> stops at z1.end=3.0 (pointerdown near left edge 162 on 160..240)
    preview.mockClear();
    fireEvent(z2, new MouseEvent("pointerdown", { bubbles: true, clientX: 162, button: 0 }));
    fireEvent(window, new MouseEvent("pointermove", { bubbles: true, clientX: 42 }));
    fireEvent(window, new MouseEvent("pointerup", { bubbles: true, clientX: 42 }));
    expect(preview).toHaveBeenCalledWith({ type: "setZoomTimes", id: "z2", start: 3, end: 6 });
  });

  it("V15d: transition markers & ticks, click selects, context menu Hapus, non-draggable & part drag works, drop snaps <= 24px, lengkap tick on Bingkai", () => {
    const doc: EditDoc = {
      ...makeDoc(),
      layout_segments: [
        { start: 0, end: 5, layout: "fit_blur", params: {}, piece_index: 0, user_override: false },
        {
          start: 5,
          end: 10,
          layout: "face_crop",
          params: {},
          piece_index: 0,
          user_override: false,
          transition: { type: "dip_black", duration: 0.4 },
        },
        { start: 10, end: 20, layout: "fit_blur", params: {}, piece_index: 1, user_override: false },
      ],
    };
    const onSelect = vi.fn();
    const dispatch = vi.fn();
    const preview = vi.fn();
    render(
      <EditorTimeline
        doc={doc}
        ctx={{ ...defaultCtx, boundaries: [10] }}
        view={{ width: 800, pxPerSec: 40, scrollLeft: 0 }}
        onView={vi.fn()}
        playerTime={2}
        playing={false}
        seek={vi.fn()}
        selection={null}
        onSelect={onSelect}
        mode="lengkap"
        onMode={vi.fn()}
        dispatch={dispatch}
        preview={preview}
        commit={vi.fn()}
      />,
    );

    // Join 1 has transition marker at x=5*40=200px; join 2 has plain tick at x=10*40=400px
    const marker1 = screen.getByTestId("transition-marker-1");
    expect(marker1.style.left).toBe("200px");
    const tick2 = screen.getByTestId("join-tick-2");
    expect(tick2.style.left).toBe("400px");

    // Lengkap mode draws non-interactive tick on Bingkai join ONLY for joins with transition
    const bTick1 = screen.getByTestId("bingkai-join-tick-1");
    expect(bTick1.style.left).toBe("200px");
    expect(bTick1.style.pointerEvents).toBe("none");
    expect(screen.queryByTestId("bingkai-join-tick-2")).toBeNull();

    // Dragover transition tile shows ghost within 24px and clears on dragleave / drop
    const efekTrackPre = screen.getByRole("group", { name: "Lajur Efek" });
    mockRect(efekTrackPre, 0, 800);
    const dragDt = {
      types: ["application/x-kliplah-effect"],
      getData: (t: string) =>
        t === "application/x-kliplah-effect" ? JSON.stringify({ kind: "transition", type: "flash" }) : "",
    };
    fireEvent(
      efekTrackPre,
      Object.assign(new MouseEvent("dragover", { bubbles: true, clientX: 392 }), { dataTransfer: dragDt }),
    );
    expect(screen.getByTestId("transition-drop-ghost-2")).toBeInTheDocument();
    fireEvent(
      efekTrackPre,
      Object.assign(new MouseEvent("dragleave", { bubbles: true, clientX: 392 }), { dataTransfer: dragDt }),
    );
    expect(screen.queryByTestId("transition-drop-ghost-2")).toBeNull();

    // Click marker selects transition
    fireEvent.click(marker1);
    expect(onSelect).toHaveBeenCalledWith({ kind: "transition", index: 1 });

    // Markers not draggable; part edge drag still moves boundary
    fireEvent(marker1, new MouseEvent("pointerdown", { bubbles: true, clientX: 200, button: 0 }));
    fireEvent(window, new MouseEvent("pointermove", { bubbles: true, clientX: 240 }));
    fireEvent(window, new MouseEvent("pointerup", { bubbles: true, clientX: 240 }));
    expect(preview).not.toHaveBeenCalled();

    const part0 = screen.getByRole("button", {
      name: "Bingkai: Penuh (latar blur), 00:00,00 sampai 00:05,00",
    });
    mockRect(part0, 0, 200);
    fireEvent(part0, new MouseEvent("pointerdown", { bubbles: true, clientX: 198, button: 0 }));
    fireEvent(window, new MouseEvent("pointermove", { bubbles: true, clientX: 238 }));
    fireEvent(window, new MouseEvent("pointerup", { bubbles: true, clientX: 238 }));
    expect(preview).toHaveBeenCalledWith(expect.objectContaining({ type: "moveBoundary", index: 0 }));

    // Context menu Hapus
    fireEvent.contextMenu(marker1, { clientX: 200, clientY: 50 });
    fireEvent.click(screen.getByRole("menuitem", { name: "Hapus" }));
    expect(dispatch).toHaveBeenCalledWith({ type: "setTransition", index: 1, transition: null });

    // Tile drop snaps within 24px (join at 200px -> drop at 220px = 20px away -> accepted)
    dispatch.mockClear();
    const efekTrack = screen.getByRole("group", { name: "Lajur Efek" });
    mockRect(efekTrack, 0, 800);
    const goodDt = {
      types: ["application/x-kliplah-effect"],
      getData: (t: string) =>
        t === "application/x-kliplah-effect"
          ? JSON.stringify({ kind: "transition", type: "flash" })
          : "",
    };
    const dropAt = (x: number, dt: { types: string[]; getData: (t: string) => string }) =>
      fireEvent(
        efekTrack,
        Object.assign(new MouseEvent("drop", { bubbles: true, clientX: x }), { dataTransfer: dt }),
      );

    dropAt(220, goodDt);
    expect(dispatch).toHaveBeenCalledWith({
      type: "setTransition",
      index: 1,
      transition: { type: "flash", duration: 0.2 },
    });

    // Drop beyond 24px rejected (200px + 30px = 230px; join2=400px -> > 24px from both)
    dispatch.mockClear();
    dropAt(230, goodDt);
    expect(dispatch).not.toHaveBeenCalled();

    // Invalid drop payload rejected
    const badDt = {
      types: ["application/x-kliplah-effect"],
      getData: () => "{bad-json",
    };
    dropAt(200, badDt);
    expect(dispatch).not.toHaveBeenCalled();

    // Drop zoom tile onto Efek lane adds block
    dispatch.mockClear();
    const zoomDt = {
      types: ["application/x-kliplah-effect"],
      getData: (t: string) =>
        t === "application/x-kliplah-effect" ? JSON.stringify({ kind: "zoom", motion: "smooth" }) : "",
    };
    dropAt(120, zoomDt);
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: "addZoom", t: 3, motion: "smooth" }));

    // Drop transition tile onto Bingkai lane in lengkap mode
    dispatch.mockClear();
    const bingkaiTrack = screen.getByRole("group", { name: "Lajur Bingkai" });
    mockRect(bingkaiTrack, 0, 800);
    fireEvent(
      bingkaiTrack,
      Object.assign(new MouseEvent("drop", { bubbles: true, clientX: 396 }), { dataTransfer: goodDt }),
    );
    expect(dispatch).toHaveBeenCalledWith({
      type: "setTransition",
      index: 2,
      transition: { type: "flash", duration: 0.2 },
    });
  });

  it("V15d Item 6 & 12: effective transition range drawn when selected and motion icons distinguish blocks", () => {
    const doc: EditDoc = {
      ...makeDoc(),
      effects: [
        { id: "z-i", type: "zoom", start: 0.5, end: 2.0, scale: 1.3, motion: "instant", x: 0.5, y: 0.5 },
        { id: "z-s", type: "zoom", start: 2.5, end: 4.5, scale: 1.4, motion: "smooth", x: 0.5, y: 0.5 },
        { id: "z-l", type: "zoom", start: 5.5, end: 8.0, scale: 1.5, motion: "slow", x: 0.5, y: 0.5 },
      ],
      layout_segments: [
        { start: 0, end: 5, layout: "fit_blur", params: {}, piece_index: 0, user_override: false },
        {
          start: 5,
          end: 10,
          layout: "face_crop",
          params: {},
          piece_index: 0,
          user_override: false,
          transition: { type: "dip_black", duration: 0.6 },
        },
      ],
    };
    render(
      <EditorTimeline
        doc={doc}
        ctx={defaultCtx}
        view={{ width: 800, pxPerSec: 40, scrollLeft: 0 }}
        onView={vi.fn()}
        playerTime={2}
        playing={false}
        seek={vi.fn()}
        selection={{ kind: "transition", index: 1 }}
        onSelect={vi.fn()}
        mode="lengkap"
        onMode={vi.fn()}
      />,
    );
    const rangeBar = screen.getByTestId("transition-range-1");
    expect(rangeBar.style.left).toBe(`${(5 - 0.3) * 40}px`);
    expect(rangeBar.style.width).toBe(`${0.6 * 40}px`);
    expect(rangeBar.style.pointerEvents).toBe("none");

    for (const name of ["Zoom 1,3x, punch-in", "Zoom 1,4x, halus", "Zoom 1,5x, pelan"]) {
      expect(screen.getByRole("button", { name })).toBeInTheDocument();
    }
  });
});

function mockRect(el: HTMLElement, left: number, width: number) {
  vi.spyOn(el, "getBoundingClientRect").mockReturnValue({
    left,
    top: 0,
    width,
    height: 20,
    right: left + width,
    bottom: 20,
    x: left,
    y: 0,
    toJSON: () => {},
  });
}

function actResize(cb: ResizeObserverCallback | null, width: number) {
  if (!cb) return;
  cb([{ contentRect: { width } } as ResizeObserverEntry], {} as ResizeObserver);
}
