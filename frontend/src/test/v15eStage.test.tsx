import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithQuery as render } from "./renderWithQuery";
import { DEFAULT_AUDIO } from "../editor/audio/clipAudio";
import type { DocContext, EditAction, EditDoc } from "../editor/doc";
import { EditorStage } from "../editor/stage/EditorStage";
import { stickerState } from "../editor/stickerKeyframes";
import type { UseClipPlaybackResult } from "../lib/useClipPlayback";

const kfSticker = {
  id: "stk-kf",
  type: "sticker" as const,
  start: 1.0,
  end: 5.0,
  x: 0.5,
  y: 0.5,
  rotation: 0,
  source: { kind: "emoji" as const, emoji: "👍" },
  style: {
    size: 200,
    opacity: 1,
    animation: { in: "none", out: "none" },
    keyframes: [
      { t: 0.0, x: 0.2, y: 0.5, scale: 0.6, opacity: 1.0, ease: "linear" as const },
      { t: 4.0, x: 0.8, y: 0.5, scale: 1.4, opacity: 0.4, ease: "easeInOutSine" as const },
    ],
  },
};

function makeDoc(overrides: Partial<EditDoc> = {}): EditDoc {
  return {
    aspect: "9:16",
    pieces: [{ project_id: "proj-1", start: 0, end: 15 }],
    hook_text: "Hook",
    hook_marks: [],
    subtitles: [],
    overlays: [kfSticker],
    effects: [],
    audio: DEFAULT_AUDIO,
    source_label_on: false,
    source_credit_on: false,
    cover: null,
    bumpers: null,
    layout_segments: [
      {
        start: 0,
        end: 15,
        layout: "fit_blur",
        params: { y: 0, scale: 1 },
        piece_index: 0,
        user_override: true,
      },
    ],
    style: {
      font: { family: "Poppins" },
      hook: { enabled: false, duration: 3 },
      subtitle: { enabled: false },
    },
    ...overrides,
  };
}

const ctx: DocContext = {
  duration: 15,
  language: "id",
  boundaries: [],
  hasFacecam: false,
  autoLayout: null,
};

function makePlayback(outTime = 3.0): UseClipPlaybackResult {
  return {
    sourceSize: null,
    videoRef: { current: null },
    blurCanvasRef: { current: null },
    segments: [{ index: 0, src: "/p", localStart: 0, localEnd: 15, sourceStart: 0, sourceEnd: 15 }],
    activeSegment: { index: 0, src: "/p", localStart: 0, localEnd: 15, sourceStart: 0, sourceEnd: 15 },
    segmentIndex: 0,
    outTime,
    duration: 15,
    playing: false,
    isEnded: false,
    looping: false,
    setLooping: vi.fn(),
    mediaError: null,
    prefs: { volume: 1, muted: false, rate: 1 },
    updatePrefs: vi.fn(),
    play: vi.fn(),
    pause: vi.fn(),
    toggle: vi.fn(),
    seek: vi.fn(),
    seekBy: vi.fn(),
    stepFrame: vi.fn(),
    replay: vi.fn(),
    videoProps: { src: "/p", onLoadedMetadata: vi.fn(), onTimeUpdate: vi.fn(), onError: vi.fn() },
  };
}

function mockBox(el: Element, left: number, top: number, width: number, height: number) {
  Object.defineProperty(el, "getBoundingClientRect", {
    configurable: true,
    value: () => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => {} }),
  });
}

function getStageCanvas(): HTMLElement {
  const parent = screen.getByTestId("stage-video-fx").closest<HTMLElement>(".editor-stage-canvas");
  if (!parent) {
    throw new Error("Missing stage canvas parent element");
  }
  return parent;
}

describe("V15e EditorStage keyframes and zoom pan", () => {
  const origMatchMedia = window.matchMedia;

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: origMatchMedia,
    });
  });

  it("sticker drawn from shared state at playhead", () => {
    const t = 3.0; // midpoint of [1, 5] -> linear x=0.5, scale=1.0, opacity=0.7
    const exp = stickerState(kfSticker, t, { skipAnimation: true });
    render(
      <EditorStage
        doc={makeDoc()}
        ctx={ctx}
        playback={makePlayback(t)}
        selection={null}
        onSelect={vi.fn()}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
      />,
    );
    const el = screen.getByRole("group", { name: "Stiker 👍" });
    expect(parseFloat(el.style.left)).toBeCloseTo((exp.cxPx / 1080) * 100, 2);
    expect(parseFloat(el.style.top)).toBeCloseTo((exp.cyPx / 1920) * 100, 2);
    expect(parseFloat(el.style.width)).toBeCloseTo((exp.sizePx / 1080) * 100, 2);
  });

  it("drag on keyframed sticker records keyframe at playhead and one drag is one history entry", () => {
    const preview = vi.fn();
    const commit = vi.fn();
    render(
      <EditorStage
        doc={makeDoc()}
        ctx={ctx}
        playback={makePlayback(3.0)}
        selection={{ kind: "overlay", id: "stk-kf" }}
        onSelect={vi.fn()}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
        preview={preview}
        commit={commit}
        cancel={vi.fn()}
      />,
    );
    const canvas = getStageCanvas();
    const el = screen.getByRole("group", { name: "Stiker 👍" });
    mockBox(canvas, 0, 0, 300, 500);
    mockBox(el, 120, 220, 60, 60);

    fireEvent(el, new MouseEvent("pointerdown", { bubbles: true, clientX: 150, clientY: 250, button: 0 }));
    fireEvent(window, new MouseEvent("pointermove", { bubbles: true, clientX: 210, clientY: 300 }));
    act(() => vi.advanceTimersByTime(20));
    fireEvent(window, new MouseEvent("pointermove", { bubbles: true, clientX: 240, clientY: 300 }));
    act(() => vi.advanceTimersByTime(20));
    fireEvent(window, new MouseEvent("pointerup", { bubbles: true, clientX: 240, clientY: 300 }));

    expect(preview).toHaveBeenLastCalledWith({
      type: "setStickerKeyframe",
      id: "stk-kf",
      at: 3.0,
      patch: { x: 0.8, y: 0.6 },
    });
    expect(commit).toHaveBeenCalledTimes(1);
  });

  it("resize sets keyframe scale clamped and rotate changes base rotation only", () => {
    const preview = vi.fn();
    const commit = vi.fn();
    render(
      <EditorStage
        doc={makeDoc()}
        ctx={ctx}
        playback={makePlayback(3.0)}
        selection={{ kind: "overlay", id: "stk-kf" }}
        onSelect={vi.fn()}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
        preview={preview}
        commit={commit}
        cancel={vi.fn()}
      />,
    );
    const canvas = getStageCanvas();
    const el = screen.getByRole("group", { name: "Stiker 👍" });
    mockBox(canvas, 0, 0, 300, 500);
    mockBox(el, 120, 220, 60, 60);

    const resizeHandle = el.querySelector<HTMLElement>('[data-handle="resize"][data-corner="se"]');
    if (!resizeHandle) throw new Error("Missing resize handle");
    fireEvent(resizeHandle, new MouseEvent("pointerdown", { bubbles: true, clientX: 180, clientY: 280, button: 0 }));
    fireEvent(window, new MouseEvent("pointermove", { bubbles: true, clientX: 900, clientY: 900 }));
    act(() => vi.advanceTimersByTime(20));
    fireEvent(window, new MouseEvent("pointerup", { bubbles: true, clientX: 900, clientY: 900 }));
    expect(preview).toHaveBeenLastCalledWith({
      type: "setStickerKeyframe",
      id: "stk-kf",
      at: 3.0,
      patch: { scale: 4 },
    });

    preview.mockClear();
    const rotateHandle = el.querySelector<HTMLElement>('[data-handle="rotate"]');
    if (!rotateHandle) throw new Error("Missing rotate handle");
    fireEvent(rotateHandle, new MouseEvent("pointerdown", { bubbles: true, clientX: 150, clientY: 200, button: 0 }));
    fireEvent(window, new MouseEvent("pointermove", { bubbles: true, clientX: 200, clientY: 250 }));
    act(() => vi.advanceTimersByTime(20));
    fireEvent(window, new MouseEvent("pointerup", { bubbles: true, clientX: 200, clientY: 250 }));
    expect(preview).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "updateOverlay",
        id: "stk-kf",
        patch: expect.objectContaining({ rotation: expect.any(Number) }),
      }),
    );
  });

  it("arrow keys move keyframe position", () => {
    const actions: EditAction[] = [];
    render(
      <EditorStage
        doc={makeDoc()}
        ctx={ctx}
        playback={makePlayback(3.0)}
        selection={{ kind: "overlay", id: "stk-kf" }}
        onSelect={vi.fn()}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
        preview={(a) => actions.push(a)}
        commit={vi.fn()}
        cancel={vi.fn()}
      />,
    );
    const el = screen.getByRole("group", { name: "Stiker 👍" });
    fireEvent.keyDown(el, { key: "ArrowRight" });
    expect(actions[0]).toEqual({
      type: "setStickerKeyframe",
      id: "stk-kf",
      at: 3.0,
      patch: { x: 0.51, y: 0.5 },
    });
  });

  it("motion path shown for two keyframes and selected sticker only", () => {
    const { rerender } = render(
      <EditorStage
        doc={makeDoc()}
        ctx={ctx}
        playback={makePlayback(1.0)}
        selection={null}
        onSelect={vi.fn()}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
      />,
    );
    expect(screen.queryByTestId("sticker-motion-path")).toBeNull();

    rerender(
      <EditorStage
        doc={makeDoc()}
        ctx={ctx}
        playback={makePlayback(1.0)}
        selection={{ kind: "overlay", id: "stk-kf" }}
        onSelect={vi.fn()}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
      />,
    );
    expect(screen.getByTestId("sticker-motion-path")).toBeInTheDocument();
    expect(screen.getByTestId("sticker-motion-point-0")).toHaveAttribute("data-active", "true");
    expect(screen.getByTestId("sticker-motion-point-1")).toHaveAttribute("data-active", "false");
  });

  it("keyframe motion not disabled by reduced motion", () => {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: vi.fn().mockImplementation((q: string) => ({
        matches: q.includes("prefers-reduced-motion"),
        media: q,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });
    render(
      <EditorStage
        doc={makeDoc()}
        ctx={ctx}
        playback={makePlayback(1.0)} // kf0: x=0.2 (base x is 0.5)
        selection={null}
        onSelect={vi.fn()}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
      />,
    );
    const el = screen.getByRole("group", { name: "Stiker 👍" });
    expect(parseFloat(el.style.left)).toBeCloseTo(20, 1);
  });

  it("pan markers A and B draggable and keyboard, unzoomed outline shown at dragged point", () => {
    const panZoom = {
      id: "z1",
      type: "zoom" as const,
      start: 1.0,
      end: 5.0,
      scale: 1.4,
      x: 0.3,
      y: 0.5,
      end_x: 0.7,
      end_y: 0.5,
      motion: "smooth" as const,
    };
    const preview = vi.fn();
    const commit = vi.fn();
    render(
      <EditorStage
        doc={makeDoc({ overlays: [], effects: [panZoom] })}
        ctx={ctx}
        playback={makePlayback(3.0)}
        selection={{ kind: "effect", id: "z1" }}
        onSelect={vi.fn()}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
        preview={preview}
        commit={commit}
        cancel={vi.fn()}
      />,
    );
    expect(screen.getByTestId("zoom-pan-line")).toBeInTheDocument();
    const markerA = screen.getByRole("button", { name: "Pusat awal" });
    const markerB = screen.getByRole("button", { name: "Pusat akhir" });

    fireEvent.keyDown(markerB, { key: "ArrowRight" });
    expect(preview).toHaveBeenLastCalledWith({
      type: "updateZoom",
      id: "z1",
      patch: { end_x: 0.71, end_y: 0.5 },
    });

    const canvas = getStageCanvas();
    mockBox(canvas, 0, 0, 300, 500);
    fireEvent(markerB, new MouseEvent("pointerdown", { bubbles: true, clientX: 210, clientY: 250, button: 0 }));
    fireEvent(window, new MouseEvent("pointermove", { bubbles: true, clientX: 240, clientY: 250 }));
    act(() => vi.advanceTimersByTime(20));
    expect(screen.getByTestId("zoom-window-outline")).toBeInTheDocument();
    expect(screen.getByTestId("stage-video-fx").style.transform).toBe("");
    fireEvent(window, new MouseEvent("pointerup", { bubbles: true, clientX: 240, clientY: 250 }));
    expect(preview).toHaveBeenLastCalledWith({
      type: "updateZoom",
      id: "z1",
      patch: { end_x: 0.8, end_y: 0.5 },
    });
    expect(markerA).toBeInTheDocument();
  });

  it("selection switch mid-drag does not edit stale target", () => {
    const second = { ...kfSticker, id: "stk-2", x: 0.1, y: 0.1 };
    const preview = vi.fn();
    const { rerender } = render(
      <EditorStage
        doc={makeDoc({ overlays: [kfSticker, second] })}
        ctx={ctx}
        playback={makePlayback(3.0)}
        selection={{ kind: "overlay", id: "stk-kf" }}
        onSelect={vi.fn()}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
        preview={preview}
        commit={vi.fn()}
        cancel={vi.fn()}
      />,
    );
    const canvas = getStageCanvas();
    const els = screen.getAllByRole("group", { name: "Stiker 👍" });
    mockBox(canvas, 0, 0, 300, 500);
    mockBox(els[0], 120, 220, 60, 60);

    fireEvent(els[0], new MouseEvent("pointerdown", { bubbles: true, clientX: 150, clientY: 250, button: 0 }));
    // Switch selection AND playhead mid-drag!
    rerender(
      <EditorStage
        doc={makeDoc({ overlays: [kfSticker, second] })}
        ctx={ctx}
        playback={makePlayback(4.5)}
        selection={{ kind: "overlay", id: "stk-2" }}
        onSelect={vi.fn()}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
        preview={preview}
        commit={vi.fn()}
        cancel={vi.fn()}
      />,
    );
    fireEvent(window, new MouseEvent("pointermove", { bubbles: true, clientX: 210, clientY: 250 }));
    act(() => vi.advanceTimersByTime(20));
    fireEvent(window, new MouseEvent("pointerup", { bubbles: true, clientX: 210, clientY: 250 }));

    // Must still target stk-kf at t=3.0 (captured at pointerdown), NOT stk-2 or t=4.5!
    expect(preview).toHaveBeenLastCalledWith({
      type: "setStickerKeyframe",
      id: "stk-kf",
      at: 3.0,
      patch: { x: 0.7, y: 0.5 },
    });
  });
});
