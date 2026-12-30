import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppRoutes } from "../App";
import { NoticeProvider } from "../components/notice/NoticeProvider";
import { capsule } from "./noticeHarness";
import type { ClipCrossItem, ClipCrossListResponse } from "../api/clips";
import { NO_COVER, NO_SOURCE, NO_SOURCE_LABEL, YOUTUBE_SOURCE, soloGroup } from "./clipFixtures";
import type { ProjectSummary } from "../api/projects";
import { EditorialProgressBar } from "../components/EditorialProgressBar";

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
  avg_render_sec: 20,
  sample_count: 3,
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
    title: "Podcast Startup Lokal",
    channel: "Kanal Redaksi",
    duration_sec: 1800,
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
      rendered: 2,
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
    score: 91,
    llm_score: 90,
    heatmap_bonus: 1,
    signal_bonus: 0,
    category: "insight",
    reason: "Poin inti tentang validasi pasar sebelum bangun produk.",
    pieces: [{ start_sec: 60, end_sec: 105 }],
    layout_segments: [],
    style_override: {},
    style: null,
    overlays: [],
    hook_text: "Jangan buat produk sebelum ada yang mau bayar",
    hook_options: ["Jangan buat produk sebelum ada yang mau bayar"],
    subtitles: [],
    captions: {
      tiktok: {
        title: "Validasi pasar dulu",
        caption: "Validasi ide ke calon pembeli sebelum menulis kode.",
        hashtags: ["#startup", "#validasi"],
      },
    },
    platform_uploads: {
      tiktok: { uploaded: false, uploaded_at: null },
      reels: { uploaded: true, uploaded_at: "2026-11-30T06:30:00Z" },
      shorts: { uploaded: false, uploaded_at: null },
    },
    status: "rendered",
    needs_rerender: false,
    output_path: "C:/kliplah-data/clips/clip-1.mp4",
    created_at: "2026-11-30T06:00:00Z",
    updated_at: "2026-11-30T06:30:00Z",
    duration_sec: 45,
    project_title: "Podcast Startup Lokal",
    project_content_type: "podcast",
    materials_status: "idle",
    materials_stale: false,
    ...NO_SOURCE_LABEL,
    ...NO_COVER,
    group: soloGroup(overrides.id ?? "clip-1", overrides.aspect ?? "9:16", overrides.status ?? "rendered"),
    active_render_job: null,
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
      rendering: items.filter((c) => c.status === "rendering").length,
      rendered: items.filter((c) => c.status === "rendered").length,
      render_failed: items.filter((c) => c.status === "render_failed").length,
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

function renderSelesaiPage() {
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
        <MemoryRouter initialEntries={["/selesai"]}>
          <AppRoutes />
        </MemoryRouter>
      </NoticeProvider>
    </QueryClientProvider>,
  );
}

describe("RenderedPage (/selesai)", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it(
    "applies status, platform upload, and project filters via /api/clips query params",
    async () => {
      const user = userEvent.setup();
      const clipUrls: string[] = [];

      vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.includes("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
        if (url.includes("/api/system/render-queue")) return jsonResponse(RENDER_QUEUE);
        if (url.includes("/api/projects")) return jsonResponse([makeProject()]);
        if (url.includes("/api/clips")) {
          clipUrls.push(url);
          return jsonResponse(makeClipList([makeClip()]));
        }
        return jsonResponse({}, 404);
      });

      renderSelesaiPage();

      expect(await screen.findByRole("heading", { name: "Selesai render" })).toBeInTheDocument();
      await waitFor(() => {
        expect(clipUrls.some((u) => u.includes("status=rendered%2Crendering%2Crender_failed"))).toBe(
          true,
        );
      });

      await user.click(screen.getByLabelText("Status render"));
      await user.click(
        within(screen.getByRole("listbox", { name: "Status render" })).getByRole("option", { name: "Selesai" }),
      );
      await waitFor(() => {
        expect(clipUrls.some((u) => u.includes("status=rendered") && !u.includes("rendering"))).toBe(
          true,
        );
      });

      await user.click(screen.getByLabelText("Status unggah"));
      await user.click(
        within(screen.getByRole("listbox", { name: "Status unggah" })).getByRole("option", { name: "Belum ke TT" }),
      );
      await waitFor(() => {
        expect(clipUrls.some((u) => u.includes("platform=tiktok") && u.includes("uploaded=false"))).toBe(
          true,
        );
      });

      await user.click(screen.getByLabelText("Status unggah"));
      await user.click(
        within(screen.getByRole("listbox", { name: "Status unggah" })).getByRole("option", {
          name: "Sudah diunggah semua",
        }),
      );
      await waitFor(() => {
        expect(clipUrls.some((u) => u.includes("uploaded=true") && !u.includes("platform="))).toBe(
          true,
        );
      });

      await user.click(screen.getByLabelText("Project"));
      await user.click(
        await within(screen.getByRole("listbox", { name: "Project" })).findByRole("option", {
          name: "Podcast Startup Lokal",
        }),
      );
      await waitFor(() => {
        expect(clipUrls.some((u) => u.includes("project_id=proj-1"))).toBe(true);
      });
    },
    10_000,
  );

  it("renders rendering progress in Recia, render_failed error + Render ulang, and needs_rerender badge", async () => {
    const user = userEvent.setup();
    const renderCalls: string[] = [];

    const clips: ClipCrossItem[] = [
      makeClip({
        id: "clip-rendering",
        hook_text: "Klip sedang dirender",
        status: "rendering",
        active_render_job: {
          id: "job-1",
          status: "running",
          progress: 0.45,
          error_code: null,
          error_message: null,
        },
      }),
      makeClip({
        id: "clip-failed",
        hook_text: "Klip gagal render",
        status: "render_failed",
        active_render_job: {
          id: "job-2",
          status: "failed",
          progress: 0.2,
          error_code: "FFMPEG_ERR",
          error_message: "FFmpeg keluar dengan kode 1.",
        },
      }),
      makeClip({
        id: "clip-stale",
        hook_text: "Klip perlu render ulang",
        status: "rendered",
        needs_rerender: true,
      }),
    ];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.includes("/api/system/render-queue")) return jsonResponse(RENDER_QUEUE);
      if (url.includes("/api/projects")) return jsonResponse([makeProject()]);
      if (url.includes("/api/clips/clip-failed/render") && init?.method === "POST") {
        renderCalls.push("clip-failed");
        return jsonResponse({ ...clips[1], status: "rendering" });
      }
      if (url.includes("/api/clips")) return jsonResponse(makeClipList(clips));
      return jsonResponse({}, 404);
    });

    renderSelesaiPage();

    expect(await screen.findByText("SEDANG RENDER")).toBeInTheDocument();
    const progressEl = screen.getByText("45%");
    expect(progressEl).toHaveClass("tabular");

    expect(screen.getByText("RENDER GAGAL")).toBeInTheDocument();
    expect(screen.getByText("FFmpeg keluar dengan kode 1.")).toBeInTheDocument();

    expect(screen.getByText("PERLU RENDER ULANG")).toBeInTheDocument();

    const rerenderButtons = screen.getAllByRole("button", { name: "Render ulang" });
    expect(rerenderButtons).toHaveLength(2);
    await user.click(rerenderButtons[0]);

    await waitFor(() => {
      expect(renderCalls).toEqual(["clip-failed"]);
    });
    await waitFor(() => expect(capsule()).toHaveTextContent("Klip dimasukkan kembali ke antrean render."));
  });

  it("toggles PlatformColophon via PATCH /api/clips/{id}/uploads and copies caption without triggering render", async () => {
    const user = userEvent.setup();
    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: writeTextMock },
      configurable: true,
    });

    const uploadPatches: Array<{ url: string; body: unknown }> = [];
    const renderCalls: string[] = [];

    const clip = makeClip({
      id: "clip-done",
      status: "rendered",
      platform_uploads: {
        tiktok: { uploaded: false, uploaded_at: null },
        reels: { uploaded: true, uploaded_at: "2026-11-30T06:30:00Z" },
        shorts: { uploaded: false, uploaded_at: null },
      },
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.includes("/api/system/render-queue")) return jsonResponse(RENDER_QUEUE);
      if (url.includes("/api/projects")) return jsonResponse([makeProject()]);
      if (url.includes("/api/clips/clip-done/uploads") && init?.method === "PATCH") {
        uploadPatches.push({ url, body: JSON.parse(String(init.body)) });
        return jsonResponse({
          ...clip,
          platform_uploads: {
            ...clip.platform_uploads,
            tiktok: { uploaded: true, uploaded_at: "2026-11-30T07:00:00Z" },
          },
        });
      }
      if (url.includes("/render") && init?.method === "POST") {
        renderCalls.push(url);
        return jsonResponse(clip);
      }
      if (url.includes("/api/clips")) return jsonResponse(makeClipList([clip]));
      return jsonResponse({}, 404);
    });

    renderSelesaiPage();

    expect(
      await screen.findByText(/Validasi ide ke calon pembeli sebelum menulis kode\./i),
    ).toBeInTheDocument();
    expect(screen.getByText(/#startup #validasi/i)).toBeInTheDocument();

    const ttBtn = screen.getByRole("button", { name: /Tandai sudah diunggah ke TikTok/i });
    expect(ttBtn).toHaveAttribute("aria-pressed", "false");
    expect(ttBtn).toHaveTextContent("□");
    expect(ttBtn).toHaveTextContent("TT");

    const igBtn = screen.getByRole("button", { name: /Tandai belum diunggah ke Instagram Reels/i });
    expect(igBtn).toHaveAttribute("aria-pressed", "true");
    expect(igBtn).toHaveTextContent("■");
    expect(igBtn).toHaveTextContent("IG");

    await user.click(ttBtn);
    await waitFor(() => {
      expect(uploadPatches).toHaveLength(1);
    });
    expect(uploadPatches[0].body).toEqual({ platform: "tiktok", uploaded: true });

    const copyBtn = screen.getByRole("button", { name: /Salin caption/i });
    await user.click(copyBtn);
    await waitFor(() => {
      expect(writeTextMock).toHaveBeenCalledTimes(1);
    });
    expect(writeTextMock.mock.calls[0][0]).toContain("Validasi ide ke calon pembeli");
    expect(writeTextMock.mock.calls[0][0]).toContain("#startup");
    expect(renderCalls).toHaveLength(0);

    writeTextMock.mockRejectedValueOnce(new Error("papan klip ditolak"));
    await user.click(screen.getByRole("button", { name: /Salin caption|Tersalin|disalin/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Gagal menyalin caption ke papan klip.");
  });

  it("copies the source credit between the caption and the hashtags, only for a clip that wants it", async () => {
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const done = { status: "rendered", source: YOUTUBE_SOURCE } as const;
    const clips = [
      makeClip({ ...done, id: "with", source_credit_on: true, group: soloGroup("with") }),
      makeClip({ ...done, id: "without", source_credit_on: false, group: soloGroup("without") }),
      makeClip({ ...done, id: "no-caption", source_credit_on: true, captions: {}, group: soloGroup("no-caption") }),
    ];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.includes("/api/projects")) return jsonResponse([makeProject()]);
      if (url.includes("/api/clips")) return jsonResponse(makeClipList(clips));
      return jsonResponse({}, 404);
    });
    renderSelesaiPage();

    const buttons = await screen.findAllByRole("button", { name: "Salin caption" });
    expect(buttons).toHaveLength(2);
    await user.click(buttons[0]);
    await user.click(buttons[1]);
    expect(writeText.mock.calls.map(([text]) => text)).toEqual([
      "Validasi ide ke calon pembeli sebelum menulis kode.\n\nSumber: YouTube - Budi\n\n#startup #validasi",
      "Validasi ide ke calon pembeli sebelum menulis kode.\n\n#startup #validasi",
    ]);
  });

  it("renders empty state, error state, and pagination", async () => {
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

    const { unmount } = renderSelesaiPage();
    expect(await screen.findByText(/BELUM ADA KLIP SELESAI RENDER/i)).toBeInTheDocument();
    unmount();

    // Error state
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.includes("/api/system/render-queue")) return jsonResponse(RENDER_QUEUE);
      if (url.includes("/api/projects")) return jsonResponse([]);
      if (url.includes("/api/clips")) {
        return jsonResponse({ error: { code: "DB_ERR", message: "Gagal memuat daftar render." } }, 500);
      }
      return jsonResponse({}, 404);
    });

    const { unmount: unmountErr } = renderSelesaiPage();
    expect(await screen.findByText(/Gagal memuat daftar render\./i)).toBeInTheDocument();
    unmountErr();

    // Pagination
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.includes("/api/system/render-queue")) return jsonResponse(RENDER_QUEUE);
      if (url.includes("/api/projects")) return jsonResponse([]);
      if (url.includes("/api/clips")) {
        pageRequests.push(url);
        return jsonResponse(makeClipList([makeClip()], { total: 25, page: 1, page_size: 20 }));
      }
      return jsonResponse({}, 404);
    });

    renderSelesaiPage();
    expect(await screen.findByText("Halaman 1 dari 2")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Berikutnya" }));
    await waitFor(() => {
      expect(pageRequests.some((u) => u.includes("page=2"))).toBe(true);
    });
  });

  it("renders determinate EditorialProgressBar with elapsed duration and no stall notice within 60s", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    vi.setSystemTime(new Date("2026-12-03T10:01:15Z"));

    const clip = makeClip({
      id: "clip-det",
      hook_text: "Klip deterministik",
      status: "rendering",
      updated_at: "2026-12-03T10:00:00Z",
      active_render_job: {
        id: "job-det",
        status: "running",
        progress: 0.45,
        error_code: null,
        error_message: null,
        started_at: "2026-12-03T10:00:00Z",
        last_progress_at: "2026-12-03T10:01:05Z",
      },
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.includes("/api/system/render-queue")) return jsonResponse(RENDER_QUEUE);
      if (url.includes("/api/projects")) return jsonResponse([makeProject()]);
      if (url.includes("/api/clips")) return jsonResponse(makeClipList([clip]));
      return jsonResponse({}, 404);
    });

    renderSelesaiPage();

    const bar = await screen.findByRole("progressbar", { name: "Progres render Klip deterministik" });
    expect(bar).toHaveAttribute("aria-valuemin", "0");
    expect(bar).toHaveAttribute("aria-valuemax", "100");
    expect(bar).toHaveAttribute("aria-valuenow", "45");
    expect(bar).toHaveAttribute("aria-valuetext", "45%");
    const fill = bar.querySelector(".ed-progress-fill");
    expect(fill).toHaveStyle({ width: "45%" });

    const article = bar.closest("article")!;
    expect(within(article).getByText("Merender · 45%")).toBeInTheDocument();
    const durationEl = within(article).getByText("1m15s");
    expect(durationEl).toHaveClass("tabular");
    expect(within(article).queryByText(/Tidak ada kemajuan/i)).not.toBeInTheDocument();
  });

  it("renders indeterminate EditorialProgressBar with static cue and stall notice after >60s without progress", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    vi.setSystemTime(new Date("2026-12-03T10:01:35Z"));

    const clip = makeClip({
      id: "clip-indet",
      hook_text: "Klip mulai render",
      status: "rendering",
      updated_at: "2026-12-03T10:00:00Z",
      active_render_job: {
        id: "job-indet",
        status: "running",
        progress: 0,
        error_code: null,
        error_message: null,
        started_at: "2026-12-03T10:00:00Z",
        last_progress_at: null,
      },
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.includes("/api/system/render-queue")) return jsonResponse(RENDER_QUEUE);
      if (url.includes("/api/projects")) return jsonResponse([makeProject()]);
      if (url.includes("/api/clips")) return jsonResponse(makeClipList([clip]));
      return jsonResponse({}, 404);
    });

    renderSelesaiPage();

    const bar = await screen.findByRole("progressbar", { name: "Progres render Klip mulai render" });
    expect(bar).toHaveClass("is-indeterminate");
    expect(bar).not.toHaveAttribute("aria-valuenow");
    expect(bar).toHaveAttribute("aria-valuetext", "Sedang berjalan");

    const article = bar.closest("article")!;
    const staticCue = article.querySelector(".ed-progress-static-cue");
    expect(staticCue).not.toBeNull();
    expect(staticCue).toHaveTextContent("Sedang berjalan");
    expect(staticCue).toHaveClass("caps");

    expect(within(article).getByText("Memulai render...")).toBeInTheDocument();
    expect(within(article).getByText("1m35s")).toHaveClass("tabular");
    const stallEl = within(article).getByText("Tidak ada kemajuan sejak 1m35s lalu");
    expect(stallEl).toHaveAttribute("role", "status");
  });

  it("ticks elapsed duration every 1000ms while polling and clears interval when polling stops or unmounts", async () => {
    const user = userEvent.setup();
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    vi.setSystemTime(new Date("2026-12-03T10:01:00Z"));
    const setIntervalSpy = vi.spyOn(window, "setInterval");
    const clearIntervalSpy = vi.spyOn(window, "clearInterval");

    const renderingClip = makeClip({
      id: "clip-tick",
      hook_text: "Klip berjalan",
      status: "rendering",
      updated_at: "2026-12-03T10:00:00Z",
      active_render_job: {
        id: "job-tick",
        status: "running",
        progress: 0.3,
        error_code: null,
        error_message: null,
        started_at: "2026-12-03T10:00:00Z",
        last_progress_at: "2026-12-03T10:00:00Z",
      },
    });
    const doneClip = makeClip({ id: "clip-done", hook_text: "Klip selesai", status: "rendered" });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.includes("/api/system/render-queue")) return jsonResponse(RENDER_QUEUE);
      if (url.includes("/api/projects")) return jsonResponse([makeProject()]);
      if (url.includes("/api/clips")) {
        if (url.includes("status=rendered&")) {
          return jsonResponse(makeClipList([doneClip]));
        }
        return jsonResponse(makeClipList([renderingClip]));
      }
      return jsonResponse({}, 404);
    });

    const { unmount } = renderSelesaiPage();

    const bar = await screen.findByRole("progressbar", { name: "Progres render Klip berjalan" });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(setIntervalSpy).toHaveBeenCalledWith(expect.any(Function), 1000);

    const article = bar.closest("article")!;
    expect(within(article).getByText("1m0s")).toBeInTheDocument();
    expect(within(article).queryByText(/Tidak ada kemajuan/i)).not.toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(1000);
    });

    expect(within(article).getByText("1m1s")).toBeInTheDocument();
    expect(within(article).getByText("Tidak ada kemajuan sejak 1m1s lalu")).toBeInTheDocument();

    const callsBeforeStop = clearIntervalSpy.mock.calls.length;
    await user.click(screen.getByLabelText("Status render"));
    await user.click(
      within(screen.getByRole("listbox", { name: "Status render" })).getByRole("option", { name: "Selesai" }),
    );
    expect(await screen.findByText("Klip selesai")).toBeInTheDocument();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(clearIntervalSpy.mock.calls.length).toBeGreaterThan(callsBeforeStop);

    unmount();
  });

  it("clamps determinate EditorialProgressBar progress to 0..100 and omits optional meta when absent", () => {
    const { container, rerender } = render(
      <EditorialProgressBar progressPct={-10} label="Progres bawah" />,
    );
    const bar = screen.getByRole("progressbar", { name: "Progres bawah" });
    expect(bar).toHaveAttribute("aria-valuenow", "0");
    expect(bar).toHaveAttribute("aria-valuetext", "0%");
    expect(bar.querySelector(".ed-progress-fill")).toHaveStyle({ width: "0%" });
    expect(container.querySelector(".ed-progress-meta")).toBeNull();
    expect(container.querySelector(".ed-progress-stall")).toBeNull();

    rerender(<EditorialProgressBar progressPct={150} label="Progres atas" />);
    const highBar = screen.getByRole("progressbar", { name: "Progres atas" });
    expect(highBar).toHaveAttribute("aria-valuenow", "100");
    expect(highBar).toHaveAttribute("aria-valuetext", "100%");
    expect(highBar.querySelector(".ed-progress-fill")).toHaveStyle({ width: "100%" });
  });

  it("highlights matching clip via ?highlight= query parameter", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.includes("/api/system/render-queue")) return jsonResponse(RENDER_QUEUE);
      if (url.includes("/api/projects")) return jsonResponse([makeProject()]);
      if (url.includes("/api/clips")) {
        return jsonResponse(makeClipList([makeClip({ id: "clip-ren-hi", hook_text: "Render Sorotan" })]));
      }
      return jsonResponse({}, 404);
    });

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <NoticeProvider>
          <MemoryRouter initialEntries={["/selesai?highlight=clip-ren-hi"]}>
            <AppRoutes />
          </MemoryRouter>
        </NoticeProvider>
      </QueryClientProvider>,
    );

    const heading = await screen.findByRole("heading", { name: "Render Sorotan" });
    expect(heading.closest("article")).toHaveAttribute("data-highlighted", "true");
    expect(heading.closest("article")).toHaveClass("is-search-highlighted");
  });
});
