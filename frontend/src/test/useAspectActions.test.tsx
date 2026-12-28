import { useEffect, useRef } from "react";
import { act, render, renderHook, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router-dom";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAspectActions } from "../editor/aspect/useAspectActions";

const mountSpy = vi.fn();

vi.mock("../editor/ClipEditor", () => ({
  ClipEditor: ({ clipId }: { clipId: string }) => {
    const navigate = useNavigate();
    // Runs per mount, not per clipId: a reused instance would keep the old clip's undo history.
    const firstClipIdRef = useRef(clipId);
    useEffect(() => {
      mountSpy(firstClipIdRef.current);
    }, []);
    return (
      <div>
        <span>{`editing:${clipId}`}</span>
        <button type="button" onClick={() => navigate("/siap-render/c-new/sunting")}>
          Buka salinan
        </button>
      </div>
    );
  },
}));

import { ClipEditPage } from "../pages/ClipEditPage";

function makeWrapper() {
  const qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  );
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("editor/aspect/useAspectActions", () => {
  beforeEach(() => {
    mountSpy.mockClear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("change dispatches setAspect once", () => {
    const dispatch = vi.fn();
    const { result } = renderHook(
      () =>
        useAspectActions({
          clipId: "c1",
          locked: false,
          flushNow: vi.fn(async () => true),
          dispatch,
        }),
      { wrapper: makeWrapper() },
    );
    act(() => result.current.change("16:9"));
    expect(dispatch).toHaveBeenCalledExactlyOnceWith({ type: "setAspect", aspect: "16:9" });
  });

  it("waits for flushNow before POST; aborts without POST when flush fails and unlocked", async () => {
    const order: string[] = [];
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      order.push(`post:${init?.method}:${String(input)}`);
      return jsonResponse({ id: "c2", aspect: "16:9" }, 201);
    });
    const flushOk = vi.fn(async () => {
      order.push("flush");
      return true;
    });
    const { result } = renderHook(
      () =>
        useAspectActions({
          clipId: "c1",
          locked: false,
          flushNow: flushOk,
          dispatch: vi.fn(),
        }),
      { wrapper: makeWrapper() },
    );
    let ok = false;
    await act(async () => {
      ok = await result.current.duplicate("16:9");
    });
    expect(ok).toBe(true);
    expect(order).toEqual(["flush", "post:POST:/api/clips/c1/duplicate"]);
    expect(result.current.created).toEqual({ id: "c2", aspect: "16:9" });

    fetchSpy.mockClear();
    const flushFail = vi.fn(async () => false);
    const failed = renderHook(
      () =>
        useAspectActions({
          clipId: "c1",
          locked: false,
          flushNow: flushFail,
          dispatch: vi.fn(),
        }),
      { wrapper: makeWrapper() },
    );
    let failOk = true;
    await act(async () => {
      failOk = await failed.result.current.duplicate("1:1");
    });
    expect(failOk).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(failed.result.current.error).toBe(
      "Perubahan belum tersimpan. Simpan dulu sebelum menggandakan.",
    );
  });

  it("duplicates while the clip is locked even when flushNow returns false", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      jsonResponse({ id: "c-copy", aspect: "16:9" }, 201),
    );
    const { result } = renderHook(
      () =>
        useAspectActions({
          clipId: "c1",
          locked: true,
          flushNow: vi.fn(async () => false),
          dispatch: vi.fn(),
        }),
      { wrapper: makeWrapper() },
    );
    let ok = false;
    await act(async () => {
      ok = await result.current.duplicate("16:9");
    });
    expect(ok).toBe(true);
    expect(fetchSpy).toHaveBeenCalledWith(
      "/api/clips/c1/duplicate",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ aspect: "16:9" }),
      }),
    );
    expect(result.current.created).toEqual({ id: "c-copy", aspect: "16:9" });
  });

  it("prevents double-click duplicate POST and surfaces server ApiError message", async () => {
    let resolveResponse!: (res: Response) => void;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(
      () =>
        new Promise<Response>((res) => {
          resolveResponse = res;
        }),
    );
    const { result } = renderHook(
      () =>
        useAspectActions({
          clipId: "c1",
          locked: false,
          flushNow: vi.fn(async () => true),
          dispatch: vi.fn(),
        }),
      { wrapper: makeWrapper() },
    );

    let p1!: Promise<boolean>;
    let p2!: Promise<boolean>;
    act(() => {
      p1 = result.current.duplicate("16:9");
      p2 = result.current.duplicate("16:9");
    });
    expect(await p2).toBe(false);
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));

    await act(async () => {
      resolveResponse(
        jsonResponse(
          {
            error: {
              code: "INVALID_STATE",
              message:
                "Klip belum bisa digandakan karena project ini sedang dianalisis. Tunggu sampai analisisnya selesai.",
            },
          },
          409,
        ),
      );
      expect(await p1).toBe(false);
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(result.current.error).toBe(
      "Klip belum bisa digandakan karena project ini sedang dianalisis. Tunggu sampai analisisnya selesai.",
    );
    act(() => result.current.clearError());
    expect(result.current.error).toBeNull();
  });

  it("maps non-ApiError failures to the fallback Indonesian message without leaking technical text", async () => {
    const errLog = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { result } = renderHook(
      () =>
        useAspectActions({
          clipId: "c1",
          locked: false,
          flushNow: vi.fn(async () => {
            throw new TypeError("Unexpected internal boom");
          }),
          dispatch: vi.fn(),
        }),
      { wrapper: makeWrapper() },
    );
    await act(async () => {
      expect(await result.current.duplicate("16:9")).toBe(false);
    });
    expect(result.current.error).toBe("Gagal menggandakan klip.");
    expect(errLog).toHaveBeenCalled();
  });

  it("opening the copy starts a fresh editor instance", () => {
    render(
      <MemoryRouter initialEntries={["/siap-render/c-old/sunting"]}>
        <Routes>
          <Route path="/siap-render/:clipId/sunting" element={<ClipEditPage />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(screen.getByText("editing:c-old")).toBeInTheDocument();
    act(() => screen.getByRole("button", { name: "Buka salinan" }).click());
    expect(screen.getByText("editing:c-new")).toBeInTheDocument();
    expect(mountSpy).toHaveBeenCalledTimes(2);
    expect(mountSpy).toHaveBeenNthCalledWith(1, "c-old");
    expect(mountSpy).toHaveBeenNthCalledWith(2, "c-new");
  });
});
