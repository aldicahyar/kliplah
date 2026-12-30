import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CLIP_KEYS, type ClipWithStyleOut } from "../api/clips";
import { useClipSaveQueue } from "../lib/useClipSaveQueue";
import { NO_COVER, NO_SOURCE_LABEL, soloGroup } from "./clipFixtures";

function makeClip(overrides: Partial<ClipWithStyleOut> = {}): ClipWithStyleOut {
  return {
    id: "clip-1",
    project_id: "proj-1",
    kind: "single",
    aspect: "9:16",
    origin: "ai",
    rank: 1,
    score: 90,
    llm_score: 88,
    heatmap_bonus: 2,
    signal_bonus: 0,
    category: "insight",
    reason: "Bagus",
    pieces: [{ project_id: "proj-1", start: 10, end: 40 }],
    layout_segments: [],
    style_override: {},
    style: null,
    overlays: [],
    hook_text: "Hook awal",
    hook_options: ["Hook awal"],
    subtitles: [],
    captions: {},
    platform_uploads: {},
    status: "approved",
    needs_rerender: false,
    output_path: null,
    created_at: "2026-12-09T00:00:00Z",
    updated_at: "2026-12-09T00:00:00Z",
    materials_status: "idle",
    materials_stale: false,
    effective_style: {},
    active_render_job: null,
    ...NO_SOURCE_LABEL,
    ...NO_COVER,
    group: soloGroup("clip-1", "9:16", "approved"),
    ...overrides,
  };
}

function createWrapper(qc: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  };
}

describe("useClipSaveQueue", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("runs jobs sequentially and build receives server result of previous job", async () => {
    const qc = new QueryClient();
    const initial = makeClip({ pieces: [{ project_id: "proj-1", start: 10, end: 40 }] });
    qc.setQueryData(CLIP_KEYS.detail("clip-1"), initial);

    let resolveFirst!: (val: Response) => void;
    const firstPromise = new Promise<Response>((res) => {
      resolveFirst = res;
    });

    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockImplementationOnce(() => firstPromise)
      .mockImplementationOnce(async (_url, init) => {
        const body = JSON.parse(String(init?.body));
        const secondResult = makeClip({
          pieces: [{ project_id: "proj-1", start: 10, end: 45 }],
          hook_text: body.hook_text,
        });
        return new Response(JSON.stringify(secondResult), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      });

    const { result } = renderHook(() => useClipSaveQueue("clip-1"), {
      wrapper: createWrapper(qc),
    });

    let seenPiecesInSecond: unknown = null;
    let p1!: Promise<ClipWithStyleOut | null>;
    let p2!: Promise<ClipWithStyleOut | null>;

    await act(async () => {
      p1 = result.current.enqueue(
        () => ({ pieces: [{ project_id: "proj-1", start: 10, end: 45 }] }),
        { kind: "trim" },
      );
      p2 = result.current.enqueue((latest) => {
        seenPiecesInSecond = latest.pieces;
        return { hook_text: "Hook baru" };
      });
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.current.pending).toBe(true);
    expect(result.current.trimPending).toBe(true);

    await act(async () => {
      resolveFirst(
        new Response(
          JSON.stringify(makeClip({ pieces: [{ project_id: "proj-1", start: 10, end: 45 }] })),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
      await p1;
      await p2;
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(seenPiecesInSecond).toEqual([{ project_id: "proj-1", start: 10, end: 45 }]);
    expect(result.current.pending).toBe(false);
    expect(result.current.trimPending).toBe(false);
  });

  it("null build skips request", async () => {
    const qc = new QueryClient();
    qc.setQueryData(CLIP_KEYS.detail("clip-1"), makeClip());
    const fetchMock = vi.spyOn(globalThis, "fetch");

    const { result } = renderHook(() => useClipSaveQueue("clip-1"), {
      wrapper: createWrapper(qc),
    });

    let out: ClipWithStyleOut | null = makeClip();
    await act(async () => {
      out = await result.current.enqueue(() => null);
    });

    expect(out).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("error restores server value by invalidating detail cache", async () => {
    const qc = new QueryClient();
    qc.setQueryData(CLIP_KEYS.detail("clip-1"), makeClip());
    const invalidateSpy = vi.spyOn(qc, "invalidateQueries");
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({ error: { code: "INVALID_STATE", message: "Klip sedang dirender." } }),
        { status: 409, headers: { "Content-Type": "application/json" } },
      ),
    );

    const { result } = renderHook(() => useClipSaveQueue("clip-1"), {
      wrapper: createWrapper(qc),
    });

    await act(async () => {
      await result.current.enqueue(() => ({ hook_text: "Coba" }));
    });

    expect(result.current.error).toBe("Klip sedang dirender.");
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: CLIP_KEYS.detail("clip-1") });
  });
});
