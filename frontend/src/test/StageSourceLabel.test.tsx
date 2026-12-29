import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CanvasProvider } from "../editor/CanvasContext";
import { canvasFor } from "../editor/canvas";
import type { DocContext, EditDoc } from "../editor/doc";
import type { Selection } from "../editor/selection";
import { readSourceLabel, sourceLabelLayout } from "../editor/sourceLabel";
import { EditorStage } from "../editor/stage/EditorStage";
import { StageSourceLabel } from "../editor/stage/StageSourceLabel";
import type { UseClipPlaybackResult } from "../lib/useClipPlayback";
import { json, makeSourceDoc, mockRect, renderWithApp } from "./sourceLabelHelpers";

const TEXT = "YT: Budi";
const CTX: DocContext = { duration: 12, language: "id", boundaries: [], hasFacecam: false, autoLayout: null };
const SEGMENT = { index: 0, src: "/api/projects/proj-1/proxy", localStart: 0, localEnd: 12, sourceStart: 0, sourceEnd: 12 };

function playback(outTime: number): UseClipPlaybackResult {
  return {
    sourceSize: null,
    videoRef: { current: null },
    blurCanvasRef: { current: null },
    segments: [SEGMENT],
    activeSegment: SEGMENT,
    segmentIndex: 0,
    outTime,
    duration: 12,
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
    videoProps: { src: SEGMENT.src, onLoadedMetadata: vi.fn(), onTimeUpdate: vi.fn(), onError: vi.fn() },
  };
}

interface StageOptions {
  doc?: EditDoc;
  text?: string;
  selection?: Selection;
  outTime?: number;
  locked?: boolean;
}

function setup(options: StageOptions = {}) {
  const spies = { preview: vi.fn(), commit: vi.fn(), cancel: vi.fn(), onSelect: vi.fn() };
  const ui = (o: StageOptions) => (
    <EditorStage
      doc={o.doc ?? makeSourceDoc()}
      ctx={CTX}
      playback={playback(o.outTime ?? 1)}
      selection={o.selection ?? null}
      safeArea={false}
      onToggleSafeArea={vi.fn()}
      sourceLabelText={o.text ?? TEXT}
      locked={o.locked ?? false}
      {...spies}
    />
  );
  const view = renderWithApp(ui(options));
  return { ...view, ...spies, update: (o: StageOptions) => view.rerender(ui(o)) };
}

const label = () => screen.queryByRole("group", { name: "Label sumber" });
const pointer = (target: Element | Window, name: string, clientX: number, clientY: number) =>
  fireEvent(target, new MouseEvent(name, { bubbles: true, clientX, clientY, button: 0 }));

function measuredStage(options: StageOptions = {}) {
  const view = setup(options);
  const canvas = view.container.querySelector(".editor-stage-canvas");
  if (!canvas) throw new Error("stage canvas is missing");
  mockRect(canvas, 0, 0, 360, 640);
  mockRect(label(), 18, 51.2, 100, 20);
  return { ...view, canvas };
}

describe("StageSourceLabel", () => {
  beforeEach(() => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => json({ fonts: [] }));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it.each(["9:16", "16:9"] as const)("sits where the renderer puts it in %s", (aspect) => {
    const canvas = canvasFor(aspect);
    const style = readSourceLabel({ source_label: { shadow: { enabled: true } } });
    const { rect } = sourceLabelLayout(TEXT, style, canvas);
    const { container } = renderWithApp(
      <CanvasProvider value={canvas}>
        <StageSourceLabel text={TEXT} style={style} outTime={0} durationS={12} />
      </CanvasProvider>,
    );
    const el = container.querySelector<HTMLElement>(".stage-source-label");
    expect(parseFloat(el?.style.left ?? "")).toBeCloseTo((rect.x / canvas.width) * 100, 3);
    expect(parseFloat(el?.style.top ?? "")).toBeCloseTo((rect.y / canvas.height) * 100, 3);
    expect(parseFloat(el?.style.width ?? "")).toBeCloseTo((rect.w / canvas.width) * 100, 3);
    expect(parseFloat(el?.style.height ?? "")).toBeCloseTo((rect.h / canvas.height) * 100, 3);
    expect(container.querySelector("svg.editor-text-box-layer path")).not.toBeNull();
    expect(screen.getByText(TEXT).style.filter).toContain("drop-shadow");
    expect(el).not.toHaveAttribute("data-stage-key");
    expect(el).not.toHaveAttribute("tabindex");
  });

  it("shows only in the last three seconds when set to the end", () => {
    const doc = makeSourceDoc({ timing: "end" });
    const { update } = setup({ doc, outTime: 8.9 });
    expect(label()).toBeNull();
    update({ doc, outTime: 9.1 });
    expect(label()).toHaveTextContent(TEXT);
  });

  it("shows only in the first three seconds when set to the start", () => {
    const style = readSourceLabel({ source_label: { timing: "start" } });
    const renderAt = (outTime: number) => (
      <StageSourceLabel text={TEXT} style={style} outTime={outTime} durationS={10} />
    );
    const { rerender, container } = renderWithApp(renderAt(0));
    expect(container.querySelector(".stage-source-label")).toHaveTextContent(TEXT);
    rerender(renderAt(2.5));
    expect(container.querySelector(".stage-source-label")).toHaveTextContent(TEXT);
    rerender(renderAt(3.5));
    expect(container.querySelector(".stage-source-label")).toBeNull();
  });

  it("respects custom window bounds and hides when trimmed past saved start", () => {
    const style = readSourceLabel({ source_label: { timing: "custom", start: 2, end: 5 } });
    const renderAt = (outTime: number, durationS = 10) => (
      <StageSourceLabel text={TEXT} style={style} outTime={outTime} durationS={durationS} />
    );
    const { rerender, container } = renderWithApp(renderAt(1.9));
    expect(container.querySelector(".stage-source-label")).toBeNull();
    rerender(renderAt(2.0));
    expect(container.querySelector(".stage-source-label")).toHaveTextContent(TEXT);
    rerender(renderAt(5.0));
    expect(container.querySelector(".stage-source-label")).toHaveTextContent(TEXT);
    rerender(renderAt(5.1));
    expect(container.querySelector(".stage-source-label")).toBeNull();
    rerender(renderAt(1.0, 1.5));
    expect(container.querySelector(".stage-source-label")).toBeNull();
  });

  it("stays on the last frame when rounding puts the playhead a hair past the end", () => {
    setup({ outTime: 12 + 1e-13 });
    expect(label()).toBeInTheDocument();
  });

  it("never shows half an emoji while the name is typed", () => {
    const style = readSourceLabel({ source_label: { animation: { in: "typewriter", out: "none" } } });
    const frames: string[] = [];
    for (let frame = 0; frame < 12; frame += 1) {
      const { container, unmount } = renderWithApp(
        <StageSourceLabel text={"A\u{1F3AE}B"} style={style} outTime={frame / 100} durationS={10} />,
      );
      const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) frames.push(walker.currentNode.textContent ?? "");
      unmount();
    }
    expect(frames).toContain("A\u{1F3AE}");
    expect(frames.filter((text) => /[\uD800-\uDFFF]/u.test(text))).toEqual([]);
  });

  it("animates fade inside the window and stays still with reducedMotion", () => {
    const style = readSourceLabel({
      source_label: { timing: "custom", start: 2, end: 5, animation: { in: "fade", out: "fade" } },
    });
    const { container, rerender } = renderWithApp(
      <StageSourceLabel text={TEXT} style={style} outTime={2.0} durationS={10} />,
    );
    const inner = container.querySelector<HTMLElement>(".editor-anim-inner");
    expect(inner).not.toBeNull();
    expect(Number(inner?.style.opacity)).toBeLessThan(0.5);

    rerender(
      <StageSourceLabel text={TEXT} style={style} outTime={2.0} durationS={10} reducedMotion={true} />,
    );
    const stillInner = container.querySelector<HTMLElement>(".editor-anim-inner");
    expect(stillInner).not.toBeNull();
    expect(stillInner?.style.opacity).toBe("");
    expect(stillInner?.style.transform).toBe("");
  });

  it("keeps text opacity off the box layer and keeps hard shadow outside motion transform", () => {
    const style = readSourceLabel({
      source_label: {
        timing: "custom",
        start: 0,
        end: 4,
        opacity: 0.85,
        box: { enabled: true, color: "#000000", opacity: 0.6, padding: 14, radius: 8 },
        shadow: { enabled: true, color: "#000000", distance: 4, opacity: 0.8, softness: 0 },
        animation: { in: "pop", out: "none" },
      },
    });
    const { container } = renderWithApp(
      <StageSourceLabel text={TEXT} style={style} outTime={0.05} durationS={10} />,
    );
    const textEl = screen.getByText(TEXT);
    expect(textEl.style.opacity).toBe("0.85");

    const path = container.querySelector("svg.editor-text-box-layer path");
    expect(path).toHaveAttribute("fill-opacity", "0.6");
    let ancestor = path?.parentElement ?? null;
    while (ancestor) {
      expect(ancestor.style.opacity).not.toBe("0.85");
      ancestor = ancestor.parentElement;
    }

    const shadowWrap = container.querySelector<HTMLElement>("[data-text-shadow]");
    expect(shadowWrap).not.toBeNull();
    expect(shadowWrap?.style.filter).toContain("drop-shadow");
    expect(shadowWrap?.style.transform).toBe("");
    const motionInner = shadowWrap?.querySelector<HTMLElement>(".editor-anim-inner");
    expect(motionInner?.style.transform).toContain("scale(");
  });

  it("keeps static markup without .editor-anim-inner when animation is none/none", () => {
    const style = readSourceLabel({ source_label: { animation: { in: "none", out: "none" } } });
    const { container } = renderWithApp(
      <StageSourceLabel text={TEXT} style={style} outTime={0} durationS={10} />,
    );
    expect(container.querySelector(".stage-source-label-text")).toHaveTextContent(TEXT);
    expect(container.querySelector(".editor-anim-inner")).toBeNull();
  });

  it("draws nothing while the label is off or has no name", () => {
    const { container, update } = setup({ doc: makeSourceDoc({}, { source_label_on: false }) });
    expect(container.querySelector('[data-stage-key="source"]')).toBeNull();
    update({ text: "" });
    expect(container.querySelector('[data-stage-key="source"]')).toBeNull();
  });

  it("is picked first, as the topmost thing drawn, then a text label and the logo", () => {
    const overlay = { id: "l1", type: "label" as const, start: 0, end: 12, x: 0.1, y: 0.1, rotation: 0, text: "Teks", style: {} };
    const logo = { enabled: true, asset_id: "a", url: "/api/assets/a", anchor: "top-left", size: 160, opacity: 1 };
    const base = makeSourceDoc();
    const doc = makeSourceDoc({}, { overlays: [overlay], style: { ...base.style, logo } });
    const { container, canvas, onSelect } = measuredStage({ doc });
    mockRect(container.querySelector(".clip-label-overlay"), 0, 0, 200, 200);
    mockRect(container.querySelector(".editor-stage-logo"), 0, 0, 200, 200);
    for (const expected of [{ kind: "source" }, { kind: "overlay", id: "l1" }, { kind: "logo" }]) {
      pointer(canvas, "pointerdown", 60, 60);
      pointer(window, "pointerup", 60, 60);
      expect(onSelect).toHaveBeenLastCalledWith(expected);
    }
  });

  it("clicked and then dragged from the same spot, it moves instead of what lies under it", () => {
    const overlay = { id: "l1", type: "label" as const, start: 0, end: 12, x: 0.1, y: 0.1, rotation: 0, text: "Teks", style: {} };
    const { container, canvas, onSelect, preview } = measuredStage({ doc: makeSourceDoc({}, { overlays: [overlay] }) });
    mockRect(container.querySelector(".clip-label-overlay"), 0, 0, 200, 200);
    pointer(canvas, "pointerdown", 60, 60);
    pointer(window, "pointerup", 60, 60);
    pointer(canvas, "pointerdown", 60, 60);
    pointer(window, "pointermove", 96, 188);
    pointer(window, "pointerup", 96, 188);
    expect(preview).toHaveBeenLastCalledWith({ type: "setSourceLabel", patch: { x: 0.15, y: 0.28 } });
    expect(onSelect).toHaveBeenLastCalledWith({ kind: "source" });
  });

  it("a locked clip still lets a second click pick what lies under the label", () => {
    const overlay = { id: "l1", type: "label" as const, start: 0, end: 12, x: 0.1, y: 0.1, rotation: 0, text: "Teks", style: {} };
    const doc = makeSourceDoc({}, { overlays: [overlay] });
    const { container, canvas, onSelect } = measuredStage({ doc, locked: true });
    mockRect(container.querySelector(".clip-label-overlay"), 0, 0, 200, 200);
    for (const expected of [{ kind: "source" }, { kind: "overlay", id: "l1" }]) {
      pointer(canvas, "pointerdown", 60, 60);
      pointer(window, "pointerup", 60, 60);
      expect(onSelect).toHaveBeenLastCalledWith(expected);
    }
  });

  it("drags as one undo step, and a returned drag changes nothing", () => {
    const { canvas, preview, commit, cancel } = measuredStage({ selection: { kind: "source" } });
    pointer(canvas, "pointerdown", 60, 60);
    pointer(window, "pointermove", 80, 160);
    pointer(window, "pointermove", 96, 188);
    pointer(window, "pointerup", 96, 188);
    expect(preview).toHaveBeenLastCalledWith({ type: "setSourceLabel", patch: { x: 0.15, y: 0.28 } });
    expect(commit).toHaveBeenCalledTimes(1);

    commit.mockClear();
    pointer(canvas, "pointerdown", 60, 60);
    pointer(window, "pointermove", 96, 188);
    pointer(window, "pointermove", 60, 60);
    pointer(window, "pointerup", 60, 60);
    expect(commit).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("resizes from the size on screen and has no rotate handle or text editing", () => {
    // Too long for one line, so it is drawn smaller than the 200 px it asks for.
    const doc = makeSourceDoc({ size: 200 });
    const shown = sourceLabelLayout(TEXT.repeat(4), readSourceLabel(doc.style), canvasFor("9:16")).size;
    expect(shown).toBeLessThan(200);
    const { container, preview, commit } = measuredStage({ doc, text: TEXT.repeat(4), selection: { kind: "source" } });
    expect(container.querySelectorAll("[data-handle='rotate']")).toHaveLength(0);
    const handles = container.querySelectorAll("[data-handle='resize']");
    expect(handles).toHaveLength(4);
    pointer(handles[3], "pointerdown", 118, 71.2);
    pointer(window, "pointermove", 93, 66.2); // half the distance to the middle of the label
    pointer(window, "pointerup", 93, 66.2);
    expect(preview).toHaveBeenLastCalledWith({ type: "setSourceLabel", patch: { size: Math.round(shown / 2) } });
    expect(commit).toHaveBeenCalledTimes(1);

    const el = label();
    if (el) fireEvent.doubleClick(el);
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("moves with the arrow keys and saves once after they stop", () => {
    vi.useFakeTimers();
    const { preview, commit } = measuredStage({ selection: { kind: "source" } });
    const el = label();
    if (!el) throw new Error("label is missing");
    el.focus();
    fireEvent.keyDown(el, { key: "ArrowRight" });
    expect(preview).toHaveBeenLastCalledWith({ type: "setSourceLabel", patch: { x: 0.06, y: 0.08 } });
    fireEvent.keyDown(el, { key: "ArrowDown", shiftKey: true });
    expect(preview).toHaveBeenLastCalledWith({ type: "setSourceLabel", patch: { x: 0.05, y: 0.13 } });
    act(() => vi.advanceTimersByTime(1000));
    expect(commit).toHaveBeenCalledTimes(1);
  });

  it("cannot be moved while the clip is locked", () => {
    const { canvas, preview } = measuredStage({ selection: { kind: "source" }, locked: true });
    pointer(canvas, "pointerdown", 60, 60);
    pointer(window, "pointermove", 96, 188);
    pointer(window, "pointerup", 96, 188);
    const el = label();
    if (el) fireEvent.keyDown(el, { key: "ArrowRight" });
    expect(preview).not.toHaveBeenCalled();
  });
});
