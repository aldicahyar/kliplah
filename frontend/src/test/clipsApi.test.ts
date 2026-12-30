import { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CLIP_KEYS,
  type ClipCrossItem,
  type ClipCrossListResponse,
  type ClipPreview,
  type ClipWithStyleOut,
  cancelClipRender,
  deleteVersion,
  fetchClips,
  getClipPreviewStatus,
  materialsPollInterval,
  regenerateMaterials,
  replaceClipInLists,
  requestClipPreview,
  updateClipCaptions,
  updateClipPieces,
} from "../api/clips";
import { ApiError } from "../api/client";
import { NO_COVER, NO_SOURCE_LABEL, soloGroup } from "./clipFixtures";

function makeClipItem(overrides: Partial<ClipCrossItem> = {}): ClipCrossItem {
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
    platform_uploads: {
      tiktok: { uploaded: false, uploaded_at: null },
      reels: { uploaded: false, uploaded_at: null },
      shorts: { uploaded: false, uploaded_at: null },
    },
    status: "proposed",
    needs_rerender: false,
    output_path: null,
    created_at: "2026-12-09T00:00:00Z",
    updated_at: "2026-12-09T00:00:00Z",
    duration_sec: 30,
    project_title: "Project",
    project_content_type: "podcast",
    active_render_job: null,
    materials_status: "idle",
    materials_stale: false,
    ...NO_SOURCE_LABEL,
    ...NO_COVER,
    group: soloGroup("clip-1", "9:16", "proposed"),
    ...overrides,
  };
}

function makeListResponse(items: ClipCrossItem[]): ClipCrossListResponse {
  return {
    items,
    total: items.length,
    total_pages: items.length > 0 ? 1 : 0,
    page: 1,
    page_size: 20,
    status_counts: {
      proposed: items.length,
      ready: 0,
      approved: 0,
      rejected: 0,
      rendering: 0,
      rendered: 0,
      render_failed: 0,
    },
  };
}

describe("clips API (V8)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("updateClipPieces sends PATCH with { pieces }", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ id: "clip-1", pieces: [{ project_id: "p1", start: 5, end: 40 }] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );

    const pieces = [{ project_id: "p1", start: 5, end: 40 }];
    await updateClipPieces("clip-1", pieces);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/clips/clip-1");
    expect(init?.method).toBe("PATCH");
    expect(JSON.parse(String(init?.body))).toEqual({ pieces });
  });

  it("updateClipCaptions sends PATCH with { captions }", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ id: "clip-1" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );

    const captions = { tiktok: { title: "Judul Baru" } };
    await updateClipCaptions("clip-1", captions);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/clips/clip-1");
    expect(init?.method).toBe("PATCH");
    expect(JSON.parse(String(init?.body))).toEqual({ captions });
  });

  it("regenerateMaterials sends POST /api/clips/{id}/materials", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ id: "clip-1", materials_status: "running" }), {
        status: 202,
        headers: { "Content-Type": "application/json" },
      }),
    );

    await regenerateMaterials("clip-1");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/clips/clip-1/materials");
    expect(init?.method).toBe("POST");
  });

  it("replaceClipInLists updates matching clip across multiple list caches", () => {
    const qc = new QueryClient();
    const keyA = CLIP_KEYS.list({ status: "proposed", page: 1 });
    const keyB = CLIP_KEYS.list({ status: "ready", page: 1 });
    qc.setQueryData(keyA, makeListResponse([makeClipItem({ id: "clip-1", hook_text: "Lama" })]));
    qc.setQueryData(
      keyB,
      makeListResponse([
        makeClipItem({ id: "clip-2", hook_text: "Lain" }),
        makeClipItem({ id: "clip-1", hook_text: "Lama" }),
      ]),
    );

    const updated = {
      ...makeClipItem({ id: "clip-1", hook_text: "Baru", materials_stale: true }),
      effective_style: {},
    } as unknown as ClipWithStyleOut;

    replaceClipInLists(qc, updated);

    expect(qc.getQueryData<ClipCrossListResponse>(keyA)?.items[0].hook_text).toBe("Baru");
    expect(qc.getQueryData<ClipCrossListResponse>(keyA)?.items[0].materials_stale).toBe(true);
    expect(qc.getQueryData<ClipCrossListResponse>(keyB)?.items[0].hook_text).toBe("Lain");
    expect(qc.getQueryData<ClipCrossListResponse>(keyB)?.items[1].hook_text).toBe("Baru");
  });

  it("materialsPollInterval returns 5000 when running and fallback is false or > 5000", () => {
    expect(materialsPollInterval([], false)).toBe(false);
    expect(materialsPollInterval([], 3000)).toBe(3000);
    expect(materialsPollInterval([makeClipItem({ materials_status: "idle" })], false)).toBe(false);
    expect(materialsPollInterval([makeClipItem({ materials_status: "running" })], false)).toBe(5000);
    expect(materialsPollInterval([makeClipItem({ materials_status: "running" })], 10000)).toBe(5000);
    expect(materialsPollInterval([makeClipItem({ materials_status: "running" })], 2000)).toBe(2000);
    expect(materialsPollInterval([makeClipItem({ materials_status: "running" })], 3000)).toBe(3000);
  });

  it("replaceClipInLists writes detail cache", () => {
    const qc = new QueryClient();
    const updated = {
      ...makeClipItem({ id: "clip-1", hook_text: "Baru" }),
      effective_style: { font_family: "Geist" },
    } as unknown as ClipWithStyleOut;

    replaceClipInLists(qc, updated);
    const detail = qc.getQueryData<ClipWithStyleOut>(CLIP_KEYS.detail("clip-1"));
    expect(detail?.hook_text).toBe("Baru");
    expect(detail?.effective_style).toEqual({ font_family: "Geist" });
  });

  it("requestClipPreview posts { at }, returns ClipPreview, and throws ApiError with server message on 409", async () => {
    const readyPayload: ClipPreview = {
      state: "ready",
      key: "0123456789abcdef",
      window_start: 2,
      window_end: 10,
      url: "/api/clips/clip-1/preview/0123456789abcdef/video",
    };
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(JSON.stringify(readyPayload), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: { code: "PREVIEW_UNAVAILABLE", message: "Video sumber sudah dihapus." },
          }),
          {
            status: 409,
            headers: { "Content-Type": "application/json" },
          },
        ),
      );

    const res = await requestClipPreview("clip-1", 2.5);
    expect(res).toEqual(readyPayload);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/clips/clip-1/preview");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({ at: 2.5 });

    await expect(requestClipPreview("clip-1", 2.5)).rejects.toSatisfy((err: unknown) => {
      return (
        err instanceof ApiError &&
        err.status === 409 &&
        err.message === "Video sumber sudah dihapus."
      );
    });
  });

  it("getClipPreviewStatus gets status { state, progress, message }", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({ state: "running", progress: 0.4, message: undefined }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        },
      ),
    );

    const res = await getClipPreviewStatus("clip-1", "abcdef0123456789");
    expect(res).toEqual({ state: "running", progress: 0.4 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe("/api/clips/clip-1/preview/abcdef0123456789");
  });

  it("fetchClips sends grouped=true only when grouped is true", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(() =>
        Promise.resolve(
          new Response(JSON.stringify(makeListResponse([])), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
        ),
      );

    await fetchClips({ status: "ready", grouped: true });
    await fetchClips({ status: "ready", grouped: false });
    await fetchClips({ status: "ready" });

    expect(fetchMock.mock.calls[0][0]).toBe("/api/clips?status=ready&grouped=true");
    expect(fetchMock.mock.calls[1][0]).toBe("/api/clips?status=ready");
    expect(fetchMock.mock.calls[2][0]).toBe("/api/clips?status=ready");
  });

  it("deleteVersion sends DELETE with keepalive: true and accepts 204", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 204 }));
    await expect(deleteVersion("ver-1")).resolves.toBeUndefined();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/clips/ver-1");
    expect(init?.method).toBe("DELETE");
    expect(init?.keepalive).toBe(true);
  });

  it("cancelClipRender sends POST /cancel-render", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ cancelled: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    await expect(cancelClipRender("ver-1")).resolves.toEqual({ cancelled: true });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/clips/ver-1/cancel-render");
    expect(init?.method).toBe("POST");
  });
});
