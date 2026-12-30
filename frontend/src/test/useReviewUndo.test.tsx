import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ClipCrossItem } from "../api/clips";
import {
  describeDecision,
  EXIT_MS,
  UNDO_MS,
  useReviewUndo,
} from "../lib/useReviewUndo";
import { NO_COVER, NO_SOURCE_LABEL, soloGroup } from "./clipFixtures";

function makeClip(id: string, hook = `Hook ${id}`): ClipCrossItem {
  return {
    id,
    project_id: "proj-1",
    kind: "single",
    aspect: "9:16",
    origin: "ai",
    rank: 1,
    score: 85,
    llm_score: 85,
    heatmap_bonus: 0,
    signal_bonus: 0,
    category: "insight",
    reason: "Alasan",
    pieces: [{ start_sec: 0, end_sec: 30 }],
    layout_segments: [],
    style_override: {},
    style: null,
    overlays: [],
    hook_text: hook,
    hook_options: [],
    subtitles: [],
    captions: {},
    platform_uploads: {
      tiktok: { uploaded: false, uploaded_at: null },
      reels: { uploaded: false, uploaded_at: null },
      shorts: { uploaded: false, uploaded_at: null },
    },
    duration_sec: 30,
    status: "proposed",
    output_path: null,
    needs_rerender: false,
    created_at: "2026-12-07T00:00:00Z",
    updated_at: "2026-12-07T00:00:00Z",
    project_title: "Project 1",
    project_content_type: "podcast",
    active_render_job: null,
    materials_status: "idle",
    materials_stale: false,
    ...NO_SOURCE_LABEL,
    ...NO_COVER,
    group: soloGroup(id, "9:16", "proposed"),
  };
}

describe("useReviewUndo", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("hides a decided clip, keeps its snapshot in place during EXIT_MS", async () => {
    const a = makeClip("a");
    const b = makeClip("b");
    const c = makeClip("c");
    const send = vi.fn().mockResolvedValue(["b"]);
    const restore = vi.fn().mockResolvedValue(undefined);

    const { result, rerender } = renderHook(
      ({ items }) =>
        useReviewUndo({ items, send, restore, reducedMotion: false }),
      { initialProps: { items: [a, b, c] } },
    );

    await act(async () => {
      await result.current.decide("ready", [b]);
    });

    expect(result.current.leavingIds.has("b")).toBe(true);
    expect(result.current.visibleItems.map((x) => x.id)).toEqual(["a", "b", "c"]);

    // Fast refetch removes b from server items before EXIT_MS
    rerender({ items: [a, c] });
    expect(result.current.visibleItems.map((x) => x.id)).toEqual(["a", "b", "c"]);

    act(() => {
      vi.advanceTimersByTime(EXIT_MS);
    });
    expect(result.current.leavingIds.has("b")).toBe(false);
    expect(result.current.visibleItems.map((x) => x.id)).toEqual(["a", "c"]);
  });

  it("reducedMotion hides at once", async () => {
    const a = makeClip("a");
    const b = makeClip("b");
    const c = makeClip("c");
    const send = vi.fn().mockResolvedValue(["b"]);
    const restore = vi.fn().mockResolvedValue(undefined);

    const { result } = renderHook(() =>
      useReviewUndo({ items: [a, b, c], send, restore, reducedMotion: true }),
    );

    await act(async () => {
      await result.current.decide("ready", [b]);
    });

    expect(result.current.visibleItems.map((x) => x.id)).toEqual(["a", "c"]);
  });

  it("ignores a second decide on a leaving id", async () => {
    const a = makeClip("a");
    const b = makeClip("b");
    const send = vi.fn().mockResolvedValue(["a"]);
    const restore = vi.fn().mockResolvedValue(undefined);

    const { result } = renderHook(() =>
      useReviewUndo({ items: [a, b], send, restore, reducedMotion: false }),
    );

    await act(async () => {
      const p1 = result.current.decide("ready", [a]);
      const p2 = result.current.decide("ready", [a]);
      const [r1, r2] = await Promise.all([p1, p2]);
      expect(r1).toEqual({ ok: ["a"], failed: [] });
      expect(r2).toEqual({ ok: [], failed: [] });
    });

    expect(send).toHaveBeenCalledTimes(1);
  });

  it("failed send brings the clip back", async () => {
    const a = makeClip("a");
    const b = makeClip("b");
    const c = makeClip("c");
    const send = vi.fn().mockRejectedValue(new Error("boom"));
    const restore = vi.fn().mockResolvedValue(undefined);

    const { result } = renderHook(() =>
      useReviewUndo({ items: [a, b, c], send, restore, reducedMotion: false }),
    );

    let out: { ok: string[]; failed: string[] } | undefined;
    await act(async () => {
      out = await result.current.decide("ready", [b]);
    });

    expect(out).toEqual({ ok: [], failed: ["b"] });
    expect(result.current.visibleItems.map((x) => x.id)).toEqual(["a", "b", "c"]);
    expect(result.current.last).toBeNull();
  });

  it("partial bulk", async () => {
    const a = makeClip("a");
    const b = makeClip("b");
    const send = vi.fn().mockResolvedValue(["a"]);
    const restore = vi.fn().mockResolvedValue(undefined);

    const { result } = renderHook(() =>
      useReviewUndo({ items: [a, b], send, restore, reducedMotion: true }),
    );

    let out: { ok: string[]; failed: string[] } | undefined;
    await act(async () => {
      out = await result.current.decide("ready", [a, b]);
    });

    expect(out).toEqual({ ok: ["a"], failed: ["b"] });
    expect(result.current.last?.ids).toEqual(["a"]);
    expect(result.current.last?.message).toBe("1 klip disetujui ke siap render.");
    expect(result.current.visibleItems.map((x) => x.id)).toEqual(["b"]);
  });

  it("undo restores within UNDO_MS and not after", async () => {
    const a = makeClip("a");
    const b = makeClip("b");
    const send = vi.fn().mockResolvedValue(["b"]);
    const restore = vi.fn().mockResolvedValue(undefined);

    const first = renderHook(() =>
      useReviewUndo({ items: [a, b], send, restore, reducedMotion: true }),
    );

    await act(async () => {
      await first.result.current.decide("reject", [b]);
    });
    expect(first.result.current.last).not.toBeNull();

    let undone: string[] | null = null;
    await act(async () => {
      undone = await first.result.current.undo();
    });
    expect(undone).toEqual(["b"]);
    expect(restore).toHaveBeenCalledWith(["b"]);
    expect(first.result.current.last).toBeNull();

    // Second render: the capsule reports that the chance is over
    const restore2 = vi.fn().mockResolvedValue(undefined);
    const second = renderHook(() =>
      useReviewUndo({ items: [a, b], send, restore: restore2, reducedMotion: true }),
    );
    await act(async () => {
      await second.result.current.decide("reject", [b]);
    });
    const decision = second.result.current.last;
    act(() => {
      if (decision) second.result.current.expireLast(decision);
    });
    expect(second.result.current.last).toBeNull();
    let expired: string[] | null = null;
    await act(async () => {
      expired = await second.result.current.undo();
    });
    expect(expired).toBeNull();
    expect(restore2).not.toHaveBeenCalled();
  });

  it("expireLast clears only the current decision", async () => {
    const a = makeClip("a");
    const b = makeClip("b");
    const send = vi.fn(async (_kind: string, ids: string[]) => ids);
    const { result } = renderHook(() =>
      useReviewUndo({ items: [a, b], send, restore: vi.fn(), reducedMotion: true }),
    );
    await act(async () => {
      await result.current.decide("reject", [a]);
    });
    const older = result.current.last;
    await act(async () => {
      await result.current.decide("reject", [b]);
    });
    act(() => {
      if (older) result.current.expireLast(older);
    });
    expect(result.current.last?.ids).toEqual(["b"]);
  });

  it("keeps no timer of its own", async () => {
    const b = makeClip("b");
    const send = vi.fn().mockResolvedValue(["b"]);
    const { result } = renderHook(() =>
      useReviewUndo({ items: [b], send, restore: vi.fn(), reducedMotion: true }),
    );
    await act(async () => {
      await result.current.decide("reject", [b]);
    });
    act(() => {
      vi.advanceTimersByTime(UNDO_MS * 10);
    });
    expect(result.current.last).not.toBeNull();
  });

  it("undoes a newer decision while an earlier undo is still running", async () => {
    const a = makeClip("a");
    const b = makeClip("b");
    const send = vi.fn(async (_kind: string, ids: string[]) => ids);
    let release: () => void = () => undefined;
    const restore = vi.fn((ids: string[]) =>
      ids[0] === "a" ? new Promise<void>((done) => (release = done)) : Promise.resolve(),
    );
    const { result } = renderHook(() => useReviewUndo({ items: [a, b], send, restore, reducedMotion: true }));
    await act(async () => {
      await result.current.decide("reject", [a]);
    });
    let first: Promise<string[] | null> = Promise.resolve(null);
    act(() => {
      first = result.current.undo();
    });
    await act(async () => {
      await result.current.decide("reject", [b]);
    });
    let second: string[] | null = null;
    await act(async () => {
      second = await result.current.undo();
    });
    expect(second).toEqual(["b"]);
    await act(async () => {
      release();
      await first;
    });
    expect(result.current.last).toBeNull();
  });

  it("a failed undo ends the chance", async () => {
    const b = makeClip("b");
    const send = vi.fn().mockResolvedValue(["b"]);
    const restore = vi.fn().mockRejectedValue(new Error("gagal pulih"));
    const { result } = renderHook(() =>
      useReviewUndo({ items: [b], send, restore, reducedMotion: true }),
    );
    await act(async () => {
      await result.current.decide("reject", [b]);
    });
    await act(async () => {
      await expect(result.current.undo()).rejects.toThrow("gagal pulih");
    });
    expect(result.current.last).toBeNull();
  });

  it("undo clears hidden ids so the clip shows again after refetch", async () => {
    const a = makeClip("a");
    const b = makeClip("b");
    const send = vi.fn().mockResolvedValue(["b"]);
    const restore = vi.fn().mockResolvedValue(undefined);

    const { result, rerender } = renderHook(
      ({ items }) =>
        useReviewUndo({ items, send, restore, reducedMotion: true }),
      { initialProps: { items: [a, b] } },
    );

    await act(async () => {
      await result.current.decide("ready", [b]);
    });
    expect(result.current.visibleItems.map((x) => x.id)).toEqual(["a"]);

    await act(async () => {
      await result.current.undo();
    });
    rerender({ items: [a, b] });
    expect(result.current.visibleItems.map((x) => x.id)).toEqual(["a", "b"]);
  });

  it("describeDecision formats all 4 variants and truncates at 60 chars", () => {
    const longHook = "A".repeat(75);
    expect(describeDecision("ready", [makeClip("1", "Pendek")])).toBe(
      "Disetujui ke siap render: Pendek",
    );
    expect(describeDecision("reject", [makeClip("1", longHook)])).toBe(
      `Ditolak: ${"A".repeat(60)}...`,
    );
    expect(describeDecision("ready", [makeClip("1", "")])).toBe(
      "Disetujui ke siap render: Klip tanpa judul",
    );
    expect(describeDecision("ready", [makeClip("1"), makeClip("2")])).toBe(
      "2 klip disetujui ke siap render.",
    );
    expect(describeDecision("reject", [makeClip("1"), makeClip("2")])).toBe(
      "2 klip ditolak.",
    );
  });
});
