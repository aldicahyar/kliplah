import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ClipWithStyleOut } from "../api/clips";
import { docFromClip } from "../editor/doc";
import { ClipProps } from "../editor/properties/ClipProps";
import { useEditorDoc } from "../editor/useEditorDoc";
import { NoticeProvider } from "../components/notice/NoticeProvider";
import { capsule } from "./noticeHarness";
import { NO_COVER, NO_SOURCE_LABEL, soloGroup } from "./clipFixtures";

function makeClip(overrides: Partial<ClipWithStyleOut> = {}): ClipWithStyleOut {
  return {
    id: "clip-1",
    project_id: "proj-1",
    kind: "short",
    aspect: "9:16",
    origin: "auto",
    rank: 1,
    score: 90,
    llm_score: 90,
    heatmap_bonus: 0,
    signal_bonus: 0,
    category: "insight",
    reason: "Bagus",
    pieces: [{ project_id: "proj-1", start: 10, end: 30 }],
    layout_segments: [
      {
        start: 0,
        end: 20,
        layout: "fit_blur",
        params: { y: 0, scale: 1 },
        piece_index: 0,
        user_override: true,
      },
    ],
    auto_layout_segments: null,
    style_override: {},
    style: null,
    overlays: [],
    hook_text: "Judul awal",
    hook_options: ["Judul awal"],
    subtitles: [
      { id: 1, start: 0.5, end: 3.0, text: "Baris satu" },
    ],
    captions: {},
    status: "ready",
    needs_rerender: false,
    output_path: null,
    materials_status: "ready",
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
    effective_style: {
      font: { family: "Poppins" },
      hook: { enabled: true, size: 64 },
      subtitle: { size: 56 },
    },
    materials_stale: false,
    ...NO_SOURCE_LABEL,
    ...NO_COVER,
    group: soloGroup("clip-1", "9:16", "ready"),
    ...overrides,
  };
}

function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return {
    queryClient,
    wrapper: ({ children }: { children: ReactNode }) => (
      <NoticeProvider>
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
      </NoticeProvider>
    ),
  };
}

function jsonResponse(data: unknown, status = 200) {
  return Promise.resolve(
    new Response(JSON.stringify(data), {
      status,
      headers: { "Content-Type": "application/json" },
    }),
  );
}

describe("editor/useEditorDoc", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("commit sends one PATCH 800ms after the last commit with only changed fields", async () => {
    const initial = makeClip();
    const updated = makeClip({ hook_text: "Judul baru" });
    fetchMock.mockImplementation((_url: string, init?: RequestInit) => {
      if (init?.method === "PATCH") return jsonResponse(updated);
      return jsonResponse(initial);
    });

    const { wrapper } = createWrapper();
    const { result } = renderHook(
      () => useEditorDoc("clip-1", { language: "id", hasFacecam: false }),
      { wrapper },
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(result.current.doc?.hook_text).toBe("Judul awal");

    act(() => {
      result.current.dispatch({ type: "setHookText", text: "Judul baru" });
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(700);
    });
    expect(fetchMock.mock.calls.filter((c) => c[1]?.method === "PATCH")).toHaveLength(0);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(150);
    });
    const patches = fetchMock.mock.calls.filter((c) => c[1]?.method === "PATCH");
    expect(patches).toHaveLength(1);
    expect(JSON.parse(String(patches[0][1]?.body))).toEqual({ hook_text: "Judul baru" });
    expect(result.current.saveState).toBe("saved");
  });

  it("shows captions in the target language, or the source language in original mode", async () => {
    fetchMock.mockImplementation((url: string) =>
      url.includes("/api/projects/")
        ? jsonResponse({ project: { id: "proj-1", source_language: "ja", target_language: "id" } })
        : jsonResponse(makeClip()),
    );
    const { wrapper } = createWrapper();
    const { result } = renderHook(
      () => useEditorDoc("clip-1", { language: "ja", hasFacecam: false }),
      { wrapper },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(result.current.ctx.language).toBe("id");
    expect(result.current.ctx.captionLanguages).toEqual({ source: "ja", target: "id" });

    act(() => {
      result.current.dispatch({
        type: "setStyle",
        path: ["subtitle", "language_mode"],
        value: "original",
      });
    });
    expect(result.current.ctx.language).toBe("ja");
  });

  it("undo and redo cover the source switches and look", async () => {
    globalThis.fetch = vi.fn(async () => jsonResponse(makeClip())) as unknown as typeof fetch;
    const { wrapper } = createWrapper();
    const { result } = renderHook(() => useEditorDoc("clip-1", { language: "id", hasFacecam: false }), { wrapper });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    act(() => result.current.dispatch({ type: "setSourceOption", key: "source_label_on", on: true }));
    act(() => result.current.dispatch({ type: "setSourceLabel", patch: { color: "#111111" } }));
    act(() => result.current.undo());
    act(() => result.current.undo());
    expect(result.current.doc?.source_label_on).toBe(false);
    expect(result.current.doc?.style.source_label).toBeUndefined();
    act(() => result.current.redo());
    act(() => result.current.redo());
    expect(result.current.doc?.source_label_on).toBe(true);
    expect(result.current.doc?.style.source_label).toEqual({ color: "#111111" });
  });

  it("undo during a not yet committed nudge takes back only the nudge, and redo brings it back", async () => {
    globalThis.fetch = vi.fn(async () => jsonResponse(makeClip())) as unknown as typeof fetch;
    const { wrapper } = createWrapper();
    const { result } = renderHook(() => useEditorDoc("clip-1", { language: "id", hasFacecam: false }), { wrapper });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    const label = () => result.current.doc?.style.source_label;
    act(() => result.current.dispatch({ type: "setSourceLabel", patch: { timing: "start" } }));
    act(() => result.current.preview({ type: "setSourceLabel", patch: { timing: "custom", start: 0.1, end: 3.1 } }));
    act(() => result.current.undo());
    expect(label()).toEqual({ timing: "start" });
    act(() => result.current.commit()); // the timer of the nudge fires after the undo
    expect(label()).toEqual({ timing: "start" });
    act(() => result.current.redo());
    expect(label()).toEqual({ timing: "custom", start: 0.1, end: 3.1 });
    act(() => result.current.undo());
    act(() => result.current.undo());
    expect(label()).toBeUndefined();
  });

  it("two commits within 800ms send one PATCH", async () => {
    const initial = makeClip();
    const updated = makeClip({ hook_text: "Kedua" });
    fetchMock.mockImplementation((_url: string, init?: RequestInit) => {
      if (init?.method === "PATCH") return jsonResponse(updated);
      return jsonResponse(initial);
    });

    const { wrapper } = createWrapper();
    const { result } = renderHook(
      () => useEditorDoc("clip-1", { language: "id", hasFacecam: false }),
      { wrapper },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });

    act(() => {
      result.current.dispatch({ type: "setHookText", text: "Pertama" });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    act(() => {
      result.current.dispatch({ type: "setHookText", text: "Kedua" });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(850);
    });

    const patches = fetchMock.mock.calls.filter((c) => c[1]?.method === "PATCH");
    expect(patches).toHaveLength(1);
    expect(JSON.parse(String(patches[0][1]?.body))).toEqual({ hook_text: "Kedua" });
  });

  it("trim sends pieces immediately and blocks dispatch until the response", async () => {
    const initial = makeClip();
    const trimmed = makeClip({
      pieces: [{ project_id: "proj-1", start: 12, end: 28 }],
      subtitles: [{ id: 1, start: 0, end: 2.0, text: "Baris baru" }],
    });
    let resolvePatch!: (res: Response) => void;
    fetchMock.mockImplementation((_url: string, init?: RequestInit) => {
      if (init?.method === "PATCH") {
        return new Promise<Response>((res) => {
          resolvePatch = res;
        });
      }
      return jsonResponse(initial);
    });

    const { wrapper } = createWrapper();
    const { result } = renderHook(
      () => useEditorDoc("clip-1", { language: "id", hasFacecam: false }),
      { wrapper },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });

    let trimPromise!: Promise<unknown>;
    act(() => {
      trimPromise = result.current.trim([{ project_id: "proj-1", start: 12, end: 28 }]);
    });

    expect(result.current.trimPending).toBe(true);
    act(() => {
      result.current.dispatch({ type: "setHookText", text: "Diblokir" });
    });
    expect(result.current.doc?.hook_text).toBe("Judul awal");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });

    await act(async () => {
      resolvePatch(
        new Response(JSON.stringify(trimmed), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
      await trimPromise;
    });

    expect(result.current.trimPending).toBe(false);
    expect(result.current.doc?.pieces).toEqual([{ project_id: "proj-1", start: 12, end: 28 }]);
    expect(result.current.canUndo).toBe(true);
  });

  it("undo across trim sends pieces subtitles overlays layout_segments in one PATCH and sets notice", async () => {
    const initial = makeClip();
    const trimmed = makeClip({
      pieces: [{ project_id: "proj-1", start: 12, end: 28 }],
      subtitles: [{ id: 9, start: 0, end: 2.0, text: "Terpotong" }],
    });
    fetchMock.mockImplementation((_url: string, init?: RequestInit) => {
      if (init?.method === "PATCH") {
        const body = JSON.parse(String(init.body));
        if (body.subtitles) return jsonResponse(initial);
        return jsonResponse(trimmed);
      }
      return jsonResponse(initial);
    });

    const { wrapper } = createWrapper();
    const { result } = renderHook(
      () => useEditorDoc("clip-1", { language: "id", hasFacecam: false }),
      { wrapper },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });

    await act(async () => {
      await result.current.trim([{ project_id: "proj-1", start: 12, end: 28 }]);
    });

    await act(async () => {
      result.current.undo();
      await vi.advanceTimersByTimeAsync(10);
    });

    expect(capsule()).toHaveTextContent("Pangkas diurungkan. Beberapa baris subtitel kini bertanda disunting.");
    const patches = fetchMock.mock.calls.filter((c) => c[1]?.method === "PATCH");
    expect(patches).toHaveLength(2);
    const undoPayload = JSON.parse(String(patches[1][1]?.body));
    expect(undoPayload).toMatchObject({
      pieces: initial.pieces,
      subtitles: initial.subtitles,
      overlays: [],
      layout_segments: initial.layout_segments,
    });
  });

  it("failed PATCH keeps doc and later refetch updates base only", async () => {
    const initial = makeClip();
    const serverRefetch = makeClip({ hook_text: "Dari server" });
    let getCount = 0;
    fetchMock.mockImplementation((_url: string, init?: RequestInit) => {
      if (init?.method === "PATCH") {
        return jsonResponse({ detail: "Validasi gagal" }, 422);
      }
      getCount += 1;
      return jsonResponse(getCount === 1 ? initial : serverRefetch);
    });

    const { wrapper } = createWrapper();
    const { result } = renderHook(
      () => useEditorDoc("clip-1", { language: "id", hasFacecam: false }),
      { wrapper },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });

    act(() => {
      result.current.dispatch({ type: "setHookText", text: "Suntingan lokal" });
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(850);
    });

    expect(result.current.saveState).toBe("error");
    expect(result.current.saveError).toBeTruthy();
    expect(result.current.doc?.hook_text).toBe("Suntingan lokal");
    expect(getCount).toBeGreaterThanOrEqual(2);
    // Subsequent revertToSaved uses the refetched base ("Dari server"), proving base updated while doc stayed intact
    act(() => {
      result.current.revertToSaved();
    });
    expect(result.current.doc?.hook_text).toBe("Dari server");
  });

  it("revertToSaved restores base and can be undone", async () => {
    const initial = makeClip();
    fetchMock.mockImplementation((_url: string, init?: RequestInit) => {
      if (init?.method === "PATCH") return jsonResponse({ detail: "Error" }, 422);
      return jsonResponse(initial);
    });

    const { wrapper } = createWrapper();
    const { result } = renderHook(
      () => useEditorDoc("clip-1", { language: "id", hasFacecam: false }),
      { wrapper },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });

    act(() => {
      result.current.dispatch({ type: "setHookText", text: "Suntingan lokal" });
    });
    expect(result.current.doc?.hook_text).toBe("Suntingan lokal");

    act(() => {
      result.current.revertToSaved();
    });
    expect(result.current.doc?.hook_text).toBe("Judul awal");

    act(() => {
      result.current.undo();
    });
    expect(result.current.doc?.hook_text).toBe("Suntingan lokal");
  });

  it("locked clip ignores dispatch and sends nothing; doc resets and history clears when lock ends", async () => {
    const lockedClip = makeClip({ status: "rendering" });
    const unlockedClip = makeClip({ status: "rendered", hook_text: "Hasil baru" });
    let unlocked = false;
    fetchMock.mockImplementation(() => jsonResponse(unlocked ? unlockedClip : lockedClip));

    const { wrapper } = createWrapper();
    const { result } = renderHook(
      () => useEditorDoc("clip-1", { language: "id", hasFacecam: false }),
      { wrapper },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });

    expect(result.current.locked).toBe(true);
    act(() => {
      result.current.dispatch({ type: "setHookText", text: "Tidak boleh" });
    });
    expect(result.current.doc?.hook_text).toBe("Judul awal");
    expect(result.current.canUndo).toBe(false);

    unlocked = true;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3100);
    });
    expect(result.current.locked).toBe(false);
    expect(result.current.doc?.hook_text).toBe("Hasil baru");
    expect(result.current.canUndo).toBe(false);
  });

  it("unmount within 800ms still sends the pending PATCH", async () => {
    const initial = makeClip();
    const updated = makeClip({ hook_text: "Cepat keluar" });
    fetchMock.mockImplementation((_url: string, init?: RequestInit) => {
      if (init?.method === "PATCH") return jsonResponse(updated);
      return jsonResponse(initial);
    });

    const { wrapper } = createWrapper();
    const { result, unmount } = renderHook(
      () => useEditorDoc("clip-1", { language: "id", hasFacecam: false }),
      { wrapper },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });

    act(() => {
      result.current.dispatch({ type: "setHookText", text: "Cepat keluar" });
    });
    unmount();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    const patches = fetchMock.mock.calls.filter((c) => c[1]?.method === "PATCH");
    expect(patches).toHaveLength(1);
    expect(JSON.parse(String(patches[0][1]?.body))).toEqual({ hook_text: "Cepat keluar" });
  });

  it("response replaces doc only when no commit happened meanwhile", async () => {
    const initial = makeClip();
    const serverResp1 = makeClip({
      hook_text: "Satu",
      subtitles: [{ id: 99, start: 0.5, end: 3.0, text: "Baris satu" }],
    });
    let resolvePatch!: (res: Response) => void;
    fetchMock.mockImplementation((_url: string, init?: RequestInit) => {
      if (init?.method === "PATCH") {
        return new Promise<Response>((res) => {
          resolvePatch = res;
        });
      }
      return jsonResponse(initial);
    });

    const { wrapper } = createWrapper();
    const { result } = renderHook(
      () => useEditorDoc("clip-1", { language: "id", hasFacecam: false }),
      { wrapper },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });

    act(() => {
      result.current.dispatch({ type: "setHookText", text: "Satu" });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(850);
    });

    // While PATCH is in flight, user commits another edit
    act(() => {
      result.current.dispatch({ type: "setHookText", text: "Dua" });
    });

    await act(async () => {
      resolvePatch(
        new Response(JSON.stringify(serverResp1), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
      await vi.advanceTimersByTimeAsync(10);
    });

    // Local "Dua" is preserved instead of being overwritten by "Satu"
    expect(result.current.doc?.hook_text).toBe("Dua");
  });

  it("Penting 1: PATCH response arriving during open preview() gesture does not overwrite doc, and commit saves it", async () => {
    const initial = makeClip();
    const serverResp1 = makeClip({ hook_text: "Dari server" });
    const serverResp2 = makeClip({ hook_text: "Ketikan baru" });
    let resolvePatch1!: (res: Response) => void;
    let patchCount = 0;
    fetchMock.mockImplementation((_url: string, init?: RequestInit) => {
      if (init?.method === "PATCH") {
        patchCount += 1;
        if (patchCount === 1) {
          return new Promise<Response>((res) => {
            resolvePatch1 = res;
          });
        }
        return jsonResponse(serverResp2);
      }
      return jsonResponse(initial);
    });

    const { wrapper } = createWrapper();
    const { result } = renderHook(
      () => useEditorDoc("clip-1", { language: "id", hasFacecam: false }),
      { wrapper },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });

    act(() => {
      result.current.dispatch({ type: "setHookText", text: "Awal" });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(850);
    });

    // User starts typing in label/hook (preview without commit) while PATCH 1 is in flight
    act(() => {
      result.current.preview({ type: "setHookText", text: "Ketikan baru" });
    });

    await act(async () => {
      resolvePatch1(
        new Response(JSON.stringify(serverResp1), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
      await vi.advanceTimersByTimeAsync(10);
    });

    expect(result.current.doc?.hook_text).toBe("Ketikan baru");

    act(() => {
      result.current.commit();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(850);
    });

    const patches = fetchMock.mock.calls.filter((c) => c[1]?.method === "PATCH");
    expect(patches).toHaveLength(2);
    expect(JSON.parse(String(patches[1][1]?.body))).toEqual({ hook_text: "Ketikan baru" });
  });

  it("Penting 2: trim locks immediately before flush, flushes pending edit then sends {pieces} only, and aborts if flush fails", async () => {
    const initial = makeClip();
    const flushed = makeClip({ hook_text: "Tertunda" });
    const trimmed = makeClip({
      hook_text: "Tertunda",
      pieces: [{ project_id: "proj-1", start: 12, end: 28 }],
    });
    let resolveFlush!: (res: Response) => void;
    let patchCount = 0;
    fetchMock.mockImplementation((_url: string, init?: RequestInit) => {
      if (init?.method === "PATCH") {
        patchCount += 1;
        if (patchCount === 1) {
          return new Promise<Response>((res) => {
            resolveFlush = res;
          });
        }
        return jsonResponse(trimmed);
      }
      return jsonResponse(initial);
    });

    const { wrapper } = createWrapper();
    const { result } = renderHook(
      () => useEditorDoc("clip-1", { language: "id", hasFacecam: false }),
      { wrapper },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });

    // Pending edit waiting for 800ms debounce
    act(() => {
      result.current.dispatch({ type: "setHookText", text: "Tertunda" });
    });

    let trimPromise!: Promise<unknown>;
    act(() => {
      trimPromise = result.current.trim([{ project_id: "proj-1", start: 12, end: 28 }]);
    });

    // Locked immediately before flush resolves
    expect(result.current.trimPending).toBe(true);
    act(() => {
      result.current.dispatch({ type: "setHookText", text: "Diblokir saat flush" });
      result.current.undo();
    });
    expect(result.current.doc?.hook_text).toBe("Tertunda");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    await act(async () => {
      resolveFlush(
        new Response(JSON.stringify(flushed), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
      await trimPromise;
    });

    const patches = fetchMock.mock.calls.filter((c) => c[1]?.method === "PATCH");
    expect(patches).toHaveLength(2);
    expect(JSON.parse(String(patches[0][1]?.body))).toEqual({ hook_text: "Tertunda" });
    expect(JSON.parse(String(patches[1][1]?.body))).toEqual({
      pieces: [{ project_id: "proj-1", start: 12, end: 28 }],
    });

    // Now test abort when preceding flush fails
    fetchMock.mockImplementation((_url: string, init?: RequestInit) => {
      if (init?.method === "PATCH") {
        return jsonResponse({ detail: "Gagal flush" }, 422);
      }
      return jsonResponse(trimmed);
    });
    act(() => {
      result.current.dispatch({ type: "setHookText", text: "Akan gagal" });
    });
    await result.current.trim([{ project_id: "proj-1", start: 14, end: 26 }]);

    expect(result.current.saveState).toBe("error");
    expect(result.current.doc?.pieces).toEqual([{ project_id: "proj-1", start: 12, end: 28 }]);
  });

  it("Penting 3: revertToSaved clears error status when no diff remains", async () => {
    const initial = makeClip();
    fetchMock.mockImplementation((_url: string, init?: RequestInit) => {
      if (init?.method === "PATCH") return jsonResponse({ detail: "Gagal" }, 422);
      return jsonResponse(initial);
    });

    const { wrapper } = createWrapper();
    const { result } = renderHook(
      () => useEditorDoc("clip-1", { language: "id", hasFacecam: false }),
      { wrapper },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });

    act(() => {
      result.current.dispatch({ type: "setHookText", text: "Lokal gagal" });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(850);
    });
    expect(result.current.saveState).toBe("error");

    act(() => {
      result.current.revertToSaved();
    });
    expect(result.current.isDirty).toBe(false);
    expect(result.current.saveState).toBe("saved");
  });

  it("Minor 12: beforeunload prevents default only when isDirty, and response updates doc when no commit/gesture occurred", async () => {
    const initial = makeClip();
    const normalized = makeClip({
      hook_text: "Bersih",
      subtitles: [{ id: 55, start: 0.5, end: 3.0, text: "Baris satu" }],
    });
    fetchMock.mockImplementation((_url: string, init?: RequestInit) => {
      if (init?.method === "PATCH") return jsonResponse(normalized);
      return jsonResponse(initial);
    });

    const { wrapper } = createWrapper();
    const { result } = renderHook(
      () => useEditorDoc("clip-1", { language: "id", hasFacecam: false }),
      { wrapper },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });

    const evClean = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(evClean);
    expect(evClean.defaultPrevented).toBe(false);

    act(() => {
      result.current.dispatch({ type: "setHookText", text: "Bersih" });
    });
    expect(result.current.isDirty).toBe(true);

    const evDirty = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(evDirty);
    expect(evDirty.defaultPrevented).toBe(true);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(850);
    });
    expect(result.current.doc?.subtitles[0].id).toBe(55);
  });

  it("Review Focus 8: autosave debounce during open gesture sends only committed edits, and cancel reverts cleanly", async () => {
    const initial = makeClip();
    const afterA = makeClip({ hook_text: "Suntingan A" });
    fetchMock.mockImplementation((_url: string, init?: RequestInit) => {
      if (init?.method === "PATCH") return jsonResponse(afterA);
      return jsonResponse(initial);
    });

    const { wrapper } = createWrapper();
    const { result } = renderHook(
      () => useEditorDoc("clip-1", { language: "id", hasFacecam: false }),
      { wrapper },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });

    act(() => {
      result.current.dispatch({ type: "setHookText", text: "Suntingan A" });
    });
    act(() => {
      result.current.preview({ type: "setHookText", text: "Gesture B sementara" });
    });
    expect(result.current.doc?.hook_text).toBe("Gesture B sementara");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(850);
    });
    const patches = fetchMock.mock.calls.filter((c) => c[1]?.method === "PATCH");
    expect(patches).toHaveLength(1);
    expect(JSON.parse(String(patches[0][1]?.body))).toEqual({ hook_text: "Suntingan A" });
    expect(result.current.doc?.hook_text).toBe("Gesture B sementara");

    act(() => {
      result.current.cancel();
    });
    expect(result.current.doc?.hook_text).toBe("Suntingan A");
    expect(fetchMock.mock.calls.filter((c) => c[1]?.method === "PATCH")).toHaveLength(1);
  });

  it("trim returns ok, failed with backend message (doc unchanged), or skipped when locked", async () => {
    vi.useRealTimers();
    const initial = makeClip();
    const trimmed = makeClip({ pieces: [{ project_id: "proj-1", start: 12, end: 28 }] });
    let patchMode: "ok" | "fail" = "ok";
    fetchMock.mockImplementation((_url: string, init?: RequestInit) => {
      if (init?.method === "PATCH") {
        if (patchMode === "fail") {
          return jsonResponse({ error: { code: "INVALID", message: "Potongan di luar rentang unduhan" } }, 422);
        }
        return jsonResponse(trimmed);
      }
      return jsonResponse(initial);
    });

    const { wrapper } = createWrapper();
    const { result } = renderHook(
      () => useEditorDoc("clip-1", { language: "id", hasFacecam: false }),
      { wrapper },
    );
    await vi.waitFor(() => {
      expect(result.current.doc).not.toBeNull();
    });

    // Same pieces -> skipped
    let res = await result.current.trim([{ project_id: "proj-1", start: 10, end: 30 }]);
    expect(res).toEqual({ status: "skipped" });

    // Failed 422 -> failed with backend message, doc unchanged
    patchMode = "fail";
    res = await result.current.trim([{ project_id: "proj-1", start: 11, end: 29 }]);
    expect(res).toEqual({ status: "failed", message: "Potongan di luar rentang unduhan" });
    expect(result.current.doc?.pieces).toEqual([{ project_id: "proj-1", start: 10, end: 30 }]);

    // Success -> ok
    patchMode = "ok";
    await act(async () => {
      res = await result.current.trim([{ project_id: "proj-1", start: 12, end: 28 }]);
    });
    expect(res).toEqual({ status: "ok" });
    expect(result.current.doc?.pieces).toEqual([{ project_id: "proj-1", start: 12, end: 28 }]);
  });

  it("trim returns skipped without PATCH when clip is locked", async () => {
    const lockedClip = makeClip({ status: "rendering" });
    fetchMock.mockImplementation(() => jsonResponse(lockedClip));
    const { wrapper } = createWrapper();
    const { result } = renderHook(
      () => useEditorDoc("clip-1", { language: "id", hasFacecam: false }),
      { wrapper },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    const res = await result.current.trim([{ project_id: "proj-1", start: 12, end: 28 }]);
    expect(res).toEqual({ status: "skipped" });
    expect(fetchMock.mock.calls.filter((c) => c[1]?.method === "PATCH")).toHaveLength(0);
  });

  it("ClipProps displays trimError when trim returns failed", async () => {
    const clip = makeClip();
    const trimMock = vi.fn().mockResolvedValue({
      status: "failed",
      message: "Durasi minimal 1 detik",
    });
    render(
      <ClipProps
        clip={clip}
        doc={docFromClip(clip)}
        ctx={{ duration: 20, language: "id", boundaries: [], hasFacecam: false, autoLayout: null }}
        locked={false}
        trimPending={false}
        sentences={[]}
        sourceDuration={60}
        trim={trimMock}
        onOpenStyle={vi.fn()}
      />,
    );

    const plusBtn = screen.getByRole("button", { name: "Tambah awal 0,5 detik" });
    await act(async () => {
      fireEvent.click(plusBtn);
    });
    expect(trimMock).toHaveBeenCalled();
    expect(screen.getByText("Durasi minimal 1 detik")).toBeInTheDocument();
  });

  it("V14 Task 4: docRevision increments on dispatch, commit, undo, redo, and server reload, but not on preview+cancel", async () => {
    const initial = makeClip();
    const lockedClip = makeClip({ status: "rendering" });
    const reloadedClip = makeClip({ status: "rendered", hook_text: "Hasil render ulang" });
    let mode: "initial" | "locked" | "reloaded" = "initial";
    fetchMock.mockImplementation((_url: string, init?: RequestInit) => {
      if (init?.method === "PATCH") return jsonResponse(initial);
      if (mode === "locked") return jsonResponse(lockedClip);
      if (mode === "reloaded") return jsonResponse(reloadedClip);
      return jsonResponse(initial);
    });

    const { wrapper } = createWrapper();
    const { result } = renderHook(
      () => useEditorDoc("clip-1", { language: "id", hasFacecam: false }),
      { wrapper },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });

    const r0 = result.current.docRevision;
    expect(typeof r0).toBe("number");

    // preview + cancel must NOT bump docRevision
    act(() => {
      result.current.preview({ type: "setHookText", text: "Sementara" });
    });
    expect(result.current.docRevision).toBe(r0);
    act(() => {
      result.current.cancel();
    });
    expect(result.current.docRevision).toBe(r0);

    // dispatch bumps
    act(() => {
      result.current.dispatch({ type: "setHookText", text: "Satu" });
    });
    const r1 = result.current.docRevision;
    expect(r1).toBeGreaterThan(r0);

    // preview + commit bumps
    act(() => {
      result.current.preview({ type: "setHookText", text: "Dua" });
    });
    expect(result.current.docRevision).toBe(r1);
    act(() => {
      result.current.commit();
    });
    const r2 = result.current.docRevision;
    expect(r2).toBeGreaterThan(r1);

    // undo & redo bump
    act(() => {
      result.current.undo();
    });
    const r3 = result.current.docRevision;
    expect(r3).toBeGreaterThan(r2);

    act(() => {
      result.current.redo();
    });
    const r4 = result.current.docRevision;
    expect(r4).toBeGreaterThan(r3);

    // Server reload (lock ended) bumps docRevision
    mode = "locked";
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    const { wrapper: wrapper2, queryClient: qc2 } = createWrapper();
    const { result: res2 } = renderHook(
      () => useEditorDoc("clip-1", { language: "id", hasFacecam: false }),
      { wrapper: wrapper2 },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    const lockedRev = res2.current.docRevision;
    mode = "reloaded";
    await act(async () => {
      await qc2.invalidateQueries({ queryKey: ["clips", "detail", "clip-1"] });
      await vi.advanceTimersByTimeAsync(3100);
    });
    expect(res2.current.doc?.hook_text).toBe("Hasil render ulang");
    expect(res2.current.docRevision).toBeGreaterThan(lockedRev);
  });

  it("opening an old clip sends no patch", async () => {
    const oldClip = makeClip({
      layout_segments: [
        { start: 0, end: 10, layout: "fit_blur", params: { y: 0, scale: 1 }, piece_index: 0, user_override: false },
        { start: 10, end: 20, layout: "face_crop", params: { x: 0.5, zoom: 1 }, piece_index: 0, user_override: false },
      ],
    });
    fetchMock.mockImplementation(() => jsonResponse(oldClip));
    const { wrapper } = createWrapper();
    renderHook(() => useEditorDoc("clip-1", { language: "id", hasFacecam: false }), { wrapper });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    const patchCalls = fetchMock.mock.calls.filter(
      (c) => String(c[1]?.method ?? "GET").toUpperCase() === "PATCH",
    );
    expect(patchCalls).toHaveLength(0);
  });

  it("removing last transition sends explicit null", async () => {
    const clip = makeClip({
      layout_segments: [
        { start: 0, end: 10, layout: "fit_blur", params: { y: 0, scale: 1 }, piece_index: 0, user_override: false },
        {
          start: 10,
          end: 20,
          layout: "face_crop",
          params: { x: 0.5, zoom: 1 },
          piece_index: 0,
          user_override: false,
          transition: { type: "dip_black", duration: 0.4 },
        },
      ],
    });
    let current = clip;
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
      if ((init?.method ?? "GET").toUpperCase() === "PATCH") {
        const body = JSON.parse(String(init?.body ?? "{}"));
        current = { ...current, ...body };
        return jsonResponse(current);
      }
      return jsonResponse(current);
    });
    const { wrapper } = createWrapper();
    const { result } = renderHook(() => useEditorDoc("clip-1", { language: "id", hasFacecam: false }), {
      wrapper,
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    act(() => {
      result.current.dispatch({ type: "setTransition", index: 1, transition: null });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });
    const patchCall = fetchMock.mock.calls.find(
      (c) => String(c[1]?.method ?? "GET").toUpperCase() === "PATCH",
    );
    expect(patchCall).toBeDefined();
    const sent = JSON.parse(String(patchCall![1]!.body));
    expect("transition" in sent.layout_segments[0]).toBe(false);
    expect(sent.layout_segments[1].transition).toBeNull();
  });

  it("effects included in patch", async () => {
    const clip = makeClip();
    let current = clip;
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
      if ((init?.method ?? "GET").toUpperCase() === "PATCH") {
        const body = JSON.parse(String(init?.body ?? "{}"));
        current = { ...current, ...body };
        return jsonResponse(current);
      }
      return jsonResponse(current);
    });
    const { wrapper } = createWrapper();
    const { result } = renderHook(() => useEditorDoc("clip-1", { language: "id", hasFacecam: false }), {
      wrapper,
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    act(() => {
      result.current.dispatch({ type: "addZoom", t: 1.0, motion: "smooth", id: "z1" });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });
    const patchCall = fetchMock.mock.calls.find(
      (c) => String(c[1]?.method ?? "GET").toUpperCase() === "PATCH",
    );
    expect(patchCall).toBeDefined();
    const sent = JSON.parse(String(patchCall![1]!.body));
    expect(sent.effects).toHaveLength(1);
    expect(sent.effects[0]).toMatchObject({ id: "z1", motion: "smooth", start: 1.0, end: 3.0 });
  });

  it("Item 17: old clip without effects/transitions edited on hook sends PATCH without layout_segments and effects", async () => {
    const oldClip = makeClip(); // no effects, no transition keys
    let current = oldClip;
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
      if ((init?.method ?? "GET").toUpperCase() === "PATCH") {
        const body = JSON.parse(String(init?.body ?? "{}"));
        current = { ...current, ...body };
        return jsonResponse(current);
      }
      return jsonResponse(current);
    });
    const { wrapper } = createWrapper();
    const { result } = renderHook(() => useEditorDoc("clip-1", { language: "id", hasFacecam: false }), {
      wrapper,
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    act(() => {
      result.current.dispatch({ type: "setHookText", text: "Hook baru" });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });
    const patchCall = fetchMock.mock.calls.find(
      (c) => String(c[1]?.method ?? "GET").toUpperCase() === "PATCH",
    );
    expect(patchCall).toBeDefined();
    const sent = JSON.parse(String(patchCall![1]!.body));
    expect(sent).toEqual({ hook_text: "Hook baru" });
    expect("layout_segments" in sent).toBe(false);
    expect("effects" in sent).toBe(false);
  });

  it("V20b: undo and redo step back and forth across setAspect", async () => {
    let current = makeClip();
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
      if ((init?.method ?? "GET").toUpperCase() === "PATCH") {
        const body = JSON.parse(String(init?.body ?? "{}"));
        current = { ...current, ...body };
        return jsonResponse(current);
      }
      return jsonResponse(current);
    });
    const { wrapper } = createWrapper();
    const { result } = renderHook(() => useEditorDoc("clip-1", { language: "id", hasFacecam: false }), {
      wrapper,
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    act(() => {
      result.current.dispatch({ type: "setAspect", aspect: "16:9" });
    });
    expect(result.current.doc?.aspect).toBe("16:9");
    act(() => {
      result.current.undo();
    });
    expect(result.current.doc?.aspect).toBe("9:16");
    act(() => {
      result.current.redo();
    });
    expect(result.current.doc?.aspect).toBe("16:9");
  });

  it("V20b: aspect and pending text are saved together", async () => {
    let current = makeClip();
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
      if ((init?.method ?? "GET").toUpperCase() === "PATCH") {
        const body = JSON.parse(String(init?.body ?? "{}"));
        current = { ...current, ...body };
        return jsonResponse(current);
      }
      return jsonResponse(current);
    });
    const { wrapper } = createWrapper();
    const { result } = renderHook(() => useEditorDoc("clip-1", { language: "id", hasFacecam: false }), {
      wrapper,
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    act(() => {
      result.current.dispatch({ type: "setHookText", text: "Hook bersama" });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    act(() => {
      result.current.dispatch({ type: "setAspect", aspect: "4:5" });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    const patchCalls = fetchMock.mock.calls.filter(
      (c) => String(c[1]?.method ?? "GET").toUpperCase() === "PATCH",
    );
    expect(patchCalls).toHaveLength(1);
    const sent = JSON.parse(String(patchCalls[0][1]!.body));
    expect(sent).toEqual({ hook_text: "Hook bersama", aspect: "4:5" });
  });
});
