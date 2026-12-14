import { act, fireEvent, render, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RenderPreviewLayer } from "../editor/stage/RenderPreviewLayer";
import { useRenderPreview } from "../editor/stage/useRenderPreview";

function mouseMove(x: number, y: number, extra: Partial<PointerEventInit> = {}): PointerEvent {
  const ev = new MouseEvent("pointermove", {
    clientX: x,
    clientY: y,
    buttons: extra.buttons ?? 0,
    bubbles: true,
  });
  Object.defineProperty(ev, "pointerType", {
    value: extra.pointerType ?? "mouse",
    configurable: true,
  });
  return ev as unknown as PointerEvent;
}

function jsonRes(data: unknown, status = 200) {
  return Promise.resolve(
    new Response(JSON.stringify(data), {
      status,
      headers: { "Content-Type": "application/json" },
    }),
  );
}

describe("editor/useRenderPreview (V14 Task 5)", () => {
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

  it("dwell 700ms with mouse requests once; move <=4px keeps timer, >4px resets; touch/pen never triggers", async () => {
    fetchMock.mockImplementation(() =>
      jsonRes({
        state: "ready",
        key: "0123456789abcdef",
        window_start: 0,
        window_end: 8,
        url: "/api/clips/clip-1/preview/0123456789abcdef/video",
      }),
    );
    const flushNow = vi.fn().mockResolvedValue(true);
    const { result } = renderHook(() =>
      useRenderPreview({
        clipId: "clip-1",
        docRevision: 1,
        locked: false,
        flushNow,
        outTime: 2.5,
        playing: false,
        blocked: false,
      }),
    );

    // touch/pen never triggers
    act(() => {
      result.current.onPointerMove(mouseMove(100, 100, { pointerType: "touch" }));
      result.current.onPointerMove(mouseMove(100, 100, { pointerType: "pen" }));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(fetchMock).not.toHaveBeenCalled();

    // mouse button held down does not trigger
    act(() => {
      result.current.onPointerMove(mouseMove(100, 100, { buttons: 1 }));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(800);
    });
    expect(fetchMock).not.toHaveBeenCalled();

    // mouse dwell: move <= 4px keeps timer
    act(() => {
      result.current.onPointerMove(mouseMove(100, 100));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    act(() => {
      result.current.onPointerMove(mouseMove(103, 102)); // hypot(3,2)=3.6 <= 4
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200); // total 700ms from first move
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.current.view.visible).toBe(true);

    // move > 4px hides visible preview and resets dwell timer
    act(() => {
      result.current.onPointerMove(mouseMove(110, 100)); // +10px > 4px
    });
    expect(result.current.view.visible).toBe(false);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    // Still before 700ms at new point -> no second trigger yet
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Move > 4px again before 700ms -> resets timer again
    act(() => {
      result.current.onPointerMove(mouseMove(120, 100));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    // Reuses cached window (revision 1, at=2.5 inside 0..8) without extra request!
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.current.view.visible).toBe(true);
  });

  it("hides on pointerdown, key, leave, blur, and outTime change", async () => {
    fetchMock.mockImplementation(() =>
      jsonRes({
        state: "ready",
        key: "0123456789abcdef",
        window_start: 0,
        window_end: 8,
        url: "/api/clips/clip-1/preview/0123456789abcdef/video",
      }),
    );
    const flushNow = vi.fn().mockResolvedValue(true);
    let outTime = 1.0;
    const { result, rerender } = renderHook(
      ({ t }) =>
        useRenderPreview({
          clipId: "clip-1",
          docRevision: 1,
          locked: false,
          flushNow,
          outTime: t,
          playing: false,
          blocked: false,
        }),
      { initialProps: { t: outTime } },
    );

    const triggerVisible = async (x: number) => {
      act(() => {
        result.current.onPointerMove(mouseMove(x, 100));
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(700);
      });
      expect(result.current.view.visible).toBe(true);
    };

    // pointerdown
    await triggerVisible(50);
    act(() => {
      window.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    });
    expect(result.current.view.visible).toBe(false);

    // keydown
    await triggerVisible(70);
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true }));
    });
    expect(result.current.view.visible).toBe(false);

    // pointerleave
    await triggerVisible(90);
    act(() => {
      result.current.onPointerLeave();
    });
    expect(result.current.view.visible).toBe(false);

    // window blur
    await triggerVisible(110);
    act(() => {
      window.dispatchEvent(new Event("blur"));
    });
    expect(result.current.view.visible).toBe(false);

    // outTime change
    await triggerVisible(130);
    outTime = 2.0;
    rerender({ t: outTime });
    expect(result.current.view.visible).toBe(false);
  });

  it("does not trigger while blocked or playing", async () => {
    fetchMock.mockImplementation(() =>
      jsonRes({
        state: "ready",
        key: "0123456789abcdef",
        window_start: 0,
        window_end: 8,
        url: "/api/clips/clip-1/preview/0123456789abcdef/video",
      }),
    );
    const flushNow = vi.fn().mockResolvedValue(true);

    const { result, rerender } = renderHook(
      ({ blocked, playing }) =>
        useRenderPreview({
          clipId: "clip-1",
          docRevision: 1,
          locked: false,
          flushNow,
          outTime: 1.0,
          playing,
          blocked,
        }),
      { initialProps: { blocked: true, playing: false } },
    );

    act(() => {
      result.current.onPointerMove(mouseMove(100, 100));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(800);
    });
    expect(fetchMock).not.toHaveBeenCalled();

    rerender({ blocked: false, playing: true });
    act(() => {
      result.current.onPointerMove(mouseMove(120, 100));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(800);
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("flushNow false shows unsaved message and does not request; locked skips flushNow and requests", async () => {
    fetchMock.mockImplementation(() =>
      jsonRes({
        state: "ready",
        key: "0123456789abcdef",
        window_start: 0,
        window_end: 8,
        url: "/api/clips/clip-1/preview/0123456789abcdef/video",
      }),
    );
    const flushFail = vi.fn().mockResolvedValue(false);
    const { result, rerender } = renderHook(
      ({ locked, flushNow }) =>
        useRenderPreview({
          clipId: "clip-1",
          docRevision: 1,
          locked,
          flushNow,
          outTime: 1.0,
          playing: false,
          blocked: false,
        }),
      { initialProps: { locked: false, flushNow: flushFail } },
    );

    act(() => {
      result.current.onPointerMove(mouseMove(100, 100));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(700);
    });
    expect(flushFail).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.current.view.visible).toBe(false);
    expect(result.current.view.message).toBe("Perubahan belum tersimpan, pratinjau tidak dibuat.");

    const flushLocked = vi.fn().mockResolvedValue(false);
    rerender({ locked: true, flushNow: flushLocked });
    act(() => {
      result.current.onPointerMove(mouseMove(120, 100));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(700);
    });
    expect(flushLocked).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.current.view.visible).toBe(true);
  });

  it("running shows progress, polls 400ms until ready, then shows video at at-window_start", async () => {
    let pollCount = 0;
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        return jsonRes(
          {
            state: "running",
            key: "aabbccddeeff0011",
            window_start: 3.0,
            window_end: 11.0,
            progress: 0.2,
          },
          202,
        );
      }
      if (url.endsWith("/preview/aabbccddeeff0011")) {
        pollCount += 1;
        if (pollCount === 1) {
          return jsonRes({ state: "running", progress: 0.6 });
        }
        return jsonRes({ state: "ready", progress: 1.0 });
      }
      return jsonRes({});
    });

    const { result } = renderHook(() =>
      useRenderPreview({
        clipId: "clip-1",
        docRevision: 1,
        locked: false,
        flushNow: vi.fn().mockResolvedValue(true),
        outTime: 5.5,
        playing: false,
        blocked: false,
      }),
    );

    act(() => {
      result.current.onPointerMove(mouseMove(100, 100));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(700);
    });
    expect(result.current.view.visible).toBe(false);
    expect(result.current.view.progress).toBe(0.2);

    // First poll at 400ms
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(pollCount).toBe(1);
    expect(result.current.view.progress).toBe(0.6);
    expect(result.current.view.visible).toBe(false);

    // Second poll at +400ms -> ready
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    expect(pollCount).toBe(2);
    expect(result.current.view.visible).toBe(true);
    expect(result.current.view.progress).toBeNull();
    expect(result.current.view.url).toBe("/api/clips/clip-1/preview/aabbccddeeff0011/video");
    expect(result.current.view.startAt).toBeCloseTo(2.5, 5);
  });

  it("stale revision response is discarded and late response for older at is discarded", async () => {
    let resolveFirst!: (res: Response) => void;
    let callIdx = 0;
    fetchMock.mockImplementation(() => {
      callIdx += 1;
      if (callIdx === 1) {
        return new Promise<Response>((res) => {
          resolveFirst = res;
        });
      }
      return jsonRes({
        state: "ready",
        key: "2222222222222222",
        window_start: 10,
        window_end: 18,
        url: "/api/clips/clip-1/preview/2222222222222222/video",
      });
    });

    const { result, rerender } = renderHook(
      ({ docRevision, outTime }) =>
        useRenderPreview({
          clipId: "clip-1",
          docRevision,
          locked: false,
          flushNow: vi.fn().mockResolvedValue(true),
          outTime,
          playing: false,
          blocked: false,
        }),
      { initialProps: { docRevision: 1, outTime: 2.0 } },
    );

    // Trigger at revision 1
    act(() => {
      result.current.onPointerMove(mouseMove(100, 100));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(700);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Document changes to revision 2 before first response returns
    rerender({ docRevision: 2, outTime: 2.0 });
    await act(async () => {
      resolveFirst(
        new Response(
          JSON.stringify({
            state: "ready",
            key: "1111111111111111",
            window_start: 0,
            window_end: 8,
            url: "/api/clips/clip-1/preview/1111111111111111/video",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
      await Promise.resolve();
    });
    expect(result.current.view.visible).toBe(false);
    expect(result.current.view.url).toBeNull();

    // Now test late response for older outTime
    let resolveLateAt!: (res: Response) => void;
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((res) => {
          resolveLateAt = res;
        }),
    );
    act(() => {
      result.current.onPointerMove(mouseMove(120, 100));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(700);
    });

    // Seek to new outTime before older outTime resolves
    rerender({ docRevision: 2, outTime: 12.0 });
    await act(async () => {
      resolveLateAt(
        new Response(
          JSON.stringify({
            state: "ready",
            key: "3333333333333333",
            window_start: 0,
            window_end: 8,
            url: "/api/clips/clip-1/preview/3333333333333333/video",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
      await Promise.resolve();
    });
    expect(result.current.view.visible).toBe(false);
  });

  it("same revision and at inside cached window reuses without request", async () => {
    fetchMock.mockImplementation(() =>
      jsonRes({
        state: "ready",
        key: "0123456789abcdef",
        window_start: 4.0,
        window_end: 12.0,
        url: "/api/clips/clip-1/preview/0123456789abcdef/video",
      }),
    );
    const flushNow = vi.fn().mockResolvedValue(true);
    const { result, rerender } = renderHook(
      ({ outTime }) =>
        useRenderPreview({
          clipId: "clip-1",
          docRevision: 3,
          locked: false,
          flushNow,
          outTime,
          playing: false,
          blocked: false,
        }),
      { initialProps: { outTime: 5.0 } },
    );

    act(() => {
      result.current.onPointerMove(mouseMove(100, 100));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(700);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.current.view.startAt).toBeCloseTo(1.0, 5);

    // Move playhead within same cached window [4, 12)
    rerender({ outTime: 9.5 });
    expect(result.current.view.visible).toBe(false);
    act(() => {
      result.current.onPointerMove(mouseMove(130, 100));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(700);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.current.view.visible).toBe(true);
    expect(result.current.view.url).toBe("/api/clips/clip-1/preview/0123456789abcdef/video");
    expect(result.current.view.startAt).toBeCloseTo(5.5, 5);
  });

  it("409 shows server message for 3s", async () => {
    fetchMock.mockImplementation(() =>
      jsonRes(
        { error: { code: "PREVIEW_UNAVAILABLE", message: "Kotak facecam belum diatur." } },
        409,
      ),
    );
    const { result } = renderHook(() =>
      useRenderPreview({
        clipId: "clip-1",
        docRevision: 1,
        locked: false,
        flushNow: vi.fn().mockResolvedValue(true),
        outTime: 1.0,
        playing: false,
        blocked: false,
      }),
    );

    act(() => {
      result.current.onPointerMove(mouseMove(100, 100));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(700);
    });
    expect(result.current.view.visible).toBe(false);
    expect(result.current.view.message).toBe("Kotak facecam belum diatur.");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2900);
    });
    expect(result.current.view.message).toBe("Kotak facecam belum diatur.");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(result.current.view.message).toBeNull();
  });

  it("unmount during polling clears timers and does not set state", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    fetchMock.mockImplementation((_url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        return jsonRes(
          {
            state: "running",
            key: "aabbccddeeff0011",
            window_start: 0,
            window_end: 8,
            progress: 0.1,
          },
          202,
        );
      }
      return jsonRes({ state: "ready", progress: 1.0 });
    });

    const { result, unmount } = renderHook(() =>
      useRenderPreview({
        clipId: "clip-1",
        docRevision: 1,
        locked: false,
        flushNow: vi.fn().mockResolvedValue(true),
        outTime: 1.0,
        playing: false,
        blocked: false,
      }),
    );

    act(() => {
      result.current.onPointerMove(mouseMove(100, 100));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(700);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.current.view.progress).toBe(0.1);

    unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    // No polling requests fired after unmount
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(errSpy).not.toHaveBeenCalled();
  });

  it("moving pointer > 4px during in-flight flushNow or requestClipPreview cancels stale preview", async () => {
    let resolveFlush!: (ok: boolean) => void;
    const flushNow = vi.fn().mockImplementation(
      () =>
        new Promise<boolean>((r) => {
          resolveFlush = r;
        }),
    );
    fetchMock.mockImplementation(() =>
      jsonRes({
        state: "ready",
        key: "0123456789abcdef",
        window_start: 0,
        window_end: 8,
        url: "/api/clips/clip-1/preview/0123456789abcdef/video",
      }),
    );

    const { result, rerender } = renderHook(
      ({ fn }) =>
        useRenderPreview({
          clipId: "clip-1",
          docRevision: 1,
          locked: false,
          flushNow: fn,
          outTime: 1.0,
          playing: false,
          blocked: false,
        }),
      { initialProps: { fn: flushNow } },
    );

    act(() => {
      result.current.onPointerMove(mouseMove(100, 100));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(700);
    });
    expect(flushNow).toHaveBeenCalledTimes(1);

    // Move >4px while flushNow() is still pending -> stale sequence must invalidate it
    act(() => {
      result.current.onPointerMove(mouseMove(140, 100));
    });
    await act(async () => {
      resolveFlush(true);
      await Promise.resolve();
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.current.view.visible).toBe(false);

    // Now test moving >4px while POST /preview itself is in flight
    let resolvePost!: (res: Response) => void;
    fetchMock.mockImplementationOnce(
      () =>
        new Promise<Response>((r) => {
          resolvePost = r;
        }),
    );
    rerender({ fn: vi.fn().mockResolvedValue(true) });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(700);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    act(() => {
      result.current.onPointerMove(mouseMove(200, 100));
    });
    await act(async () => {
      resolvePost(
        new Response(
          JSON.stringify({
            state: "ready",
            key: "deadbeefdeadbeef",
            window_start: 0,
            window_end: 8,
            url: "/api/clips/clip-1/preview/deadbeefdeadbeef/video",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
      await Promise.resolve();
    });
    expect(result.current.view.visible).toBe(false);
  });

  it("moving pointer > 4px while running progress bar is shown cancels polling", async () => {
    fetchMock.mockImplementation((_url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        return jsonRes(
          {
            state: "running",
            key: "aabbccddeeff0011",
            window_start: 0,
            window_end: 8,
            progress: 0.2,
          },
          202,
        );
      }
      return jsonRes({ state: "ready", progress: 1.0 });
    });

    const { result } = renderHook(() =>
      useRenderPreview({
        clipId: "clip-1",
        docRevision: 1,
        locked: false,
        flushNow: vi.fn().mockResolvedValue(true),
        outTime: 1.0,
        playing: false,
        blocked: false,
      }),
    );

    act(() => {
      result.current.onPointerMove(mouseMove(100, 100));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(700);
    });
    expect(result.current.view.progress).toBe(0.2);

    act(() => {
      result.current.onPointerMove(mouseMove(130, 100));
    });
    expect(result.current.view.progress).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("polling handles failed and cancelled states cleanly", async () => {
    let pollResp: Record<string, unknown> = { state: "failed", message: "Gagal uji" };
    fetchMock.mockImplementation((_url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        return jsonRes(
          {
            state: "running",
            key: "aabbccddeeff0011",
            window_start: 0,
            window_end: 8,
            progress: 0.1,
          },
          202,
        );
      }
      return jsonRes(pollResp);
    });

    const { result } = renderHook(() =>
      useRenderPreview({
        clipId: "clip-1",
        docRevision: 1,
        locked: false,
        flushNow: vi.fn().mockResolvedValue(true),
        outTime: 1.0,
        playing: false,
        blocked: false,
      }),
    );

    act(() => {
      result.current.onPointerMove(mouseMove(100, 100));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1100);
    });
    expect(result.current.view.message).toBe("Gagal uji");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(result.current.view.message).toBeNull();

    pollResp = { state: "cancelled", progress: 0.2 };
    act(() => {
      result.current.onPointerMove(mouseMove(140, 100));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1100);
    });
    expect(result.current.view).toEqual({
      visible: false,
      url: null,
      startAt: 0,
      progress: null,
      message: null,
    });
  });

  it("does not trigger when DOM focus is inside an input element", async () => {
    const input = document.createElement("input");
    document.body.appendChild(input);
    input.focus();
    fetchMock.mockImplementation(() =>
      jsonRes({
        state: "ready",
        key: "0123456789abcdef",
        window_start: 0,
        window_end: 8,
        url: "/api/clips/clip-1/preview/0123456789abcdef/video",
      }),
    );
    try {
      const { result } = renderHook(() =>
        useRenderPreview({
          clipId: "clip-1",
          docRevision: 1,
          locked: false,
          flushNow: vi.fn().mockResolvedValue(true),
          outTime: 1.0,
          playing: false,
          blocked: false,
        }),
      );
      act(() => {
        result.current.onPointerMove(mouseMove(100, 100));
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(800);
      });
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      input.remove();
    }
  });

  it("RenderPreviewLayer omits autoPlay and seeks to startAt before playing", () => {
    const events: string[] = [];
    const playSpy = vi
      .spyOn(HTMLMediaElement.prototype, "play")
      .mockImplementation(function (this: HTMLMediaElement) {
        events.push(`play@${this.currentTime}`);
        return Promise.resolve();
      });
    try {
      const { container } = render(
        <RenderPreviewLayer
          view={{
            visible: true,
            url: "/api/clips/clip-1/preview/0123456789abcdef/video",
            startAt: 2.5,
            progress: null,
            message: null,
          }}
        />,
      );
      const video = container.querySelector("video")!;
      expect(video).not.toBeNull();
      expect(video.hasAttribute("autoplay")).toBe(false);
      expect(events).toEqual([]);
      fireEvent(video, new Event("loadedmetadata"));
      expect(video.currentTime).toBe(2.5);
      expect(events).toEqual(["play@2.5"]);
    } finally {
      playSpy.mockRestore();
    }
  });
});
