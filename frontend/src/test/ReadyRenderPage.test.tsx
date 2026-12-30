import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppRoutes } from "../App";
import { VersionDeleteProvider } from "../components/clipGroup/VersionDeleteProvider";
import { NoticeProvider } from "../components/notice/NoticeProvider";
import { capsule, queryCapsule } from "./noticeHarness";
import type { ClipCrossItem, ClipCrossListResponse } from "../api/clips";
import { NO_COVER, NO_SOURCE_LABEL, soloGroup } from "./clipFixtures";
import { openVersions } from "./versionHarness";
import type { RenderQueueStatus } from "../api/system";

const HEALTHY_SYSTEM = {
  ffmpeg: true,
  ffmpeg_has_libass: true,
  ollama: true,
  ollama_model: true,
  whisper_model_cached: true,
  disk_free_gb: 24.5,
  data_dir: "C:/kliplah-data",
  db: true,
};

function makeRenderQueue(overrides: Partial<RenderQueueStatus> = {}): RenderQueueStatus {
  return {
    paused: false,
    queued_count: 0,
    running_count: 0,
    ready_count: 2,
    running_clip_id: null,
    avg_render_sec: null,
    sample_count: 0,
    fallback_min_sec: 14,
    fallback_max_sec: 70,
    ...overrides,
  };
}

function makeClip(overrides: Partial<ClipCrossItem> = {}): ClipCrossItem {
  return {
    id: "clip-1",
    project_id: "proj-1",
    kind: "single",
    aspect: "9:16",
    origin: "ai",
    rank: 1,
    score: 92,
    llm_score: 90,
    heatmap_bonus: 2,
    signal_bonus: 0,
    category: "kontras",
    reason: "Pernyataan pembuka langsung mematahkan anggapan umum soal modal awal.",
    pieces: [{ start_sec: 120, end_sec: 168 }],
    layout_segments: [],
    style_override: {},
    style: null,
    overlays: [],
    hook_text: "Modal besar justru bikin tim lambat?",
    hook_options: ["Modal besar justru bikin tim lambat?"],
    subtitles: [],
    captions: {},
    platform_uploads: {
      tiktok: { uploaded: false, uploaded_at: null },
      reels: { uploaded: false, uploaded_at: null },
      shorts: { uploaded: false, uploaded_at: null },
    },
    status: "ready",
    needs_rerender: false,
    output_path: null,
    created_at: "2026-11-30T06:00:00Z",
    updated_at: "2026-11-30T06:00:00Z",
    duration_sec: 48,
    project_title: "Wawancara Pendiri Startup Lokal",
    project_content_type: "podcast",
    active_render_job: null,
    materials_status: "idle",
    materials_stale: false,
    ...NO_SOURCE_LABEL,
    ...NO_COVER,
    group: soloGroup(overrides.id ?? "clip-1", overrides.aspect ?? "9:16", overrides.status ?? "ready"),
    ...overrides,
  };
}

function makeClipList(
  items: ClipCrossItem[],
  overrides: Partial<ClipCrossListResponse> = {},
): ClipCrossListResponse {
  const total = overrides.total ?? items.length;
  const pageSize = overrides.page_size ?? 20;
  return {
    items,
    total,
    total_pages: total > 0 ? Math.ceil(total / pageSize) : 0,
    page: 1,
    page_size: pageSize,
    status_counts: {
      proposed: 0,
      ready: items.length,
      approved: 0,
      rendering: 0,
      rendered: 0,
      render_failed: 0,
      rejected: 0,
    },
    ...overrides,
  };
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function renderReadyPage() {
  const client = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
      },
    },
  });
  return render(
    <QueryClientProvider client={client}>
      <NoticeProvider>
        <VersionDeleteProvider>
          <MemoryRouter initialEntries={["/siap-render"]}>
            <AppRoutes />
          </MemoryRouter>
        </VersionDeleteProvider>
      </NoticeProvider>
    </QueryClientProvider>,
  );
}

describe("ReadyRenderPage (/siap-render)", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("displays fallback 14–70s estimate when sample_count is 0 and historical avg_render_sec when sample_count > 0", async () => {
    const clips = [
      makeClip({ id: "clip-1", hook_text: "Klip satu" }),
      makeClip({ id: "clip-2", hook_text: "Klip dua" }),
    ];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.includes("/api/system/render-queue")) {
        return jsonResponse(makeRenderQueue({ sample_count: 0, avg_render_sec: null }));
      }
      if (url.includes("/api/clips")) return jsonResponse(makeClipList(clips));
      return jsonResponse({}, 404);
    });

    const { unmount } = renderReadyPage();

    expect(await screen.findByRole("heading", { name: "Siap render" })).toBeInTheDocument();
    expect(await screen.findByText(/2 klip siap dirender/i)).toBeInTheDocument();

    const fallbackBtn = await screen.findByRole("button", { name: /Render semua/i });
    expect(fallbackBtn).toHaveClass("btn-signal");
    expect(fallbackBtn).toHaveTextContent(/28 detik–2 menit 20 detik/i);
    expect(screen.getAllByRole("button", { name: /Render klip ini/i })[0]).toHaveTextContent(/14–70 detik/i);

    unmount();

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.includes("/api/system/render-queue")) {
        return jsonResponse(makeRenderQueue({ sample_count: 5, avg_render_sec: 25 }));
      }
      if (url.includes("/api/clips")) return jsonResponse(makeClipList(clips));
      return jsonResponse({}, 404);
    });

    renderReadyPage();

    expect(await screen.findByText(/2 klip siap dirender/i)).toBeInTheDocument();
    const avgBtn = await screen.findByRole("button", { name: /Render semua/i });
    expect(avgBtn).toHaveTextContent(/±50 detik/i);
    expect(screen.getAllByRole("button", { name: /Render klip ini/i })[0]).toHaveTextContent(/±25 detik/i);
  });

  it("calls bulkClips directly when N <= 10, and requires ConfirmBar when N = 11", async () => {
    const user = userEvent.setup();
    const twoClips = [
      makeClip({ id: "clip-1", hook_text: "Klip satu" }),
      makeClip({ id: "clip-2", hook_text: "Klip dua" }),
    ];

    const bulkPayloads: Array<{ ids: string[]; action: string }> = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.includes("/api/system/render-queue")) return jsonResponse(makeRenderQueue());
      if (url.includes("/api/clips/bulk") && init?.method === "POST") {
        bulkPayloads.push(JSON.parse(String(init.body)));
        return jsonResponse({ ok: ["clip-1", "clip-2"], failed: [] });
      }
      if (url.includes("/api/clips")) return jsonResponse(makeClipList(twoClips));
      return jsonResponse({}, 404);
    });

    const { unmount } = renderReadyPage();

    const directBtn = await screen.findByRole("button", { name: /Render semua/i });
    await user.click(directBtn);

    await waitFor(() => {
      expect(bulkPayloads).toHaveLength(1);
    });
    expect(bulkPayloads[0]).toEqual({ ids: ["clip-1", "clip-2"], action: "render" });
    expect(screen.queryByRole("region", { name: /konfirmasi/i })).not.toBeInTheDocument();

    unmount();

    const elevenClips = Array.from({ length: 11 }, (_, idx) =>
      makeClip({ id: `clip-${idx + 1}`, hook_text: `Klip ${idx + 1}` }),
    );
    const elevenBulkPayloads: Array<{ ids: string[]; action: string }> = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.includes("/api/system/render-queue")) return jsonResponse(makeRenderQueue());
      if (url.includes("/api/clips/bulk") && init?.method === "POST") {
        elevenBulkPayloads.push(JSON.parse(String(init.body)));
        return jsonResponse({ ok: elevenClips.map((c) => c.id), failed: [] });
      }
      if (url.includes("/api/clips")) return jsonResponse(makeClipList(elevenClips));
      return jsonResponse({}, 404);
    });

    renderReadyPage();

    const heavyBtn = await screen.findByRole("button", { name: /Render semua/i });
    await user.click(heavyBtn);

    // Must NOT call bulkClips before confirmation
    expect(elevenBulkPayloads).toHaveLength(0);

    const confirmRegion = await screen.findByRole("region", { name: /konfirmasi/i });
    expect(confirmRegion).toHaveTextContent(/11/);

    // Only one yellow .btn-signal on screen
    expect(document.querySelectorAll(".btn-signal")).toHaveLength(1);

    const confirmBtn = within(confirmRegion).getByRole("button", { name: /ya, lanjutkan/i });
    expect(confirmBtn).not.toHaveClass("btn-signal");
    await user.click(confirmBtn);

    await waitFor(() => {
      expect(elevenBulkPayloads).toHaveLength(1);
    });
    expect(elevenBulkPayloads[0].action).toBe("render");
    expect(elevenBulkPayloads[0].ids).toHaveLength(11);
  });

  it("toggles pause/resume render queue and syncs AppShell rail indicator", async () => {
    const user = userEvent.setup();
    let paused = false;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.includes("/api/system/render-queue/pause") && init?.method === "POST") {
        paused = true;
        return jsonResponse(makeRenderQueue({ paused: true }));
      }
      if (url.includes("/api/system/render-queue/resume") && init?.method === "POST") {
        paused = false;
        return jsonResponse(makeRenderQueue({ paused: false }));
      }
      if (url.includes("/api/system/render-queue")) {
        return jsonResponse(makeRenderQueue({ paused }));
      }
      if (url.includes("/api/clips")) {
        return jsonResponse(makeClipList([makeClip({ id: "clip-1" })]));
      }
      return jsonResponse({}, 404);
    });

    renderReadyPage();

    const rail = screen.getByRole("complementary");
    expect(await within(rail).findByText("ANTREAN RENDER: AKTIF")).toBeInTheDocument();

    const pauseBtn = await screen.findByRole("button", { name: "Jeda antrean" });
    await user.click(pauseBtn);

    expect(await within(rail).findByText("ANTREAN RENDER: DIJEDA")).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "Lanjutkan antrean" })).toBeInTheDocument();
    expect(capsule()).toHaveTextContent("Antrean render dijeda sementara.");
    expect(screen.queryByText("PEMBARUAN ANTREAN RENDER")).not.toBeInTheDocument();

    const railResumeBtn = within(rail).getByRole("button", { name: "Lanjutkan" });
    await user.click(railResumeBtn);

    expect(await within(rail).findByText("ANTREAN RENDER: AKTIF")).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "Jeda antrean" })).toBeInTheDocument();
  });

  it("supports per-clip Render klip ini, Tolak, and loading/error/empty states", async () => {
    const user = userEvent.setup();
    const renderCalls: string[] = [];
    const rejectCalls: string[] = [];
    let currentClips: ClipCrossItem[] = [
      makeClip({ id: "clip-1", hook_text: "Klip siap satu" }),
      makeClip({
        id: "clip-2",
        hook_text: "Klip sedang antre",
        active_render_job: {
          id: "job-1",
          status: "queued",
          progress: 0,
          error_code: null,
          error_message: null,
        },
      }),
    ];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.includes("/api/system/render-queue")) return jsonResponse(makeRenderQueue());
      if (url.includes("/api/clips/clip-1/render") && init?.method === "POST") {
        renderCalls.push("clip-1");
        return jsonResponse({ ...currentClips[0], status: "rendering" });
      }
      if (url.includes("/api/clips/clip-1/reject") && init?.method === "POST") {
        rejectCalls.push("clip-1");
        currentClips = currentClips.filter((c) => c.id !== "clip-1");
        return jsonResponse({ ...makeClip({ id: "clip-1" }), status: "rejected" });
      }
      if (url.includes("/api/clips")) return jsonResponse(makeClipList(currentClips));
      return jsonResponse({}, 404);
    });

    const { unmount } = renderReadyPage();

    expect(await screen.findByText("Klip siap satu")).toBeInTheDocument();
    expect(screen.getByText("SIAP RENDER")).toBeInTheDocument();
    expect(screen.getByText("DALAM ANTREAN RENDER")).toBeInTheDocument();

    const renderButtons = screen.getAllByRole("button", { name: /Render klip ini/i });
    expect(renderButtons[0]).toBeEnabled();
    expect(renderButtons[1]).toBeDisabled();

    await user.click(renderButtons[0]);
    await waitFor(() => {
      expect(renderCalls).toEqual(["clip-1"]);
    });
    await waitFor(() => expect(capsule()).toHaveTextContent("Klip dimasukkan ke antrean render."));

    const rejectButtons = screen.getAllByRole("button", { name: "Tolak" });
    await user.click(rejectButtons[0]);
    await waitFor(() => {
      expect(rejectCalls).toEqual(["clip-1"]);
    });

    unmount();

    // Empty state
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.includes("/api/system/render-queue")) return jsonResponse(makeRenderQueue());
      if (url.includes("/api/clips")) return jsonResponse(makeClipList([]));
      return jsonResponse({}, 404);
    });

    const { unmount: unmountEmpty } = renderReadyPage();
    expect(await screen.findByText(/BELUM ADA KLIP SIAP RENDER/i)).toBeInTheDocument();
    unmountEmpty();

    // Error state
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.includes("/api/system/render-queue")) return jsonResponse(makeRenderQueue());
      if (url.includes("/api/clips")) {
        return jsonResponse({ error: { code: "DB_ERR", message: "Basis data sibuk." } }, 500);
      }
      return jsonResponse({}, 404);
    });

    renderReadyPage();
    expect(await screen.findByText(/Basis data sibuk\./i)).toBeInTheDocument();
  });

  it("highlights matching clip via ?highlight= query parameter", async () => {
    const clips = [
      makeClip({ id: "clip-r1", hook_text: "Siap Normal" }),
      makeClip({ id: "clip-r2", hook_text: "Siap Sorotan" }),
    ];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.includes("/api/system/render-queue")) return jsonResponse(makeRenderQueue());
      if (url.includes("/api/clips")) return jsonResponse(makeClipList(clips));
      return jsonResponse({}, 404);
    });

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <NoticeProvider>
          <MemoryRouter initialEntries={["/siap-render?highlight=clip-r2"]}>
            <AppRoutes />
          </MemoryRouter>
        </NoticeProvider>
      </QueryClientProvider>,
    );

    const heading = await screen.findByRole("heading", { name: "Siap Sorotan" });
    expect(heading.closest("article")).toHaveAttribute("data-highlighted", "true");
    expect(heading.closest("article")).toHaveClass("is-search-highlighted");
  });

  it("V8: renders MaterialsStatusRow without trim/hook/caption editors and polls every 5s while running", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    let clipListCalls = 0;
    let materialsCalls = 0;
    let currentClip = makeClip({
      id: "clip-mat",
      hook_text: "Hook Siap Render",
      materials_status: "failed",
      materials_error: "Ollama sibuk.",
      materials_stale: true,
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.includes("/api/system/render-queue")) return jsonResponse(makeRenderQueue());
      if (url.endsWith("/api/clips/clip-mat/materials") && init?.method === "POST") {
        materialsCalls += 1;
        currentClip = { ...currentClip, materials_status: "running", materials_error: null };
        return jsonResponse({ ...currentClip, effective_style: {} }, 202);
      }
      if (url.includes("/api/clips")) {
        clipListCalls += 1;
        return jsonResponse(makeClipList([currentClip]));
      }
      return jsonResponse({}, 404);
    });

    renderReadyPage();
    await screen.findByRole("heading", { name: "Hook Siap Render" });

    expect(screen.getByText("Isi klip berubah sejak hook dan caption dibuat.")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Ollama sibuk.");
    expect(screen.queryByText("BATAS KLIP")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Tulis sendiri" })).not.toBeInTheDocument();
    expect(screen.queryByText("TIKTOK · REELS · SHORTS")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Coba lagi" }));
    expect(materialsCalls).toBe(1);
    expect(
      await screen.findByText("Membuat ulang hook dan caption... (biasanya 2-5 menit)"),
    ).toBeInTheDocument();

    const callsBeforePoll = clipListCalls;
    await vi.advanceTimersByTimeAsync(5200);
    expect(clipListCalls).toBeGreaterThan(callsBeforePoll);
    vi.useRealTimers();
  });

  it("shows Sunting lanjutan link for idle clips only", async () => {
    const idleClip = makeClip({ id: "clip-idle", hook_text: "Klip Diam", active_render_job: null });
    const queuedClip = makeClip({
      id: "clip-queued",
      hook_text: "Klip Antre",
      active_render_job: { id: "job-1", status: "queued", progress: 0 },
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.includes("/api/system/render-queue")) return jsonResponse(makeRenderQueue());
      if (url.includes("/api/projects")) return jsonResponse([]);
      if (url.includes("/api/clips")) return jsonResponse(makeClipList([idleClip, queuedClip]));
      return jsonResponse({}, 404);
    });

    renderReadyPage();
    await screen.findByRole("heading", { name: "Klip Diam" });

    const links = screen.getAllByRole("link", { name: "Sunting lanjutan" });
    expect(links).toHaveLength(1);
    expect(links[0]).toHaveAttribute("href", "/siap-render/clip-idle/sunting");
  });
});

describe("ReadyRenderPage kapsul", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  function stubReady(options: { queued?: boolean; readyStatus?: number; renderStatus?: number; bulkOk?: string[]; holdRestore?: Promise<void> } = {}) {
    const clip = makeClip({
      id: "clip-1",
      hook_text: "Klip siap satu",
      active_render_job: options.queued
        ? { id: "job-1", status: "queued", progress: 0, error_code: null, error_message: null }
        : null,
    });
    // A second clip that stays in the list, for tests that need another row during an undo.
    const others = options.holdRestore ? [makeClip({ id: "clip-9", hook_text: "Klip lain" })] : [];
    let currentClips = [clip, ...others];
    const posts: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.includes("/api/system/render-queue")) return jsonResponse(makeRenderQueue());
      if (init?.method === "POST") posts.push(url);
      if (url === "/api/clips/bulk") {
        return jsonResponse({ ok: options.bulkOk ?? [], errors: { "clip-1": "INVALID_STATE" } });
      }
      if (url === "/api/clips/clip-1/reject") {
        currentClips = currentClips.filter((c) => c.id !== "clip-1");
        return jsonResponse({ ...clip, status: "rejected" });
      }
      if (url === "/api/clips/clip-1/render" && options.renderStatus) {
        return jsonResponse({ error: { code: "ARCHIVED", message: "Project sudah diarsipkan." } }, options.renderStatus);
      }
      if (url === "/api/clips/clip-1/restore" && options.holdRestore) await options.holdRestore;
      if (url === "/api/clips/clip-1/restore") return jsonResponse({ ...clip, status: "proposed" });
      if (url === "/api/clips/clip-1/ready") {
        if (options.readyStatus) {
          return jsonResponse({ error: { code: "INVALID_STATE", message: "Klip belum bisa ditandai siap." } }, options.readyStatus);
        }
        currentClips = [clip];
        return jsonResponse({ ...clip, status: "ready" });
      }
      if (url.includes("/api/clips")) return jsonResponse(makeClipList(currentClips));
      return jsonResponse({}, 404);
    });
    return posts;
  }

  async function rejectFirst() {
    const user = userEvent.setup();
    renderReadyPage();
    await screen.findByText("Klip siap satu");
    await user.click(screen.getAllByRole("button", { name: "Tolak" })[0]);
    await waitFor(() => expect(queryCapsule()).not.toBeNull());
    return user;
  }

  it("Tolak offers Urungkan, which restores and then marks ready", async () => {
    const posts = stubReady();
    const user = await rejectFirst();
    expect(capsule()).toHaveTextContent("Klip dipindahkan ke arsip ditolak.");
    await user.click(within(capsule()).getByRole("button", { name: "Urungkan" }));
    await waitFor(() =>
      expect(posts).toEqual(["/api/clips/clip-1/reject", "/api/clips/clip-1/restore", "/api/clips/clip-1/ready"]),
    );
    expect(await screen.findByText("Klip siap satu")).toBeInTheDocument();
  });

  it("says that the render queue of a rejected queued clip was cancelled", async () => {
    stubReady({ queued: true });
    await rejectFirst();
    expect(capsule()).toHaveTextContent("Klip ditolak. Antrean rendernya dibatalkan.");
  });

  it("shows a page error when marking ready fails after the restore", async () => {
    stubReady({ readyStatus: 409 });
    const user = await rejectFirst();
    await user.click(within(capsule()).getByRole("button", { name: "Urungkan" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Klip belum bisa ditandai siap.");
    expect(screen.queryByText("Klip siap satu")).not.toBeInTheDocument();
  });

  it("a failed undo is not hidden behind an older error", async () => {
    const user = userEvent.setup();
    stubReady({ renderStatus: 409, readyStatus: 409 });
    renderReadyPage();
    await screen.findByText("Klip siap satu");
    await user.click(screen.getByRole("button", { name: /Render klip ini/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Project sudah diarsipkan.");
    await user.click(screen.getByRole("button", { name: "Tolak" }));
    await waitFor(() => expect(queryCapsule()).not.toBeNull());
    await user.click(within(capsule()).getByRole("button", { name: "Urungkan" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Klip belum bisa ditandai siap."));
  });

  it("a partly failed bulk render reports both, and a later success clears the alert", async () => {
    const user = userEvent.setup();
    stubReady({ bulkOk: ["clip-2"] });
    renderReadyPage();
    await screen.findByText("Klip siap satu");
    await user.click(screen.getByRole("button", { name: /Render semua/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent("1 klip gagal dimasukkan ke antrean render.");
    expect(capsule()).toHaveTextContent("1 klip dimasukkan ke antrean render.");
    await user.click(screen.getByRole("button", { name: /Render klip ini/i }));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
  });

  it("locks the clip actions while an undo is in flight", async () => {
    let release: () => void = () => undefined;
    stubReady({ holdRestore: new Promise<void>((done) => (release = done)) });
    const user = await rejectFirst();
    await screen.findByText("Klip lain");
    await waitFor(() => expect(screen.queryByText("Klip siap satu")).not.toBeInTheDocument());
    await user.click(within(capsule()).getByRole("button", { name: "Urungkan" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Tolak" })).toBeDisabled());
    release();
    await screen.findByText("Klip siap satu");
  });

  it("keeps a failed bulk render on the page, not in the capsule", async () => {
    const user = userEvent.setup();
    stubReady();
    renderReadyPage();
    await screen.findByText("Klip siap satu");
    await user.click(screen.getByRole("button", { name: /Render semua/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent("1 klip gagal dimasukkan ke antrean render.");
    expect(queryCapsule()).toBeNull();
  });
});

describe("ReadyRenderPage Render rasio terpilih (V20e)", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function stubGroup(
    clips: ClipCrossItem[],
    bulkHandler?: (ids: string[]) => Response,
  ) {
    const bulkPayloads: Array<{ ids: string[]; action: string }> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.includes("/api/system/render-queue")) return jsonResponse(makeRenderQueue());
      if (url.endsWith("/cancel-render")) return jsonResponse({ cancelled: false });
      if (init?.method === "DELETE") return new Response(null, { status: 204 });
      if (url === "/api/clips/bulk" && init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as { ids: string[]; action: string };
        bulkPayloads.push(body);
        return bulkHandler
          ? bulkHandler(body.ids)
          : jsonResponse({ ok: body.ids, errors: {} });
      }
      if (url.includes("/api/clips")) return jsonResponse(makeClipList(clips));
      return jsonResponse({}, 404);
    });
    return bulkPayloads;
  }

  /** Ticks the given rows; versions must be open. */
  function tick(...ids: string[]) {
    for (const id of ids) {
      fireEvent.click(within(document.getElementById(`clip-${id}`)!).getByRole("checkbox"));
    }
  }

  it("appears only once a clip of the group is ticked, and renders only the ticked ones", async () => {
    const members = [
      { id: "p", aspect: "9:16", status: "ready" },
      { id: "w", aspect: "16:9", status: "ready" },
      { id: "s", aspect: "1:1", status: "ready" },
    ];
    const clips = [
      makeClip({ id: "p", aspect: "9:16", group: { primary_id: "p", members } }),
      makeClip({ id: "w", aspect: "16:9", group: { primary_id: "p", members } }),
      makeClip({ id: "s", aspect: "1:1", group: { primary_id: "p", members } }),
    ];
    const bulkPayloads = stubGroup(clips);
    renderReadyPage();

    await waitFor(() => expect(document.getElementById("clip-p")).toBeInTheDocument());
    expect(screen.queryByRole("button", { name: /Render rasio terpilih/ })).toBeNull();
    openVersions("p");
    tick("p", "w");
    fireEvent.click(screen.getByRole("button", { name: "Render rasio terpilih (2)" }));
    await waitFor(() => expect(bulkPayloads).toEqual([{ ids: ["p", "w"], action: "render" }]));
    expect(capsule()).toHaveTextContent("2 klip masuk antrean render");
    expect(screen.queryByRole("button", { name: /Render rasio terpilih/ })).toBeNull();
  });

  it("counts only unqueued ticked clips, hides for a solo clip, and sits on an orphan group's first row", async () => {
    const members3 = [
      { id: "p", aspect: "9:16", status: "ready" },
      { id: "w", aspect: "16:9", status: "ready" },
      { id: "s", aspect: "1:1", status: "ready" },
    ];
    const clips = [
      makeClip({
        id: "w",
        aspect: "16:9",
        group: { primary_id: "p", members: members3 },
      }),
      makeClip({
        id: "s",
        aspect: "1:1",
        group: { primary_id: "p", members: members3 },
      }),
      makeClip({
        id: "solo",
        aspect: "9:16",
        group: { primary_id: "solo", members: [{ id: "solo", aspect: "9:16", status: "ready" }] },
      }),
      makeClip({
        id: "q-p",
        aspect: "9:16",
        group: {
          primary_id: "q-p",
          members: [
            { id: "q-p", aspect: "9:16", status: "ready" },
            { id: "q-v", aspect: "16:9", status: "ready" },
          ],
        },
        active_render_job: { id: "j1", status: "queued", progress: 0 },
      }),
      makeClip({
        id: "q-v",
        aspect: "16:9",
        group: {
          primary_id: "q-p",
          members: [
            { id: "q-p", aspect: "9:16", status: "ready" },
            { id: "q-v", aspect: "16:9", status: "ready" },
          ],
        },
      }),
    ];
    stubGroup(clips);
    renderReadyPage();

    await waitFor(() => expect(document.getElementById("clip-w")).toBeInTheDocument());
    tick("solo");
    expect(screen.queryByRole("button", { name: /Render rasio terpilih/ })).toBeNull();
    tick("s");
    expect(
      within(document.getElementById("clip-w")!).getByRole("button", { name: "Render rasio terpilih (1)" }),
    ).toBeEnabled();
    openVersions("q-p");
    tick("q-p");
    expect(screen.getAllByRole("button", { name: /Render rasio terpilih/ })).toHaveLength(1);
    tick("q-v");
    expect(
      within(document.getElementById("clip-q-p")!).getByRole("button", { name: "Render rasio terpilih (1)" }),
    ).toBeEnabled();
  });

  it("is disabled while both twins of one ratio are ticked, and re-enabled once one twin is deleted", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const members = [
      { id: "p", aspect: "9:16", status: "ready" },
      { id: "w1", aspect: "16:9", status: "ready" },
      { id: "w2", aspect: "16:9", status: "ready" },
    ];
    const clips = [
      makeClip({ id: "p", aspect: "9:16", group: { primary_id: "p", members } }),
      makeClip({ id: "w1", aspect: "16:9", group: { primary_id: "p", members } }),
      makeClip({ id: "w2", aspect: "16:9", group: { primary_id: "p", members } }),
    ];
    const bulkPayloads = stubGroup(clips);
    renderReadyPage();

    await waitFor(() => expect(document.getElementById("clip-p")).toBeInTheDocument());
    openVersions("p");
    tick("p", "w1");
    expect(screen.getByRole("button", { name: "Render rasio terpilih (2)" })).toBeEnabled();
    tick("w2");
    const btn = screen.getByRole("button", { name: "Render rasio terpilih (3)" });
    expect(btn).toBeDisabled();
    expect(btn).toHaveAccessibleDescription("Ada 2 klip 16:9 yang dicentang. Pilih salah satu saja.");
    // Per-row Render remains enabled
    expect(screen.getAllByRole("button", { name: /Render klip ini/ })[0]).toBeEnabled();

    const w2Row = document.getElementById("clip-w2")!;
    const delBtn = within(w2Row).getByRole("button", { name: /Hapus versi 16:9/ });
    fireEvent(delBtn, new MouseEvent("pointerdown", { button: 0, bubbles: true, cancelable: true }));
    await act(async () => {
      vi.advanceTimersByTime(800);
    });

    const enabledBtn = await screen.findByRole("button", { name: "Render rasio terpilih (2)" });
    expect(enabledBtn).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: /^Render semua \(2 klip/ }));
    await waitFor(() => expect(bulkPayloads).toEqual([{ ids: ["p", "w1"], action: "render" }]));
  });

  it("reports only succeeded count in capsule and failed count on the page for partial failure", async () => {
    const members = [
      { id: "p", aspect: "9:16", status: "ready" },
      { id: "w", aspect: "16:9", status: "ready" },
    ];
    const clips = [
      makeClip({ id: "p", aspect: "9:16", group: { primary_id: "p", members } }),
      makeClip({ id: "w", aspect: "16:9", group: { primary_id: "p", members } }),
    ];
    stubGroup(clips, () => jsonResponse({ ok: ["p"], errors: { w: "INVALID_STATE" } }));
    renderReadyPage();

    await waitFor(() => expect(document.getElementById("clip-p")).toBeInTheDocument());
    openVersions("p");
    tick("p", "w");
    fireEvent.click(screen.getByRole("button", { name: "Render rasio terpilih (2)" }));
    await waitFor(() => expect(capsule()).toHaveTextContent("1 klip masuk antrean render"));
    expect(await screen.findByRole("alert")).toHaveTextContent("1 klip gagal dimasukkan ke antrean render.");
  });
});
