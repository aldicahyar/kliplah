import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ClipSourcePlayer, type ClipSourcePlayerProps } from "../components/ClipSourcePlayer";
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
});
