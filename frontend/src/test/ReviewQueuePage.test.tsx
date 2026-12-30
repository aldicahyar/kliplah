import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppRoutes } from "../App";
import type { ClipCrossItem, ClipCrossListResponse } from "../api/clips";
import { NO_COVER, NO_SOURCE, NO_SOURCE_LABEL, soloGroup } from "./clipFixtures";
import type { ProjectSummary } from "../api/projects";
import { NoticeProvider } from "../components/notice/NoticeProvider";
import { capsule, queryCapsule } from "./noticeHarness";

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

function makeProject(overrides: Partial<ProjectSummary> = {}): ProjectSummary {
  return {
    source: NO_SOURCE,
    id: "proj-1",
    source_type: "youtube",
    youtube_url: "https://www.youtube.com/watch?v=abc123",
    video_id: "abc123",
    original_filename: null,
    title: "Wawancara Pendiri Startup Lokal",
    channel: "Kanal Redaksi",
    duration_sec: 4460,
    has_heatmap: true,
    content_type: "podcast",
    ranges: null,
    focus_prompt: null,
    source_language: "id",
    target_language: "id",
    transcript_source: "whisper",
    moment_source: "ollama",
    max_clips: 5,
    min_clip_sec: 25,
    max_clip_sec: 75,
    style: {},
    style_template_id: null,
    facecam_box: null,
    signals_available: {},
    status: "done",
    last_completed_stage: "clips",
    stage_timings: null,
    whisper_model: "medium",
    clip_aspect: "9:16",
    frame_mode: "auto",
    source_resolution_class: null,
    keep_source: false,
    source_deleted_at: null,
    last_activity_at: "2026-11-30T06:00:00Z",
    first_opened_at: null,
    created_at: "2026-11-30T05:50:00Z",
    updated_at: "2026-11-30T06:00:00Z",
    active_job: null,
    last_error: null,
    clip_counts: {
      proposed: 3,
      ready: 0,
      approved: 0,
      rendering: 0,
      rendered: 0,
      render_failed: 0,
      rejected: 0,
    },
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
    hook_options: [
      "Modal besar justru bikin tim lambat?",
      "Kenapa pendiri ini menolak pendanaan awal?",
      "Tiga bulan pertama tanpa gaji di garasi",
    ],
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
    group: soloGroup(overrides.id ?? "clip-1", overrides.aspect ?? "9:16", overrides.status ?? "proposed"),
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
      proposed: items.length,
      ready: 0,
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

function renderReviewQueue() {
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
        <MemoryRouter initialEntries={["/tinjau"]}>
          <AppRoutes />
        </MemoryRouter>
      </NoticeProvider>
    </QueryClientProvider>,
  );
}

describe("ReviewQueuePage (/tinjau)", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("renders lead entry for first item, compact entries for subsequent items, and zero <video> elements", async () => {
    const clip1 = makeClip({ id: "clip-1", score: 92, hook_text: "Hook Utama Pertama" });
    const clip2 = makeClip({
      id: "clip-2",
      score: 78,
      hook_text: "Hook Kedua Lebih Padat",
      reason: "Alasan singkat untuk klip kedua.",
      duration_sec: 35,
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/system/health") return jsonResponse(HEALTHY_SYSTEM);
      if (url === "/api/projects") return jsonResponse([makeProject()]);
      if (url.startsWith("/api/clips")) return jsonResponse(makeClipList([clip1, clip2]));
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const { container } = renderReviewQueue();

    expect(screen.getByRole("heading", { name: "Antrean tinjau" })).toBeInTheDocument();
    expect(await screen.findByText(/2 klip menunggu keputusan/i)).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 3, name: "Hook Utama Pertama" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 3, name: "Hook Kedua Lebih Padat" })).toBeInTheDocument();

    const articles = container.querySelectorAll("article.clip-entry");
    expect(articles).toHaveLength(2);
    expect(articles[0]).toHaveClass("clip-entry--lead");
    expect(articles[1]).toHaveClass("clip-entry--compact");

    // Non-negotiable: NO <video> element on /tinjau
    expect(container.querySelector("video")).toBeNull();

    // Header 'Setuju terpilih' (.btn-signal) was removed in V6 in favor of BulkActionBar
    expect(container.querySelectorAll(".btn-signal")).toHaveLength(0);
  });

  it("switches hook option via PATCH /api/clips/{id} with hook_text", async () => {
    const user = userEvent.setup();
    const clip1 = makeClip({
      id: "clip-1",
      hook_text: "Modal besar justru bikin tim lambat?",
      hook_options: [
        "Modal besar justru bikin tim lambat?",
        "Kenapa pendiri ini menolak pendanaan awal?",
        "Tiga bulan pertama tanpa gaji di garasi",
      ],
    });

    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url === "/api/system/health") return jsonResponse(HEALTHY_SYSTEM);
      if (url === "/api/projects") return jsonResponse([makeProject()]);
      if (url.startsWith("/api/clips?") && method === "GET") {
        return jsonResponse(makeClipList([clip1]));
      }
      if (url === "/api/clips/clip-1" && method === "PATCH") {
        const body = JSON.parse(String(init?.body)) as { hook_text: string };
        return jsonResponse({ ...clip1, hook_text: body.hook_text });
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });

    renderReviewQueue();

    const hookBtn = await screen.findByRole("button", {
      name: /Kenapa pendiri ini menolak pendanaan awal\?/i,
    });
    await user.click(hookBtn);

    await waitFor(() => {
      const patchCall = fetchMock.mock.calls.find(
        ([u, i]) => String(u) === "/api/clips/clip-1" && i?.method === "PATCH",
      );
      expect(patchCall).toBeDefined();
      expect(JSON.parse(String(patchCall?.[1]?.body))).toEqual({
        hook_text: "Kenapa pendiri ini menolak pendanaan awal?",
      });
    });
  });

  it("supports multi-select checkboxes and bulk 'Setuju' via POST /api/clips/bulk", async () => {
    const user = userEvent.setup();
    const clip1 = makeClip({ id: "clip-1", hook_text: "Klip Satu" });
    const clip2 = makeClip({ id: "clip-2", hook_text: "Klip Dua" });

    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url === "/api/system/health") return jsonResponse(HEALTHY_SYSTEM);
      if (url === "/api/projects") return jsonResponse([makeProject()]);
      if (url.startsWith("/api/clips?") && method === "GET") {
        return jsonResponse(makeClipList([clip1, clip2]));
      }
      if (url === "/api/clips/bulk" && method === "POST") {
        return jsonResponse({ ok: ["clip-1", "clip-2"], errors: {} });
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });

    renderReviewQueue();

    const checkboxes = await screen.findAllByRole("checkbox", { name: /Pilih klip/i });
    expect(checkboxes).toHaveLength(2);
    expect(screen.queryByRole("region", { name: "Aksi klip terpilih" })).not.toBeInTheDocument();

    await user.click(checkboxes[0]);
    await user.click(checkboxes[1]);

    const bulkBtn = await screen.findByRole("button", { name: "Setuju" });
    expect(bulkBtn).toBeEnabled();
    await user.click(bulkBtn);

    await waitFor(() => {
      const bulkCall = fetchMock.mock.calls.find(
        ([u, i]) => String(u) === "/api/clips/bulk" && i?.method === "POST",
      );
      expect(bulkCall).toBeDefined();
      expect(JSON.parse(String(bulkCall?.[1]?.body))).toEqual({
        ids: ["clip-1", "clip-2"],
        action: "ready",
      });
    });
  });

  it("rejects clips below score with inline confirmation (no window.confirm) via POST /api/clips/reject-below", async () => {
    const user = userEvent.setup();
    const confirmSpy = vi.spyOn(window, "confirm");
    const clip1 = makeClip({ id: "clip-1", score: 85 });

    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url === "/api/system/health") return jsonResponse(HEALTHY_SYSTEM);
      if (url === "/api/projects") return jsonResponse([makeProject()]);
      if (url.startsWith("/api/clips?") && method === "GET") {
        return jsonResponse(makeClipList([clip1]));
      }
      if (url === "/api/clips/reject-below" && method === "POST") {
        return jsonResponse({ rejected_count: 3 });
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });

    renderReviewQueue();

    const minScoreInput = await screen.findByLabelText(/Skor minimum/i);
    fireEvent.change(minScoreInput, { target: { value: "65" } });

    const rejectBelowTrigger = await screen.findByRole("button", {
      name: /Tolak semua di bawah skor 65/i,
    });
    await user.click(rejectBelowTrigger);

    // Inline confirmation appears, window.confirm is NOT called
    expect(confirmSpy).not.toHaveBeenCalled();
    const confirmRejectBtn = await screen.findByRole("button", { name: /Ya, tolak semua/i });
    await user.click(confirmRejectBtn);

    await waitFor(() => {
      const call = fetchMock.mock.calls.find(
        ([u, i]) => String(u) === "/api/clips/reject-below" && i?.method === "POST",
      );
      expect(call).toBeDefined();
      expect(JSON.parse(String(call?.[1]?.body))).toEqual({
        min_score: 65,
      });
    });
    await waitFor(() => expect(capsule()).toHaveTextContent(/3 klip di bawah skor \d+ ditolak\./));
    expect(screen.queryByText("PEMBARUAN ANTREAN")).not.toBeInTheDocument();
  });

  it("handles keyboard shortcuts J, K, A, X, Z and ignores them inside inputs", async () => {
    const user = userEvent.setup();
    const clip1 = makeClip({ id: "clip-1", hook_text: "Klip Fokus 1" });
    const clip2 = makeClip({ id: "clip-2", hook_text: "Klip Fokus 2" });

    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url === "/api/system/health") return jsonResponse(HEALTHY_SYSTEM);
      if (url === "/api/projects") return jsonResponse([makeProject()]);
      if (url.startsWith("/api/clips?") && method === "GET") {
        return jsonResponse(makeClipList([clip1, clip2]));
      }
      if (url === "/api/clips/clip-2/ready" && method === "POST") {
        return jsonResponse({ ...clip2, status: "ready" });
      }
      if (url === "/api/clips/clip-1/reject" && method === "POST") {
        return jsonResponse({ ...clip1, status: "rejected" });
      }
      if (url === "/api/clips/clip-1/restore" && method === "POST") {
        return jsonResponse({ ...clip1, status: "proposed" });
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });

    const { container } = renderReviewQueue();

    await screen.findByRole("heading", { level: 3, name: "Klip Fokus 1" });

    const getArticles = () => container.querySelectorAll("article.clip-entry");
    expect(getArticles()[0]).toHaveAttribute("data-focused", "true");

    // J moves focus to clip-2
    await user.keyboard("j");
    expect(getArticles()[1]).toHaveAttribute("data-focused", "true");
    expect(getArticles()[1]).toHaveAttribute("aria-current", "true");

    // A approves clip-2
    await user.keyboard("a");
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          ([u, i]) => String(u) === "/api/clips/clip-2/ready" && i?.method === "POST",
        ),
      ).toBe(true);
    });

    // K moves focus back to clip-1
    await user.keyboard("k");
    expect(getArticles()[0]).toHaveAttribute("data-focused", "true");

    // X rejects clip-1
    await user.keyboard("x");
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          ([u, i]) => String(u) === "/api/clips/clip-1/reject" && i?.method === "POST",
        ),
      ).toBe(true);
    });

    // Z undoes last action (clip-1 reject -> restore)
    await user.keyboard("z");
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          ([u, i]) => String(u) === "/api/clips/clip-1/restore" && i?.method === "POST",
        ),
      ).toBe(true);
    });

    // Shortcuts must be ignored when focus is inside an input/select
    const minScoreInput = screen.getByLabelText(/Skor minimum/i);
    minScoreInput.focus();
    const callCountBefore = fetchMock.mock.calls.length;
    await user.keyboard("a");
    expect(fetchMock.mock.calls.length).toBe(callCountBefore);
  });

  it("renders loading, error, empty, and pagination states", async () => {
    const user = userEvent.setup();
    let mode: "error" | "empty" | "paged" = "error";

    const page1Clips = [makeClip({ id: "clip-p1", hook_text: "Halaman Satu" })];
    const page2Clips = [makeClip({ id: "clip-p2", hook_text: "Halaman Dua" })];

    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/system/health") return jsonResponse(HEALTHY_SYSTEM);
      if (url === "/api/projects") return jsonResponse([makeProject()]);
      if (url.startsWith("/api/clips")) {
        if (mode === "error") {
          return jsonResponse(
            { error: { code: "DB_ERROR", message: "Gagal memuat antrean tinjau." } },
            500,
          );
        }
        if (mode === "empty") {
          return jsonResponse(makeClipList([], { total: 0 }));
        }
        const parsed = new URL(url, "http://localhost");
        const page = Number(parsed.searchParams.get("page") ?? "1");
        if (page === 2) {
          return jsonResponse(makeClipList(page2Clips, { total: 25, page: 2, page_size: 20 }));
        }
        return jsonResponse(makeClipList(page1Clips, { total: 25, page: 1, page_size: 20 }));
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    // 1. Loading & Error state
    const { unmount } = renderReviewQueue();
    expect(screen.getByText(/Memuat antrean tinjau/i)).toBeInTheDocument();

    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText(/Gagal memuat antrean tinjau/i)).toBeInTheDocument();
    unmount();

    // 2. Empty state
    mode = "empty";
    const emptyRender = renderReviewQueue();
    await screen.findByText(/Belum ada klip menunggu tinjauan/i);
    emptyRender.unmount();

    // 3. Pagination state
    mode = "paged";
    renderReviewQueue();
    await screen.findByRole("heading", { level: 3, name: "Halaman Satu" });

    const prevBtn = screen.getByRole("button", { name: /Sebelumnya/i });
    const nextBtn = screen.getByRole("button", { name: /Berikutnya/i });
    expect(prevBtn).toBeDisabled();
    expect(nextBtn).toBeEnabled();

    await user.click(nextBtn);
    await screen.findByRole("heading", { level: 3, name: "Halaman Dua" });

    expect(
      fetchMock.mock.calls.some(([u]) => String(u).includes("page=2")),
    ).toBe(true);
  });

  it("updates headline and active highlight immediately on hook click before refetch and rolls back on PATCH failure", async () => {
    const user = userEvent.setup();
    let currentHook = "Hook ketiga awal";
    let shouldFailPatch = false;
    let resolveDelayedRefetch: (() => void) | null = null;
    let getClipsCount = 0;

    const baseClip = makeClip({
      id: "clip-p12",
      hook_text: "  Hook ketiga awal  ",
      hook_options: ["Hook pertama", "Hook kedua pilihan", "Hook ketiga awal"],
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url === "/api/system/health") return jsonResponse(HEALTHY_SYSTEM);
      if (url === "/api/projects") return jsonResponse([makeProject()]);
      if (url.startsWith("/api/clips?") && method === "GET") {
        getClipsCount += 1;
        if (getClipsCount === 2) {
          await new Promise<void>((resolve) => {
            resolveDelayedRefetch = resolve;
          });
        }
        return jsonResponse(makeClipList([{ ...baseClip, hook_text: currentHook }]));
      }
      if (url === "/api/clips/clip-p12" && method === "PATCH") {
        if (shouldFailPatch) {
          return jsonResponse(
            { error: { code: "INVALID_STATE", message: "Gagal menyimpan hook sementara." } },
            409,
          );
        }
        const body = JSON.parse(String(init?.body)) as { hook_text: string };
        currentHook = body.hook_text;
        return jsonResponse({ ...baseClip, hook_text: currentHook });
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });

    renderReviewQueue();

    const hook3Btn = await screen.findByRole("button", { name: "Hook ketiga awal" });
    expect(hook3Btn).toHaveAttribute("aria-pressed", "true");
    expect(hook3Btn).toHaveClass("is-active");

    const hook2Btn = screen.getByRole("button", { name: "Hook kedua pilihan" });
    await user.click(hook2Btn);

    // Must already show hook 2 as active and headline EVEN BEFORE delayed background refetch resolves
    await waitFor(() => {
      expect(screen.getByRole("heading", { level: 3, name: "Hook kedua pilihan" })).toBeInTheDocument();
    });
    expect(hook2Btn).toHaveAttribute("aria-pressed", "true");
    expect(hook2Btn).toHaveClass("is-active");
    expect(hook3Btn).toHaveAttribute("aria-pressed", "false");

    (resolveDelayedRefetch as (() => void) | null)?.();
    await waitFor(() => {
      expect(hook2Btn).toBeEnabled();
    });

    // Error case rolls back to persisted hook 2 and surfaces inline error in the clip card
    shouldFailPatch = true;
    const hook1Btn = screen.getByRole("button", { name: "Hook pertama" });
    await user.click(hook1Btn);

    const card = hook1Btn.closest("article")!;
    await waitFor(() => {
      expect(within(card).getByRole("alert")).toHaveTextContent("Gagal menyimpan hook sementara.");
    });
    // Minor: the hook error is announced once, in the card, not again in the page banner
    expect(screen.getAllByText("Gagal menyimpan hook sementara.")).toHaveLength(1);
    expect(screen.queryByText("GAGAL MEMPROSES ANTREAN")).toBeNull();
    expect(screen.getByRole("heading", { level: 3, name: "Hook kedua pilihan" })).toBeInTheDocument();
    expect(hook2Btn).toHaveAttribute("aria-pressed", "true");
  });

  it("opens inline proxy_rN player lazily on thumbnail click, loads clip transcript, updates live hook overlay, and handles Space", async () => {
    const user = userEvent.setup();
    const rangedProject = makeProject({
      id: "proj-ranged",
      title: "Podcast Berentang",
      ranges: [
        [60, 300],
        [600, 900],
      ],
      style: {
        hook: {
          enabled: true,
          color: "#FFFFFF",
          outline_color: "#000000",
          outline_width: 7,
          position: { anchor: "top", offset_y: 260 },
        },
      },
    });
    const rangedClip = makeClip({
      id: "clip-ranged",
      project_id: "proj-ranged",
      hook_text: "Hook awal di thumbnail",
      hook_options: ["Hook awal di thumbnail", "Hook kedua langsung berubah"],
      pieces: [
        { project_id: "proj-ranged", start: 615, end: 635 },
        { project_id: "proj-ranged", start: 640, end: 655 },
      ],
      duration_sec: 35,
    });

    let currentHook = "Hook awal di thumbnail";
    let transcriptFetches = 0;
    const playSpy = vi
      .spyOn(HTMLMediaElement.prototype, "play")
      .mockImplementation(() => Promise.resolve());
    const pauseSpy = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url === "/api/system/health") return jsonResponse(HEALTHY_SYSTEM);
      if (url === "/api/projects") return jsonResponse([rangedProject]);
      if (url.startsWith("/api/clips?") && method === "GET") {
        return jsonResponse(makeClipList([{ ...rangedClip, hook_text: currentHook }]));
      }
      if (url === "/api/projects/proj-ranged/transcript" && method === "GET") {
        transcriptFetches += 1;
        return jsonResponse({
          language: "id",
          duration: 1200,
          words: [],
          sentences: [
            { i: 0, start: 10, end: 20, text: "Kalimat di luar klip.", word_range: [0, 3] },
            { i: 1, start: 616, end: 624, text: "Kalimat pertama di bagian satu.", word_range: [3, 8] },
            { i: 2, start: 642, end: 652, text: "Kalimat lanjutan di bagian dua.", word_range: [8, 13] },
          ],
        });
      }
      if (url === "/api/clips/clip-ranged" && method === "PATCH") {
        const body = JSON.parse(String(init?.body)) as { hook_text: string };
        currentHook = body.hook_text;
        return jsonResponse({ ...rangedClip, hook_text: currentHook });
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });

    const { container } = renderReviewQueue();

    await screen.findByRole("heading", { level: 3, name: "Hook awal di thumbnail" });
    // Before opening preview: 0 <video>, 0 transcript fetch, and P-11 thumbnail overlay visible
    expect(container.querySelector("video")).toBeNull();
    expect(transcriptFetches).toBe(0);
    expect(container.querySelector(".clip-hook-overlay")).toHaveTextContent("Hook awal di thumbnail");
    expect(screen.getByText(/Perkiraan tampilan hook/i)).toBeInTheDocument();

    // Open inline source preview by clicking thumbnail button
    const openBtn = screen.getByRole("button", { name: /Putar cuplikan sumber/i });
    await user.click(openBtn);

    const video = container.querySelector("video") as HTMLVideoElement | null;
    expect(video).not.toBeNull();
    expect(video?.getAttribute("src")).toBe("/api/projects/proj-ranged/proxy?range=1");
    expect(screen.getByText("Pratinjau 9:16: perkiraan hasil akhir")).toBeInTheDocument();
    expect(await screen.findByText("Kalimat pertama di bagian satu.")).toBeInTheDocument();
    expect(screen.getByText("Kalimat lanjutan di bagian dua.")).toBeInTheDocument();
    expect(screen.queryByText("Kalimat di luar klip.")).not.toBeInTheDocument();
    expect(transcriptFetches).toBe(1);

    // Selecting hook #2 updates player & thumbnail overlay immediately
    await user.click(screen.getByRole("button", { name: "Hook kedua langsung berubah" }));
    await waitFor(() => {
      const overlays = Array.from(container.querySelectorAll(".clip-hook-overlay"));
      expect(overlays.length).toBeGreaterThanOrEqual(1);
      for (const el of overlays) {
        expect(el).toHaveTextContent("Hook kedua langsung berubah");
      }
    });

    // Simulate multi-piece advance and end-of-clip stop + replay
    Object.defineProperty(video!, "currentTime", { value: 35, writable: true, configurable: true });
    fireEvent.timeUpdate(video!);
    await waitFor(() => {
      expect(screen.getByText(/Bagian 2\/2/i)).toBeInTheDocument();
    });
    Object.defineProperty(video!, "currentTime", { value: 55, writable: true, configurable: true });
    fireEvent.timeUpdate(video!);
    await waitFor(() => {
      expect(pauseSpy).toHaveBeenCalled();
      expect(screen.getByRole("button", { name: /Putar ulang/i })).toBeInTheDocument();
    });

    await user.click(screen.getByRole("button", { name: /Putar ulang/i }));
    expect(playSpy).toHaveBeenCalled();

    // Space toggles playback on focused clip when focus is outside interactive controls
    (document.activeElement as HTMLElement | null)?.blur?.();
    const callsBeforeSpace = playSpy.mock.calls.length + pauseSpy.mock.calls.length;
    fireEvent.keyDown(window, { key: " ", code: "Space" });
    expect(playSpy.mock.calls.length + pauseSpy.mock.calls.length).toBeGreaterThan(callsBeforeSpace);
  });

  it("Minor: the player stops at the clip end between timeupdate events and pauses the old proxy before switching range", async () => {
    const user = userEvent.setup();
    const project = makeProject({ id: "proj-two", title: "Dua Rentang", ranges: [[60, 300], [600, 900]] });
    const clip = makeClip({
      id: "clip-two",
      project_id: "proj-two",
      hook_text: "Dua bagian",
      pieces: [
        { project_id: "proj-two", start: 100, end: 110 },
        { project_id: "proj-two", start: 700, end: 705 },
      ],
      duration_sec: 15,
    });
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      frames.push(cb);
      return frames.length;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
    const pauseSpy = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/system/health") return jsonResponse(HEALTHY_SYSTEM);
      if (url === "/api/projects") return jsonResponse([project]);
      if (url.startsWith("/api/clips?")) return jsonResponse(makeClipList([clip]));
      if (url === "/api/projects/proj-two/transcript") {
        return jsonResponse({ language: "id", duration: 1200, words: [], sentences: [] });
      }
      if (url === "/api/projects/proj-two/burned-subtitles") return jsonResponse({}, 404);
      throw new Error(`Unexpected fetch: ${url}`);
    });
    const runFrame = () => act(() => frames.splice(0).forEach((cb) => cb(performance.now())));

    const { container } = renderReviewQueue();
    await screen.findByRole("heading", { level: 3, name: "Dua bagian" });
    await user.click(screen.getByRole("button", { name: /Putar cuplikan sumber/i }));
    const video = container.querySelector("video") as HTMLVideoElement;
    expect(video.getAttribute("src")).toBe("/api/projects/proj-two/proxy?range=0");

    // Piece 1 ends (range 0 local 50 s): no timeupdate fired, the animation frame alone moves to range 1
    // and pauses the range-0 video before its source is swapped.
    Object.defineProperty(video, "currentTime", { value: 50, writable: true, configurable: true });
    pauseSpy.mockClear();
    runFrame();
    await waitFor(() => expect(video.getAttribute("src")).toBe("/api/projects/proj-two/proxy?range=1"));
    expect(pauseSpy).toHaveBeenCalled();

    // Piece 2 ends (range 1 local 105 s): the frame loop stops playback right at the end.
    Object.defineProperty(video, "currentTime", { value: 105, writable: true, configurable: true });
    pauseSpy.mockClear();
    runFrame();
    await waitFor(() => expect(screen.getByRole("button", { name: /Putar ulang/i })).toBeInTheDocument());
    expect(pauseSpy).toHaveBeenCalled();
  });

  it("V2 P-16/P-17: preview follows layout segments, shows subtitles, offers moving subtitles above burned text, and sets a whole-clip layout", async () => {
    const user = userEvent.setup();
    const project = makeProject({
      id: "proj-h2h",
      title: "Variety Korea",
      style: { subtitle: { size: 96, position: { anchor: "bottom", offset_y: 200 } } },
      ai_report: {
        status: "partial", windows_total: 8, windows_ok: 7, failed_windows: [1], reason: "timeout",
        message: "x", stopped_early: false, fallback: false, trimmed: 0, dropped_duration: 0, model: "ollama:qwen3:4b",
      },
    } as Partial<ProjectSummary>);
    const clip = makeClip({
      id: "clip-h2h",
      project_id: "proj-h2h",
      hook_text: "Kue sebesar ini?",
      pieces: [{ project_id: "proj-h2h", start: 100, end: 110 }],
      duration_sec: 10,
      layout_segments: [
        { start: 0, end: 4, layout: "fit_blur", params: {}, piece_index: 0 },
        { start: 4, end: 10, layout: "face_crop", params: { x: 0.6893, zoom: 1 }, piece_index: 0 },
      ],
      subtitles: [
        { id: 0, start: 0.5, end: 2, text: "kenapa kuenya", words: [] },
        { id: 1, start: 5, end: 7, text: "besar sekali", words: [] },
      ],
    });
    const patches: { url: string; body: unknown }[] = [];
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url === "/api/system/health") return jsonResponse(HEALTHY_SYSTEM);
      if (url === "/api/projects" && method === "GET") return jsonResponse([project]);
      if (url.startsWith("/api/clips?") && method === "GET") return jsonResponse(makeClipList([clip]));
      if (url === "/api/projects/proj-h2h/transcript") {
        return jsonResponse({ language: "id", duration: 600, words: [], sentences: [] });
      }
      if (url === "/api/projects/proj-h2h/burned-subtitles") {
        return jsonResponse({
          detected: true, band_top: 0.82, band_bottom: 0.92, frames_checked: 16, frames_with_text: 11,
          subtitle_offset_y: 200, suggested_offset_y: 386, overlaps_current: true,
        });
      }
      if (method === "PATCH") {
        patches.push({ url, body: JSON.parse(String(init?.body)) });
        return jsonResponse(url.startsWith("/api/clips/") ? clip : project);
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });

    const { container } = renderReviewQueue();
    await screen.findByRole("heading", { level: 3, name: "Kue sebesar ini?" });
    expect(await screen.findByText("ANALISIS AI TIDAK LENGKAP")).toBeInTheDocument();
    expect(screen.getByText(/Variety Korea: Analisis AI selesai sebagian: 7 dari 8 bagian/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Putar cuplikan sumber/i }));
    const video = container.querySelector("video") as HTMLVideoElement;
    const wrap = container.querySelector(".clip-source-video-wrap") as HTMLElement;

    // t = 1 s: whole frame over a blurred backdrop, never cropped; first subtitle line shown
    Object.defineProperty(video, "videoWidth", { value: 1920, configurable: true });
    Object.defineProperty(video, "videoHeight", { value: 1080, configurable: true });
    fireEvent.loadedMetadata(video);
    Object.defineProperty(video, "currentTime", { value: 101, writable: true, configurable: true });
    fireEvent.timeUpdate(video);
    await waitFor(() => expect(screen.getByTestId("clip-subtitle-overlay")).toHaveTextContent("kenapa kuenya"));
    expect(wrap.dataset.layout).toBe("fit_blur");
    expect(video.style.objectFit).toBe("fill");
    expect(parseFloat(video.style.height)).toBeLessThan(50);
    expect(container.querySelector(".clip-source-backdrop")).not.toBeNull();
    expect(screen.getByText("Tata letak saat ini: Penuh + latar blur")).toBeInTheDocument();
    const sub = screen.getByTestId("clip-subtitle-overlay");
    expect(sub.style.bottom).toBe(`${(200 / 1920) * 100}%`);

    // t = 5.5 s: face crop at the renderer's window, second line shown
    Object.defineProperty(video, "currentTime", { value: 105.5, writable: true, configurable: true });
    fireEvent.timeUpdate(video);
    await waitFor(() => expect(screen.getByTestId("clip-subtitle-overlay")).toHaveTextContent("besar sekali"));
    expect(wrap.dataset.layout).toBe("face_crop");
    expect(video.style.objectFit).toBe("fill");
    expect(parseFloat(video.style.left)).toBeLessThan(-100);
    expect(parseFloat(video.style.width)).toBeGreaterThan(300);
    expect(screen.getByText("Tata letak saat ini: Wajah")).toBeInTheDocument();

    // t = 8 s: no subtitle line on screen
    Object.defineProperty(video, "currentTime", { value: 108, writable: true, configurable: true });
    fireEvent.timeUpdate(video);
    await waitFor(() => expect(screen.queryByTestId("clip-subtitle-overlay")).toBeNull());

    // burned subtitles in the source: offer to move Kliplah's subtitles up
    expect(await screen.findByText(/sudah punya subtitel tertanam di 82–92% tinggi bingkai/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Geser subtitel ke atas" }));
    await waitFor(() =>
      expect(patches).toContainEqual({
        url: "/api/projects/proj-h2h",
        body: { style: { subtitle: { position: { offset_y: 386 } } } },
      }),
    );

    // whole-clip layout controls
    expect(screen.queryByRole("button", { name: "Kembalikan otomatis" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Penuh" }));
    await waitFor(() =>
      expect(patches).toContainEqual({
        url: "/api/clips/clip-h2h",
        body: {
          layout_segments: [
            { start: 0, end: 10, layout: "fit_blur", params: {}, piece_index: 0, user_override: true },
          ],
        },
      }),
    );
  });

  it("shows 'Kembalikan otomatis' when layout has user_override + auto_layout_segments and restores it on click", async () => {
    const user = userEvent.setup();
    const autoSegs = [
      { start: 0, end: 4, layout: "fit_blur", params: {}, piece_index: 0, user_override: false },
      { start: 4, end: 10, layout: "face_crop", params: { x: 0.6, zoom: 1 }, piece_index: 0, user_override: false },
    ];
    const overrideSegs = [
      { start: 0, end: 10, layout: "fit_blur", params: {}, piece_index: 0, user_override: true },
    ];
    const patches: Array<{ url: string; body: unknown }> = [];
    const clip = makeClip({
      id: "clip-restore-auto",
      project_id: "proj-1",
      pieces: [{ project_id: "proj-1", start: 0, end: 10 }],
      layout_segments: overrideSegs,
      auto_layout_segments: autoSegs,
    } as Partial<ClipCrossItem>);

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/system/health") return jsonResponse(HEALTHY_SYSTEM);
      if (url === "/api/projects") return jsonResponse([makeProject({ id: "proj-1" })]);
      if (url.startsWith("/api/clips?")) return jsonResponse(makeClipList([clip]));
      if (url === "/api/projects/proj-1/transcript") {
        return jsonResponse({ language: "id", duration: 600, words: [], sentences: [] });
      }
      if (url === "/api/projects/proj-1/burned-subtitles") return jsonResponse({ detected: false });
      if (url === "/api/clips/clip-restore-auto" && init?.method === "PATCH") {
        const body = JSON.parse(String(init.body));
        patches.push({ url, body });
        return jsonResponse({ ...clip, layout_segments: autoSegs, auto_layout_segments: null });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/tinjau"]}>
          <AppRoutes />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const thumb = await screen.findByRole("button", { name: /Putar cuplikan sumber/i });
    await user.click(thumb);

    const restoreBtn = await screen.findByRole("button", { name: "Kembalikan otomatis" });
    await user.click(restoreBtn);
    await waitFor(() =>
      expect(patches).toContainEqual({
        url: "/api/clips/clip-restore-auto",
        body: { layout_segments: autoSegs },
      }),
    );
  });

  it("filters by Project via EditorialDropdown, highlights ?highlight= clip with focus, and blocks ReviewQueue hotkeys during dropdown keyboard use", async () => {
    const user = userEvent.setup();
    const clipUrls: string[] = [];
    const clips = [
      makeClip({ id: "clip-q-1", hook_text: "Klip Pertama", score: 92 }),
      makeClip({ id: "clip-q-2", hook_text: "Klip Sorotan", score: 85 }),
    ];

    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/system/health") return jsonResponse(HEALTHY_SYSTEM);
      if (url === "/api/projects") return jsonResponse([makeProject()]);
      if (url.startsWith("/api/clips")) {
        clipUrls.push(url);
        return jsonResponse(makeClipList(clips));
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/tinjau?highlight=clip-q-2"]}>
          <AppRoutes />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const highlightedHeading = await screen.findByRole("heading", { level: 3, name: "Klip Sorotan" });
    const highlightedCard = highlightedHeading.closest("article")!;
    expect(highlightedCard).toHaveAttribute("data-highlighted", "true");
    expect(highlightedCard).toHaveClass("is-search-highlighted");
    expect(highlightedCard).toHaveAttribute("data-focused", "true");

    // Dropdown keyboard navigation ("a", "x", ArrowDown) must NOT approve/reject clips behind menu
    const projectBtn = screen.getByLabelText("Project");
    projectBtn.focus();
    await user.click(projectBtn);
    const projectListbox = screen.getByRole("listbox", { name: "Project" });
    const callsBeforeTypeahead = fetchMock.mock.calls.length;
    await user.keyboard("a");
    await user.keyboard("x");
    await user.keyboard("{ArrowDown}");
    expect(fetchMock.mock.calls.length).toBe(callsBeforeTypeahead);

    await user.click(await within(projectListbox).findByRole("option", { name: "Wawancara Pendiri Startup Lokal" }));
    await waitFor(() => {
      expect(clipUrls.some((u) => u.includes("project_id=proj-1"))).toBe(true);
    });

    // Minor: after a pick, focus is back on the closed trigger; J/K must work again without clicking elsewhere
    await waitFor(() => expect(projectBtn).toHaveFocus());
    expect(projectBtn).toHaveAttribute("aria-expanded", "false");
    const firstCard = (await screen.findByRole("heading", { level: 3, name: "Klip Pertama" })).closest("article")!;
    await user.keyboard("k");
    await waitFor(() => expect(firstCard).toHaveAttribute("data-focused", "true"));
  });

  it("keeps inline player open and toggles playback on Space right after clicking thumbnail (B-02)", async () => {
    const user = userEvent.setup();
    const playMock = vi.fn().mockResolvedValue(undefined);
    const pauseMock = vi.fn();
    Object.defineProperty(HTMLMediaElement.prototype, "play", { configurable: true, value: playMock });
    Object.defineProperty(HTMLMediaElement.prototype, "pause", { configurable: true, value: pauseMock });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/projects")) return jsonResponse([makeProject()]);
      if (url.endsWith("/api/projects/proj-1/transcript")) {
        return jsonResponse({ project_id: "proj-1", sentences: [] });
      }
      if (url.includes("/api/clips")) {
        return jsonResponse(
          makeClipList([
            makeClip({
              id: "clip-b02",
              hook_text: "Klip Uji Spasi",
              hook_options: ["Klip Uji Spasi"],
              score: 85,
            }),
          ]),
        );
      }
      return jsonResponse({}, 404);
    });

    renderReviewQueue();
    await screen.findByRole("heading", { level: 3, name: "Klip Uji Spasi" });

    const thumbBtn = screen.getByRole("button", { name: /Putar cuplikan sumber Klip Uji Spasi/i });
    thumbBtn.focus();
    await user.click(thumbBtn);

    const videoEl = await screen.findByText(/Pratinjau 9:16: perkiraan hasil akhir/i);
    expect(videoEl).toBeInTheDocument();
    const playCallsBefore = playMock.mock.calls.length;

    await user.keyboard(" ");

    expect(screen.getByText(/Pratinjau 9:16: perkiraan hasil akhir/i)).toBeInTheDocument();
    expect(document.querySelectorAll("video").length).toBe(1);
    expect(playMock.mock.calls.length + pauseMock.mock.calls.length).toBeGreaterThan(playCallsBefore);
  });

  it("locates and highlights a searched clip on page 2 when ?highlight= is absent from page 1 (B-06)", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/projects")) return jsonResponse([makeProject()]);
      if (url.includes("/api/clips")) {
        const parsed = new URL(url, "http://localhost");
        const page = Number(parsed.searchParams.get("page") ?? "1");
        if (page === 2) {
          return jsonResponse({
            ...makeClipList([makeClip({ id: "clip-p2-35", hook_text: "Klip Halaman Dua", hook_options: ["Klip Halaman Dua"] })]),
            total: 25,
            total_pages: 2,
            page: 2,
            page_size: 20,
          });
        }
        return jsonResponse({
          ...makeClipList([makeClip({ id: "clip-p1-1", hook_text: "Klip Halaman Satu", hook_options: ["Klip Halaman Satu"] })]),
          total: 25,
          total_pages: 2,
          page: 1,
          page_size: 20,
        });
      }
      return jsonResponse({}, 404);
    });

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/tinjau?highlight=clip-p2-35"]}>
          <AppRoutes />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const targetHeading = await screen.findByRole("heading", { level: 3, name: "Klip Halaman Dua" });
    expect(targetHeading.closest("article")).toHaveAttribute("data-highlighted", "true");
    expect(targetHeading.closest("article")).toHaveClass("is-search-highlighted");
  });

  it("rolls back only target clip hook_text on concurrent PATCH failure without clobbering sibling updates", async () => {
    const user = userEvent.setup();
    let rejectPatch!: (err: Error) => void;
    let refetchCount = 0;

    const clip1 = makeClip({
      id: "clip-r1",
      hook_text: "Hook Lama 1",
      hook_options: ["Hook Lama 1", "Hook Baru 1"],
      status: "proposed",
    });
    const clip2 = makeClip({
      id: "clip-r2",
      hook_text: "Hook Klip 2",
      hook_options: ["Hook Klip 2"],
      status: "proposed",
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url === "/api/system/health") return jsonResponse(HEALTHY_SYSTEM);
      if (url === "/api/projects") return jsonResponse([makeProject()]);
      if (url.startsWith("/api/clips?")) {
        refetchCount += 1;
        return jsonResponse(
          makeClipList(
            refetchCount === 1
              ? [clip1, clip2]
              : [clip1, { ...clip2, hook_text: "Diperbarui Bersamaan" }],
          ),
        );
      }
      if (url === "/api/clips/clip-r1" && init?.method === "PATCH") {
        return new Promise((_resolve, reject) => {
          rejectPatch = reject;
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/tinjau"]}>
          <AppRoutes />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await screen.findByRole("heading", { level: 3, name: "Hook Lama 1" });
    await user.click(screen.getByRole("button", { name: "Hook Baru 1" }));

    // Optimistic update applied immediately
    expect(screen.getByRole("heading", { level: 3, name: "Hook Baru 1" })).toBeInTheDocument();

    // Simulate concurrent cache update to clip-r2 while clip-r1 PATCH is in-flight
    client.setQueriesData({ queryKey: ["clips", "list"] }, (old: unknown) => {
      const data = old as { items: ClipCrossItem[]; total: number; page: number; page_size: number } | undefined;
      if (!data) return data;
      return {
        ...data,
        items: data.items.map((item) =>
          item.id === "clip-r2" ? { ...item, hook_text: "Diperbarui Bersamaan" } : item,
        ),
      };
    });
    expect(await screen.findByRole("heading", { level: 3, name: "Diperbarui Bersamaan" })).toBeInTheDocument();

    // Now clip-r1 PATCH fails: clip-r1 rolls back, clip-r2 stays "Diperbarui Bersamaan"
    rejectPatch(new Error("Network failure"));
    await waitFor(() =>
      expect(screen.getByRole("heading", { level: 3, name: "Hook Lama 1" })).toBeInTheDocument(),
    );
    expect(await screen.findByRole("heading", { level: 3, name: "Diperbarui Bersamaan" })).toBeInTheDocument();
  });
});

describe("ReviewQueuePage V6 fast review queue", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("A hides the entry, focuses the next and shows the undo bar", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const clip1 = makeClip({ id: "clip-1", hook_text: "Klip Fokus 1" });
    const clip2 = makeClip({ id: "clip-2", hook_text: "Klip Fokus 2" });
    let serverItems = [clip1, clip2];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url === "/api/system/health") return jsonResponse(HEALTHY_SYSTEM);
      if (url === "/api/projects") return jsonResponse([makeProject()]);
      if (url.startsWith("/api/clips?") && method === "GET") {
        return jsonResponse(makeClipList(serverItems));
      }
      if (url === "/api/clips/clip-1/ready" && method === "POST") {
        serverItems = [clip2];
        return jsonResponse({ ...clip1, status: "ready" });
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });

    const { container } = renderReviewQueue();
    await screen.findByRole("heading", { level: 3, name: "Klip Fokus 1" });

    await user.keyboard("a");

    const el1 = container.querySelector("#clip-clip-1");
    expect(el1).toHaveClass("clip-entry--leaving");
    expect(container.querySelector("#clip-clip-2")).toHaveAttribute("aria-current", "true");

    await act(async () => {
      vi.advanceTimersByTime(180);
    });

    expect(container.querySelector("#clip-clip-1")).not.toBeInTheDocument();
    expect(capsule()).toHaveTextContent("Disetujui ke siap render: Klip Fokus 1");
    expect(within(capsule()).getByRole("button", { name: "Urungkan (Z)" })).toBeInTheDocument();
  });

  it("Z within 6 s restores; after 6 s it does nothing", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const clip1 = makeClip({ id: "clip-1", hook_text: "Klip Fokus 1" });
    const clip2 = makeClip({ id: "clip-2", hook_text: "Klip Fokus 2" });
    let serverItems = [clip1, clip2];

    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url === "/api/system/health") return jsonResponse(HEALTHY_SYSTEM);
      if (url === "/api/projects") return jsonResponse([makeProject()]);
      if (url.startsWith("/api/clips?") && method === "GET") {
        return jsonResponse(makeClipList(serverItems));
      }
      if (url === "/api/clips/clip-1/ready" && method === "POST") {
        serverItems = [clip2];
        return jsonResponse({ ...clip1, status: "ready" });
      }
      if (url === "/api/clips/clip-1/restore" && method === "POST") {
        serverItems = [clip1, clip2];
        return jsonResponse({ ...clip1, status: "proposed" });
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });

    const first = renderReviewQueue();
    await screen.findByRole("heading", { level: 3, name: "Klip Fokus 1" });
    await user.keyboard("a");
    await act(async () => {
      vi.advanceTimersByTime(180);
    });
    await user.keyboard("z");
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          ([u, i]) => String(u) === "/api/clips/clip-1/restore" && i?.method === "POST",
        ),
      ).toBe(true);
    });
    first.unmount();

    // Second render: expire 6000 ms
    fetchMock.mockClear();
    serverItems = [clip1, clip2];
    renderReviewQueue();
    await screen.findByRole("heading", { level: 3, name: "Klip Fokus 1" });
    await user.keyboard("a");
    await act(async () => {
      vi.advanceTimersByTime(6000);
    });
    expect(screen.queryByRole("button", { name: "Urungkan (Z)" })).not.toBeInTheDocument();
    await user.keyboard("z");
    expect(
      fetchMock.mock.calls.some(([u]) => String(u).includes("/restore")),
    ).toBe(false);
  });

  it("deciding the last entry focuses the previous one; empty list still offers undo", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const clip1 = makeClip({ id: "clip-1", hook_text: "Klip Satu" });
    const clip2 = makeClip({ id: "clip-2", hook_text: "Klip Dua" });
    let serverItems = [clip1, clip2];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url === "/api/system/health") return jsonResponse(HEALTHY_SYSTEM);
      if (url === "/api/projects") return jsonResponse([makeProject()]);
      if (url.startsWith("/api/clips?") && method === "GET") {
        return jsonResponse(makeClipList(serverItems));
      }
      if (url === "/api/clips/clip-2/ready" && method === "POST") {
        serverItems = serverItems.filter((c) => c.id !== "clip-2");
        return jsonResponse({ ...clip2, status: "ready" });
      }
      if (url === "/api/clips/clip-1/reject" && method === "POST") {
        serverItems = serverItems.filter((c) => c.id !== "clip-1");
        return jsonResponse({ ...clip1, status: "rejected" });
      }
      if (url === "/api/clips/clip-1/restore" && method === "POST") {
        serverItems = [clip1];
        return jsonResponse({ ...clip1, status: "proposed" });
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });

    const { container } = renderReviewQueue();
    await screen.findByRole("heading", { level: 3, name: "Klip Satu" });

    // Move to last entry (clip-2) and approve it -> focus moves to previous (clip-1)
    await user.keyboard("j");
    expect(container.querySelector("#clip-clip-2")).toHaveAttribute("aria-current", "true");
    await user.keyboard("a");
    expect(container.querySelector("#clip-clip-1")).toHaveAttribute("aria-current", "true");
    await act(async () => {
      vi.advanceTimersByTime(180);
    });

    // Reject the remaining clip-1 -> empty state shows, undo bar remains
    await user.keyboard("x");
    await act(async () => {
      vi.advanceTimersByTime(180);
    });
    expect(await screen.findByText("ANTREAN KOSONG")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Urungkan (Z)" })).toBeInTheDocument();

    await user.keyboard("z");
    expect(
      await screen.findByRole("heading", { level: 3, name: "Klip Satu" }),
    ).toBeInTheDocument();
  });

  function stubQueue(restoreStatus = 200) {
    const clip1 = makeClip({ id: "clip-1", hook_text: "Klip Fokus 1" });
    const clip2 = makeClip({ id: "clip-2", hook_text: "Klip Fokus 2" });
    let serverItems = [clip1, clip2];
    return vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url === "/api/system/health") return jsonResponse(HEALTHY_SYSTEM);
      if (url === "/api/projects") return jsonResponse([makeProject()]);
      if (url.startsWith("/api/clips?") && method === "GET") return jsonResponse(makeClipList(serverItems));
      if (url === "/api/clips/clip-1/ready" && method === "POST") {
        serverItems = [clip2];
        return jsonResponse({ ...clip1, status: "ready" });
      }
      if (url === "/api/clips/clip-1/restore" && method === "POST") {
        if (restoreStatus !== 200) {
          return jsonResponse({ error: { code: "INVALID_STATE", message: "Klip tidak bisa dipulihkan." } }, restoreStatus);
        }
        serverItems = [clip1, clip2];
        return jsonResponse({ ...clip1, status: "proposed" });
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });
  }

  const restoreCalls = (fetchMock: ReturnType<typeof stubQueue>) =>
    fetchMock.mock.calls.filter(([u]) => String(u).endsWith("/restore")).length;

  async function approveFirst() {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    renderReviewQueue();
    await screen.findByRole("heading", { level: 3, name: "Klip Fokus 1" });
    await user.keyboard("a");
    await act(async () => {
      vi.advanceTimersByTime(180);
    });
    await waitFor(() => expect(queryCapsule()).not.toBeNull());
    return user;
  }

  it("hovering the capsule keeps the undo chance past 6 s", async () => {
    const fetchMock = stubQueue();
    const user = await approveFirst();
    fireEvent.mouseEnter(capsule());
    await act(async () => {
      vi.advanceTimersByTime(10000);
    });
    await user.keyboard("z");
    await waitFor(() => expect(restoreCalls(fetchMock)).toBe(1));
    await waitFor(() => expect(queryCapsule()).toBeNull());
  });

  it("the capsule button undoes the decision", async () => {
    const fetchMock = stubQueue();
    await approveFirst();
    fireEvent.click(within(capsule()).getByRole("button", { name: "Urungkan (Z)" }));
    await waitFor(() => expect(restoreCalls(fetchMock)).toBe(1));
    expect(await screen.findByRole("heading", { level: 3, name: "Klip Fokus 1" })).toBeInTheDocument();
  });

  it("a failed undo shows the error on the page, reloads the list and ends the chance", async () => {
    const fetchMock = stubQueue(409);
    const user = await approveFirst();
    const listCalls = () => fetchMock.mock.calls.filter(([u]) => String(u).startsWith("/api/clips?")).length;
    const before = listCalls();
    await user.keyboard("z");
    expect(await screen.findByRole("alert")).toHaveTextContent("Klip tidak bisa dipulihkan.");
    await waitFor(() => expect(listCalls()).toBeGreaterThan(before));
    expect(queryCapsule()).toBeNull();
    await user.keyboard("z");
    expect(restoreCalls(fetchMock)).toBe(1);
  });

  it("says how many clips a partly failed bulk undo left behind", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const clip1 = makeClip({ id: "clip-1", hook_text: "Klip Fokus 1" });
    const clip2 = makeClip({ id: "clip-2", hook_text: "Klip Fokus 2" });
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "/api/system/health") return jsonResponse(HEALTHY_SYSTEM);
      if (url === "/api/projects") return jsonResponse([makeProject()]);
      if (url === "/api/clips/bulk") {
        const { action } = JSON.parse(String(init?.body));
        return action === "restore"
          ? jsonResponse({ ok: ["clip-1"], errors: { "clip-2": "INVALID_STATE" } })
          : jsonResponse({ ok: ["clip-1", "clip-2"], errors: {} });
      }
      if (url.startsWith("/api/clips?")) return jsonResponse(makeClipList([clip1, clip2]));
      throw new Error(`Unexpected fetch: ${url}`);
    });
    renderReviewQueue();
    await screen.findByRole("heading", { level: 3, name: "Klip Fokus 1" });
    for (const box of screen.getAllByRole("checkbox", { name: /pilih/i })) await user.click(box);
    await user.click(screen.getByRole("button", { name: /^Setuju$/ }));
    await act(async () => {
      vi.advanceTimersByTime(180);
    });
    await waitFor(() => expect(queryCapsule()).not.toBeNull());
    await user.keyboard("z");
    expect(await screen.findByRole("alert")).toHaveTextContent("1 klip gagal dipulihkan.");
  });

  it("failed decision brings the entry back with an error", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const clip1 = makeClip({ id: "clip-1", hook_text: "Klip Gagal" });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url === "/api/system/health") return jsonResponse(HEALTHY_SYSTEM);
      if (url === "/api/projects") return jsonResponse([makeProject()]);
      if (url.startsWith("/api/clips?") && method === "GET") {
        return jsonResponse(makeClipList([clip1]));
      }
      if (url === "/api/clips/clip-1/ready" && method === "POST") {
        return jsonResponse({ detail: "Status tidak valid" }, 409);
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });

    renderReviewQueue();
    await screen.findByRole("heading", { level: 3, name: "Klip Gagal" });
    await user.keyboard("a");

    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { level: 3, name: "Klip Gagal" }),
    ).toBeInTheDocument();
  });

  it("bulk bar approves, rejects and clears; partial failure keeps failed clip", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const clip1 = makeClip({ id: "clip-1", hook_text: "Klip Satu" });
    const clip2 = makeClip({ id: "clip-2", hook_text: "Klip Dua" });
    let serverItems = [clip1, clip2];

    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url === "/api/system/health") return jsonResponse(HEALTHY_SYSTEM);
      if (url === "/api/projects") return jsonResponse([makeProject()]);
      if (url.startsWith("/api/clips?") && method === "GET") {
        return jsonResponse(makeClipList(serverItems));
      }
      if (url === "/api/clips/bulk" && method === "POST") {
        const body = JSON.parse(String(init?.body)) as { ids: string[]; action: string };
        if (body.action === "reject") {
          serverItems = [clip2];
          return jsonResponse({ ok: ["clip-1"], errors: { "clip-2": "INVALID_STATE" } });
        }
        if (body.action === "restore") {
          serverItems = [clip1, clip2];
          return jsonResponse({ ok: ["clip-1"], errors: {} });
        }
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });

    renderReviewQueue();
    const checkboxes = await screen.findAllByRole("checkbox", { name: /Pilih klip/i });
    await user.click(checkboxes[0]);
    await user.click(checkboxes[1]);

    const region = screen.getByRole("region", { name: "Aksi klip terpilih" });
    expect(region).toHaveTextContent("2 dipilih");

    await user.click(within(region).getByRole("button", { name: "Tolak" }));
    await act(async () => {
      vi.advanceTimersByTime(180);
    });

    expect(screen.getByRole("alert")).toHaveTextContent("1 klip gagal diproses.");
    expect(screen.getByRole("heading", { level: 3, name: "Klip Dua" })).toBeInTheDocument();

    // Z restores only clip-1 via bulk restore
    await user.keyboard("z");
    await waitFor(() => {
      const restoreCall = fetchMock.mock.calls.find(
        ([u, i]) =>
          String(u) === "/api/clips/bulk" &&
          i?.method === "POST" &&
          JSON.parse(String(i?.body)).action === "restore",
      );
      expect(restoreCall).toBeDefined();
      expect(JSON.parse(String(restoreCall?.[1]?.body))).toEqual({
        ids: ["clip-1"],
        action: "restore",
      });
    });

    // Esc clears selection
    expect(screen.getByRole("region", { name: "Aksi klip terpilih" })).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("region", { name: "Aksi klip terpilih" })).not.toBeInTheDocument();
  });

  it("? opens the shortcut panel and blocks other shortcuts", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const clip1 = makeClip({ id: "clip-1", hook_text: "Klip Satu" });

    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url === "/api/system/health") return jsonResponse(HEALTHY_SYSTEM);
      if (url === "/api/projects") return jsonResponse([makeProject()]);
      if (url.startsWith("/api/clips?") && method === "GET") {
        return jsonResponse(makeClipList([clip1]));
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });

    renderReviewQueue();
    await screen.findByRole("heading", { level: 3, name: "Klip Satu" });

    await user.keyboard("?");
    expect(screen.getByRole("dialog", { name: "Pintasan keyboard" })).toBeInTheDocument();

    const callsBefore = fetchMock.mock.calls.length;
    await user.keyboard("a");
    expect(fetchMock.mock.calls.length).toBe(callsBefore);

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Pintasan keyboard" })).not.toBeInTheDocument();
  });

  it("arrow keys seek only when the focused clip's preview is open", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const clip1 = makeClip({
      id: "clip-1",
      hook_text: "Klip Satu",
      pieces: [{ start_sec: 10, end_sec: 40 }],
      duration_sec: 30,
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url === "/api/system/health") return jsonResponse(HEALTHY_SYSTEM);
      if (url === "/api/projects") return jsonResponse([makeProject()]);
      if (url.startsWith("/api/clips?") && method === "GET") {
        return jsonResponse(makeClipList([clip1]));
      }
      if (url.includes("/transcript")) {
        return jsonResponse({ language: "id", duration: 100, sentences: [] });
      }
      if (url.includes("/burned-subtitles")) {
        return jsonResponse({ detected: false });
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});

    const { container } = renderReviewQueue();
    await screen.findByRole("heading", { level: 3, name: "Klip Satu" });

    // Without preview open, ArrowRight does not preventDefault
    const evClosed = new KeyboardEvent("keydown", { key: "ArrowRight", cancelable: true });
    window.dispatchEvent(evClosed);
    expect(evClosed.defaultPrevented).toBe(false);

    // Open preview with Space
    await user.keyboard(" ");
    const video = container.querySelector("video") as HTMLVideoElement;
    expect(video).toBeInTheDocument();
    fireEvent.loadedMetadata(video);
    expect(video.currentTime).toBe(10);

    await user.keyboard("{ArrowRight}");
    expect(video.currentTime).toBe(15);

    // Focus on min-score slider: ArrowRight must not seek
    const slider = screen.getByLabelText(/Skor minimum/i);
    slider.focus();
    await user.keyboard("{ArrowRight}");
    expect(video.currentTime).toBe(15);
  });

  it("moving focus closes the old preview", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const clip1 = makeClip({ id: "clip-1", hook_text: "Klip Satu" });
    const clip2 = makeClip({ id: "clip-2", hook_text: "Klip Dua" });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = init?.method ?? "GET";
      if (url === "/api/system/health") return jsonResponse(HEALTHY_SYSTEM);
      if (url === "/api/projects") return jsonResponse([makeProject()]);
      if (url.startsWith("/api/clips?") && method === "GET") {
        return jsonResponse(makeClipList([clip1, clip2]));
      }
      if (url.includes("/transcript")) {
        return jsonResponse({ language: "id", duration: 100, sentences: [] });
      }
      if (url.includes("/burned-subtitles")) {
        return jsonResponse({ detected: false });
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(() => Promise.resolve());
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});

    const { container } = renderReviewQueue();
    await screen.findByRole("heading", { level: 3, name: "Klip Satu" });

    await user.keyboard(" ");
    expect(container.querySelector("video")).toBeInTheDocument();

    await user.keyboard("j");
    expect(container.querySelector("video")).not.toBeInTheDocument();
  });

  it("reduced motion removes the entry without waiting", async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const originalMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query === "(prefers-reduced-motion: reduce)",
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    try {
      const clip1 = makeClip({ id: "clip-1", hook_text: "Klip Satu" });
      const clip2 = makeClip({ id: "clip-2", hook_text: "Klip Dua" });

      vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
        const url = typeof input === "string" ? input : input.toString();
        const method = init?.method ?? "GET";
        if (url === "/api/system/health") return jsonResponse(HEALTHY_SYSTEM);
        if (url === "/api/projects") return jsonResponse([makeProject()]);
        if (url.startsWith("/api/clips?") && method === "GET") {
          return jsonResponse(makeClipList([clip1, clip2]));
        }
        if (url === "/api/clips/clip-1/ready" && method === "POST") {
          return jsonResponse({ ...clip1, status: "ready" });
        }
        throw new Error(`Unexpected fetch: ${method} ${url}`);
      });

      const { container } = renderReviewQueue();
      await screen.findByRole("heading", { level: 3, name: "Klip Satu" });

      await user.keyboard("a");
      expect(container.querySelector("#clip-clip-1")).not.toBeInTheDocument();
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });

  it("V6b: Space on a player control button activates that button instead of toggling playback", async () => {
    const user = userEvent.setup();
    const playMock = vi.fn().mockResolvedValue(undefined);
    const pauseMock = vi.fn();
    Object.defineProperty(HTMLMediaElement.prototype, "play", { configurable: true, value: playMock });
    Object.defineProperty(HTMLMediaElement.prototype, "pause", { configurable: true, value: pauseMock });
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/projects")) return jsonResponse([makeProject()]);
      if (url.endsWith("/api/projects/proj-1/transcript")) {
        return jsonResponse({ project_id: "proj-1", sentences: [] });
      }
      if (url.includes("/api/clips")) {
        return jsonResponse(makeClipList([makeClip({ id: "clip-rate", hook_text: "Klip Kecepatan" })]));
      }
      return jsonResponse({}, 404);
    });

    renderReviewQueue();
    await screen.findByRole("heading", { level: 3, name: "Klip Kecepatan" });
    await user.click(screen.getByRole("button", { name: /Putar cuplikan sumber Klip Kecepatan/i }));
    const rateBtn = await screen.findByRole("button", { name: "1,5x" });
    const toggleCalls = playMock.mock.calls.length + pauseMock.mock.calls.length;

    rateBtn.focus();
    await user.keyboard(" ");

    expect(rateBtn).toHaveAttribute("aria-pressed", "true");
    expect(playMock.mock.calls.length + pauseMock.mock.calls.length).toBe(toggleCalls);
  });

  it("V6b: changing page clears the selection so the bulk bar never counts clips it will not process", async () => {
    const user = userEvent.setup();
    const pageOne = Array.from({ length: 20 }, (_, i) =>
      makeClip({ id: `clip-p1-${i}`, hook_text: `Klip Halaman Satu ${i}`, score: 90 - i }),
    );
    const pageTwo = [makeClip({ id: "clip-p2-0", hook_text: "Klip Halaman Dua", score: 10 })];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/projects")) return jsonResponse([makeProject()]);
      if (url.includes("/api/clips")) {
        const onPageTwo = url.includes("page=2");
        return jsonResponse(
          makeClipList(onPageTwo ? pageTwo : pageOne, { total: 21, page: onPageTwo ? 2 : 1 }),
        );
      }
      return jsonResponse({}, 404);
    });

    renderReviewQueue();
    await screen.findByRole("heading", { level: 3, name: "Klip Halaman Satu 0" });
    await user.click(screen.getByRole("checkbox", { name: /Pilih klip Klip Halaman Satu 1$/ }));
    expect(screen.getByRole("region", { name: "Aksi klip terpilih" })).toHaveTextContent("1 dipilih");

    await user.click(screen.getByRole("button", { name: "Berikutnya" }));

    await screen.findByRole("heading", { level: 3, name: "Klip Halaman Dua" });
    expect(screen.queryByRole("region", { name: "Aksi klip terpilih" })).not.toBeInTheDocument();
  });

  it("V8: debounces multiple rapid nudges into one PATCH and triggers playFrom", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const playMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(HTMLMediaElement.prototype, "play", { configurable: true, value: playMock });
    Object.defineProperty(HTMLMediaElement.prototype, "pause", { configurable: true, value: vi.fn() });

    const patchPayloads: unknown[] = [];
    const baseClip = makeClip({
      id: "clip-trim",
      hook_text: "Klip Geser",
      pieces: [{ project_id: "proj-1", start: 25, end: 55 }],
      duration_sec: 30,
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/projects")) {
        return jsonResponse([makeProject({ duration_sec: 120, min_clip_sec: 30, max_clip_sec: 90 })]);
      }
      if (url.endsWith("/api/projects/proj-1/transcript")) {
        return jsonResponse({
          language: "id",
          duration: 120,
          sentences: [
            { i: 0, start: 0, end: 10, text: "Satu." },
            { i: 1, start: 10, end: 18, text: "Dua." },
            { i: 2, start: 18, end: 25, text: "Tiga." },
            { i: 3, start: 25, end: 55, text: "Empat." },
            { i: 4, start: 55, end: 65, text: "Lima." },
          ],
        });
      }
      if (url.endsWith("/api/clips/clip-trim") && init?.method === "PATCH") {
        const body = JSON.parse(String(init.body));
        patchPayloads.push(body);
        return jsonResponse({ ...baseClip, pieces: body.pieces, effective_style: {} });
      }
      if (url.includes("/api/clips")) {
        return jsonResponse(makeClipList([baseClip]));
      }
      return jsonResponse({}, 404);
    });

    renderReviewQueue();
    await screen.findByRole("heading", { level: 3, name: "Klip Geser" });
    await user.click(screen.getByRole("button", { name: /Putar cuplikan sumber Klip Geser/i }));
    await screen.findByText("BATAS KLIP");

    const startPlus = screen.getByRole("button", { name: "Tambah awal 1 kalimat" });
    await user.click(startPlus);
    await user.click(startPlus);
    await user.click(startPlus);

    expect(patchPayloads).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(650);

    expect(patchPayloads).toHaveLength(1);
    expect(patchPayloads[0]).toEqual({
      pieces: [{ project_id: "proj-1", start: 0, end: 55 }],
    });
    expect(playMock).toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Tambah akhir 1 kalimat" }));
    await vi.advanceTimersByTimeAsync(650);
    expect(patchPayloads).toHaveLength(2);
    expect(patchPayloads[1]).toEqual({
      pieces: [{ project_id: "proj-1", start: 0, end: 65 }],
    });
    vi.useRealTimers();
  });

  it("V8: pressing A after nudge flushes pending PATCH first and aborts approve on 422", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const calls: string[] = [];
    let failPatch = false;

    const baseClip = makeClip({
      id: "clip-flush",
      hook_text: "Klip Flush",
      pieces: [{ project_id: "proj-1", start: 10, end: 40 }],
      duration_sec: 30,
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/projects")) return jsonResponse([makeProject({ duration_sec: 120 })]);
      if (url.endsWith("/api/projects/proj-1/transcript")) {
        return jsonResponse({ language: "id", duration: 120, sentences: [] });
      }
      if (url.endsWith("/api/clips/clip-flush") && init?.method === "PATCH") {
        calls.push("PATCH");
        if (failPatch) {
          return jsonResponse({ error: { code: "VALIDATION", message: "Rentang belum diunduh." } }, 422);
        }
        const body = JSON.parse(String(init.body));
        return jsonResponse({ ...baseClip, pieces: body.pieces, effective_style: {} });
      }
      if (url.endsWith("/api/clips/clip-flush/ready") && init?.method === "POST") {
        calls.push("READY");
        return jsonResponse({ ...baseClip, status: "ready" });
      }
      if (url.includes("/api/clips")) {
        return jsonResponse(makeClipList([baseClip]));
      }
      return jsonResponse({}, 404);
    });

    renderReviewQueue();
    await screen.findByRole("heading", { level: 3, name: "Klip Flush" });
    await user.click(screen.getByRole("button", { name: /Putar cuplikan sumber Klip Flush/i }));
    await screen.findByText("BATAS KLIP");

    failPatch = true;
    await user.click(screen.getByRole("button", { name: "Tambah awal 0,5 detik" }));
    await user.keyboard("a");

    await screen.findByText("Rentang belum diunduh.");
    expect(calls).toEqual(["PATCH"]);

    calls.length = 0;
    failPatch = false;
    await user.click(screen.getByRole("button", { name: "Tambah awal 0,5 detik" }));
    await user.keyboard("a");

    await vi.waitFor(() => {
      expect(calls).toEqual(["PATCH", "READY"]);
    });
    vi.useRealTimers();
  });

  it("V8: ignores stale slow PATCH response and keeps newer optimistic bounds", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    let resolveFirstPatch!: (res: Response) => void;
    let patchCount = 0;

    const baseClip = makeClip({
      id: "clip-race",
      hook_text: "Klip Race",
      pieces: [{ project_id: "proj-1", start: 10, end: 40 }],
      duration_sec: 30,
    });

    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/projects")) return Promise.resolve(jsonResponse([makeProject({ duration_sec: 120 })]));
      if (url.endsWith("/api/projects/proj-1/transcript")) {
        return Promise.resolve(jsonResponse({ language: "id", duration: 120, sentences: [] }));
      }
      if (url.endsWith("/api/clips/clip-race") && init?.method === "PATCH") {
        patchCount += 1;
        if (patchCount === 1) {
          return new Promise<Response>((resolve) => {
            resolveFirstPatch = resolve;
          });
        }
        const body = JSON.parse(String(init.body));
        return Promise.resolve(jsonResponse({ ...baseClip, pieces: body.pieces, effective_style: {} }));
      }
      if (url.includes("/api/clips")) {
        return Promise.resolve(jsonResponse(makeClipList([baseClip])));
      }
      return Promise.resolve(jsonResponse({}, 404));
    });

    renderReviewQueue();
    await screen.findByRole("heading", { level: 3, name: "Klip Race" });
    await user.click(screen.getByRole("button", { name: /Putar cuplikan sumber Klip Race/i }));
    await screen.findByText("BATAS KLIP");

    const finePlus = screen.getByRole("button", { name: "Tambah awal 0,5 detik" });
    await user.click(finePlus); // start = 9.5
    await vi.advanceTimersByTimeAsync(650); // fires first PATCH (9.5)

    await user.click(finePlus); // start = 9.0 while first PATCH is in flight
    expect(screen.getByText("00:09,0 - 00:40,0 · 31 dtk")).toBeInTheDocument();

    resolveFirstPatch(
      jsonResponse({
        ...baseClip,
        pieces: [{ project_id: "proj-1", start: 9.5, end: 40 }],
        effective_style: {},
      }),
    );
    await vi.advanceTimersByTimeAsync(700);

    expect(screen.getByText("00:09,0 - 00:40,0 · 31 dtk")).toBeInTheDocument();
    vi.useRealTimers();
  });

  it("V8: hides trim controls for compilation clips and shows them on open compact entry", async () => {
    const user = userEvent.setup();
    const clips = [
      makeClip({ id: "clip-comp", kind: "compilation", hook_text: "Klip Kompilasi", rank: 1 }),
      makeClip({ id: "clip-compact", kind: "single", hook_text: "Klip Kedua", rank: 2 }),
    ];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/projects")) return jsonResponse([makeProject({ duration_sec: 120 })]);
      if (url.endsWith("/api/projects/proj-1/transcript")) {
        return jsonResponse({}, 500);
      }
      if (url.includes("/api/clips")) {
        return jsonResponse(makeClipList(clips));
      }
      return jsonResponse({}, 404);
    });

    renderReviewQueue();
    await screen.findByRole("heading", { level: 3, name: "Klip Kompilasi" });
    await user.click(screen.getByRole("button", { name: /Putar cuplikan sumber Klip Kompilasi/i }));
    expect(screen.queryByText("BATAS KLIP")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Putar cuplikan sumber Klip Kedua/i }));
    await screen.findByText("BATAS KLIP");
    expect(screen.getByRole("button", { name: "Tambah awal 1 kalimat" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Tambah awal 0,5 detik" })).toBeEnabled();
  });

  it("V8: H opens hook editor on focused clip and typing shortcut keys inside input does not trigger shortcuts", async () => {
    const user = userEvent.setup();
    const baseClip = makeClip({
      id: "clip-hook-edit",
      hook_text: "Hook awal",
      hook_options: ["Hook awal", "Opsi 2"],
    });
    const patchCalls: unknown[] = [];
    const approveCalls: string[] = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/projects")) return jsonResponse([makeProject()]);
      if (url.endsWith("/api/clips/clip-hook-edit") && init?.method === "PATCH") {
        const body = JSON.parse(String(init.body));
        patchCalls.push(body);
        return jsonResponse({
          ...baseClip,
          hook_text: body.hook_text,
          edited_fields: ["hook_text"],
          effective_style: {},
        });
      }
      if (url.endsWith("/api/clips/clip-hook-edit/ready")) {
        approveCalls.push("ready");
        return jsonResponse({ ...baseClip, status: "ready" });
      }
      if (url.includes("/api/clips")) {
        return jsonResponse(makeClipList([baseClip]));
      }
      return jsonResponse({}, 404);
    });

    renderReviewQueue();
    await screen.findByRole("heading", { level: 3, name: "Hook awal" });

    await user.keyboard("h");
    const input = await screen.findByRole("textbox", { name: "Tulis hook sendiri" });
    expect(document.activeElement).toBe(input);

    await user.clear(input);
    await user.type(input, "jaxzhcl? ");
    expect(approveCalls).toEqual([]);
    expect(screen.queryByRole("dialog", { name: "Pintasan keyboard" })).not.toBeInTheDocument();

    await user.keyboard("{Enter}");
    await vi.waitFor(() => {
      expect(patchCalls).toEqual([{ hook_text: "jaxzhcl? " }]);
    });
  });

  it("V8: C toggles caption editor on focused clip and typing in caption fields does not trigger shortcuts", async () => {
    const user = userEvent.setup();
    const baseClip = makeClip({
      id: "clip-cap-edit",
      hook_text: "Klip Caption",
      captions: {
        tiktok: { title: "Judul lama", caption: "Isi", hashtags: ["#tag"] },
      },
    });
    const patchCalls: unknown[] = [];
    const approveCalls: string[] = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/projects")) return jsonResponse([makeProject()]);
      if (url.endsWith("/api/clips/clip-cap-edit") && init?.method === "PATCH") {
        const body = JSON.parse(String(init.body));
        patchCalls.push(body);
        return jsonResponse({ ...baseClip, captions: { ...baseClip.captions, ...body.captions }, effective_style: {} });
      }
      if (url.endsWith("/api/clips/clip-cap-edit/ready")) {
        approveCalls.push("ready");
        return jsonResponse({ ...baseClip, status: "ready" });
      }
      if (url.includes("/api/clips")) {
        return jsonResponse(makeClipList([baseClip]));
      }
      return jsonResponse({}, 404);
    });

    renderReviewQueue();
    await screen.findByRole("heading", { level: 3, name: "Klip Caption" });

    await user.keyboard("c");
    const titleInput = await screen.findByLabelText("Judul");
    await user.clear(titleInput);
    await user.type(titleInput, "jaxzhc ");
    expect(approveCalls).toEqual([]);

    fireEvent.blur(titleInput);
    await vi.waitFor(() => {
      expect(patchCalls).toEqual([{ captions: { tiktok: { title: "jaxzhc " } } }]);
    });
  });

  it("V8: ReviewQueuePage shows MaterialsStatusRow and polls every 5s while materials_status is running", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let clipListCalls = 0;
    const runningClip = makeClip({
      id: "clip-poll",
      hook_text: "Klip Polling",
      materials_status: "running",
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/projects")) return jsonResponse([makeProject()]);
      if (url.includes("/api/clips")) {
        clipListCalls += 1;
        return jsonResponse(makeClipList([runningClip]));
      }
      return jsonResponse({}, 404);
    });

    renderReviewQueue();
    await screen.findByText("Membuat ulang hook dan caption... (biasanya 2-5 menit)");

    const before = clipListCalls;
    await vi.advanceTimersByTimeAsync(5200);
    expect(clipListCalls).toBeGreaterThan(before);
    vi.useRealTimers();
  });
});

describe("ReviewQueuePage V8 Minor fixes", () => {
  it("V8 Minor: Kembalikan replays the restored clip from its start", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const playMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(HTMLMediaElement.prototype, "play", { configurable: true, value: playMock });
    Object.defineProperty(HTMLMediaElement.prototype, "pause", { configurable: true, value: vi.fn() });

    const patchPayloads: unknown[] = [];
    const baseClip = makeClip({
      id: "clip-reset",
      hook_text: "Klip Kembali",
      pieces: [{ project_id: "proj-1", start: 25, end: 55 }],
      duration_sec: 30,
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/projects")) {
        return jsonResponse([makeProject({ duration_sec: 120, min_clip_sec: 30, max_clip_sec: 90 })]);
      }
      if (url.endsWith("/api/projects/proj-1/transcript")) {
        return jsonResponse({
          language: "id",
          duration: 120,
          sentences: [
            { i: 0, start: 0, end: 25, text: "Satu." },
            { i: 1, start: 25, end: 55, text: "Dua." },
            { i: 2, start: 55, end: 65, text: "Tiga." },
          ],
        });
      }
      if (url.endsWith("/api/clips/clip-reset") && init?.method === "PATCH") {
        const body = JSON.parse(String(init.body));
        patchPayloads.push(body);
        return jsonResponse({ ...baseClip, pieces: body.pieces, effective_style: {} });
      }
      if (url.includes("/api/clips")) {
        return jsonResponse(makeClipList([baseClip]));
      }
      return jsonResponse({}, 404);
    });

    renderReviewQueue();
    await screen.findByRole("heading", { level: 3, name: "Klip Kembali" });
    await user.click(screen.getByRole("button", { name: /Putar cuplikan sumber Klip Kembali/i }));
    await screen.findByText("BATAS KLIP");

    await user.click(screen.getByRole("button", { name: "Tambah akhir 1 kalimat" }));
    await vi.advanceTimersByTimeAsync(650);
    expect(patchPayloads).toHaveLength(1);

    const playsBefore = playMock.mock.calls.length;
    await user.click(screen.getByRole("button", { name: "Kembalikan" }));
    await waitFor(() => expect(playMock.mock.calls.length).toBeGreaterThan(playsBefore));
    await vi.advanceTimersByTimeAsync(650);
    expect(patchPayloads[1]).toEqual({ pieces: [{ project_id: "proj-1", start: 25, end: 55 }] });
    vi.useRealTimers();
  });

  it("V8 Minor: saving one clip's hook only disables that clip's hook controls", async () => {
    const user = userEvent.setup();
    const clip1 = makeClip({ id: "clip-h1", hook_text: "Hook Satu", hook_options: ["Hook Satu", "Opsi Satu"] });
    const clip2 = makeClip({ id: "clip-h2", hook_text: "Hook Dua", hook_options: ["Hook Dua", "Opsi Dua"] });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url === "/api/projects") return jsonResponse([makeProject()]);
      if (url === "/api/clips/clip-h1" && init?.method === "PATCH") {
        return new Promise<Response>(() => {});
      }
      if (url.startsWith("/api/clips")) return jsonResponse(makeClipList([clip1, clip2]));
      return jsonResponse({}, 404);
    });

    renderReviewQueue();
    await screen.findByRole("heading", { level: 3, name: "Hook Satu" });
    await user.click(screen.getByRole("button", { name: "Opsi Satu" }));

    await waitFor(() => expect(screen.getByRole("button", { name: "Hook Satu" })).toBeDisabled());
    expect(screen.getByRole("button", { name: "Opsi Dua" })).toBeEnabled();
  });
});
