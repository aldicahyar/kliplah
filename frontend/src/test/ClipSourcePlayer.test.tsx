import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ClipWithStyleOut } from "../api/clips";
import { ClipSourcePlayer, type ClipSourcePlayerProps } from "../components/ClipSourcePlayer";
import { CAPTION_MAX_WIDTH, textWidth } from "../editor/captionLayout";
import { canvasFor, DEFAULT_CANVAS } from "../editor/canvas";
import { sourceBox } from "../lib/framing";
import { hookMaxWidth, wrapText } from "../lib/wrapText";
import { resolveHookOverlayStyle } from "../lib/clipPreview";
import { PLAYER_PREFS_KEY } from "../lib/playerPrefs";

function renderPlayer(overrides: Partial<ClipSourcePlayerProps> = {}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const props: ClipSourcePlayerProps = {
    clipId: "clip-1",
    projectId: "proj-a",
    pieces: [
      { project_id: "proj-a", start: 10, end: 20 },
      { project_id: "proj-b", start: 100, end: 110 },
    ],
    projectRanges: null,
    hookText: "Hook uji coba",
    hookStyle: resolveHookOverlayStyle(null, { hook: { duration: 3 } }),
    durationSec: 20,
    playerCommand: null,
    onClose: vi.fn(),
    ...overrides,
  };
  const view = render(
    <QueryClientProvider client={queryClient}>
      <ClipSourcePlayer {...props} />
    </QueryClientProvider>,
  );
  return {
    ...view,
    rerenderWith: (next: Partial<ClipSourcePlayerProps>) =>
      view.rerender(
        <QueryClientProvider client={queryClient}>
          <ClipSourcePlayer {...props} {...next} />
        </QueryClientProvider>,
      ),
  };
}

function firePointer(
  el: Element,
  type: "pointerdown" | "pointermove" | "pointerup" | "pointercancel" | "lostpointercapture",
  init: { pointerId: number; clientX?: number; clientY?: number },
) {
  const ev = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: init.clientX ?? 0,
    clientY: init.clientY ?? 0,
  });
  Object.defineProperty(ev, "pointerId", { value: init.pointerId });
  act(() => {
    el.dispatchEvent(ev);
  });
}

describe("ClipSourcePlayer", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/transcript")) {
        return Promise.resolve(
          new Response(JSON.stringify({ language: "id", duration: 200, sentences: [] }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
        );
      }
      if (url.includes("/burned-subtitles")) {
        return Promise.resolve(
          new Response(JSON.stringify({ detected: false }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
        );
      }
      return Promise.resolve(new Response("{}", { status: 200 }));
    });
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it("seekBy +5 moves within and across pieces", () => {
    const { container, rerenderWith } = renderPlayer();
    const video = container.querySelector("video") as HTMLVideoElement;
    expect(video.getAttribute("src")).toBe("/api/projects/proj-a/proxy");
    fireEvent.loadedMetadata(video);

    video.currentTime = 12;
    fireEvent.timeUpdate(video);

    rerenderWith({ playerCommand: { seq: 1, kind: "seekBy", deltaSec: 5 } });
    expect(video.currentTime).toBe(17);

    rerenderWith({ playerCommand: { seq: 2, kind: "seekBy", deltaSec: 5 } });
    expect(video.getAttribute("src")).toBe("/api/projects/proj-b/proxy");
    fireEvent.loadedMetadata(video);
    expect(video.currentTime).toBe(102);
  });

  it("seekBy -5 clamps at the clip start", () => {
    const { container, rerenderWith } = renderPlayer();
    const video = container.querySelector("video") as HTMLVideoElement;
    fireEvent.loadedMetadata(video);

    video.currentTime = 11;
    fireEvent.timeUpdate(video);

    rerenderWith({ playerCommand: { seq: 1, kind: "seekBy", deltaSec: -5 } });
    expect(video.currentTime).toBe(10);
  });

  it("toggleLoop restarts at the end instead of ending", () => {
    const { container, rerenderWith } = renderPlayer();
    const video = container.querySelector("video") as HTMLVideoElement;
    fireEvent.loadedMetadata(video);

    // Move to second piece
    rerenderWith({ playerCommand: { seq: 1, kind: "seekBy", deltaSec: 15 } });
    fireEvent.loadedMetadata(video);
    expect(video.getAttribute("src")).toBe("/api/projects/proj-b/proxy");

    // Enable loop via command
    rerenderWith({ playerCommand: { seq: 2, kind: "toggleLoop" } });
    expect(screen.getByRole("button", { name: "Ulang" })).toHaveAttribute("aria-pressed", "true");

    video.currentTime = 110;
    fireEvent.timeUpdate(video);

    expect(video.getAttribute("src")).toBe("/api/projects/proj-a/proxy");
    fireEvent.loadedMetadata(video);
    expect(video.currentTime).toBe(10);
    expect(screen.queryByRole("button", { name: "Putar ulang" })).not.toBeInTheDocument();

    // Disable loop and reach the end again
    fireEvent.click(screen.getByRole("button", { name: "Ulang" }));
    expect(screen.getByRole("button", { name: "Ulang" })).toHaveAttribute("aria-pressed", "false");
    rerenderWith({ playerCommand: { seq: 3, kind: "seekBy", deltaSec: 15 } });
    fireEvent.loadedMetadata(video);
    video.currentTime = 110;
    fireEvent.timeUpdate(video);
    expect(screen.getByRole("button", { name: "Putar ulang" })).toBeInTheDocument();
  });

  it("applies and remembers rate and volume", () => {
    const { container, rerenderWith, unmount } = renderPlayer();
    const video = container.querySelector("video") as HTMLVideoElement;
    fireEvent.loadedMetadata(video);

    fireEvent.click(screen.getByRole("button", { name: "1,5x" }));
    expect(video.playbackRate).toBe(1.5);
    expect(JSON.parse(localStorage.getItem(PLAYER_PREFS_KEY) ?? "{}").rate).toBe(1.5);

    // Cross into piece B and ensure playbackRate persists on loadedMetadata
    rerenderWith({ playerCommand: { seq: 1, kind: "seekBy", deltaSec: 15 } });
    fireEvent.loadedMetadata(video);
    expect(video.playbackRate).toBe(1.5);

    unmount();

    localStorage.setItem(
      PLAYER_PREFS_KEY,
      JSON.stringify({ volume: 0.3, muted: true, rate: 2 }),
    );
    const second = renderPlayer();
    const video2 = second.container.querySelector("video") as HTMLVideoElement;
    fireEvent.loadedMetadata(video2);
    expect(video2.volume).toBeCloseTo(0.3);
    expect(video2.muted).toBe(true);
    expect(video2.playbackRate).toBe(2);
  });

  it("hides the hook overlay after its duration", () => {
    const { container } = renderPlayer();
    const video = container.querySelector("video") as HTMLVideoElement;
    fireEvent.loadedMetadata(video);

    expect(screen.getByText("Hook tampil 3 detik pertama")).toBeInTheDocument();

    video.currentTime = 12;
    fireEvent.timeUpdate(video);
    expect(container.querySelector(".clip-hook-overlay")).toBeInTheDocument();

    video.currentTime = 13.5;
    fireEvent.timeUpdate(video);
    expect(container.querySelector(".clip-hook-overlay")).not.toBeInTheDocument();
  });

  it("shows output time", () => {
    const { container } = renderPlayer();
    const video = container.querySelector("video") as HTMLVideoElement;
    fireEvent.loadedMetadata(video);

    video.currentTime = 12;
    fireEvent.timeUpdate(video);
    expect(screen.getByText("00:02 / 00:20")).toBeInTheDocument();
  });

  it("uses effectiveStyle for subtitle position when provided", () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <QueryClientProvider client={qc}>
        <ClipSourcePlayer
          clipId="clip-1"
          projectId="proj-1"
          pieces={[{ project_id: "proj-1", start: 10, end: 30 }]}
          projectRanges={null}
          hookText="Hook"
          hookStyle={{
            enabled: true,
            color: "#FFFFFF",
            outlineColor: "#000000",
            outlineWidthPx: 2,
            topPct: 14,
            durationSec: 3,
            markColor: null,
          }}
          subtitles={[{ id: 0, start: 0, end: 5, text: "Subtitel tengah" }]}
          effectiveStyle={{
            font_family: "Geist",
            subtitle: {
              enabled: true,
              mode: "line",
              size: 96,
              color: "#FFFFFF",
              outline_color: "#000000",
              outline_width: 6,
              highlight_color: "#FFE14D",
              uppercase: false,
              position: { anchor: "top", offset_y: 192 },
              box: { enabled: false, color: "#000000", opacity: 0.65, padding: 14 },
            },
            hook: {
              enabled: false,
              duration: 3,
              size: 84,
              color: "#FFFFFF",
              outline_color: "#000000",
              outline_width: 7,
              position: { anchor: "top", offset_y: 260 },
              box: { enabled: false, color: "#000000", opacity: 0.65, padding: 14 },
            },
          }}
          onClose={vi.fn()}
        />
      </QueryClientProvider>,
    );

    const subEl = container.querySelector(".clip-subtitle-overlay") as HTMLElement;
    expect(subEl).toBeInTheDocument();
    expect(subEl.style.top).toBe("10%");
  });

  it("draws the subtitle box around the text, not across the screen", () => {
    const { container } = renderPlayer({
      subtitles: [{ id: 0, start: 0, end: 5, text: "Pendek" }],
      effectiveStyle: { subtitle: { box: { enabled: true, color: "#000000", opacity: 1, padding: 14 } } },
    });
    const sub = container.querySelector<HTMLElement>(".clip-subtitle-overlay");
    expect(sub?.style.backgroundColor).toBe("");
    const g = container.querySelector("svg.editor-text-box-layer g");
    const tx = Number(g?.getAttribute("transform")?.match(/translate\(([-0-9.]+)/)?.[1] ?? "0");
    expect(tx).toBeGreaterThan(0);
  });

  it("layout buttons build segments from the latest clip and are disabled with layoutDisabled", async () => {
    const saveLayoutVia = vi.fn(async (build: (latest: ClipWithStyleOut) => unknown[] | null) => build(latestClip));
    const latestClip = {
      project_id: "proj-a",
      pieces: [{ project_id: "proj-a", start: 0, end: 7 }],
      layout_segments: [{ start: 0, end: 7, layout: "face_crop", params: {}, piece_index: 0 }],
      auto_layout_segments: [],
    } as unknown as ClipWithStyleOut;
    const { rerenderWith } = renderPlayer({ saveLayoutVia });

    fireEvent.click(screen.getByRole("button", { name: "Penuh" }));
    await act(async () => {});
    expect(saveLayoutVia).toHaveBeenCalledTimes(1);
    const built = await saveLayoutVia.mock.results[0].value;
    expect(built).toEqual([{ start: 0, end: 7, layout: "fit_blur", params: {}, piece_index: 0, user_override: true }]);

    rerenderWith({ saveLayoutVia, layoutDisabled: true });
    expect(screen.getByRole("button", { name: "Penuh" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Wajah" })).toBeDisabled();
  });

  it("layout buttons keep person names and their times from the latest clip", async () => {
    const person = { name: "Budi", role: "Host" };
    const named = { start: 2, end: 5, layout: "face_crop", params: {}, piece_index: 0, person };
    const latestClip = {
      project_id: "proj-a",
      pieces: [{ project_id: "proj-a", start: 0, end: 7 }],
      layout_segments: [
        { start: 0, end: 2, layout: "face_crop", params: {}, piece_index: 0 },
        named,
        { start: 5, end: 7, layout: "face_crop", params: {}, piece_index: 0 },
      ],
      auto_layout_segments: [{ start: 0, end: 7, layout: "fit_blur", params: {}, piece_index: 0 }],
    } as unknown as ClipWithStyleOut;
    const saveLayoutVia = vi.fn(async (build: (latest: ClipWithStyleOut) => unknown[] | null) => build(latestClip));
    renderPlayer({
      saveLayoutVia,
      layoutSegments: [{ ...named, user_override: true }],
      autoLayoutSegments: latestClip.auto_layout_segments,
    });

    for (const button of [screen.getByRole("button", { name: "Penuh" }), screen.getByRole("button", { name: /otomatis/i })]) {
      fireEvent.click(button);
      await act(async () => {});
      const built = await saveLayoutVia.mock.results[saveLayoutVia.mock.results.length - 1].value;
      expect(built).toEqual([
        expect.objectContaining({ start: 0, end: 2, layout: "fit_blur" }),
        expect.objectContaining({ start: 2, end: 5, layout: "fit_blur", person }),
        expect.objectContaining({ start: 5, end: 7, layout: "fit_blur" }),
      ]);
      expect(built?.[0]).not.toHaveProperty("person");
    }
  });

  it("fit_blur applies y and scale via sourceBox", () => {
    const { container } = renderPlayer({
      layoutSegments: [{ start: 0, end: 10, layout: "fit_blur", params: { y: -0.2, scale: 1.2 } }],
    });
    const video = container.querySelector("video.clip-source-video") as HTMLVideoElement;
    Object.defineProperty(video, "videoWidth", { value: 1920, configurable: true });
    Object.defineProperty(video, "videoHeight", { value: 1080, configurable: true });
    fireEvent.loadedMetadata(video);
    const box = sourceBox("fit_blur", { y: -0.2, scale: 1.2 }, { width: 1920, height: 1080 }, DEFAULT_CANVAS);
    expect(video.style.objectFit).toBe("fill");
    expect(parseFloat(video.style.width)).toBeCloseTo((box.width / DEFAULT_CANVAS.width) * 100, 3);
    expect(parseFloat(video.style.top)).toBeCloseTo((box.y / DEFAULT_CANVAS.height) * 100, 3);
  });

  it("facecam layout shows approximate note", () => {
    renderPlayer({
      layoutSegments: [{ start: 0, end: 10, layout: "facecam_gameplay", params: { split: 0.34, game_x: 0.5 } }],
    });
    expect(
      screen.getByText("Pratinjau kira-kira; susunan facecam terlihat setelah render."),
    ).toBeInTheDocument();
  });

  it("label visible only within its time", () => {
    renderPlayer({
      overlays: [
        { id: "l1", type: "label", start: 0, end: 3, x: 0.5, y: 0.35, rotation: 0, text: "Tampil awal", style: {} },
        { id: "l2", type: "label", start: 5, end: 8, x: 0.5, y: 0.5, rotation: 0, text: "Tampil nanti", style: {} },
      ],
    });
    expect(screen.getByText("Tampil awal")).toBeInTheDocument();
    expect(screen.queryByText("Tampil nanti")).not.toBeInTheDocument();
  });

  it("fit_solid without params applies default -15% vertical offset matching render", () => {
    const { container } = renderPlayer({
      layoutSegments: [{ start: 0, end: 10, layout: "fit_solid", params: {} }],
    });
    const video = container.querySelector("video.clip-source-video") as HTMLVideoElement;
    Object.defineProperty(video, "videoWidth", { value: 1920, configurable: true });
    Object.defineProperty(video, "videoHeight", { value: 1080, configurable: true });
    fireEvent.loadedMetadata(video);
    const box = sourceBox("fit_solid", {}, { width: 1920, height: 1080 }, DEFAULT_CANVAS);
    expect(video.style.objectFit).toBe("fill");
    expect(parseFloat(video.style.top)).toBeCloseTo((box.y / DEFAULT_CANVAS.height) * 100, 3);
  });

  it("V20b: renders 16:9 aspect heading, frame ratio, sourceBox video, subtitle margin, and hook wrap", () => {
    const wide = canvasFor("16:9");
    const hookText = "Satu kalimat hook yang cukup panjang untuk menguji pembungkusan baris";
    const { container } = renderPlayer({
      aspect: "16:9",
      hookText,
      layoutSegments: [{ start: 0, end: 10, layout: "face_crop", params: { x: 0.5, zoom: 2 } }],
      subtitles: [{ id: 1, start: 0, end: 5, text: "Baris uji" }],
      effectiveStyle: {
        font: { family: "Poppins" },
        hook: { enabled: true, duration_sec: 5, size: 72, color: "#FFFFFF" },
        subtitle: { enabled: true, size: 72, color: "#FFFFFF", position: { anchor: "bottom", offset_y: 420 } },
      },
    });
    expect(screen.getByText("Pratinjau 16:9: perkiraan hasil akhir")).toBeInTheDocument();
    const wrap = container.querySelector(".clip-source-video-wrap") as HTMLElement;
    expect(wrap.style.aspectRatio).toBe("1920 / 1080");

    const video = container.querySelector("video.clip-source-video") as HTMLVideoElement;
    Object.defineProperty(video, "videoWidth", { value: 1920, configurable: true });
    Object.defineProperty(video, "videoHeight", { value: 1080, configurable: true });
    fireEvent.loadedMetadata(video);
    const expectedBox = sourceBox("face_crop", { x: 0.5, zoom: 2 }, { width: 1920, height: 1080 }, wide);
    expect(parseFloat(video.style.left)).toBeCloseTo((expectedBox.x / wide.width) * 100, 3);
    expect(parseFloat(video.style.width)).toBeCloseTo((expectedBox.width / wide.width) * 100, 3);

    const sub = screen.getByTestId("clip-subtitle-overlay");
    expect(parseFloat(sub.style.bottom)).toBeCloseTo((236 / 1080) * 100, 2);

    const hookEl = container.querySelector(".clip-hook-overlay") as HTMLElement;
    const expectedHook = wrapText(hookText, hookMaxWidth(72, wide));
    expect(hookEl.textContent).toBe(expectedHook);
  });

  it("arrow key moves selected label 1% and shift arrow moves 5% with debounce flag", () => {
    const onOverlayMove = vi.fn();
    renderPlayer({
      overlays: [
        { id: "l1", type: "label", start: 0, end: 5, x: 0.5, y: 0.35, rotation: 0, text: "Label geser", style: {} },
      ],
      selectedOverlayId: "l1",
      onOverlayMove,
    });
    const labelEl = screen.getByRole("button", { name: /Label geser/ });
    labelEl.focus();
    fireEvent.keyDown(labelEl, { key: "ArrowRight" });
    expect(onOverlayMove).toHaveBeenCalledWith("l1", 0.01, 0, false, { debounce: true, delta: true });

    fireEvent.keyDown(labelEl, { key: "ArrowUp", shiftKey: true });
    expect(onOverlayMove).toHaveBeenCalledWith("l1", 0, -0.05, false, { debounce: true, delta: true });
  });

  it("click without movement focuses label and does not call onOverlayMove", () => {
    const onOverlayMove = vi.fn();
    const { container } = renderPlayer({
      overlays: [
        { id: "l1", type: "label", start: 0, end: 5, x: 0.5, y: 0.35, rotation: 0, text: "Label klik", style: {} },
      ],
      selectedOverlayId: "l1",
      onOverlayMove,
    });
    const wrap = container.querySelector(".clip-source-video-wrap") as HTMLElement;
    vi.spyOn(wrap, "getBoundingClientRect").mockReturnValue({
      left: 0,
      top: 0,
      width: 100,
      height: 200,
      right: 100,
      bottom: 200,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    const labelEl = screen.getByRole("button", { name: /Label klik/ });
    firePointer(labelEl, "pointerdown", { pointerId: 1, clientX: 52, clientY: 72 });
    expect(document.activeElement).toBe(labelEl);
    firePointer(labelEl, "pointerup", { pointerId: 1, clientX: 52, clientY: 72 });
    expect(onOverlayMove).not.toHaveBeenCalled();
  });

  it("drag uses delta from pointerdown and calls onOverlayMove with final=true once on pointerup", () => {
    const onOverlayMove = vi.fn();
    const { container } = renderPlayer({
      overlays: [
        { id: "l1", type: "label", start: 0, end: 5, x: 0.5, y: 0.35, rotation: 0, text: "Label seret", style: {} },
      ],
      selectedOverlayId: "l1",
      onOverlayMove,
    });
    const wrap = container.querySelector(".clip-source-video-wrap") as HTMLElement;
    vi.spyOn(wrap, "getBoundingClientRect").mockReturnValue({
      left: 0,
      top: 0,
      width: 100,
      height: 200,
      right: 100,
      bottom: 200,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    const labelEl = screen.getByRole("button", { name: /Label seret/ });
    firePointer(labelEl, "pointerdown", { pointerId: 1, clientX: 55, clientY: 80 });
    firePointer(labelEl, "pointermove", { pointerId: 1, clientX: 65, clientY: 100 });
    firePointer(labelEl, "pointermove", { pointerId: 1, clientX: 75, clientY: 120 });
    expect(onOverlayMove).toHaveBeenNthCalledWith(1, "l1", 0.6, 0.45, false);
    expect(onOverlayMove).toHaveBeenNthCalledWith(2, "l1", 0.7, 0.55, false);
    firePointer(labelEl, "pointerup", { pointerId: 1, clientX: 75, clientY: 120 });
    expect(onOverlayMove).toHaveBeenCalledTimes(3);
    expect(onOverlayMove).toHaveBeenNthCalledWith(3, "l1", 0.7, 0.55, true);
  });

  it("pointercancel and lostpointercapture end drag without calling final=true", () => {
    const onOverlayMove = vi.fn();
    const { container } = renderPlayer({
      overlays: [
        { id: "l1", type: "label", start: 0, end: 5, x: 0.5, y: 0.35, rotation: 0, text: "Label batal", style: {} },
      ],
      selectedOverlayId: "l1",
      onOverlayMove,
    });
    const wrap = container.querySelector(".clip-source-video-wrap") as HTMLElement;
    vi.spyOn(wrap, "getBoundingClientRect").mockReturnValue({
      left: 0,
      top: 0,
      width: 100,
      height: 200,
      right: 100,
      bottom: 200,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    const labelEl = screen.getByRole("button", { name: /Label batal/ });
    firePointer(labelEl, "pointerdown", { pointerId: 1, clientX: 50, clientY: 70 });
    firePointer(labelEl, "pointermove", { pointerId: 1, clientX: 60, clientY: 90 });
    firePointer(labelEl, "pointercancel", { pointerId: 1 });
    firePointer(labelEl, "pointerup", { pointerId: 1, clientX: 60, clientY: 90 });
    expect(onOverlayMove).toHaveBeenCalledTimes(2);
    expect(onOverlayMove).toHaveBeenNthCalledWith(1, "l1", 0.6, 0.45, false);
    expect(onOverlayMove).toHaveBeenNthCalledWith(2, "l1", 0.5, 0.35, false);

    onOverlayMove.mockClear();
    firePointer(labelEl, "pointerdown", { pointerId: 2, clientX: 50, clientY: 70 });
    firePointer(labelEl, "pointermove", { pointerId: 2, clientX: 60, clientY: 90 });
    firePointer(labelEl, "lostpointercapture", { pointerId: 2 });
    firePointer(labelEl, "pointerup", { pointerId: 2, clientX: 60, clientY: 90 });
    expect(onOverlayMove).toHaveBeenCalledTimes(2);
    expect(onOverlayMove).toHaveBeenNthCalledWith(1, "l1", 0.6, 0.45, false);
    expect(onOverlayMove).toHaveBeenNthCalledWith(2, "l1", 0.5, 0.35, false);
  });

  it("logo rendered at chosen anchor", () => {
    renderPlayer({
      logo: { url: "/api/assets/abc/file", anchor: "bottom-left", size: 160, opacity: 0.6 },
    });
    const img = screen.getByRole("img", { name: "Logo klip" }) as HTMLImageElement;
    expect(img).toHaveAttribute("src", "/api/assets/abc/file");
    expect(img.style.bottom).toBe("2.5%");
    expect(img.style.opacity).toBe("0.6");
  });

  it("no overlays prop keeps old markup", () => {
    const { container } = renderPlayer();
    expect(container.querySelector(".clip-label-overlay")).not.toBeInTheDocument();
    expect(container.querySelector(".clip-logo-overlay")).not.toBeInTheDocument();
  });

  it("renders source label statically inside its timing window and hides it outside", () => {
    const { container } = renderPlayer({
      sourceLabelText: "YT: Budi",
      effectiveStyle: {
        source_label: {
          timing: "start",
          animation: { in: "pop", out: "fade" },
        },
      },
    });
    const video = container.querySelector("video");
    expect(video).toBeInstanceOf(HTMLVideoElement);
    if (!(video instanceof HTMLVideoElement)) return;
    fireEvent.loadedMetadata(video);

    const shown = container.querySelector(".stage-source-label");
    expect(shown).toHaveTextContent("YT: Budi");
    const animInner = shown?.querySelector<HTMLElement>(".editor-anim-inner");
    expect(animInner).not.toBeNull();
    expect(animInner?.style.opacity).toBe("");
    expect(animInner?.style.transform).toBe("");

    video.currentTime = 13.5;
    fireEvent.timeUpdate(video);
    expect(container.querySelector(".stage-source-label")).toBeNull();
  });

  it("sets line-height to ASS size / 1920 * 100 cqh on hook, subtitle, and label for Montserrat and Anton", () => {
    for (const family of ["Montserrat ExtraBold", "Anton"]) {
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const { container, unmount } = render(
        <QueryClientProvider client={qc}>
          <ClipSourcePlayer
            clipId="clip-1"
            projectId="proj-1"
            pieces={[{ project_id: "proj-1", start: 10, end: 30 }]}
            projectRanges={null}
            hookText="Hook"
            hookStyle={{
              enabled: true,
              color: "#FFFFFF",
              outlineColor: "#000000",
              outlineWidthPx: 2,
              topPct: 14,
              durationSec: 3,
              markColor: null,
            }}
            subtitles={[{ id: 0, start: 0, end: 5, text: "Subtitel uji" }]}
            overlays={[
              {
                id: "lbl-1",
                type: "label",
                text: "Teks baru",
                start: 0,
                end: 3,
                x: 0.5,
                y: 0.35,
                rotation: 0,
                style: {
                  size: 52,
                  color: "#FFFFFF",
                  box: { enabled: true, color: "#000000", opacity: 0.75, padding: 16 },
                },
              },
            ]}
            effectiveStyle={{
              font_family: family,
              subtitle: {
                enabled: true,
                mode: "line",
                size: 104,
                color: "#FFFFFF",
                outline_color: "#000000",
                outline_width: 6,
                highlight_color: "#FFE14D",
                uppercase: false,
                position: { anchor: "bottom", offset_y: 420 },
                box: { enabled: false, color: "#000000", opacity: 0.65, padding: 14 },
              },
              hook: {
                enabled: true,
                duration: 3,
                size: 96,
                color: "#FFFFFF",
                outline_color: "#000000",
                outline_width: 7,
                position: { anchor: "top", offset_y: 260 },
                box: { enabled: false, color: "#000000", opacity: 0.65, padding: 14 },
              },
            }}
            onClose={vi.fn()}
          />
        </QueryClientProvider>,
      );

      const hookEl = container.querySelector(".clip-hook-overlay") as HTMLElement;
      const subEl = container.querySelector(".clip-subtitle-overlay") as HTMLElement;
      const lblEl = container.querySelector(".clip-label-overlay") as HTMLElement;
      const reactStyle = (el: HTMLElement) =>
        (Object.entries(el).find(([k]) => k.startsWith("__reactProps$"))?.[1] as
          | { style?: Record<string, string> }
          | undefined)?.style;

      expect(reactStyle(hookEl)?.lineHeight).toBe(`${(96 / 1920) * 100}cqh`);
      expect(reactStyle(subEl)?.lineHeight).toBe(`${(104 / 1920) * 100}cqh`);
      expect(reactStyle(lblEl)?.lineHeight).toBe(`${(52 / 1920) * 100}cqh`);
      expect(lblEl.style.transform).toContain("translate(-50%, -50%)");
      expect(lblEl.querySelector("svg.editor-text-box-layer path")).not.toBeNull();
      unmount();
    }
  });

  it("review player draws vector box", () => {
    const { container } = renderPlayer({
      effectiveStyle: {
        font_family: "Montserrat ExtraBold",
        subtitle: {
          enabled: true,
          mode: "line",
          size: 104,
          color: "#FFFFFF",
          outline_width: 0,
          position: { anchor: "bottom", offset_y: 420 },
          box: { enabled: true, color: "#000000", opacity: 0.55, padding: 16, radius: 20, width: "text", filled: true, outline_width: 4 },
        },
        hook: {
          enabled: true,
          duration: 3,
          size: 96,
          color: "#FFFFFF",
          outline_width: 0,
          position: { anchor: "top", offset_y: 260 },
          box: { enabled: true, color: "#D7261E", opacity: 1.0, padding: 16, radius: 0, width: "full", filled: true, outline_width: 4 },
        },
      },
      subtitles: [{ id: 1, start: 0, end: 5, text: "halo dunia" }],
    });
    const subEl = container.querySelector(".clip-subtitle-overlay") as HTMLElement;
    expect(subEl.style.backgroundColor).toBe("");
    const paths = container.querySelectorAll("svg.editor-text-box-layer path");
    expect(paths.length).toBeGreaterThanOrEqual(2);
    expect(Array.from(paths).some((p) => p.getAttribute("fill-opacity") === "0.55")).toBe(true);
  });

  it("review player wraps boxed Japanese subtitle into rows", () => {
    const { container } = renderPlayer({
      captionLanguages: { source: "id", target: "ja" },
      effectiveStyle: {
        font_family: "Noto Sans JP",
        subtitle: {
          enabled: true,
          size: 72,
          uppercase: false,
          position: { anchor: "bottom", offset_y: 420 },
          box: { enabled: true, color: "#000000", opacity: 1, padding: 16 },
        },
        hook: { enabled: false },
      },
      subtitles: [
        {
          id: 1,
          start: 0,
          end: 5,
          source: "translated",
          text: "今日はとても天気がいいので公園へ散歩に行きましょうと言いました",
        },
      ],
    });
    const rows = Array.from(container.querySelectorAll("[data-boxed-row]"));
    expect(rows.length).toBeGreaterThan(1);
    for (const row of rows) {
      expect(textWidth(row.textContent ?? "", "Noto Sans JP", 72)).toBeLessThanOrEqual(CAPTION_MAX_WIDTH);
    }
  });

  describe("caption language mode", () => {
    const LINE = {
      id: 1,
      start: 0,
      end: 5,
      source: "translated",
      text: "halo dunia semua",
      text_original: "hello whole world",
    };
    const BOX = { enabled: true, color: "#000000", opacity: 0.55, padding: 16 };
    const LOOKS: [string, Record<string, unknown>][] = [
      ["plain", {}],
      ["boxed", { box: BOX }],
      ["emphasized", { mode: "highlight_word", highlight_scale: 1.4 }],
      ["boxed and emphasized", { mode: "highlight_word", highlight_scale: 1.4, box: BOX }],
    ];

    function renderCaption(
      subtitle: Record<string, unknown>,
      line: Record<string, unknown> = LINE,
      captionLanguages = { source: "en", target: "id" },
    ) {
      const { container } = renderPlayer({
        captionLanguages,
        effectiveStyle: {
          font_family: "Montserrat ExtraBold",
          subtitle: { size: 104, position: { anchor: "bottom", offset_y: 420 }, ...subtitle },
          hook: { enabled: false },
        },
        subtitles: [line],
      });
      return { container, caption: screen.getByTestId("clip-subtitle-overlay") };
    }

    // Placed words have no space between them in the markup.
    const lettersOf = (el: Element | null) => (el?.textContent ?? "").replace(/\s/g, "");

    it.each(LOOKS)("bilingual shows the original above the translation: %s", (_look, subtitle) => {
      const { caption } = renderCaption({ ...subtitle, language_mode: "bilingual" });
      expect(lettersOf(caption.querySelector(".editor-caption-original"))).toBe("hellowholeworld");
      expect(lettersOf(caption)).toBe("hellowholeworldhaloduniasemua");
    });

    it.each(LOOKS)("original replaces the translation: %s", (_look, subtitle) => {
      const { caption } = renderCaption({ ...subtitle, language_mode: "original" });
      expect(lettersOf(caption)).toBe("hellowholeworld");
    });

    it.each(LOOKS)("target shows only the translation: %s", (_look, subtitle) => {
      const { caption } = renderCaption({ ...subtitle, language_mode: "target" });
      expect(lettersOf(caption)).toBe("haloduniasemua");
    });

    it.each(["bilingual", "original"])("%s falls back to the text of a line without original", (language_mode) => {
      const { caption } = renderCaption({ language_mode }, { ...LINE, text_original: null });
      expect(lettersOf(caption)).toBe("haloduniasemua");
    });

    it("bilingual box also covers the original row", () => {
      const { container } = renderCaption({ box: BOX, language_mode: "bilingual" });
      const path = container.querySelector("svg.editor-text-box-layer path")?.getAttribute("d") ?? "";
      expect(path.match(/M/gi)).toHaveLength(2);
    });

    it("original text wraps by the rules of the source language", () => {
      const { container } = renderCaption(
        { box: BOX, language_mode: "original" },
        { ...LINE, text_original: "今日はとても天気がいいので公園へ散歩に行きましょうと言いました" },
        { source: "ja", target: "id" },
      );
      expect(container.querySelectorAll("[data-boxed-row]").length).toBeGreaterThan(1);
    });

    it.each([
      ["none", ""],
      ["word", "absolute"],
    ])("places the original like the render when the animation is %s", (animationMode, position) => {
      const { caption } = renderCaption({ language_mode: "bilingual", animation: { mode: animationMode, type: "pop" } });
      expect(caption.querySelector<HTMLElement>(".editor-caption-original")?.style.position).toBe(position);
    });

    // A translated line can keep exact word times, but the render never uses them for coloring.
    it.each(LOOKS.slice(0, 2))("target caption of a translated line keeps one color: %s", (_look, subtitle) => {
      const words = LINE.text.split(" ").map((w, i) => ({ w, start: i, end: i + 1 }));
      const { caption } = renderCaption({ mode: "highlight_word", highlight_color: "#FFE14D", ...subtitle }, { ...LINE, words });
      expect(lettersOf(caption)).toBe("haloduniasemua");
      expect([...caption.querySelectorAll("span")].some((el) => el.style.color)).toBe(false);
    });

    it.each(LOOKS.slice(0, 2))("animated target caption colors the word of a translated line: %s", (_look, subtitle) => {
      const animation = { mode: "word", type: "pop" };
      const { caption } = renderCaption({ mode: "highlight_word", highlight_color: "#FFE14D", animation, ...subtitle });
      expect([...caption.querySelectorAll("span")].filter((el) => el.style.color)).toHaveLength(1);
    });

    // The render has no word times for these modes, so only an animated caption colors the spoken word.
    it.each([
      ["bilingual", "none", false],
      ["original", "none", false],
      ["bilingual", "active", true],
    ])("%s caption with animation %s colors the spoken word: %s", (language_mode, animationMode, colored) => {
      const { caption } = renderCaption({
        mode: "highlight_word",
        highlight_color: "#FFE14D",
        language_mode,
        animation: { mode: animationMode, type: "pop" },
      });
      expect(lettersOf(caption)).toContain("hellowholeworld");
      const colors = [...caption.querySelectorAll<HTMLElement>("[data-word-index]")].map((el) => el.style.color);
      expect(colors.some(Boolean)).toBe(colored);
    });
  });
});
