import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useVoiceLoudness, type ClipWithStyleOut } from "../api/clips";
import { useClipPlayback } from "../lib/useClipPlayback";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("keepMomentOnTrim on clips built from several videos", () => {
  it("trim on a two-source clip keeps the playhead in its own piece", () => {
    const piecesFrom = (firstStart: number) => [
      { project_id: "a", start: firstStart, end: 110 },
      { project_id: "b", start: 100, end: 110 },
    ];
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200 })));
    const client = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const { result, rerender } = renderHook(
      ({ pieces }) =>
        useClipPlayback({
          clipId: "c1",
          projectId: "a",
          pieces,
          projectRanges: null,
          keepMomentOnTrim: true,
        }),
      { initialProps: { pieces: piecesFrom(100) }, wrapper },
    );
    const video = document.createElement("video");
    Object.assign(result.current.videoRef, { current: video });
    act(() => result.current.seek(15));
    video.setAttribute("src", result.current.segments[1].src);
    act(() => result.current.videoProps.onLoadedMetadata());
    expect(result.current.segmentIndex).toBe(1);
    expect(video.currentTime).toBe(105);

    rerender({ pieces: piecesFrom(102) });

    expect(result.current.segmentIndex).toBe(1);
    expect(result.current.outTime).toBeCloseTo(13, 3);
  });
});

describe("useVoiceLoudness while measuring", () => {
  function clipWith(id: string, start: number): ClipWithStyleOut {
    const partial: Partial<ClipWithStyleOut> = {
      id,
      project_id: "a",
      pieces: [{ project_id: "a", start, end: 30 }],
    };
    return partial as ClipWithStyleOut;
  }

  async function renderMeasured() {
    // First measurement answers at once; every later one stays pending.
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ lufs: -9.1, gain_db: -4.9 }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      )
      .mockReturnValue(new Promise(() => {}));
    vi.stubGlobal("fetch", fetchMock);
    const client = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const view = renderHook(({ clip }) => useVoiceLoudness(clip), {
      wrapper,
      initialProps: { clip: clipWith("c1", 0) },
    });
    await waitFor(() => expect(view.result.current.data?.gain_db).toBe(-4.9));
    return { ...view, fetchMock };
  }

  it("keeps the last gain while a trimmed clip is measured again", async () => {
    const { result, rerender, fetchMock } = await renderMeasured();
    rerender({ clip: clipWith("c1", 2) });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(result.current.data?.gain_db).toBe(-4.9);
  });

  it("does not reuse the gain of another clip", async () => {
    const { result, rerender, fetchMock } = await renderMeasured();
    rerender({ clip: clipWith("c2", 0) });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(result.current.data).toBeUndefined();
  });
});
