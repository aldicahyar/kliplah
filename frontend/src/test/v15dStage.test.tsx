import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithQuery as render } from "./renderWithQuery";
import { DEFAULT_AUDIO } from "../editor/audio/clipAudio";
import type { DocContext, EditAction, EditDoc } from "../editor/doc";
import { EditorStage } from "../editor/stage/EditorStage";
import { videoEffectState } from "../editor/videoEffects";
import type { UseClipPlaybackResult } from "../lib/useClipPlayback";

function makeDoc(overrides: Partial<EditDoc> = {}): EditDoc {
  return {
    aspect: "9:16",
    pieces: [{ project_id: "proj-1", start: 0, end: 15 }],
    hook_text: "Judul hook aktif",
    subtitles: [{ id: 1, start: 0.5, end: 5.0, text: "Subtitel aktif" }],
    overlays: [
      {
        id: "stk-1",
        type: "sticker",
        start: 0.5,
        end: 5.0,
        x: 0.5,
        y: 0.35,
        rotation: 0,
        source: { kind: "emoji", emoji: "👍" },
        style: { size: 180, opacity: 1, animation: { in: "none", out: "none" } },
      },
    ],
    effects: [],
    audio: DEFAULT_AUDIO,
    source_label_on: false,
    source_credit_on: false,
    cover: null,
    layout_segments: [
      {
        start: 0,
        end: 7.5,
        layout: "fit_blur",
        params: { y: 0, scale: 1 },
        piece_index: 0,
        user_override: true,
      },
      {
        start: 7.5,
        end: 15,
        layout: "fit_blur",
        params: { y: 0, scale: 1 },
        piece_index: 0,
        user_override: true,
      },
    ],
    style: {
      font: { family: "Poppins" },
      hook: { enabled: true, duration: 5, size: 64, color: "#FFFFFF" },
      subtitle: { enabled: true, size: 56, color: "#FFFFFF", speaker_emoji: false },
      logo: {
        enabled: true,
        asset_id: "logo-1",
        url: "/api/assets/logo-1",
        anchor: "top-right",
        size: 160,
        opacity: 0.9,
      },
    },
    ...overrides,
  };
}

const defaultCtx: DocContext = {
  duration: 15,
  language: "id",
  boundaries: [],
  hasFacecam: true,
  autoLayout: null,
};

function makePlayback(overrides: Partial<UseClipPlaybackResult> = {}): UseClipPlaybackResult {
  return {
    sourceSize: null,
    videoRef: { current: null },
    blurCanvasRef: { current: null },
    segments: [
      {
        index: 0,
        src: "/api/projects/proj-1/proxy",
        localStart: 0,
        localEnd: 15,
        sourceStart: 0,
        sourceEnd: 15,
      },
    ],
    activeSegment: {
      index: 0,
      src: "/api/projects/proj-1/proxy",
      localStart: 0,
      localEnd: 15,
      sourceStart: 0,
      sourceEnd: 15,
    },
    segmentIndex: 0,
    outTime: 1.125,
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
    videoProps: {
      src: "/api/projects/proj-1/proxy",
      onLoadedMetadata: vi.fn(),
      onTimeUpdate: vi.fn(),
      onError: vi.fn(),
    },
    ...overrides,
  };
}

describe("V15d EditorStage video effects & zoom center", () => {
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

  it("video and blur canvas wrapped with fx transform", () => {
    const effects = [
      { id: "z1", type: "zoom" as const, start: 1.0, end: 3.0, scale: 1.3, motion: "smooth" as const, x: 0.7, y: 0.3 },
    ];
    const doc = makeDoc({ effects });
    const t = 1.125; // mid smooth ramp
    const expected = videoEffectState(t, effects, doc.layout_segments);

    render(
      <EditorStage
        doc={doc}
        ctx={defaultCtx}
        playback={makePlayback({ outTime: t })}
        selection={null}
        onSelect={vi.fn()}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
      />,
    );

    const wrap = screen.getByTestId("stage-video-fx");
    expect(wrap.firstElementChild?.tagName).toBe("CANVAS");
    expect(wrap.lastElementChild?.tagName).toBe("VIDEO");
    expect(wrap.style.transformOrigin).toMatch(/^0(px)? 0(px)?$/);
    const m = /translate\(\s*([-\d.]+)%\s*,\s*([-\d.]+)%\s*\)\s*scale\(\s*([-\d.]+)\s*\)/.exec(wrap.style.transform);
    expect(m).not.toBeNull();
    const txCanvas = (parseFloat(m![1]) / 100) * 1080;
    const tyCanvas = (parseFloat(m![2]) / 100) * 1920;
    const scaleVal = parseFloat(m![3]);
    expect(scaleVal).toBeCloseTo(expected.scale, 4);
    expect(txCanvas).toBeCloseTo(-expected.x0 * expected.scale, 2);
    expect(tyCanvas).toBeCloseTo(-expected.y0 * expected.scale, 2);
    expect(wrap.parentElement).not.toBeNull();
  });

  it("no transform without effects", () => {
    render(
      <EditorStage
        doc={makeDoc({ effects: [] })}
        ctx={defaultCtx}
        playback={makePlayback({ outTime: 2.0 })}
        selection={null}
        onSelect={vi.fn()}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
      />,
    );
    const wrap = screen.getByTestId("stage-video-fx");
    expect(wrap.style.transform).toBe("");
    expect(screen.queryByTestId("stage-fx-color")).toBeNull();
  });

  it("color layer below logo", () => {
    const doc = makeDoc({
      layout_segments: [
        { start: 0, end: 7.5, layout: "fit_blur", params: { y: 0, scale: 1 }, piece_index: 0, user_override: true },
        {
          start: 7.5,
          end: 15,
          layout: "fit_blur",
          params: { y: 0, scale: 1 },
          piece_index: 0,
          user_override: true,
          transition: { type: "dip_black", duration: 0.4 },
        },
      ],
    });
    render(
      <EditorStage
        doc={doc}
        ctx={defaultCtx}
        playback={makePlayback({ outTime: 7.45 })}
        selection={null}
        onSelect={vi.fn()}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
      />,
    );
    const colorLayer = screen.getByTestId("stage-fx-color");
    const wrap = screen.getByTestId("stage-video-fx");
    const logo = screen.getByRole("group", { name: "Logo" });
    expect(colorLayer).not.toBeNull();
    expect(parseFloat(colorLayer.style.opacity)).toBeCloseTo(0.75, 2);
    expect(wrap.compareDocumentPosition(colorLayer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(colorLayer.compareDocumentPosition(logo) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("text sticker logo not inside wrapper", () => {
    const effects = [
      { id: "z1", type: "zoom" as const, start: 0.5, end: 4.0, scale: 1.5, motion: "instant" as const, x: 0.5, y: 0.5 },
    ];
    render(
      <EditorStage
        doc={makeDoc({ effects })}
        ctx={defaultCtx}
        playback={makePlayback({ outTime: 2.0 })}
        selection={null}
        onSelect={vi.fn()}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
      />,
    );
    const wrap = screen.getByTestId("stage-video-fx");
    const hook = screen.getByRole("group", { name: /Hook:/ });
    const sub = screen.getByRole("group", { name: /Subtitel:/ });
    const stk = screen.getByRole("group", { name: "Stiker 👍" });
    const logo = screen.getByRole("group", { name: "Logo" });
    expect(hook).not.toBeNull();
    expect(sub).not.toBeNull();
    expect(stk).not.toBeNull();
    expect(logo).not.toBeNull();
    expect(wrap.contains(hook)).toBe(false);
    expect(wrap.contains(sub)).toBe(false);
    expect(wrap.contains(stk)).toBe(false);
    expect(wrap.contains(logo)).toBe(false);
  });

  it("zoom center marker drag updates x y with one history entry and dragging center shows unzoomed state with window outline", () => {
    const effects = [
      { id: "z1", type: "zoom" as const, start: 1.0, end: 4.0, scale: 1.5, motion: "instant" as const, x: 0.5, y: 0.5 },
    ];
    const preview = vi.fn();
    const commit = vi.fn();
    const { rerender } = render(
      <EditorStage
        doc={makeDoc({ effects })}
        ctx={defaultCtx}
        playback={makePlayback({ outTime: 2.0 })}
        selection={{ kind: "effect", id: "z1" }}
        onSelect={vi.fn()}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
        preview={preview}
        commit={commit}
        cancel={vi.fn()}
      />,
    );
    const canvas = screen.getByTestId("stage-video-fx").parentElement;
    if (!canvas) throw new Error("Missing stage canvas parent");
    Object.defineProperty(canvas, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ left: 0, top: 0, width: 300, height: 500, right: 300, bottom: 500 }),
    });

    const wrap = screen.getByTestId("stage-video-fx");
    expect(wrap.style.transform).toContain("scale(1.5)");

    const marker = screen.getByTestId("zoom-center-marker");
    expect(marker).not.toBeNull();
    fireEvent(marker, new MouseEvent("pointerdown", { bubbles: true, clientX: 150, clientY: 250, button: 0 }));
    fireEvent(window, new MouseEvent("pointermove", { bubbles: true, clientX: 210, clientY: 300 }));
    act(() => {
      vi.advanceTimersByTime(20);
    });
    vi.advanceTimersByTime(20);

    // During drag: unzoomed wrapper + window outline visible
    expect(wrap.style.transform).toBe("");
    const outline = screen.getByTestId("zoom-window-outline");
    expect(outline).not.toBeNull();
    expect(preview).toHaveBeenCalledWith({
      type: "updateZoom",
      id: "z1",
      patch: { x: 0.7, y: 0.6 },
    });
    expect(commit).not.toHaveBeenCalled();

    // Update props to reflect preview while pointer finishes
    const updatedDoc = makeDoc({ effects: [{ ...effects[0], x: 0.7, y: 0.6 }] });
    rerender(
      <EditorStage
        doc={updatedDoc}
        ctx={defaultCtx}
        playback={makePlayback({ outTime: 2.0 })}
        selection={{ kind: "effect", id: "z1" }}
        onSelect={vi.fn()}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
        preview={preview}
        commit={commit}
        cancel={vi.fn()}
      />,
    );
    fireEvent(window, new MouseEvent("pointerup", { bubbles: true, clientX: 210, clientY: 300 }));
    expect(commit).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("zoom-window-outline")).toBeNull();
    expect(screen.getByTestId("stage-video-fx").style.transform).toContain("scale(1.5)");

    // Zero movement (0 px) must NOT change x or y (even when x=0.95, y=0.05 clamped to edge so vis != 0.95)
    const preview2 = vi.fn();
    rerender(
      <EditorStage
        doc={makeDoc({
          effects: [{ id: "z1", type: "zoom", start: 1.0, end: 4.0, scale: 1.5, motion: "instant", x: 0.95, y: 0.05 }],
        })}
        ctx={defaultCtx}
        playback={makePlayback({ outTime: 2.0 })}
        selection={{ kind: "effect", id: "z1" }}
        onSelect={vi.fn()}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
        preview={preview2}
        commit={vi.fn()}
        cancel={vi.fn()}
      />,
    );
    const edgeMarker = screen.getByTestId("zoom-center-marker");
    // Real rendered marker sits at vis=(0.925, 0.075) -> client (277.5, 37.5), NOT absolute (285, 25)
    fireEvent(edgeMarker, new MouseEvent("pointerdown", { bubbles: true, clientX: 277.5, clientY: 37.5, button: 0 }));
    fireEvent(window, new MouseEvent("pointermove", { bubbles: true, clientX: 277.5, clientY: 37.5 }));
    act(() => {
      vi.advanceTimersByTime(20);
    });
    expect(preview2).not.toHaveBeenCalled();
    // Moving +6 px right from clamped marker shifts x to 0.95 + 6/300 = 0.97 (not backwards to 283.5/300=0.945)
    fireEvent(window, new MouseEvent("pointermove", { bubbles: true, clientX: 283.5, clientY: 37.5 }));
    act(() => {
      vi.advanceTimersByTime(20);
    });
    expect(preview2).toHaveBeenCalled();
    const moveAction: unknown = preview2.mock.calls.at(-1)?.[0];
    if (
      typeof moveAction !== "object" ||
      moveAction === null ||
      !("patch" in moveAction) ||
      typeof moveAction.patch !== "object" ||
      moveAction.patch === null ||
      !("x" in moveAction.patch) ||
      typeof moveAction.patch.x !== "number"
    ) {
      throw new Error("Expected updateZoom action with numeric patch.x");
    }
    expect(moveAction.patch.x).toBeGreaterThan(0.965);
    expect(moveAction.patch.x).toBeLessThan(0.975);
    fireEvent(window, new MouseEvent("pointerup", { bubbles: true, clientX: 283.5, clientY: 37.5 }));
  });

  it("arrow keys move center by 0.01", () => {
    const effects = [
      { id: "z1", type: "zoom" as const, start: 1.0, end: 4.0, scale: 1.4, motion: "instant" as const, x: 0.5, y: 0.5 },
    ];
    const actions: EditAction[] = [];
    const commit = vi.fn();
    render(
      <EditorStage
        doc={makeDoc({ effects })}
        ctx={defaultCtx}
        playback={makePlayback({ outTime: 2.0 })}
        selection={{ kind: "effect", id: "z1" }}
        onSelect={vi.fn()}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
        preview={(a) => actions.push(a)}
        commit={commit}
        cancel={vi.fn()}
      />,
    );
    const marker = screen.getByTestId("zoom-center-marker");
    marker.focus();
    fireEvent.keyDown(marker, { key: "ArrowRight" });
    fireEvent.keyDown(marker, { key: "ArrowDown" });
    expect(actions[0]).toEqual({ type: "updateZoom", id: "z1", patch: { x: 0.51, y: 0.5 } });
    expect(actions[1]).toEqual({ type: "updateZoom", id: "z1", patch: { x: 0.51, y: 0.51 } });
    vi.advanceTimersByTime(500);
    expect(commit).toHaveBeenCalledTimes(1);
  });

  it("reduced motion does not disable fx", () => {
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
    const effects = [
      { id: "z1", type: "zoom" as const, start: 0.5, end: 3.0, scale: 1.4, motion: "instant" as const, x: 0.5, y: 0.5 },
    ];
    const doc = makeDoc({
      effects,
      layout_segments: [
        { start: 0, end: 2.0, layout: "fit_blur", params: { y: 0, scale: 1 }, piece_index: 0, user_override: true },
        {
          start: 2.0,
          end: 15,
          layout: "fit_blur",
          params: { y: 0, scale: 1 },
          piece_index: 0,
          user_override: true,
          transition: { type: "dip_black", duration: 0.4 },
        },
      ],
    });
    render(
      <EditorStage
        doc={doc}
        ctx={defaultCtx}
        playback={makePlayback({ outTime: 1.9 })}
        selection={null}
        onSelect={vi.fn()}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
      />,
    );
    expect(screen.getByTestId("stage-video-fx").style.transform).toContain("scale(1.4)");
    expect(parseFloat(screen.getByTestId("stage-fx-color").style.opacity)).toBeCloseTo(0.5, 2);
  });

  it("facecam part keeps approximate note", () => {
    const effects = [
      { id: "z1", type: "zoom" as const, start: 0.5, end: 3.0, scale: 1.4, motion: "instant" as const, x: 0.5, y: 0.5 },
    ];
    const doc = makeDoc({
      effects,
      layout_segments: [
        { start: 0, end: 15, layout: "facecam_gameplay", params: {}, piece_index: 0, user_override: true },
      ],
    });
    render(
      <EditorStage
        doc={doc}
        ctx={defaultCtx}
        playback={makePlayback({ outTime: 1.5 })}
        selection={{ kind: "effect", id: "z1" }}
        onSelect={vi.fn()}
        safeArea={false}
        onToggleSafeArea={vi.fn()}
      />,
    );
    expect(screen.getByText(/Pratinjau kira-kira; susunan facecam terlihat setelah render/)).not.toBeNull();
  });
});
