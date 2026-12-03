import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppRoutes } from "../App";
import type { ClipCrossItem, ClipCrossListResponse } from "../api/clips";
import type { ProjectSummary } from "../api/projects";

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
    whisper_model: "medium",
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
    ...overrides,
  };
}

function makeClipList(
  items: ClipCrossItem[],
  overrides: Partial<ClipCrossListResponse> = {},
): ClipCrossListResponse {
  return {
    items,
    total: items.length,
    page: 1,
    page_size: 20,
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
      <MemoryRouter initialEntries={["/tinjau"]}>
        <AppRoutes />
      </MemoryRouter>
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
    expect(screen.getByText("Hook Utama Pertama")).toBeInTheDocument();
    expect(screen.getByText("Hook Kedua Lebih Padat")).toBeInTheDocument();

    const articles = container.querySelectorAll("article.clip-entry");
    expect(articles).toHaveLength(2);
    expect(articles[0]).toHaveClass("clip-entry--lead");
    expect(articles[1]).toHaveClass("clip-entry--compact");

    // Non-negotiable: NO <video> element on /tinjau
    expect(container.querySelector("video")).toBeNull();

    // Only one .btn-signal on screen
    expect(container.querySelectorAll(".btn-signal")).toHaveLength(1);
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

  it("supports multi-select checkboxes and bulk 'Setuju terpilih' via POST /api/clips/bulk", async () => {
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

    const bulkBtn = await screen.findByRole("button", { name: /Setuju terpilih/i });
    expect(bulkBtn).toBeDisabled();

    const checkboxes = await screen.findAllByRole("checkbox", { name: /Pilih klip/i });
    expect(checkboxes).toHaveLength(2);
    await user.click(checkboxes[0]);
    await user.click(checkboxes[1]);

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

    await screen.findByText("Klip Fokus 1");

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
    await screen.findByText("Halaman Satu");

    const prevBtn = screen.getByRole("button", { name: /Sebelumnya/i });
    const nextBtn = screen.getByRole("button", { name: /Berikutnya/i });
    expect(prevBtn).toBeDisabled();
    expect(nextBtn).toBeEnabled();

    await user.click(nextBtn);
    await screen.findByText("Halaman Dua");

    expect(
      fetchMock.mock.calls.some(([u]) => String(u).includes("page=2")),
    ).toBe(true);
  });
});
