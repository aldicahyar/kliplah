import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, apiFetch, apiText, apiUpload } from "../api/client";
import { CLIP_KEYS, useUpdateClipHook, type ClipCrossListResponse } from "../api/clips";
import {
  PROJECT_KEYS,
  useCreateProject,
  useDeleteProject,
  useProjects,
} from "../api/projects";
import { useHealth, useLanguages, useProfiles, useStyleTemplates } from "../api/system";
import {
  CLIP_STATUS_LABELS,
  PROJECT_STATUS_LABELS,
  STAGE_LABELS,
  STAGES_ORDER,
  formatBytesMb,
  formatClipCountsSentence,
  formatClipDuration,
  formatElapsedSince,
  formatRangeLabel,
  formatStageDuration,
  formatStallNotice,
  formatTimecode,
  parseHmsToSeconds,
  parseRangePairs,
} from "../lib/format";

function createWrapper(client: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return createElement(QueryClientProvider, { client }, children);
  };
}

describe("api/client", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("parses Indonesian error envelope (409/422) into ApiError with status and code", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: {
            code: "INVALID_STATE",
            message: "Project belum siap untuk diproses ulang.",
          },
        }),
        { status: 409, headers: { "Content-Type": "application/json" } },
      ),
    );

    await expect(apiFetch("/api/projects/p1/retry", { method: "POST" })).rejects.toMatchObject({
      name: "ApiError",
      status: 409,
      code: "INVALID_STATE",
      message: "Project belum siap untuk diproses ulang.",
    });
  });

  it("falls back to Indonesian message on non-JSON 500 response and network error", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response("Internal Server Error", { status: 500 }),
    );

    await expect(apiFetch("/api/projects")).rejects.toMatchObject({
      status: 500,
      code: "HTTP_500",
    });

    vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new TypeError("Failed to fetch"));

    try {
      await apiFetch("/api/projects");
      expect.unreachable("Should have thrown ApiError");
    } catch (err) {
      expect(err).toBeInstanceOf(ApiError);
      expect((err as ApiError).status).toBe(0);
      expect((err as ApiError).code).toBe("NETWORK_ERROR");
      expect((err as ApiError).message).toContain("Kliplah");
    }
  });

  it("handles 204 No Content without trying to parse JSON", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(null, { status: 204 }));
    const result = await apiFetch<void>("/api/projects/p1", { method: "DELETE" });
    expect(result).toBeUndefined();
  });

  it("apiUpload sends FormData without manually setting Content-Type header", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: true }), {
        status: 201,
        headers: { "Content-Type": "application/json" },
      }),
    );

    const formData = new FormData();
    formData.append("file", new Blob(["video"], { type: "video/mp4" }), "clip.mp4");

    await apiUpload("/api/projects/upload", formData);

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [, init] = fetchSpy.mock.calls[0];
    expect(init?.method).toBe("POST");
    expect(init?.body).toBe(formData);
    const headers = new Headers(init?.headers);
    expect(headers.has("Content-Type")).toBe(false);
  });

  it("apiText sends raw UTF-8 text body to /moments-import", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ imported: [1], missing: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );

    const payload = '{"moments": [{"start": 10, "end": 40}]}';
    const res = await apiText<{ imported: number[]; missing: number[] }>(
      "/api/projects/p1/moments-import?part=1",
      payload,
    );

    expect(res.imported).toEqual([1]);
    const [, init] = fetchSpy.mock.calls[0];
    expect(init?.method).toBe("POST");
    expect(init?.body).toBe(payload);
    const headers = new Headers(init?.headers);
    expect(headers.get("Content-Type")).toBe("text/plain; charset=utf-8");
  });
});

describe("lib/format", () => {
  it("exposes Indonesian labels and ordered pipeline stages", () => {
    expect(STAGES_ORDER).toEqual([
      "ingest",
      "audio",
      "transcribe",
      "translate",
      "signals",
      "moments",
      "prepare",
    ]);
    expect(PROJECT_STATUS_LABELS.awaiting_moments).toBe("MENUNGGU MOMEN");
    expect(STAGE_LABELS.transcribe).toBe("Transkrip");
    expect(CLIP_STATUS_LABELS.render_failed).toBe("RENDER GAGAL");
  });

  it("formats timecodes, clip durations, and range labels cleanly", () => {
    expect(formatTimecode(0)).toBe("00:00:00");
    expect(formatTimecode(3661)).toBe("01:01:01");
    expect(formatTimecode(-5)).toBe("00:00:00");

    expect(formatClipDuration(65)).toBe("01:05");
    expect(formatClipDuration(3661)).toBe("01:01:01");

    expect(formatRangeLabel([[1800, 3600]], 5000)).toBe("00:30:00–01:00:00");
    expect(formatRangeLabel(null, 4460)).toBe("01:14:20");
    expect(formatRangeLabel([], null)).toBe("—");
  });

  it("parses HH:MM:SS, MM:SS, and plain seconds and rejects malformed inputs", () => {
    expect(parseHmsToSeconds("01:02:03")).toBe(3723);
    expect(parseHmsToSeconds("05:30")).toBe(330);
    expect(parseHmsToSeconds("45")).toBe(45);

    expect(() => parseHmsToSeconds("")).toThrow();
    expect(() => parseHmsToSeconds("-10")).toThrow();
    expect(() => parseHmsToSeconds("01:75")).toThrow();
    expect(() => parseHmsToSeconds("abc")).toThrow();
  });

  it("validates range pairs and returns null when empty", () => {
    expect(parseRangePairs([{ start: "", end: "" }])).toBeNull();
    expect(
      parseRangePairs([
        { start: "00:30:00", end: "01:00:00" },
        { start: "", end: "" },
      ]),
    ).toEqual([[1800, 3600]]);

    expect(() => parseRangePairs([{ start: "00:30:00", end: "" }])).toThrow();
    expect(() => parseRangePairs([{ start: "01:00:00", end: "00:30:00" }])).toThrow();
  });

  it("formats clip counts as natural Indonesian prose", () => {
    expect(
      formatClipCountsSentence({
        proposed: 0,
        ready: 0,
        approved: 0,
        rendering: 0,
        rendered: 0,
        render_failed: 0,
        rejected: 0,
      }),
    ).toBe("Belum ada klip yang dibuat.");

    const sentence = formatClipCountsSentence({
      proposed: 4,
      ready: 2,
      approved: 0,
      rendering: 0,
      rendered: 3,
      render_failed: 0,
      rejected: 0,
    });
    expect(sentence).toContain("4 menunggu tinjau");
    expect(sentence).toContain("2 siap render");
    expect(sentence).toContain("3 selesai render");
    expect(sentence.endsWith(".")).toBe(true);
  });

  it("formats stage durations across seconds, minutes, and hours (j)", () => {
    expect(formatStageDuration(0)).toBe("0s");
    expect(formatStageDuration(45)).toBe("45s");
    expect(formatStageDuration(45.9)).toBe("45s");
    expect(formatStageDuration(-5)).toBe("0s");
    expect(formatStageDuration(Number.NaN)).toBe("0s");
    expect(formatStageDuration(60)).toBe("1m0s");
    expect(formatStageDuration(61)).toBe("1m1s");
    expect(formatStageDuration(120)).toBe("2m0s");
    expect(formatStageDuration(3600)).toBe("1j00m");
    expect(formatStageDuration(3725)).toBe("1j02m");
  });

  it("formats byte sizes in MB and GB", () => {
    expect(formatBytesMb(0)).toBe("0 MB");
    expect(formatBytesMb(-100)).toBe("0 MB");
    expect(formatBytesMb(Number.NaN)).toBe("0 MB");
    expect(formatBytesMb(2.5 * 1024 ** 2)).toBe("2.5 MB");
    expect(formatBytesMb(10 * 1024 ** 2)).toBe("10 MB");
    expect(formatBytesMb(125.6 * 1024 ** 2)).toBe("126 MB");
    expect(formatBytesMb(1.5 * 1024 ** 3)).toBe("1.5 GB");
  });

  it("computes elapsed seconds and stall notices only after > 60 seconds", () => {
    const nowMs = Date.parse("2026-12-03T10:01:00Z");

    expect(formatElapsedSince(null, nowMs)).toBeNull();
    expect(formatElapsedSince(undefined, nowMs)).toBeNull();
    expect(formatElapsedSince("bukan-tanggal", nowMs)).toBeNull();
    expect(formatElapsedSince("2026-12-03T10:00:00Z", nowMs)).toBe(60);
    expect(formatElapsedSince("2026-12-03T10:05:00Z", nowMs)).toBe(0);

    expect(formatStallNotice("2026-12-03T10:00:00Z", null, nowMs)).toBeNull();
    expect(formatStallNotice("2026-12-03T09:59:59Z", null, nowMs)).toBe(
      "Tidak ada kemajuan sejak 1m1s lalu",
    );
    expect(formatStallNotice(null, "2026-12-03T09:58:00Z", nowMs)).toBe(
      "Tidak ada kemajuan sejak 3m0s lalu",
    );
    expect(formatStallNotice(null, null, nowMs)).toBeNull();
  });

  it("formats contextual empty clip count prose by project status and active stage", () => {
    const emptyCounts = {
      proposed: 0,
      ready: 0,
      approved: 0,
      rendering: 0,
      rendered: 0,
      render_failed: 0,
      rejected: 0,
    };

    expect(formatClipCountsSentence(emptyCounts, { status: "queued" })).toBe(
      "Menunggu antrean proses.",
    );
    expect(formatClipCountsSentence(emptyCounts, { status: "awaiting_moments" })).toBe(
      "Menunggu impor daftar momen.",
    );
    expect(formatClipCountsSentence(emptyCounts, { status: "failed" })).toBe(
      "Proses berhenti sebelum klip dibuat.",
    );
    expect(formatClipCountsSentence(emptyCounts, { status: "ready" })).toBe(
      "Tidak ada klip yang memenuhi batas durasi.",
    );
    expect(
      formatClipCountsSentence(emptyCounts, {
        status: "processing",
        activeStage: "ingest",
        sourceType: "youtube",
      }),
    ).toBe("Sedang mengunduh video.");
    expect(
      formatClipCountsSentence(emptyCounts, {
        status: "processing",
        activeStage: "ingest",
        sourceType: "upload",
      }),
    ).toBe("Sedang menyiapkan video unggahan.");
    expect(
      formatClipCountsSentence(emptyCounts, { status: "processing", activeStage: "audio" }),
    ).toBe("Sedang mengekstrak audio dan jeda.");
    expect(
      formatClipCountsSentence(emptyCounts, { status: "processing", activeStage: "transcribe" }),
    ).toBe("Sedang membuat transkrip.");
    expect(
      formatClipCountsSentence(emptyCounts, { status: "processing", activeStage: "translate" }),
    ).toBe("Sedang menerjemahkan transkrip.");
    expect(
      formatClipCountsSentence(emptyCounts, { status: "processing", activeStage: "signals" }),
    ).toBe("Sedang membaca sinyal video.");
    expect(
      formatClipCountsSentence(emptyCounts, { status: "processing", activeStage: "moments" }),
    ).toBe("Sedang mencari momen klip.");
    expect(
      formatClipCountsSentence(emptyCounts, { status: "processing", activeStage: "prepare" }),
    ).toBe("Sedang menyiapkan pratinjau dan thumbnail klip.");
    expect(
      formatClipCountsSentence(emptyCounts, { status: "processing", activeStage: null }),
    ).toBe("Sedang memproses video.");
    expect(formatClipCountsSentence(emptyCounts, { status: "other" })).toBe(
      "Belum ada klip yang dibuat.",
    );
    expect(
      formatClipCountsSentence(
        { ...emptyCounts, ready: 2 },
        { status: "processing", activeStage: "prepare" },
      ),
    ).toBe("2 siap render.");
  });
});

describe("api/projects & api/system hooks", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("useProjects polls every 2000ms and mutations invalidate project list", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/projects" && (!init?.method || init.method === "GET")) {
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url === "/api/projects" && init?.method === "POST") {
        return new Response(JSON.stringify({ project: { id: "p1" }, job: { id: "j1" } }), {
          status: 201,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url === "/api/projects/p1" && init?.method === "DELETE") {
        return new Response(null, { status: 204 });
      }
      return new Response("Not Found", { status: 404 });
    });

    const client = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
      },
    });
    const invalidateSpy = vi.spyOn(client, "invalidateQueries");
    const wrapper = createWrapper(client);

    const { result: listHook } = renderHook(() => useProjects(), { wrapper });
    await waitFor(() => expect(listHook.current.isSuccess).toBe(true));

    const queryState = client.getQueryCache().find({ queryKey: PROJECT_KEYS.all });
    expect((queryState?.options as { refetchInterval?: number })?.refetchInterval).toBe(2000);

    const { result: createHook } = renderHook(() => useCreateProject(), { wrapper });
    await act(async () => {
      await createHook.current.mutateAsync({
        url: "https://youtube.com/watch?v=abc",
        target_language: "id",
        transcript_source: "auto",
      });
    });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: PROJECT_KEYS.all });

    const { result: deleteHook } = renderHook(() => useDeleteProject(), { wrapper });
    await act(async () => {
      await deleteHook.current.mutateAsync("p1");
    });
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: PROJECT_KEYS.all });
    expect(fetchSpy).toHaveBeenCalled();
  });

  it("exposes system hooks for health, profiles, languages, and style templates", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/system/health") {
        return new Response(
          JSON.stringify({
            ffmpeg: true,
            ffmpeg_has_libass: true,
            ollama: true,
            ollama_model: true,
            whisper_model_cached: true,
            disk_free_gb: 20,
            data_dir: "/tmp/data",
            db: true,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url === "/api/system/profiles") {
        return new Response(JSON.stringify({}), { status: 200 });
      }
      if (url === "/api/system/languages") {
        return new Response(JSON.stringify({ languages: [], low_confidence_prob: 0.5 }), {
          status: 200,
        });
      }
      if (url === "/api/style-templates") {
        return new Response(JSON.stringify([{ id: "tpl-def", name: "Default", is_default: true }]), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("Not Found", { status: 404 });
    });

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = createWrapper(client);

    const { result: h } = renderHook(() => useHealth(), { wrapper });
    const { result: p } = renderHook(() => useProfiles(), { wrapper });
    const { result: l } = renderHook(() => useLanguages(), { wrapper });
    const { result: s } = renderHook(() => useStyleTemplates(), { wrapper });

    await waitFor(() => {
      expect(h.current.isSuccess).toBe(true);
      expect(p.current.isSuccess).toBe(true);
      expect(l.current.isSuccess).toBe(true);
      expect(s.current.isSuccess).toBe(true);
    });
    expect(s.current.data).toEqual([{ id: "tpl-def", name: "Default", is_default: true }]);
  });

  it("useUpdateClipHook rolls back only target clip hook_text on error and invalidates onSettled (B-09)", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      new Response(JSON.stringify({ error: { code: "CONFLICT", message: "Konflik" } }), {
        status: 409,
        headers: { "Content-Type": "application/json" },
      }),
    );

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const listKey = CLIP_KEYS.list({ status: "proposed", page: 1 });
    client.setQueryData<ClipCrossListResponse>(listKey, {
      items: [
        { id: "c-1", hook_text: "Hook Lama", status: "proposed" } as ClipCrossListResponse["items"][number],
        { id: "c-2", hook_text: "Hook Dua", status: "proposed" } as ClipCrossListResponse["items"][number],
      ],
      total: 2,
      total_pages: 1,
      page: 1,
      page_size: 20,
      status_counts: {
        proposed: 2,
        ready: 0,
        approved: 0,
        rendering: 0,
        rendered: 0,
        render_failed: 0,
        rejected: 0,
      },
    });
    const invalidateSpy = vi.spyOn(client, "invalidateQueries");
    const wrapper = createWrapper(client);
    const { result } = renderHook(() => useUpdateClipHook(), { wrapper });

    let pending: Promise<unknown>;
    await act(async () => {
      pending = result.current.mutateAsync({ clipId: "c-1", hookText: "Hook Baru" }).catch(() => {});
      // Simulate another clip (c-2) being approved concurrently before c-1 fails
      client.setQueryData<ClipCrossListResponse>(listKey, (old) =>
        old
          ? {
              ...old,
              items: old.items.map((it) => (it.id === "c-2" ? { ...it, status: "ready" } : it)),
            }
          : old,
      );
      await pending;
    });

    const after = client.getQueryData<ClipCrossListResponse>(listKey)!;
    expect(after.items.find((i) => i.id === "c-1")?.hook_text).toBe("Hook Lama");
    expect(after.items.find((i) => i.id === "c-2")?.status).toBe("ready");
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: CLIP_KEYS.all });
  });
});
