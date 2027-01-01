import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, screen, render as renderPlain } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithQuery as render } from "./renderWithQuery";
import { ClipSourcePlayer } from "../components/ClipSourcePlayer";
import { AspectPicker } from "../editor/aspect/AspectPicker";
import { CanvasProvider } from "../editor/CanvasContext";
import { canvasFor } from "../editor/canvas";
import { docFromClip, type DocContext, type EditDoc } from "../editor/doc";
import type { Selection } from "../editor/selection";
import { EditorStage } from "../editor/stage/EditorStage";
import { resolveHookOverlayStyle } from "../lib/clipPreview";
import { useClipPlayback } from "../lib/useClipPlayback";
import { editorClip } from "./splitHelpers";
import { loadFakeVideo, mockCanvas2d } from "./splitStageHelpers";

const TWO = [{ x: 0.3, y: 0.45, zoom: 2 }, { x: 0.7, y: 0.45, zoom: 2 }];
const OTHER = [{ x: 0.4, y: 0.45, zoom: 2 }, { x: 0.6, y: 0.45, zoom: 2 }];
const SEGMENTS = [
  { start: 0, end: 5, layout: "people_split", params: { people: TWO }, piece_index: 0, user_override: true },
  { start: 5, end: 10, layout: "people_split", params: { people: OTHER }, piece_index: 0, user_override: true },
  { start: 10, end: 20, layout: "fit_blur", params: { y: 0, scale: 1 }, piece_index: 0, user_override: true },
];
const CTX: DocContext = { duration: 20, language: "id", boundaries: [], hasFacecam: false, autoLayout: null };

function splitDoc(): EditDoc {
  return docFromClip(editorClip({ hook_text: "", layout_segments: SEGMENTS }));
}

interface StageOptions {
  selection?: Selection;
  locked?: boolean;
}

/** The stage with its real player, which learns the size of a video only from its metadata. */
function setupStage({ selection = { kind: "part", index: 0 }, locked = false }: StageOptions = {}) {
  const preview = vi.fn();
  const commit = vi.fn();
  const doc = splitDoc();
  const seekTo = { current: (_t: number) => {} };
  function Stage() {
    const playback = useClipPlayback({ projectId: "proj-1", pieces: doc.pieces, projectRanges: null, durationSec: 20 });
    seekTo.current = playback.seek;
    return (
      <CanvasProvider value={canvasFor("9:16")}>
        <EditorStage
          doc={doc}
          ctx={CTX}
          playback={playback}
          selection={selection}
          onSelect={vi.fn()}
          safeArea={false}
          onToggleSafeArea={vi.fn()}
          dispatch={vi.fn()}
          preview={preview}
          commit={commit}
          cancel={vi.fn()}
          locked={locked}
        />
      </CanvasProvider>
    );
  }
  const { container } = render(<Stage />);
  const video = container.querySelector("video");
  const canvas = container.querySelector(".editor-stage-canvas");
  if (!video || !canvas) throw new Error("the stage has no video");
  loadFakeVideo(video, { videoWidth: 960, videoHeight: 540 });
  fireEvent.loadedMetadata(video);
  vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 360, 640));
  return { container, canvas, preview, commit, seek: (t: number) => seekTo.current(t) };
}

function drag(canvas: Element, from: [number, number], to: [number, number]) {
  const at = ([clientX, clientY]: [number, number]) => ({ bubbles: true, clientX, clientY, button: 0 });
  fireEvent(canvas, new MouseEvent("pointerdown", at(from)));
  fireEvent(window, new MouseEvent("pointermove", at(to)));
  fireEvent(window, new MouseEvent("pointerup", at(to)));
}

beforeEach(() => {
  vi.spyOn(globalThis, "fetch").mockImplementation(() => Promise.resolve(new Response("{}", { status: 200 })));
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("split screen on the editor stage", () => {
  it("covers the video, without the blurred backdrop behind it", () => {
    const { drawImage } = mockCanvas2d();
    const { container } = setupStage();
    expect(screen.getByTestId("people-split-layer")).toBeInTheDocument();
    expect(container.querySelector(".clip-source-backdrop")).toBeNull();
    expect(drawImage).toHaveBeenCalledTimes(2);
  });

  it("shows the people of the part under the playhead, and nothing over an ordinary part", () => {
    const { drawImage } = mockCanvas2d();
    const { seek, container } = setupStage();
    drawImage.mockClear();
    act(() => seek(7));
    expect(drawImage).toHaveBeenCalledTimes(2);
    // A 608 px wide crop around 0.4 of 1920 starts at 464 px.
    expect(drawImage.mock.calls[0][1]).toBeCloseTo(464 / 2, 6);
    act(() => seek(12));
    expect(screen.queryByTestId("people-split-layer")).toBeNull();
    expect(container.querySelector(".clip-source-backdrop")).not.toBeNull();
  });

  it("dragging in the lower half moves the second person only, in one step", () => {
    mockCanvas2d();
    const { canvas, preview, commit } = setupStage();
    drag(canvas, [180, 500], [216, 500]);
    // 36 of 360 px is 108 canvas px: 60.8 px of the source to the left.
    expect(preview).toHaveBeenLastCalledWith({
      type: "setSplitPerson", index: 0, person: 1, value: { x: 0.6683, y: 0.45, zoom: 2 },
    });
    expect(preview.mock.calls.every(([action]) => action.person === 1)).toBe(true);
    expect(commit).toHaveBeenCalledTimes(1);
  });

  it("keeps moving the person the drag began on", () => {
    mockCanvas2d();
    const { canvas, preview } = setupStage();
    drag(canvas, [180, 500], [180, 100]);
    expect(preview.mock.calls.every(([action]) => action.person === 1)).toBe(true);
  });

  it("Ctrl+wheel enlarges the person under the pointer and saves once", () => {
    mockCanvas2d();
    const { canvas, preview, commit } = setupStage();
    vi.useFakeTimers();
    const wheel = () =>
      new WheelEvent("wheel", { deltaY: -100, ctrlKey: true, bubbles: true, cancelable: true, clientX: 180, clientY: 100 });
    const first = wheel();
    canvas.dispatchEvent(first);
    canvas.dispatchEvent(wheel());
    expect(first.defaultPrevented).toBe(true);
    expect(preview).toHaveBeenLastCalledWith({
      type: "setSplitPerson", index: 0, person: 0, value: { x: 0.3, y: 0.45, zoom: 2.1 },
    });
    expect(commit).not.toHaveBeenCalled();
    vi.advanceTimersByTime(400);
    expect(commit).toHaveBeenCalledTimes(1);
  });

  it("saves the enlargement before another drag begins", () => {
    mockCanvas2d();
    const { canvas, commit } = setupStage();
    vi.useFakeTimers();
    canvas.dispatchEvent(
      new WheelEvent("wheel", { deltaY: -100, ctrlKey: true, bubbles: true, cancelable: true, clientX: 180, clientY: 100 }),
    );
    fireEvent(canvas, new MouseEvent("pointerdown", { bubbles: true, clientX: 180, clientY: 100, button: 0 }));
    expect(commit).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(400);
    expect(commit).toHaveBeenCalledTimes(1);
  });

  it.each<[string, StageOptions]>([
    ["locked", { locked: true }],
    ["not selected", { selection: null }],
    ["another part is selected", { selection: { kind: "part", index: 2 } }],
  ])("changes nothing when %s", (_name, options) => {
    mockCanvas2d();
    const { canvas, preview } = setupStage(options);
    drag(canvas, [180, 500], [216, 500]);
    canvas.dispatchEvent(
      new WheelEvent("wheel", { deltaY: -100, ctrlKey: true, bubbles: true, cancelable: true, clientX: 180, clientY: 100 }),
    );
    expect(preview).not.toHaveBeenCalled();
  });
});

describe("split screen elsewhere", () => {
  it("is drawn in the review player", () => {
    const { drawImage } = mockCanvas2d();
    const { container } = renderPlain(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <ClipSourcePlayer
          clipId="clip-1"
          projectId="proj-1"
          pieces={[{ project_id: "proj-1", start: 0, end: 20 }]}
          projectRanges={null}
          hookText=""
          hookStyle={resolveHookOverlayStyle(null, { hook: { duration: 3 } })}
          layoutSegments={SEGMENTS}
          durationSec={20}
          autoPlay={false}
        />
      </QueryClientProvider>,
    );
    const video = container.querySelector("video");
    if (!video) throw new Error("the player has no video");
    loadFakeVideo(video);
    fireEvent.loadedMetadata(video);
    expect(screen.getByTestId("people-split-layer")).toBeInTheDocument();
    expect(container.querySelector(".clip-source-backdrop")).toBeNull();
    expect(drawImage).toHaveBeenCalledTimes(2);
    expect(screen.getByText("Tata letak saat ini: Bagi layar")).toBeInTheDocument();
  });

  it("is drawn side by side on the 16:9 tile of the ratio gallery", () => {
    const { drawImage } = mockCanvas2d();
    const video = document.createElement("video");
    loadFakeVideo(video, { videoWidth: 1920, videoHeight: 1080 });
    const doc = splitDoc();
    renderPlain(
      <AspectPicker
        clipId="clip-1"
        members={[{ id: "clip-1", aspect: "9:16", status: "ready" }]}
        onOpenClip={vi.fn(async () => true)}
        doc={doc}
        playerTime={1}
        effectiveStyle={doc.style}
        getFrameSource={() => video}
        locked={false}
        trimPending={false}
        onChange={vi.fn()}
        onDuplicate={vi.fn(async () => true)}
        duplicating={false}
        error={null}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /rasio/i }));
    const places = drawImage.mock.calls.map((call) => call.slice(5));
    expect(places).toContainEqual([0, 0, 120, 136]);
    expect(places).toContainEqual([120, 0, 120, 136]);
  });
});
