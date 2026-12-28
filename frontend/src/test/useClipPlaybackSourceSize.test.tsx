import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useClipPlayback } from "../lib/useClipPlayback";

const PROXY_HD = { width: 854, height: 480 };

function mockProjects(sizes: Record<string, { width: number | null; height: number | null }>) {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const id = String(input).split("/").pop() ?? "";
    const size = sizes[id];
    return new Response(
      JSON.stringify({ project: { id, source_width: size?.width, source_height: size?.height }, ranges: [] }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  });
}

function renderPlayback(pieces: Array<{ project_id: string; start: number; end: number }>) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return renderHook(
    () => useClipPlayback({ clipId: "c1", projectId: "p1", pieces, projectRanges: [] }),
    { wrapper },
  );
}

function loadVideo(playback: ReturnType<typeof useClipPlayback>, size: { width: number; height: number }) {
  const video = document.createElement("video");
  Object.defineProperty(video, "videoWidth", { value: size.width });
  Object.defineProperty(video, "videoHeight", { value: size.height });
  Object.assign(playback.videoRef, { current: video });
  act(() => playback.videoProps.onLoadedMetadata());
}

describe("useClipPlayback source size", () => {
  afterEach(() => vi.restoreAllMocks());

  it("reports the project's original source size while a 480p proxy plays", async () => {
    mockProjects({ p1: { width: 1280, height: 720 } });
    const { result } = renderPlayback([{ project_id: "p1", start: 0, end: 20 }]);
    loadVideo(result.current, PROXY_HD);
    await waitFor(() => expect(result.current.sourceSize).toEqual({ width: 1280, height: 720 }));
  });

  it("uses the project of the piece on screen in a compilation", async () => {
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
    mockProjects({ p1: { width: 1920, height: 1080 }, p2: { width: 1280, height: 720 } });
    const { result } = renderPlayback([
      { project_id: "p1", start: 0, end: 10 },
      { project_id: "p2", start: 0, end: 10 },
    ]);
    loadVideo(result.current, PROXY_HD);
    await waitFor(() => expect(result.current.sourceSize).toEqual({ width: 1920, height: 1080 }));
    act(() => result.current.seek(15));
    loadVideo(result.current, PROXY_HD);
    await waitFor(() => expect(result.current.sourceSize).toEqual({ width: 1280, height: 720 }));
  });
});
