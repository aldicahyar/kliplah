import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppRoutes } from "../App";
import { NoticeProvider } from "../components/notice/NoticeProvider";
import { capsule, queryCapsule } from "./noticeHarness";
import type { ClipCrossItem, ClipCrossListResponse } from "../api/clips";
import { NO_COVER, NO_SOURCE, NO_SOURCE_LABEL, soloGroup } from "./clipFixtures";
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

const RENDER_QUEUE = {
  paused: false,
  queued_count: 0,
  running_count: 0,
  ready_count: 0,
  running_clip_id: null,
  avg_render_sec: null,
  sample_count: 0,
  fallback_min_sec: 14,
  fallback_max_sec: 70,
};

function makeProject(overrides: Partial<ProjectSummary> = {}): ProjectSummary {
  return {
    source: NO_SOURCE,
    id: "proj-1",
    source_type: "youtube",
    youtube_url: "https://youtube.com/watch?v=abc123",
    video_id: "abc123",
    original_filename: null,
    title: "Seminar Ekonomi Digital",
    channel: "Kanal Redaksi",
    duration_sec: 2400,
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
    status: "ready",
    last_completed_stage: "prepare",
    stage_timings: null,
    whisper_model: "medium",
    clip_aspect: "9:16",
    frame_mode: "auto",
    source_resolution_class: null,
    keep_source: false,
    source_deleted_at: null,
    last_activity_at: "2026-11-30T06:00:00Z",
    first_opened_at: null,
    created_at: "2026-11-30T05:00:00Z",
    updated_at: "2026-11-30T06:00:00Z",
    active_job: null,
    last_error: null,
    clip_counts: {
      proposed: 0,
      ready: 0,
      approved: 0,
      rendering: 0,
      rendered: 0,
      render_failed: 0,
      rejected: 2,
    },
    ...overrides,
  };
}

function makeRejectedClip(overrides: Partial<ClipCrossItem> = {}): ClipCrossItem {
  return {
    id: "clip-rej-1",
    project_id: "proj-1",
    kind: "single",
    aspect: "9:16",
    origin: "ai",
    rank: 5,
    score: 54,
    llm_score: 52,
    heatmap_bonus: 2,
    signal_bonus: 0,
    category: "opini",
    reason: "Pembukaan terlalu panjang sebelum masuk ke inti pembahasan.",
    pieces: [{ start_sec: 310, end_sec: 350 }],
    layout_segments: [],
    style_override: {},
    style: null,
    overlays: [],
    hook_text: "Kenapa banyak rapat tidak menghasilkan keputusan",
    hook_options: ["Kenapa banyak rapat tidak menghasilkan keputusan"],
    subtitles: [],
    captions: {},
    platform_uploads: {
      tiktok: { uploaded: false, uploaded_at: null },
      reels: { uploaded: false, uploaded_at: null },
      shorts: { uploaded: false, uploaded_at: null },
    },
    status: "rejected",
    needs_rerender: false,
    output_path: null,
    created_at: "2026-11-30T06:00:00Z",
    updated_at: "2026-11-30T06:15:00Z",
    duration_sec: 40,
    project_title: "Seminar Ekonomi Digital",
    project_content_type: "podcast",
    active_render_job: null,
    materials_status: "idle",
    materials_stale: false,
    ...NO_SOURCE_LABEL,
    ...NO_COVER,
    group: soloGroup(overrides.id ?? "clip-rej-1", overrides.aspect ?? "9:16", overrides.status ?? "rejected"),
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
      ready: 0,
      approved: 0,
      rendering: 0,
      rendered: 0,
      render_failed: 0,
      rejected: items.length,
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

function renderRejectedPage() {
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
        <MemoryRouter initialEntries={["/ditolak"]}>
          <AppRoutes />
        </MemoryRouter>
      </NoticeProvider>
    </QueryClientProvider>,
  );
}

describe("RejectedPage (/ditolak)", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("renders rejected clips with strikethrough/muted classes (no red status color) and filters by project", async () => {
    const user = userEvent.setup();
    const clipUrls: string[] = [];

    const clips = [
      makeRejectedClip({ id: "clip-rej-1", hook_text: "Klip ditolak pertama" }),
      makeRejectedClip({ id: "clip-rej-2", hook_text: "Klip ditolak kedua" }),
    ];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.includes("/api/system/render-queue")) return jsonResponse(RENDER_QUEUE);
      if (url.includes("/api/projects")) return jsonResponse([makeProject()]);
      if (url.includes("/api/clips")) {
        clipUrls.push(url);
        return jsonResponse(makeClipList(clips));
      }
      return jsonResponse({}, 404);
    });

    renderRejectedPage();

    expect(await screen.findByRole("heading", { name: "Ditolak" })).toBeInTheDocument();

    const firstHeading = await screen.findByRole("heading", { name: "Klip ditolak pertama" });
    expect(firstHeading).toHaveClass("clip-title-rejected");
    expect(firstHeading.closest("article")).toHaveClass("clip-entry--rejected");
    expect(screen.getAllByText("DITOLAK").length).toBeGreaterThanOrEqual(2);

    await user.click(screen.getByLabelText("Project"));
    const projectListbox = screen.getByRole("listbox", { name: "Project" });
    await user.click(await within(projectListbox).findByRole("option", { name: "Seminar Ekonomi Digital" }));

    await waitFor(() => {
      expect(clipUrls.some((u) => u.includes("status=rejected") && u.includes("project_id=proj-1"))).toBe(
        true,
      );
    });
  });

  it("supports single restore and bulk restore via /api/clips/{id}/restore and /api/clips/bulk", async () => {
    const user = userEvent.setup();
    const restoreCalls: string[] = [];
    const bulkPayloads: Array<{ ids: string[]; action: string }> = [];

    const clips = [
      makeRejectedClip({ id: "clip-rej-1", hook_text: "Klip ditolak satu" }),
      makeRejectedClip({ id: "clip-rej-2", hook_text: "Klip ditolak dua" }),
    ];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.includes("/api/system/render-queue")) return jsonResponse(RENDER_QUEUE);
      if (url.includes("/api/projects")) return jsonResponse([makeProject()]);
      if (url.includes("/api/clips/clip-rej-1/restore") && init?.method === "POST") {
        restoreCalls.push("clip-rej-1");
        return jsonResponse({ ...clips[0], status: "proposed" });
      }
      if (url.includes("/api/clips/bulk") && init?.method === "POST") {
        bulkPayloads.push(JSON.parse(String(init.body)));
        return jsonResponse({ ok: ["clip-rej-1", "clip-rej-2"], failed: [] });
      }
      if (url.includes("/api/clips")) return jsonResponse(makeClipList(clips));
      return jsonResponse({}, 404);
    });

    renderRejectedPage();

    expect(await screen.findByText("Klip ditolak satu")).toBeInTheDocument();

    const restoreButtons = screen.getAllByRole("button", { name: "Pulihkan ke antrean tinjau" });
    expect(restoreButtons).toHaveLength(2);
    await user.click(restoreButtons[0]);

    await waitFor(() => {
      expect(restoreCalls).toEqual(["clip-rej-1"]);
    });
    await waitFor(() => expect(capsule()).toHaveTextContent("Klip dipulihkan ke antrean tinjau."));
    expect(screen.queryByText("PEMBARUAN ARSIP")).not.toBeInTheDocument();

    const bulkRestoreBtn = screen.getByRole("button", {
      name: "Pulihkan terpilih ke antrean tinjau",
    });
    expect(bulkRestoreBtn).toBeDisabled();

    await user.click(screen.getByRole("checkbox", { name: "Pilih klip Klip ditolak satu" }));
    await user.click(screen.getByRole("checkbox", { name: "Pilih klip Klip ditolak dua" }));

    expect(bulkRestoreBtn).toBeEnabled();
    await user.click(bulkRestoreBtn);

    await waitFor(() => {
      expect(bulkPayloads).toHaveLength(1);
    });
    expect(bulkPayloads[0]).toEqual({
      ids: ["clip-rej-1", "clip-rej-2"],
      action: "restore",
    });
    await waitFor(() => expect(capsule()).toHaveTextContent("2 klip dipulihkan ke antrean tinjau."));
  });

  it("a partly failed bulk restore reports both, and a later success clears the alert", async () => {
    const user = userEvent.setup();
    const clips = [
      makeRejectedClip({ id: "clip-rej-1", hook_text: "Klip ditolak satu" }),
      makeRejectedClip({ id: "clip-rej-2", hook_text: "Klip ditolak dua" }),
    ];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.includes("/api/system/render-queue")) return jsonResponse(RENDER_QUEUE);
      if (url.includes("/api/projects")) return jsonResponse([makeProject()]);
      if (url === "/api/clips/bulk") {
        return jsonResponse({ ok: ["clip-rej-2"], errors: { "clip-rej-1": "INVALID_STATE" } });
      }
      if (url.endsWith("/restore")) return jsonResponse({ ...clips[0], status: "proposed" });
      if (url.includes("/api/clips")) return jsonResponse(makeClipList(clips));
      return jsonResponse({}, 404);
    });
    renderRejectedPage();
    await user.click(await screen.findByRole("checkbox", { name: "Pilih klip Klip ditolak satu" }));
    await user.click(screen.getByRole("checkbox", { name: "Pilih klip Klip ditolak dua" }));
    await user.click(screen.getByRole("button", { name: "Pulihkan terpilih ke antrean tinjau" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("1 klip gagal dipulihkan.");
    expect(capsule()).toHaveTextContent("1 klip dipulihkan ke antrean tinjau.");
    await user.click(screen.getAllByRole("button", { name: "Pulihkan ke antrean tinjau" })[0]);
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
  });

  it("keeps a failed bulk restore on the page, not in the capsule", async () => {
    const user = userEvent.setup();
    const clips = [makeRejectedClip({ id: "clip-rej-1", hook_text: "Klip ditolak satu" })];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.includes("/api/system/render-queue")) return jsonResponse(RENDER_QUEUE);
      if (url.includes("/api/projects")) return jsonResponse([makeProject()]);
      if (url === "/api/clips/bulk") return jsonResponse({ ok: [], errors: { "clip-rej-1": "INVALID_STATE" } });
      if (url.includes("/api/clips")) return jsonResponse(makeClipList(clips));
      return jsonResponse({}, 404);
    });
    renderRejectedPage();
    await user.click(await screen.findByRole("checkbox", { name: "Pilih klip Klip ditolak satu" }));
    await user.click(screen.getByRole("button", { name: "Pulihkan terpilih ke antrean tinjau" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("1 klip gagal dipulihkan.");
    expect(queryCapsule()).toBeNull();
  });

  it("renders editorial empty state, error state, and pagination", async () => {
    const user = userEvent.setup();
    const pageRequests: string[] = [];

    // Empty state
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.includes("/api/system/render-queue")) return jsonResponse(RENDER_QUEUE);
      if (url.includes("/api/projects")) return jsonResponse([]);
      if (url.includes("/api/clips")) return jsonResponse(makeClipList([]));
      return jsonResponse({}, 404);
    });

    const { unmount } = renderRejectedPage();
    expect(await screen.findByText(/Belum ada klip yang ditolak\./i)).toBeInTheDocument();
    unmount();

    // Error state
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.includes("/api/system/render-queue")) return jsonResponse(RENDER_QUEUE);
      if (url.includes("/api/projects")) return jsonResponse([]);
      if (url.includes("/api/clips")) {
        return jsonResponse({ error: { code: "DB_ERR", message: "Arsip tidak tersedia." } }, 500);
      }
      return jsonResponse({}, 404);
    });

    const { unmount: unmountErr } = renderRejectedPage();
    expect(await screen.findByText(/Arsip tidak tersedia\./i)).toBeInTheDocument();
    unmountErr();

    // Pagination
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.includes("/api/system/render-queue")) return jsonResponse(RENDER_QUEUE);
      if (url.includes("/api/projects")) return jsonResponse([]);
      if (url.includes("/api/clips")) {
        pageRequests.push(url);
        return jsonResponse(
          makeClipList([makeRejectedClip()], { total: 24, page: 1, page_size: 20 }),
        );
      }
      return jsonResponse({}, 404);
    });

    renderRejectedPage();
    expect(await screen.findByText("Halaman 1 dari 2")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Berikutnya" }));
    await waitFor(() => {
      expect(pageRequests.some((u) => u.includes("page=2"))).toBe(true);
    });
  });
});
