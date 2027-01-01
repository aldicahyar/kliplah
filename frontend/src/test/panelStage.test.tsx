import { act, fireEvent, render as renderPlain, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ClipSourcePlayer } from "../components/ClipSourcePlayer";
import { AspectTile } from "../editor/aspect/AspectTile";
import { CanvasProvider } from "../editor/CanvasContext";
import { canvasFor } from "../editor/canvas";
import { docFromClip, type DocContext, type EditDoc } from "../editor/doc";
import type { Selection } from "../editor/selection";
import { withPanelLook } from "../editor/panelStyle";
import { EditorStage } from "../editor/stage/EditorStage";
import { NAME_TABLE } from "../lib/titlePanel";
import { resolveHookOverlayStyle } from "../lib/clipPreview";
import { useClipPlayback } from "../lib/useClipPlayback";
import { editorClip } from "./splitHelpers";
import { loadFakeVideo, mockCanvas2d } from "./splitStageHelpers";
import { renderWithQuery as render } from "./renderWithQuery";

const CTX: DocContext = { duration: 20, language: "id", boundaries: [], hasFacecam: false, autoLayout: null };

function panelDoc(overrides: Partial<EditDoc> = {}): EditDoc {
  const base = docFromClip(
    editorClip({
      hook_text: "Kenapa dokter susah komunikasi?",
      layout_segments: [
        {
          start: 0,
          end: 5,
          layout: "face_crop",
          params: { x: 0.5, zoom: 1 },
          piece_index: 0,
          user_override: true,
          person: { name: "Budi", role: "Host" },
        },
        {
          start: 5,
          end: 10,
          layout: "face_crop",
          params: { x: 0.5, zoom: 1 },
          piece_index: 0,
          user_override: true,
          person: { name: "Rina", role: "Tamu" },
        },
      ],
    }),
  );
  return { ...base, style: withPanelLook(base.style, "krem-merah"), ...overrides };
}

function setupStage(
  doc: EditDoc,
  {
    aspect = "9:16",
    selection = { kind: "part", index: 0 } as Selection,
    locked = false,
    sourceLabelText = "",
    videoSize = { videoWidth: 960, videoHeight: 540 },
  } = {},
) {
  const preview = vi.fn();
  const commit = vi.fn();
  const onSelect = vi.fn();
  const cancel = vi.fn();
  const seekTo = { current: (_t: number) => {} };
  function Stage() {
    const playback = useClipPlayback({ projectId: "proj-1", pieces: doc.pieces, projectRanges: null, durationSec: 20 });
    seekTo.current = playback.seek;
    return (
      <CanvasProvider value={canvasFor(aspect)}>
        <EditorStage
          doc={doc}
          ctx={CTX}
          playback={playback}
          selection={selection}
          onSelect={onSelect}
          safeArea={false}
          onToggleSafeArea={vi.fn()}
          sourceLabelText={sourceLabelText}
          dispatch={vi.fn()}
          preview={preview}
          commit={commit}
          cancel={cancel}
          locked={locked}
        />
      </CanvasProvider>
    );
  }
  const { container } = render(<Stage />);
  const video = container.querySelector("video");
  const canvas = container.querySelector(".editor-stage-canvas");
  if (!video || !canvas) throw new Error("missing video/canvas");
  loadFakeVideo(video, videoSize);
  fireEvent.loadedMetadata(video);
  vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 360, 640));
  return { container, canvas, preview, commit, cancel, onSelect, seek: (t: number) => seekTo.current(t) };
}

function drag(target: Element, from: [number, number], to: [number, number]) {
  const at = ([clientX, clientY]: [number, number]) => ({ bubbles: true, clientX, clientY, button: 0 });
  fireEvent(target, new MouseEvent("pointerdown", at(from)));
  fireEvent(window, new MouseEvent("pointermove", at(to)));
  fireEvent(window, new MouseEvent("pointerup", at(to)));
}

function labelGroup(container: Element): Element {
  const svg = container.querySelector('[data-testid="name-label-layer"]');
  const group = container.querySelector('[data-stage-key="nameLabel"]');
  if (!svg || !group) throw new Error("missing nameLabel");
  vi.spyOn(svg, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 360, 640));
  return group;
}

/** jsdom never loads pictures: report one as loaded with this size as soon as its address is set. */
function stubImageSize(width: number, height: number) {
  vi.stubGlobal("Image", class {
    naturalWidth = width;
    naturalHeight = height;
    onload: (() => void) | null = null;
    set src(_value: string) {
      this.onload?.();
    }
  });
}

beforeEach(() => {
  vi.spyOn(globalThis, "fetch").mockImplementation(() => Promise.resolve(new Response("{}", { status: 200 })));
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("title panel and name labels on stages", () => {
  it("hides ordinary hook when panel is shown and restores full picture when title is cleared", () => {
    mockCanvas2d();
    const { container } = setupStage(panelDoc());
    expect(screen.getByTestId("title-panel-layer")).toBeInTheDocument();
    expect(container.querySelector(".clip-hook-overlay")).toBeNull();
    const picArea = screen.getByTestId("picture-area");
    expect(parseFloat(picArea.style.top)).toBeGreaterThan(0);

    const empty = setupStage(panelDoc({ hook_text: "" }));
    expect(screen.queryAllByTestId("title-panel-layer")).toHaveLength(1); // only first mount
    expect(empty.container.querySelector('[data-testid="picture-area"]')?.getAttribute("style")).toContain("top: 0");
  });

  it("shows side blur backdrop only when crop cannot fill a wide picture area", () => {
    mockCanvas2d();
    const narrow = setupStage(panelDoc(), { aspect: "16:9", videoSize: { videoWidth: 960, videoHeight: 540 } });
    expect(narrow.container.querySelector(".clip-source-backdrop")).not.toBeNull();

    const full916 = setupStage(panelDoc(), { aspect: "9:16", videoSize: { videoWidth: 960, videoHeight: 540 } });
    expect(full916.container.querySelector(".clip-source-backdrop")).toBeNull();
  });

  it("switches label at part boundary and moves logo and auto source label to corners", () => {
    mockCanvas2d();
    const doc = panelDoc({
      source_label_on: true,
      style: {
        ...panelDoc().style,
        logo: { enabled: true, url: "/logo.png", anchor: "top-right", size: 120, opacity: 0.9 },
      },
    });
    const { container, seek } = setupStage(doc, { sourceLabelText: "Kanal Uji" });
    expect(screen.getByText("Budi")).toBeInTheDocument();
    act(() => seek(5.1));
    expect(screen.queryByText("Budi")).toBeNull();
    expect(screen.getByText("Rina")).toBeInTheDocument();

    const logoEl = container.querySelector('[data-stage-key="logo"]') as HTMLElement | null;
    expect(logoEl).not.toBeNull();
    expect(parseFloat(logoEl?.style.top ?? "0")).toBeGreaterThan(20);
    const srcEl = container.querySelector('[data-stage-key="source"]') as HTMLElement | null;
    expect(srcEl).not.toBeNull();
    expect(parseFloat(srcEl?.style.left ?? "0")).toBeGreaterThan(50);
  });

  it("drags name label relative to region in one commit and disables drag when locked", () => {
    mockCanvas2d();
    const doc = panelDoc();
    const { container, preview, commit } = setupStage(doc, { selection: { kind: "nameLabel" } });
    const svg = screen.getByTestId("name-label-layer");
    vi.spyOn(svg, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 360, 640));
    const grp = container.querySelector('[data-stage-key="nameLabel"]');
    if (!grp) throw new Error("missing nameLabel");
    drag(grp, [60, 190], [120, 250]);
    expect(preview).toHaveBeenCalledWith(expect.objectContaining({ type: "setStyle", path: ["name_label", "x"] }));
    expect(preview).toHaveBeenCalledWith(expect.objectContaining({ type: "setStyle", path: ["name_label", "y"] }));
    expect(commit).toHaveBeenCalledTimes(1);

    const lockedStage = setupStage(doc, { selection: { kind: "nameLabel" }, locked: true });
    const lockedSvg = lockedStage.container.querySelector('[data-testid="name-label-layer"]');
    if (lockedSvg) vi.spyOn(lockedSvg, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 360, 640));
    const lockedGrp = lockedStage.container.querySelector('[data-stage-key="nameLabel"]');
    if (!lockedGrp) throw new Error("missing locked nameLabel");
    drag(lockedGrp, [60, 190], [120, 250]);
    expect(lockedStage.preview).not.toHaveBeenCalled();
  });

  it("keeps the automatic position when a name label is only clicked", () => {
    mockCanvas2d();
    const { container, preview, commit, onSelect } = setupStage(panelDoc());
    const grp = labelGroup(container);
    drag(grp, [60, 190], [61, 190]);
    expect(onSelect).toHaveBeenCalledWith({ kind: "nameLabel" });
    expect(preview).not.toHaveBeenCalled();
    expect(commit).not.toHaveBeenCalled();
  });

  it.each([
    ["Escape", () => fireEvent.keyDown(window, { key: "Escape" })],
    ["pointercancel", () => fireEvent(window, new MouseEvent("pointercancel", { bubbles: true }))],
  ])("puts a name label back when its drag is stopped by %s", (_name, stop) => {
    mockCanvas2d();
    const { container, preview, commit, cancel } = setupStage(panelDoc(), { selection: { kind: "nameLabel" } });
    const grp = labelGroup(container);
    fireEvent(grp, new MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: 60, clientY: 190 }));
    fireEvent(window, new MouseEvent("pointermove", { bubbles: true, clientX: 120, clientY: 250 }));
    expect(preview).toHaveBeenCalled();
    stop();
    expect(cancel).toHaveBeenCalledTimes(1);
    fireEvent(window, new MouseEvent("pointerup", { bubbles: true, clientX: 120, clientY: 250 }));
    expect(commit).not.toHaveBeenCalled();
  });

  it("moves a selected name label with the arrow keys and saves once", () => {
    vi.useFakeTimers();
    try {
      mockCanvas2d();
      const { container, preview, commit } = setupStage(panelDoc(), { selection: { kind: "nameLabel" } });
      fireEvent.keyDown(labelGroup(container), { key: "ArrowRight" });
      // 5% of the picture area is the automatic place; one step is 1% of the canvas.
      expect(preview).toHaveBeenCalledWith({ type: "setStyle", path: ["name_label", "x"], value: 0.06 });
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      expect(commit).toHaveBeenCalledTimes(1);

      const other = setupStage(panelDoc(), { selection: { kind: "hook" } });
      fireEvent.keyDown(labelGroup(other.container), { key: "ArrowRight" });
      expect(other.preview).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("moves a long name below the automatic source label", () => {
    mockCanvas2d();
    const person = { name: "Prof. Dr. Muhammad Budi Santoso Wijaya", role: "" };
    const base = panelDoc({ source_label_on: true });
    const long = { ...base, layout_segments: base.layout_segments.map((seg, i) => (i === 0 ? { ...seg, person } : seg)) };
    const labelY = (doc: EditDoc) => {
      const { container } = setupStage(doc, { sourceLabelText: "Kanal Uji" });
      return Number(labelGroup(container).querySelector('[data-name-part="box"]')?.getAttribute("y"));
    };
    expect(labelY(long)).toBeGreaterThan(labelY(base) + NAME_TABLE.gap_px);
  });

  it("places the zoom center inside the picture area and drags it in that area", () => {
    mockCanvas2d();
    const zoom = { id: "z1", type: "zoom" as const, start: 1, end: 4, scale: 1.5, motion: "instant" as const, x: 0.5, y: 0.5 };
    const { preview } = setupStage(panelDoc({ effects: [zoom] }), { selection: { kind: "effect", id: "z1" } });
    const topPct = parseFloat(screen.getByTestId("picture-area").style.top);
    const marker = screen.getByTestId("zoom-center-marker");
    expect(parseFloat(marker.style.top)).toBeCloseTo(topPct + (100 - topPct) / 2, 3);

    const areaPx = (640 * (100 - topPct)) / 100;
    drag(marker, [180, 300], [180, 300 + areaPx * 0.1]);
    expect(preview).toHaveBeenLastCalledWith({
      type: "updateZoom", id: "z1", patch: { x: 0.5, y: expect.closeTo(0.6, 4) },
    });
  });

  it("stacks the name label under the real height of a tall logo", () => {
    mockCanvas2d();
    stubImageSize(600, 900);
    const withLogo = (logo: Record<string, unknown>) =>
      panelDoc({ style: { ...panelDoc().style, logo: { enabled: true, anchor: "top-left", size: 160, opacity: 1, ...logo } } });
    const { container } = setupStage(withLogo({ asset_id: "asset-1" }));
    expect(screen.getByAltText("Logo klip")).toHaveAttribute("src", "/api/assets/asset-1/file");
    const box = labelGroup(container).querySelector('[data-name-part="box"]');
    const panelPx = (parseFloat(screen.getByTestId("picture-area").style.top) / 100) * 1920;
    // Logo margin 48, height 160 * 900 / 600 = 240, then the gap of the shared table.
    expect(Number(box?.getAttribute("y"))).toBeCloseTo(panelPx + 48 + 240 + NAME_TABLE.gap_px, 1);
  });

  it("hits the right person when dragging a split part under a title panel", () => {
    mockCanvas2d();
    const two = [{ x: 0.3, y: 0.45, zoom: 2, name: "Budi" }, { x: 0.7, y: 0.45, zoom: 2, name: "Rina" }];
    const doc = panelDoc({
      layout_segments: [
        { start: 0, end: 10, layout: "people_split", params: { people: two }, piece_index: 0, user_override: true },
      ],
    });
    const { canvas, preview } = setupStage(doc, { selection: { kind: "part", index: 0 } });
    // With panel height ~414/1920 -> 138px on 640px canvas, picture area spans 138..640; middle is ~389px.
    // y=260 is upper half (person 0), y=500 is lower half (person 1).
    drag(canvas, [180, 500], [216, 500]);
    expect(preview).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: "setSplitPerson", index: 0, person: 1 }),
    );
  });

  it("matches panel rendering in ClipSourcePlayer and 16:9 AspectTile", () => {
    mockCanvas2d();
    const doc = panelDoc();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const player = renderPlain(
      <QueryClientProvider client={qc}>
        <ClipSourcePlayer
          clipId="c1"
          projectId="p1"
          aspect="9:16"
          pieces={doc.pieces}
          projectRanges={null}
          hookText={doc.hook_text}
          hookStyle={resolveHookOverlayStyle(doc.style, undefined, canvasFor("9:16"))}
          layoutSegments={doc.layout_segments}
          subtitles={doc.subtitles}
          effectiveStyle={doc.style}
          durationSec={10}
        />
      </QueryClientProvider>,
    );
    expect(player.container.querySelector('[data-testid="title-panel-layer"]')).not.toBeNull();
    expect(player.container.querySelector(".clip-hook-overlay")).toBeNull();
    expect(player.getByText("Budi")).toBeInTheDocument();

    const tile = renderPlain(
      <AspectTile
        outputCanvas={canvasFor("16:9")}
        doc={doc}
        ctx={CTX}
        playerTime={1}
        effectiveStyle={doc.style}
        frameVideo={null}
        sourceSize={null}
        frameTick={0}
      />,
    );
    const svg = tile.container.querySelector('[data-testid="title-panel-layer"]');
    expect(svg).toHaveAttribute("viewBox", "0 0 1920 1080");
    expect(tile.container.querySelector(".clip-hook-overlay")).toBeNull();
  });

  it("uses each piece's own source size when a clip combines portrait and landscape sources", () => {
    mockCanvas2d();
    const doc = panelDoc({
      pieces: [
        { project_id: "p-wide", start: 0, end: 5 },
        { project_id: "p-tall", start: 0, end: 5 },
      ],
      layout_segments: [
        { start: 0, end: 5, layout: "face_crop", params: { x: 0.5, zoom: 1 }, piece_index: 0, user_override: true },
        { start: 5, end: 10, layout: "face_crop", params: { x: 0.5, zoom: 1 }, piece_index: 1, user_override: true },
      ],
    });
    const { container, seek } = setupStage(doc, { aspect: "9:16", videoSize: { videoWidth: 960, videoHeight: 540 } });
    expect(container.querySelector(".clip-source-backdrop")).toBeNull();
    act(() => seek(6));
    const video = container.querySelector("video");
    if (!video) throw new Error("missing video");
    loadFakeVideo(video, { videoWidth: 540, videoHeight: 960 });
    fireEvent.loadedMetadata(video);
    expect(container.querySelector(".clip-source-backdrop")).not.toBeNull();
  });
});
