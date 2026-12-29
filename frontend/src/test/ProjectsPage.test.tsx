import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppRoutes } from "../App";
import type { ProjectSummary } from "../api/projects";
import { ProjectRow } from "../components/ProjectRow";
import { NoticeProvider } from "../components/notice/NoticeProvider";
import { capsule } from "./noticeHarness";
import { NO_SOURCE } from "./clipFixtures";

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
    status: "processing",
    last_completed_stage: "translate",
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
    active_job: {
      id: "job-1",
      type: "pipeline",
      project_id: "proj-1",
      clip_id: null,
      status: "running",
      stage: "signals",
      progress: 0.64,
      attempts: 1,
      resume_cursor: null,
      error_code: null,
      error_message: null,
      created_at: "2026-11-30T05:50:00Z",
      started_at: "2026-11-30T05:50:05Z",
      stage_started_at: "2026-11-30T05:58:00Z",
      last_progress_at: "2026-11-30T05:59:50Z",
      progress_detail: null,
      finished_at: null,
    },
    last_error: null,
    clip_counts: {
      proposed: 3,
      ready: 0,
      approved: 1,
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

function renderProjectsApp() {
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
        <MemoryRouter initialEntries={["/"]}>
          <AppRoutes />
        </MemoryRouter>
      </NoticeProvider>
    </QueryClientProvider>,
  );
}

describe("ProjectsPage (/)", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("handles loading, API error with Muat ulang retry, and empty state", async () => {
    const user = userEvent.setup();
    let projectsCallCount = 0;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/health")) {
        return jsonResponse(HEALTHY_SYSTEM);
      }
      if (url.endsWith("/api/projects")) {
        projectsCallCount += 1;
        if (projectsCallCount === 1) {
          return jsonResponse(
            { error: { code: "DB_ERROR", message: "Basis data sedang sibuk." } },
            500,
          );
        }
        return jsonResponse([]);
      }
      return jsonResponse({}, 404);
    });

    renderProjectsApp();

    // Loading state appears immediately
    expect(screen.getByText(/memuat daftar project/i)).toBeInTheDocument();

    // Error state appears after failed fetch
    expect(await screen.findByText(/basis data sedang sibuk/i)).toBeInTheDocument();
    const reloadBtn = screen.getByRole("button", { name: /muat ulang/i });
    await user.click(reloadBtn);

    // Empty state appears after retry returns []
    expect(
      await screen.findByText(
        /belum ada project\. mulai project baru dari link youtube atau file video lokal\./i,
      ),
    ).toBeInTheDocument();
    expect(projectsCallCount).toBeGreaterThanOrEqual(2);
  });

  it("renders parallel project status, 7-stage trail with active percentage 64%, and clip_counts summary", async () => {
    const processingProj = makeProject();
    const queuedProj = makeProject({
      id: "proj-2",
      title: "Bedah Buku Ekonomi",
      source_type: "local",
      youtube_url: null,
      original_filename: "bedah-buku.mp4",
      status: "queued",
      last_completed_stage: null,
      active_job: null,
      duration_sec: 1800,
      clip_counts: {
        proposed: 0,
        ready: 0,
        approved: 0,
        rendering: 0,
        rendered: 0,
        render_failed: 0,
        rejected: 0,
      },
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/health")) {
        return jsonResponse(HEALTHY_SYSTEM);
      }
      if (url.endsWith("/api/projects")) {
        return jsonResponse([processingProj, queuedProj]);
      }
      return jsonResponse({}, 404);
    });

    renderProjectsApp();

    expect(await screen.findByText("Wawancara Pendiri Startup Lokal")).toBeInTheDocument();
    expect(screen.getByText("Bedah Buku Ekonomi")).toBeInTheDocument();

    const firstRow = screen.getByText("Wawancara Pendiri Startup Lokal").closest("article");
    expect(firstRow).not.toBeNull();
    const rowScope = within(firstRow!);

    expect(rowScope.getByText("MEMPROSES")).toBeInTheDocument();
    expect(rowScope.getByText("01:14:20")).toBeInTheDocument();
    expect(rowScope.getByText(/3 menunggu tinjau/i)).toBeInTheDocument();
    expect(rowScope.getByText(/1 disetujui/i)).toBeInTheDocument();

    // 7-stage trail with active stage & 64%
    const trailScope = within(rowScope.getByLabelText("Tahapan proses"));
    for (const label of ["Ingest", "Audio", "Transkrip", "Terjemah", "Sinyal", "Momen", "Siapkan"]) {
      expect(trailScope.getByText(new RegExp(label, "i"))).toBeInTheDocument();
    }
    const activeStage = trailScope.getByText(/Sinyal/i).closest(".stage-now");
    expect(activeStage).not.toBeNull();
    expect(activeStage).toHaveTextContent("64%");
  });

  it("hides ClaudeManualPanel for ollama projects and supports export -> copy -> import -> finish for claude_manual awaiting_moments", async () => {
    const user = userEvent.setup();
    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: writeTextMock },
      configurable: true,
    });

    const ollamaProj = makeProject({
      id: "proj-ollama",
      title: "Project Ollama Biasa",
      moment_source: "ollama",
      status: "ready",
      last_completed_stage: "prepare",
      active_job: null,
    });

    const claudeProj = makeProject({
      id: "proj-claude",
      title: "Project Claude Manual",
      moment_source: "claude_manual",
      status: "awaiting_moments",
      last_completed_stage: "signals",
      active_job: null,
    });

    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/health")) {
        return jsonResponse(HEALTHY_SYSTEM);
      }
      if (url.endsWith("/api/projects")) {
        return jsonResponse([ollamaProj, claudeProj]);
      }
      if (url.endsWith("/api/projects/proj-claude/moments-export")) {
        return jsonResponse([
          {
            part: 1,
            of: 2,
            filename: "moments_part_1.txt",
            text: "PROMPT BAGIAN 1 UNTUK CLAUDE",
          },
          {
            part: 2,
            of: 2,
            filename: "moments_part_2.txt",
            text: "PROMPT BAGIAN 2 UNTUK CLAUDE",
          },
        ]);
      }
      if (url.endsWith("/api/projects/proj-claude/moments-import?part=1") && init?.method === "POST") {
        return jsonResponse({ imported: [1], missing: [2] });
      }
      if (
        url.endsWith("/api/projects/proj-claude/moments-finish?allow_missing=false") &&
        init?.method === "POST"
      ) {
        return jsonResponse(
          {
            id: "job-finish-1",
            type: "prepare",
            project_id: "proj-claude",
            clip_id: null,
            status: "queued",
            stage: "prepare",
            progress: 0,
            attempts: 1,
            resume_cursor: null,
            error_code: null,
            error_message: null,
            created_at: "2026-11-30T06:05:00Z",
            started_at: null,
            stage_started_at: null,
            last_progress_at: null,
            progress_detail: null,
            finished_at: null,
          },
          202,
        );
      }
      return jsonResponse({}, 404);
    });

    renderProjectsApp();

    const ollamaCard = (await screen.findByText("Project Ollama Biasa")).closest("article")!;
    expect(within(ollamaCard).queryByText(/salin prompt/i)).not.toBeInTheDocument();
    expect(within(ollamaCard).queryByText(/impor bagian/i)).not.toBeInTheDocument();

    const claudeCard = screen.getByText("Project Claude Manual").closest("article")!;
    const claudeScope = within(claudeCard);

    expect(await claudeScope.findByText(/Bagian 1 dari 2/i)).toBeInTheDocument();
    expect(claudeScope.getByText(/Bagian 2 dari 2/i)).toBeInTheDocument();

    // Copy part 1 prompt
    const copyButtons = claudeScope.getAllByRole("button", { name: /salin prompt/i });
    await user.click(copyButtons[0]);
    expect(writeTextMock).toHaveBeenCalledWith("PROMPT BAGIAN 1 UNTUK CLAUDE");
    expect(claudeScope.getByText(/tersalin/i)).toBeInTheDocument();

    // Paste JSON and import part 1
    const textareas = claudeScope.getAllByRole("textbox");
    await user.click(textareas[0]);
    await user.paste('{"moments":[]}');
    const importButtons = claudeScope.getAllByRole("button", { name: /impor bagian/i });
    await user.click(importButtons[0]);

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/projects/proj-claude/moments-import?part=1",
        expect.objectContaining({ method: "POST" }),
      );
    });
    expect(await claudeScope.findByText(/sudah diimpor/i)).toBeInTheDocument();

    // Finish moments
    const finishBtn = claudeScope.getByRole("button", { name: /selesaikan impor momen/i });
    await user.click(finishBtn);

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/projects/proj-claude/moments-finish?allow_missing=false",
        expect.objectContaining({ method: "POST" }),
      );
    });
  });

  it("renders last_error with Ulangi proses on failed project and inline Hapus confirmation with 409 error feedback", async () => {
    const user = userEvent.setup();
    const failedProj = makeProject({
      id: "proj-failed",
      title: "Project Gagal Transkrip",
      status: "failed",
      active_job: null,
      last_error: {
        code: "TRANSCRIBE_ERROR",
        message: "Gagal memproses audio dengan Whisper.",
      },
    });

    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/health")) {
        return jsonResponse(HEALTHY_SYSTEM);
      }
      if (url.endsWith("/api/projects")) {
        return jsonResponse([failedProj]);
      }
      if (url.endsWith("/api/projects/proj-failed/retry") && init?.method === "POST") {
        return jsonResponse({ id: "proj-failed", job_id: "job-retry", status: "queued" });
      }
      if (url.endsWith("/api/projects/proj-failed") && init?.method === "DELETE") {
        return jsonResponse(
          {
            error: {
              code: "INVALID_STATE",
              message: "Project sedang memiliki job aktif dan tidak dapat dihapus.",
            },
          },
          409,
        );
      }
      return jsonResponse({}, 404);
    });

    renderProjectsApp();

    expect(await screen.findByText("Project Gagal Transkrip")).toBeInTheDocument();
    expect(screen.getByText(/\[TRANSCRIBE_ERROR\] Gagal memproses audio dengan Whisper\./i)).toBeInTheDocument();

    // Retry
    const retryBtn = screen.getByRole("button", { name: /ulangi proses/i });
    await user.click(retryBtn);
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/projects/proj-failed/retry",
        expect.objectContaining({ method: "POST" }),
      );
    });

    // Inline delete confirmation -> cancel -> confirm -> 409 error
    const deleteBtn = screen.getByRole("button", { name: /^hapus$/i });
    await user.click(deleteBtn);
    expect(screen.getByText(/konfirmasi hapus project ini\?/i)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /batal/i }));
    expect(screen.queryByText(/konfirmasi hapus project ini\?/i)).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /^hapus$/i }));
    await user.click(screen.getByRole("button", { name: /ya, hapus/i }));

    expect(
      await screen.findByText(/project sedang memiliki job aktif dan tidak dapat dihapus\./i),
    ).toBeInTheDocument();
  });

  it("never displays raw youtube_url as project title and falls back to filename or Indonesian placeholder", async () => {
    const nullTitleYoutube = makeProject({
      id: "proj-yt-null",
      source_type: "youtube",
      youtube_url: "https://www.youtube.com/watch?v=rawonly1",
      title: null,
      original_filename: null,
      status: "queued",
      last_completed_stage: null,
      active_job: null,
    });
    const urlTitleYoutube = makeProject({
      id: "proj-yt-url",
      source_type: "youtube",
      youtube_url: "https://www.youtube.com/watch?v=rawonly2",
      title: "https://www.youtube.com/watch?v=rawonly2",
      original_filename: "cadangan-lokal.mp4",
      status: "queued",
      last_completed_stage: null,
      active_job: null,
    });
    const urlTitleLocal = makeProject({
      id: "proj-local-url",
      source_type: "local",
      youtube_url: null,
      title: "https://contoh.invalid/video.mp4",
      original_filename: null,
      status: "queued",
      last_completed_stage: null,
      active_job: null,
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.endsWith("/api/projects")) {
        return jsonResponse([nullTitleYoutube, urlTitleYoutube, urlTitleLocal]);
      }
      return jsonResponse({}, 404);
    });

    renderProjectsApp();

    expect(await screen.findByText("Memuat judul...")).toBeInTheDocument();
    expect(screen.getByText("cadangan-lokal.mp4")).toBeInTheDocument();
    expect(screen.getByText("Project tanpa judul")).toBeInTheDocument();
    expect(screen.queryByText(/https?:\/\//i)).not.toBeInTheDocument();
  });

  it("renders stage-aware Indonesian clip status sentence when clip_counts are all zero", async () => {
    const emptyCounts = {
      proposed: 0,
      ready: 0,
      approved: 0,
      rendering: 0,
      rendered: 0,
      render_failed: 0,
      rejected: 0,
    };
    const ingestProj = makeProject({
      id: "proj-ingest-empty",
      title: "Unduhan Baru",
      source_type: "youtube",
      status: "processing",
      last_completed_stage: null,
      clip_counts: emptyCounts,
      active_job: {
        ...makeProject().active_job!,
        stage: "ingest",
        progress: 0.2,
      },
    });
    const momentsProj = makeProject({
      id: "proj-moments-empty",
      title: "Pencarian Momen",
      status: "processing",
      last_completed_stage: "signals",
      clip_counts: emptyCounts,
      active_job: {
        ...makeProject().active_job!,
        id: "job-2",
        project_id: "proj-moments-empty",
        stage: "moments",
        progress: 0.5,
      },
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.endsWith("/api/projects")) return jsonResponse([ingestProj, momentsProj]);
      return jsonResponse({}, 404);
    });

    renderProjectsApp();

    const ingestCard = (await screen.findByText("Unduhan Baru")).closest("article")!;
    expect(within(ingestCard).getByText("Sedang mengunduh video.")).toBeInTheDocument();
    expect(within(ingestCard).queryByText("Belum ada klip yang dibuat.")).not.toBeInTheDocument();

    const momentsCard = screen.getByText("Pencarian Momen").closest("article")!;
    expect(within(momentsCard).getByText("Sedang mencari momen klip.")).toBeInTheDocument();
  });

  it("renders determinate EditorialProgressBar with ingest download byte/ETA details and merging phase", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    vi.setSystemTime(new Date("2026-11-30T06:00:00Z"));

    const downloadingProj = makeProject({
      id: "proj-dl",
      title: "Video Unduhan",
      status: "processing",
      last_completed_stage: null,
      active_job: {
        ...makeProject().active_job!,
        stage: "ingest",
        progress: 0.42,
        stage_started_at: "2026-11-30T05:59:30Z",
        last_progress_at: "2026-11-30T05:59:55Z",
        progress_detail: {
          phase: "downloading",
          downloaded_bytes: 52_428_800,
          total_bytes: 104_857_600,
          eta_sec: 15,
        },
      },
    });
    const mergingProj = makeProject({
      id: "proj-merge",
      title: "Video Gabung",
      status: "processing",
      last_completed_stage: null,
      active_job: {
        ...makeProject().active_job!,
        id: "job-merge",
        project_id: "proj-merge",
        stage: "ingest",
        progress: 0.96,
        stage_started_at: "2026-11-30T05:59:10Z",
        last_progress_at: "2026-11-30T05:59:58Z",
        progress_detail: {
          phase: "merging",
        },
      },
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.endsWith("/api/projects")) return jsonResponse([downloadingProj, mergingProj]);
      return jsonResponse({}, 404);
    });

    renderProjectsApp();

    const dlCard = (await screen.findByText("Video Unduhan")).closest("article")!;
    const dlScope = within(dlCard);
    const dlBar = dlScope.getByRole("progressbar", { name: "Progres tahap Ingest" });
    expect(dlBar).toHaveAttribute("aria-valuenow", "42");
    expect(dlBar).toHaveAttribute("aria-valuetext", "42%");
    expect(dlBar.querySelector(".ed-progress-fill")).toHaveStyle({ width: "42%" });
    expect(dlScope.getByText("Mengunduh · 42% · 50 MB / 100 MB · mengukur... · sisa 15s")).toBeInTheDocument();
    expect(dlCard.querySelector(".ed-progress-duration")).toHaveTextContent("30s");
    expect(dlCard.querySelector(".stage-now .stage-dur")).toHaveTextContent("42% · 30s");

    const mergeCard = screen.getByText("Video Gabung").closest("article")!;
    expect(within(mergeCard).getByText("Menggabungkan video & audio · 96%")).toBeInTheDocument();
  });

  it("renders moments part progress detail and materials phase with determinate bar", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    vi.setSystemTime(new Date("2026-11-30T06:01:00Z"));

    const windowsProj = makeProject({
      id: "proj-win",
      title: "Momen Jendela",
      status: "processing",
      last_completed_stage: "signals",
      active_job: {
        ...makeProject().active_job!,
        stage: "moments",
        progress: 0.375,
        stage_started_at: "2026-11-30T06:00:00Z",
        last_progress_at: "2026-11-30T06:00:50Z",
        progress_detail: { phase: "windows", part: 3, total_parts: 8 },
      },
    });
    const materialsProj = makeProject({
      id: "proj-mat",
      title: "Momen Materi",
      status: "processing",
      last_completed_stage: "signals",
      active_job: {
        ...makeProject().active_job!,
        id: "job-mat",
        project_id: "proj-mat",
        stage: "moments",
        progress: 0.9,
        stage_started_at: "2026-11-30T06:00:00Z",
        last_progress_at: "2026-11-30T06:00:55Z",
        progress_detail: { phase: "materials", part: 2, total_parts: 5 },
      },
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.endsWith("/api/projects")) return jsonResponse([windowsProj, materialsProj]);
      return jsonResponse({}, 404);
    });

    renderProjectsApp();

    const winCard = (await screen.findByText("Momen Jendela")).closest("article")!;
    const winScope = within(winCard);
    const winBar = winScope.getByRole("progressbar", { name: "Progres tahap Momen" });
    expect(winBar).toHaveAttribute("aria-valuenow", "38");
    expect(winScope.getByText("Momen: 3 dari 8 bagian")).toBeInTheDocument();

    const matCard = screen.getByText("Momen Materi").closest("article")!;
    expect(within(matCard).getByText("Menulis materi klip (2 dari 5)")).toBeInTheDocument();
  });

  it("renders indeterminate EditorialProgressBar when progress is 0 and progress_detail is null", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    vi.setSystemTime(new Date("2026-11-30T06:00:20Z"));

    const audioProj = makeProject({
      id: "proj-audio",
      title: "Ekstraksi Audio",
      status: "processing",
      last_completed_stage: "ingest",
      active_job: {
        ...makeProject().active_job!,
        stage: "audio",
        progress: 0,
        stage_started_at: "2026-11-30T06:00:00Z",
        last_progress_at: "2026-11-30T06:00:15Z",
        progress_detail: null,
      },
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.endsWith("/api/projects")) return jsonResponse([audioProj]);
      return jsonResponse({}, 404);
    });

    renderProjectsApp();

    const card = (await screen.findByText("Ekstraksi Audio")).closest("article")!;
    const scope = within(card);
    const bar = scope.getByRole("progressbar", { name: "Progres tahap Audio" });
    expect(bar).toHaveClass("is-indeterminate");
    expect(bar).not.toHaveAttribute("aria-valuenow");
    expect(bar).toHaveAttribute("aria-valuetext", "Sedang berjalan");
    expect(scope.getByText("Tahap ini tidak melaporkan persen")).toBeInTheDocument();
    expect(card.querySelector(".stage-now .stage-dur")).toHaveTextContent("20s");
    expect(card.querySelector(".stage-now .stage-dur")).not.toHaveTextContent("%");
  });

  it("ticks active stage duration and total every 1s in browser without extra polling and clears interval on unmount", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    vi.setSystemTime(new Date("2026-11-30T06:00:10Z"));
    const setIntervalSpy = vi.spyOn(window, "setInterval");
    const clearIntervalSpy = vi.spyOn(window, "clearInterval");

    let projectsFetches = 0;
    const activeProj = makeProject({
      id: "proj-tick",
      title: "Transkrip Berjalan",
      status: "processing",
      last_completed_stage: "audio",
      stage_timings: { ingest: 20, audio: 5 },
      active_job: {
        ...makeProject().active_job!,
        stage: "transcribe",
        progress: 0.5,
        stage_started_at: "2026-11-30T06:00:00Z",
        last_progress_at: "2026-11-30T06:00:05Z",
      },
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.endsWith("/api/projects")) {
        projectsFetches += 1;
        return jsonResponse([activeProj]);
      }
      return jsonResponse({}, 404);
    });

    const { unmount } = renderProjectsApp();

    const card = (await screen.findByText("Transkrip Berjalan")).closest("article")!;
    expect(setIntervalSpy).toHaveBeenCalledWith(expect.any(Function), 1000);
    const fetchesBeforeTick = projectsFetches;

    expect(card.querySelector(".ed-progress-duration")).toHaveTextContent("10s");
    expect(card.querySelector(".stage-now .stage-dur")).toHaveTextContent("50% · 10s");
    expect(card.querySelector(".stage-total .stage-dur")).toHaveTextContent("35s");

    act(() => {
      vi.advanceTimersByTime(1000);
    });

    expect(projectsFetches).toBe(fetchesBeforeTick);
    expect(card.querySelector(".ed-progress-duration")).toHaveTextContent("11s");
    expect(card.querySelector(".stage-now .stage-dur")).toHaveTextContent("50% · 11s");
    expect(card.querySelector(".stage-total .stage-dur")).toHaveTextContent("36s");

    const clearsBeforeUnmount = clearIntervalSpy.mock.calls.length;
    unmount();
    expect(clearIntervalSpy.mock.calls.length).toBeGreaterThan(clearsBeforeUnmount);
  });

  it("displays stall warning after >60s without progress and omits it at or below 60s", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    vi.setSystemTime(new Date("2026-11-30T06:01:15Z"));

    const stalledProj = makeProject({
      id: "proj-stalled",
      title: "Project Macet",
      status: "processing",
      active_job: {
        ...makeProject().active_job!,
        stage: "transcribe",
        progress: 0.2,
        stage_started_at: "2026-11-30T05:59:00Z",
        last_progress_at: "2026-11-30T06:00:00Z",
      },
    });
    const freshProj = makeProject({
      id: "proj-fresh",
      title: "Project Lancar",
      status: "processing",
      active_job: {
        ...makeProject().active_job!,
        id: "job-fresh",
        project_id: "proj-fresh",
        stage: "transcribe",
        progress: 0.2,
        stage_started_at: "2026-11-30T06:00:00Z",
        last_progress_at: "2026-11-30T06:00:20Z",
      },
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.endsWith("/api/projects")) return jsonResponse([stalledProj, freshProj]);
      return jsonResponse({}, 404);
    });

    renderProjectsApp();

    const stalledCard = (await screen.findByText("Project Macet")).closest("article")!;
    const stallNotice = within(stalledCard).getByText("Tidak ada kemajuan sejak 1m15s lalu");
    expect(stallNotice).toHaveAttribute("role", "status");

    const freshCard = screen.getByText("Project Lancar").closest("article")!;
    expect(within(freshCard).queryByText(/Tidak ada kemajuan/i)).not.toBeInTheDocument();
  });

  it("renders all 7 durations plus Total and marks .is-heaviest only when status is ready", async () => {
    const readyProj = makeProject({
      id: "proj-ready-timings",
      title: "Project Selesai Lengkap",
      status: "ready",
      last_completed_stage: "prepare",
      active_job: null,
      stage_timings: {
        ingest: 24,
        audio: 5,
        transcribe: 142,
        translate: 38,
        signals: 12,
        moments: 65,
        prepare: 18,
      },
    });
    const processingProj = makeProject({
      id: "proj-proc-timings",
      title: "Project Masih Berjalan",
      status: "processing",
      last_completed_stage: "translate",
      stage_timings: {
        ingest: 24,
        audio: 5,
        transcribe: 142,
        translate: 38,
      },
      active_job: {
        ...makeProject().active_job!,
        id: "job-proc-timings",
        project_id: "proj-proc-timings",
        stage: "signals",
        progress: 0.4,
      },
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.endsWith("/api/projects")) return jsonResponse([readyProj, processingProj]);
      return jsonResponse({}, 404);
    });

    renderProjectsApp();

    const readyCard = (await screen.findByText("Project Selesai Lengkap")).closest("article")!;
    const readyTrail = within(readyCard).getByLabelText("Tahapan proses");
    const readyScope = within(readyTrail);
    for (const dur of ["24s", "5s", "2m22s", "38s", "12s", "1m5s", "18s"]) {
      expect(readyScope.getByText(dur)).toBeInTheDocument();
    }
    expect(readyTrail.querySelector(".stage-total .stage-dur")).toHaveTextContent("5m4s");

    const heaviestItems = readyTrail.querySelectorAll(".is-heaviest");
    expect(heaviestItems).toHaveLength(1);
    expect(heaviestItems[0]).toHaveClass("is-done");
    expect(heaviestItems[0]).toHaveTextContent("Transkrip");
    expect(heaviestItems[0].querySelector(".sr-only")).toHaveTextContent("(tahap terlama)");

    const procCard = screen.getByText("Project Masih Berjalan").closest("article")!;
    expect(procCard.querySelectorAll(".is-heaviest")).toHaveLength(0);
  });

  it("renders em-dash placeholders without .is-heaviest for legacy ready projects with null stage_timings", async () => {
    const legacyProj = makeProject({
      id: "proj-legacy",
      title: "Project Lama Tanpa Timings",
      status: "ready",
      last_completed_stage: "prepare",
      stage_timings: null,
      active_job: null,
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.endsWith("/api/projects")) return jsonResponse([legacyProj]);
      return jsonResponse({}, 404);
    });

    renderProjectsApp();

    const legacyCard = (await screen.findByText("Project Lama Tanpa Timings")).closest("article")!;
    const trail = within(legacyCard).getByLabelText("Tahapan proses");
    const durCells = trail.querySelectorAll(".stage-dur");
    expect(durCells).toHaveLength(8);
    for (const cell of durCells) {
      expect(cell).toHaveTextContent("—");
    }
    expect(trail.querySelectorAll(".is-heaviest")).toHaveLength(0);
  });

  it("renders range part detail and uses indeterminate bar when downloading stream has unknown total_bytes", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    vi.setSystemTime(new Date("2026-11-30T06:00:25Z"));

    const rangeProj = makeProject({
      id: "proj-range",
      title: "Video Rentang Unduh",
      status: "processing",
      active_job: {
        ...makeProject().active_job!,
        id: "job-range",
        project_id: "proj-range",
        stage: "ingest",
        progress: 0.25,
        stage_started_at: "2026-11-30T06:00:00Z",
        last_progress_at: "2026-11-30T06:00:20Z",
        progress_detail: {
          phase: "range",
          part: 1,
          total_parts: 2,
          downloaded_bytes: 20_971_520,
          total_bytes: 83_886_080,
          eta_sec: 12,
        },
      },
    });

    const unknownTotalProj = makeProject({
      id: "proj-unknown-bytes",
      title: "Video Tanpa Total Bytes",
      status: "processing",
      active_job: {
        ...makeProject().active_job!,
        id: "job-unknown",
        project_id: "proj-unknown-bytes",
        stage: "ingest",
        progress: 0,
        stage_started_at: "2026-11-30T06:00:00Z",
        last_progress_at: "2026-11-30T06:00:22Z",
        progress_detail: {
          phase: "downloading",
          downloaded_bytes: 12_582_912,
          total_bytes: null,
          eta_sec: null,
        },
      },
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.endsWith("/api/projects")) return jsonResponse([rangeProj, unknownTotalProj]);
      return jsonResponse({}, 404);
    });

    renderProjectsApp();

    const rangeCard = (await screen.findByText("Video Rentang Unduh")).closest("article")!;
    expect(within(rangeCard).getByText("Bagian 1/2 · 25% · 20 MB / 80 MB · mengukur... · sisa 12s")).toBeInTheDocument();

    const unknownCard = screen.getByText("Video Tanpa Total Bytes").closest("article")!;
    const unknownBar = within(unknownCard).getByRole("progressbar", { name: "Progres tahap Ingest" });
    expect(unknownBar).toHaveClass("is-indeterminate");
    expect(unknownBar).not.toHaveAttribute("aria-valuenow");
    expect(within(unknownCard).getByText("Mengunduh · 12 MB · mengukur...")).toBeInTheDocument();
  });

  it("does not double-count durations, run 1s timer, show stale detail, or warn stall when active_job.status is queued", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    vi.setSystemTime(new Date("2026-11-30T06:01:00Z"));
    const setIntervalSpy = vi.spyOn(window, "setInterval");

    const yieldedProj = makeProject({
      id: "proj-yielded",
      title: "Project Mengalah Render",
      status: "processing",
      last_completed_stage: "ingest",
      stage_timings: { ingest: 35 },
      clip_counts: {
        proposed: 0,
        ready: 0,
        approved: 0,
        rendering: 0,
        rendered: 0,
        render_failed: 0,
        rejected: 0,
      },
      active_job: {
        ...makeProject().active_job!,
        id: "job-yielded",
        project_id: "proj-yielded",
        status: "queued",
        stage: "ingest",
        progress: 1.0,
        stage_started_at: "2026-11-30T05:58:00Z",
        last_progress_at: "2026-11-30T05:58:35Z",
        progress_detail: {
          phase: "downloading",
          downloaded_bytes: 52_428_800,
          total_bytes: 52_428_800,
        },
      },
    });

    const backoffProj = makeProject({
      id: "proj-backoff",
      title: "Project Menunggu Retry",
      status: "processing",
      last_completed_stage: "ingest",
      stage_timings: { ingest: 20, audio: 12 },
      active_job: {
        ...makeProject().active_job!,
        id: "job-backoff",
        project_id: "proj-backoff",
        status: "queued",
        stage: "audio",
        attempts: 1,
        progress: 0.4,
        stage_started_at: "2026-11-30T05:59:00Z",
        last_progress_at: "2026-11-30T05:59:12Z",
        progress_detail: null,
      },
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.endsWith("/api/projects")) return jsonResponse([yieldedProj, backoffProj]);
      return jsonResponse({}, 404);
    });

    renderProjectsApp();

    const yieldedCard = (await screen.findByText("Project Mengalah Render")).closest("article")!;
    const yieldedScope = within(yieldedCard);
    expect(yieldedScope.queryByRole("progressbar")).not.toBeInTheDocument();
    expect(yieldedCard.querySelectorAll(".stage-now")).toHaveLength(0);
    expect(yieldedScope.queryByText(/Mengunduh/i)).not.toBeInTheDocument();
    expect(yieldedScope.queryByText(/Tidak ada kemajuan/i)).not.toBeInTheDocument();
    expect(yieldedScope.getByText("Sedang memproses video.")).toBeInTheDocument();
    const yieldedTrail = yieldedScope.getByLabelText("Tahapan proses");
    expect(yieldedTrail.querySelector(".stage-item.is-done .stage-dur")).toHaveTextContent("35s");
    expect(yieldedTrail.querySelector(".stage-total .stage-dur")).toHaveTextContent("35s");

    const backoffCard = screen.getByText("Project Menunggu Retry").closest("article")!;
    const backoffScope = within(backoffCard);
    expect(backoffScope.queryByRole("progressbar")).not.toBeInTheDocument();
    expect(backoffScope.queryByText(/Tidak ada kemajuan/i)).not.toBeInTheDocument();
    const backoffTrail = backoffScope.getByLabelText("Tahapan proses");
    const backoffDurs = Array.from(backoffTrail.querySelectorAll(".stage-item .stage-dur")).map((el) => el.textContent);
    expect(backoffDurs.slice(0, 2)).toEqual(["20s", "12s"]);
    expect(backoffTrail.querySelector(".stage-total .stage-dur")).toHaveTextContent("32s");

    const oneSecondIntervals = setIntervalSpy.mock.calls.filter(([, ms]) => ms === 1000);
    expect(oneSecondIntervals).toHaveLength(0);

    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(yieldedTrail.querySelector(".stage-total .stage-dur")).toHaveTextContent("35s");
    expect(backoffTrail.querySelector(".stage-total .stage-dur")).toHaveTextContent("32s");
  });

  it("highlights matching ProjectRow via ?highlight= query parameter", async () => {
    const p1 = makeProject({ id: "proj-a", title: "Project Normal" });
    const p2 = makeProject({ id: "proj-b", title: "Project Sorotan Pencarian" });
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.endsWith("/api/projects")) return jsonResponse([p1, p2]);
      return jsonResponse({}, 404);
    });

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/?highlight=proj-b"]}>
          <AppRoutes />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const highlightedTitle = await screen.findByText("Project Sorotan Pencarian");
    const row = highlightedTitle.closest("article")!;
    expect(row).toHaveAttribute("data-highlighted", "true");
    expect(row).toHaveClass("is-search-highlighted");
    expect(screen.getByText("Project Normal").closest("article")).not.toHaveAttribute("data-highlighted");
  });

  it("displays clip duration bounds with inline editor, disables Ubah during active moments, and saves via PATCH /clip-bounds (P-09)", async () => {
    const user = userEvent.setup();
    let capturedPatch: Record<string, unknown> | null = null;

    const audioProj = makeProject({
      id: "proj-bounds-1",
      title: "Video Sebelum Momen",
      status: "processing",
      last_completed_stage: "ingest",
      min_clip_sec: 15,
      max_clip_sec: 55,
      active_job: {
        ...makeProject().active_job!,
        stage: "audio",
        status: "running",
      },
    });
    const activeMomentsProj = makeProject({
      id: "proj-bounds-2",
      title: "Video Sedang Momen",
      status: "processing",
      last_completed_stage: "signals",
      min_clip_sec: 10,
      max_clip_sec: 60,
      active_job: {
        ...makeProject().active_job!,
        stage: "moments",
        status: "running",
      },
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.endsWith("/api/projects")) return jsonResponse([audioProj, activeMomentsProj]);
      if (url.endsWith("/api/projects/proj-bounds-1/clip-bounds") && init?.method === "PATCH") {
        capturedPatch = JSON.parse(String(init.body)) as Record<string, unknown>;
        return jsonResponse({ ...audioProj, min_clip_sec: 20, max_clip_sec: 70 });
      }
      return jsonResponse({}, 404);
    });

    renderProjectsApp();

    const preMomentsCard = (await screen.findByText("Video Sebelum Momen")).closest("article")!;
    const preScope = within(preMomentsCard);
    expect(preScope.getByText(/Durasi klip: 15–55 dtk/i)).toBeInTheDocument();
    // Before moments finishes, reanalyze button must NOT be shown
    expect(preScope.queryByRole("button", { name: /Cari momen ulang dengan batas ini/i })).not.toBeInTheDocument();

    await user.click(preScope.getByRole("button", { name: "Ubah" }));
    const minInput = preScope.getByLabelText(/Minimal \(dtk\)/i);
    const maxInput = preScope.getByLabelText(/Maksimal \(dtk\)/i);

    // Invalid max < min stops locally
    await user.clear(minInput);
    await user.type(minInput, "80");
    await user.clear(maxInput);
    await user.type(maxInput, "30");
    await user.click(preScope.getByRole("button", { name: "Simpan batas" }));
    expect(await preScope.findByText(/lebih kecil dari durasi minimal/i)).toBeInTheDocument();
    expect(capturedPatch).toBeNull();

    // Valid integers submit PATCH with only min_clip_sec and max_clip_sec
    await user.clear(minInput);
    await user.type(minInput, "20");
    await user.clear(maxInput);
    await user.type(maxInput, "70");
    await user.click(preScope.getByRole("button", { name: "Simpan batas" }));

    await waitFor(() => {
      expect(capturedPatch).toEqual({ min_clip_sec: 20, max_clip_sec: 70 });
    });
    await waitFor(() => expect(capsule()).toHaveTextContent(/Batas durasi klip (tersimpan|diperbarui untuk tahap Momen)\./));

    const activeCard = screen.getByText("Video Sedang Momen").closest("article")!;
    const activeScope = within(activeCard);
    expect(activeScope.getByText(/Durasi klip: 10–60 dtk/i)).toBeInTheDocument();
    expect(activeScope.getByRole("button", { name: "Ubah" })).toBeDisabled();
  });

  it("applies a frame mode to unrendered clips at once without reanalysis and reports skipped clips (V3 item 5)", async () => {
    const user = userEvent.setup();
    const bodies: Array<Record<string, unknown>> = [];
    const proj = makeProject({
      id: "proj-frame-1",
      title: "Video Bingkai",
      status: "ready",
      last_completed_stage: "prepare",
      active_job: null,
      frame_mode: "auto",
      clip_counts: { proposed: 2, ready: 0, approved: 1, rejected: 0, rendering: 0, rendered: 0, render_failed: 0 },
    } as Partial<ProjectSummary>);

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.endsWith("/api/projects")) return jsonResponse([proj]);
      if (url.endsWith("/api/projects/proj-frame-1/apply-frame-mode") && init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        bodies.push(body);
        return jsonResponse({
          project: { ...proj, frame_mode: body.frame_mode },
          updated: body.frame_mode === "face" ? 2 : 3,
          skipped: body.frame_mode === "face" ? 1 : 0,
        });
      }
      return jsonResponse({}, 404);
    });

    renderProjectsApp();
    const card = within((await screen.findByText("Video Bingkai")).closest("article")!);
    expect(card.getByText(/Bingkai klip: Otomatis/)).toBeInTheDocument();

    await user.click(card.getByRole("button", { name: "Ganti bingkai" }));
    await user.click(card.getByRole("button", { name: /bingkai baru/i }));
    await user.click(screen.getByRole("option", { name: "Penuh + blur" }));
    await user.click(card.getByRole("button", { name: "Terapkan ke klip" }));

    await waitFor(() => expect(bodies).toEqual([{ frame_mode: "full" }]));
    await waitFor(() => expect(capsule()).toHaveTextContent("Tata letak 3 klip diganti."));

    await user.click(card.getByRole("button", { name: "Ganti bingkai" }));
    await user.click(card.getByRole("button", { name: /bingkai baru/i }));
    await user.click(screen.getByRole("option", { name: "Fokus wajah" }));
    await user.click(card.getByRole("button", { name: "Terapkan ke klip" }));
    await waitFor(() => expect(capsule()).toHaveTextContent("Tata letak 2 klip diganti. 1 klip tanpa wajah terdeteksi tidak diubah."));
  });

  it("shows reanalyze moments confirmation naming only proposed+ready count and disables while any project job is running (P-09)", async () => {
    const user = userEvent.setup();
    let reanalyzeCalls = 0;
    let capturedEnterPatch: Record<string, unknown> | null = null;

    const readyProj = makeProject({
      id: "proj-re-1",
      title: "Project Siap Reanalisis",
      status: "ready",
      last_completed_stage: "prepare",
      min_clip_sec: 15,
      max_clip_sec: 45,
      active_job: null,
      clip_counts: {
        proposed: 3,
        ready: 2,
        approved: 4,
        rendering: 1,
        rendered: 2,
        render_failed: 1,
        rejected: 5,
      },
    });
    const busyRenderProj = makeProject({
      id: "proj-busy-render",
      title: "Project Ada Render Berjalan",
      status: "ready",
      last_completed_stage: "prepare",
      min_clip_sec: 10,
      max_clip_sec: 50,
      active_job: {
        ...makeProject().active_job!,
        type: "render",
        status: "running",
        stage: null,
      },
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.endsWith("/api/projects")) return jsonResponse([readyProj, busyRenderProj]);
      if (url.endsWith("/api/projects/proj-re-1/clip-bounds") && init?.method === "PATCH") {
        capturedEnterPatch = JSON.parse(String(init.body)) as Record<string, unknown>;
        return jsonResponse({ ...readyProj, min_clip_sec: 22, max_clip_sec: 45 });
      }
      if (url.endsWith("/api/projects/proj-re-1/reanalyze-moments") && init?.method === "POST") {
        reanalyzeCalls += 1;
        const body = init.body ? JSON.parse(String(init.body)) : {};
        return jsonResponse({
          project: {
            ...readyProj,
            frame_mode: (body as { frame_mode?: string }).frame_mode ?? readyProj.frame_mode,
            status: "queued",
            last_completed_stage: "signals",
          },
          job: { ...makeProject().active_job!, status: "queued", stage: null },
          replaceable_clip_count: 5,
        });
      }
      return jsonResponse({}, 404);
    });

    renderProjectsApp();

    const busyCard = (await screen.findByText("Project Ada Render Berjalan")).closest("article")!;
    expect(
      within(busyCard).getByRole("button", { name: "Cari momen ulang dengan batas ini" }),
    ).toBeDisabled();

    const readyCard = screen.getByText("Project Siap Reanalisis").closest("article")!;
    const readyScope = within(readyCard);
    const reanalyzeBtn = readyScope.getByRole("button", { name: "Cari momen ulang dengan batas ini" });
    expect(reanalyzeBtn).toBeEnabled();

    await user.click(reanalyzeBtn);
    const reanalyzeRegion = readyScope.getByRole("region", { name: /Konfirmasi cari momen ulang/i });
    expect(reanalyzeRegion).toHaveTextContent(/Akan mengganti 5 klip/i);
    expect(reanalyzeRegion).toHaveTextContent(/3 usulan baru, 2 siap render/i);
    expect(reanalyzeRegion).toHaveTextContent(/Perhatian: 2 klip siap render akan dihapus/i);
    expect(reanalyzeRegion).toHaveTextContent(/sudah masuk antrean render/i);
    expect(reanalyzeRegion).not.toHaveTextContent(/sudah disetujui/i);

    const reanalyzeFrameBtn = readyScope.getByRole("button", { name: /bingkai klip usulan/i });
    await user.click(reanalyzeFrameBtn);
    await user.click(readyScope.getByRole("option", { name: "Penuh + blur" }));

    await user.click(readyScope.getByRole("button", { name: /Ya, cari momen ulang/i }));
    await waitFor(() => {
      expect(reanalyzeCalls).toBe(1);
    });

    // Ubah aria-expanded + Enter saves bounds + Escape closes inline editor + disabled CSS rule
    const ubahBtn = readyScope.getByRole("button", { name: "Ubah" });
    expect(ubahBtn).toHaveAttribute("aria-expanded", "false");
    await user.click(ubahBtn);
    expect(ubahBtn).toHaveAttribute("aria-expanded", "true");
    readyScope.getByLabelText(/Minimal \(dtk\)/i).focus();
    await user.keyboard("{Escape}");
    expect(ubahBtn).toHaveAttribute("aria-expanded", "false");
    expect(ubahBtn).toHaveFocus(); // Minor: Esc returns focus to "Ubah"

    await user.click(ubahBtn);
    await user.click(readyScope.getByRole("button", { name: "Batal" }));
    expect(ubahBtn).toHaveFocus(); // and so does Batal

    await user.click(ubahBtn);
    const minEnterInput = readyScope.getByLabelText(/Minimal \(dtk\)/i);
    await user.clear(minEnterInput);
    await user.type(minEnterInput, "22");
    await user.keyboard("{Enter}");
    await waitFor(() => {
      expect(capturedEnterPatch).toEqual({ min_clip_sec: 22, max_clip_sec: 45 });
    });

    const css = readFileSync(resolve(process.cwd(), "src/styles/global.css"), "utf-8");
    expect(css).toContain(".link-act:disabled");
    expect(css).toContain("border-bottom-color: var(--accent)");
  });

  it("V2 P-14/P-20: shows a partial AI run with 'Ulangi bagian yang gagal' and an out-of-memory failure with 'Cari momen ulang'", async () => {
    const user = userEvent.setup();
    let reanalyzeCalls = 0;
    const partialProj = makeProject({
      id: "proj-partial",
      title: "Project Sebagian",
      status: "ready",
      last_completed_stage: "prepare",
      active_job: null,
      clip_counts: { proposed: 3, ready: 0, approved: 0, rendering: 0, rendered: 0, render_failed: 0, rejected: 0 },
      ai_report: {
        status: "partial", windows_total: 8, windows_ok: 7, failed_windows: [3], reason: "timeout",
        message: "x", stopped_early: false, fallback: false, trimmed: 1, dropped_duration: 0, model: "ollama:qwen3:4b",
      },
    } as Partial<ProjectSummary>);
    const oomProj = makeProject({
      id: "proj-oom",
      title: "Project Kehabisan Memori",
      status: "ready",
      last_completed_stage: "prepare",
      active_job: null,
      ai_report: {
        status: "failed", windows_total: 4, windows_ok: 0, failed_windows: [0, 1, 2, 3], reason: "out_of_memory",
        message: "x", stopped_early: true, fallback: true, trimmed: 0, dropped_duration: 0, model: "fallback:no_ai",
      },
    } as Partial<ProjectSummary>);

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.endsWith("/api/projects")) return jsonResponse([partialProj, oomProj]);
      if (url.endsWith("/api/projects/proj-partial/reanalyze-moments") && init?.method === "POST") {
        reanalyzeCalls += 1;
        return jsonResponse({
          project: { ...partialProj, status: "queued", last_completed_stage: "signals" },
          job: { ...makeProject().active_job!, status: "queued", stage: null },
          replaceable_clip_count: 3,
        });
      }
      return jsonResponse({}, 404);
    });

    renderProjectsApp();

    const partialCard = (await screen.findByText("Project Sebagian")).closest("article")!;
    const partial = within(partialCard);
    expect(partial.getByText("ANALISIS AI SELESAI SEBAGIAN")).toBeInTheDocument();
    expect(partial.getByText(/Analisis AI selesai sebagian: 7 dari 8 bagian/)).toBeInTheDocument();
    await user.click(partial.getByRole("button", { name: "Ulangi bagian yang gagal" }));
    const region = partial.getByRole("region", { name: /Konfirmasi cari momen ulang/i });
    expect(region).toHaveTextContent(/hanya bagian yang gagal ditanyakan ulang/i);
    expect(region).toHaveTextContent(/Akan mengganti 3 klip/i);
    await user.click(partial.getByRole("button", { name: /Ya, cari momen ulang/i }));
    await waitFor(() => expect(reanalyzeCalls).toBe(1));

    const oomCard = screen.getByText("Project Kehabisan Memori").closest("article")!;
    const oom = within(oomCard);
    expect(oom.getByRole("alert")).toHaveTextContent(/Analisis AI gagal: memori tidak cukup/);
    expect(oom.getByRole("button", { name: "Cari momen ulang" })).toBeEnabled();
  });

  it("renders aggregate download speed in MB/dtk and KB/dtk, fallback '-', and hides percent when total unknown (P-13)", async () => {
    const fastProj = makeProject({
      id: "proj-speed-mb",
      title: "Video Cepat",
      status: "processing",
      active_job: {
        ...makeProject().active_job!,
        id: "job-fast",
        project_id: "proj-speed-mb",
        stage: "ingest",
        progress: 0.06,
        stage_started_at: "2026-11-30T05:59:30Z",
        last_progress_at: "2026-11-30T05:59:55Z",
        progress_detail: {
          phase: "downloading",
          downloaded_bytes: 90 * 1024 * 1024,
          total_bytes: 695 * 1024 * 1024,
          speed_bps: 4.2 * 1024 * 1024,
          eta_sec: 150,
        },
      },
    });
    const slowUnknownProj = makeProject({
      id: "proj-speed-kb",
      title: "Video Pelan",
      status: "processing",
      active_job: {
        ...makeProject().active_job!,
        id: "job-slow",
        project_id: "proj-speed-kb",
        stage: "ingest",
        progress: 0,
        stage_started_at: "2026-11-30T05:59:30Z",
        last_progress_at: "2026-11-30T05:59:55Z",
        progress_detail: {
          phase: "downloading",
          downloaded_bytes: 5 * 1024 * 1024,
          total_bytes: null,
          speed_bps: 512 * 1024,
          eta_sec: null,
        },
      },
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.endsWith("/api/projects")) return jsonResponse([fastProj, slowUnknownProj]);
      return jsonResponse({}, 404);
    });

    renderProjectsApp();

    const fastCard = (await screen.findByText("Video Cepat")).closest("article")!;
    expect(within(fastCard).getByText("Mengunduh · 6% · 90 MB / 695 MB · 4,2 MB/dtk · sisa 2m30s")).toBeInTheDocument();

    const slowCard = screen.getByText("Video Pelan").closest("article")!;
    const slowBar = within(slowCard).getByRole("progressbar", { name: "Progres tahap Ingest" });
    expect(slowBar).toHaveClass("is-indeterminate");
    expect(within(slowCard).getByText("Mengunduh · 5.0 MB · 512 KB/dtk")).toBeInTheDocument();
  });

  it("shows stall warning only for progress-reporting stages and never for prepare/audio/signals (B-10)", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    vi.setSystemTime(new Date("2026-11-30T06:05:00Z"));

    const prepareProj = makeProject({
      id: "proj-prep",
      title: "Tahap Siapkan Lama",
      status: "processing",
      last_completed_stage: "moments",
      active_job: {
        ...makeProject().active_job!,
        id: "job-prep",
        project_id: "proj-prep",
        stage: "prepare",
        progress: 0,
        stage_started_at: "2026-11-30T06:00:00Z",
        last_progress_at: "2026-11-30T06:00:00Z",
      },
    });
    const audioProj = makeProject({
      id: "proj-aud",
      title: "Tahap Audio Lama",
      status: "processing",
      last_completed_stage: "ingest",
      active_job: {
        ...makeProject().active_job!,
        id: "job-aud",
        project_id: "proj-aud",
        stage: "audio",
        progress: 0,
        stage_started_at: "2026-11-30T06:00:00Z",
        last_progress_at: "2026-11-30T06:00:00Z",
      },
    });
    const transcribeProj = makeProject({
      id: "proj-tr",
      title: "Tahap Transkrip Macet",
      status: "processing",
      last_completed_stage: "audio",
      active_job: {
        ...makeProject().active_job!,
        id: "job-tr",
        project_id: "proj-tr",
        stage: "transcribe",
        progress: 0.3,
        stage_started_at: "2026-11-30T06:00:00Z",
        last_progress_at: "2026-11-30T06:03:00Z",
      },
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.endsWith("/api/projects")) return jsonResponse([prepareProj, audioProj, transcribeProj]);
      return jsonResponse({}, 404);
    });

    renderProjectsApp();

    const prepCard = (await screen.findByText("Tahap Siapkan Lama")).closest("article")!;
    expect(within(prepCard).queryByText(/Tidak ada kemajuan sejak/i)).not.toBeInTheDocument();
    expect(within(prepCard).getByText("Tahap ini tidak melaporkan persen")).toBeInTheDocument();

    const audCard = screen.getByText("Tahap Audio Lama").closest("article")!;
    expect(within(audCard).queryByText(/Tidak ada kemajuan sejak/i)).not.toBeInTheDocument();
    expect(within(audCard).getByText("Tahap ini tidak melaporkan persen")).toBeInTheDocument();

    const trCard = screen.getByText("Tahap Transkrip Macet").closest("article")!;
    expect(within(trCard).getByText("Tidak ada kemajuan sejak 2m0s lalu")).toBeInTheDocument();
  });

  it("shows 'mengukur...' when speed is not yet known", async () => {
    const proj = makeProject({
      id: "proj-speed-null",
      title: "Kecepatan Belum Ada",
      status: "processing",
      active_job: {
        ...makeProject().active_job!,
        status: "running",
        stage: "ingest",
        progress: 0.06,
        progress_detail: {
          phase: "downloading",
          downloaded_bytes: 90 * 1024 * 1024,
          total_bytes: 695 * 1024 * 1024,
          speed_bps: null,
          eta_sec: null,
        },
      },
    });
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.endsWith("/api/projects")) return jsonResponse([proj]);
      return jsonResponse({}, 404);
    });

    renderProjectsApp();
    const card = (await screen.findByText("Kecepatan Belum Ada")).closest("article")!;
    expect(within(card).getByText("Mengunduh · 6% · 90 MB / 695 MB · mengukur...")).toBeInTheDocument();
  });

  it("download percent text matches bar width", async () => {
    const proj = makeProject({
      id: "proj-pct-match",
      title: "Persen Cocok Bar",
      status: "processing",
      active_job: {
        ...makeProject().active_job!,
        status: "running",
        stage: "ingest",
        progress: 0.045,
        progress_detail: {
          phase: "downloading",
          downloaded_bytes: 45 * 1024 * 1024,
          total_bytes: 1000 * 1024 * 1024,
          speed_bps: 1024 * 1024,
          eta_sec: 120,
        },
      },
    });
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.endsWith("/api/projects")) return jsonResponse([proj]);
      return jsonResponse({}, 404);
    });

    renderProjectsApp();
    const card = (await screen.findByText("Persen Cocok Bar")).closest("article")!;
    const bar = within(card).getByRole("progressbar", { name: "Progres tahap Ingest" });
    const fill = bar.querySelector<HTMLElement>(".ed-progress-fill")!;
    expect(fill.style.width).toBe("4.5%");
    expect(within(card).getByText(/Mengunduh · 5%/)).toBeInTheDocument();
  });

  it("opens Batal dialog with focus on Kembali; Esc closes without calling cancel API", async () => {
    const user = userEvent.setup();
    const proj = makeProject({
      id: "proj-cancel-esc",
      title: "Batal Esc",
      status: "processing",
      active_job: {
        ...makeProject().active_job!,
        status: "running",
        stage: "ingest",
        progress: 0.2,
      },
    });
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.endsWith("/api/projects")) return jsonResponse([proj]);
      return jsonResponse({}, 404);
    });

    renderProjectsApp();
    const card = (await screen.findByText("Batal Esc")).closest("article")!;
    const cancelBtn = within(card).getByRole("button", { name: "Batal" });
    await user.click(cancelBtn);

    expect(screen.getByText("Batalkan pemrosesan?")).toBeInTheDocument();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Kembali" }));

    await user.keyboard("{Escape}");
    expect(screen.queryByText("Batalkan pemrosesan?")).not.toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes("/cancel"))).toBe(false);
  });

  it("Ya, batalkan calls POST /cancel and closes", async () => {
    const user = userEvent.setup();
    const proj = makeProject({
      id: "proj-cancel-go",
      title: "Batal Ya",
      status: "processing",
      active_job: {
        ...makeProject().active_job!,
        status: "running",
        stage: "ingest",
        progress: 0.2,
      },
    });
    let cancelledCalled = false;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.endsWith("/api/projects")) return jsonResponse([proj]);
      if (url.endsWith("/api/projects/proj-cancel-go/cancel") && init?.method === "POST") {
        cancelledCalled = true;
        return jsonResponse({ project: proj, state: "cancelling" });
      }
      return jsonResponse({}, 404);
    });

    renderProjectsApp();
    const card = (await screen.findByText("Batal Ya")).closest("article")!;
    await user.click(within(card).getByRole("button", { name: "Batal" }));
    await user.click(screen.getByRole("button", { name: "Ya, batalkan" }));

    await waitFor(() => expect(cancelledCalled).toBe(true));
    await waitFor(() => expect(screen.queryByText("Batalkan pemrosesan?")).not.toBeInTheDocument());
  });

  it("shows waiting text and disabled Batal while cancel_requested_at is set", async () => {
    const proj = makeProject({
      id: "proj-cancelling",
      title: "Sedang Membatalkan",
      status: "processing",
      active_job: {
        ...makeProject().active_job!,
        status: "running",
        stage: "ingest",
        progress: 0.3,
        cancel_requested_at: "2026-12-04T03:00:00Z",
      },
    });
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.endsWith("/api/projects")) return jsonResponse([proj]);
      return jsonResponse({}, 404);
    });

    renderProjectsApp();
    const card = (await screen.findByText("Sedang Membatalkan")).closest("article")!;
    expect(within(card).getByText("Membatalkan... menunggu tahap Ingest selesai")).toBeInTheDocument();
    expect(within(card).getByRole("button", { name: "Batal" })).toBeDisabled();
  });

  it("cancelled project shows DIBATALKAN, Lanjutkan (POST /retry) and Hapus, while ready/failed hide Batal", async () => {
    const user = userEvent.setup();
    const cancelledProj = makeProject({
      id: "proj-cancelled",
      title: "Project Dibatalkan",
      status: "cancelled",
      last_completed_stage: "audio",
      active_job: null,
    });
    const readyProj = makeProject({
      id: "proj-ready-no-cancel",
      title: "Project Siap",
      status: "ready",
      last_completed_stage: "prepare",
      active_job: null,
    });
    const failedProj = makeProject({
      id: "proj-failed-no-cancel",
      title: "Project Gagal",
      status: "failed",
      active_job: null,
      last_error: { code: "NETWORK", message: "Putus" },
    });
    let retried = false;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.endsWith("/api/projects")) return jsonResponse([cancelledProj, readyProj, failedProj]);
      if (url.endsWith("/api/projects/proj-cancelled/retry") && init?.method === "POST") {
        retried = true;
        return jsonResponse({ project: { ...cancelledProj, status: "queued" }, job: makeProject().active_job });
      }
      return jsonResponse({}, 404);
    });

    renderProjectsApp();
    const cancelledCard = (await screen.findByText("Project Dibatalkan")).closest("article")!;
    expect(within(cancelledCard).getByText("DIBATALKAN")).toBeInTheDocument();
    expect(within(cancelledCard).getByRole("button", { name: "Hapus" })).toBeInTheDocument();
    await user.click(within(cancelledCard).getByRole("button", { name: "Lanjutkan" }));
    await waitFor(() => expect(retried).toBe(true));

    const readyCard = screen.getByText("Project Siap").closest("article")!;
    expect(within(readyCard).queryByRole("button", { name: "Batal" })).not.toBeInTheDocument();

    const failedCard = screen.getByText("Project Gagal").closest("article")!;
    expect(within(failedCard).queryByRole("button", { name: "Batal" })).not.toBeInTheDocument();
  });

  it("stacks multiple project ranges vertically inside .proj-meta-range without horizontal collision", async () => {
    const rangedProj = makeProject({
      id: "proj-multi-range",
      title: "Video Dua Rentang",
      status: "ready",
      ranges: [
        [580, 612],
        [905, 937],
      ],
      active_job: null,
    });
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.endsWith("/api/projects")) return jsonResponse([rangedProj]);
      return jsonResponse({}, 404);
    });

    renderProjectsApp();
    const card = (await screen.findByText("Video Dua Rentang")).closest("article")!;
    const rangeBox = card.querySelector(".proj-meta-range");
    expect(rangeBox).not.toBeNull();
    const items = Array.from(card.querySelectorAll(".proj-meta-range-item")).map((el) => el.textContent);
    expect(items).toEqual(["00:09:40–00:10:12", "00:15:05–00:15:37"]);
  });

  it("archived project row hides source actions and shows note (P-21)", async () => {
    const archived = makeProject({
      id: "proj-arch",
      status: "archived",
      last_completed_stage: "prepare",
      active_job: null,
      source_deleted_at: "2026-12-04T06:00:00Z",
    });
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.endsWith("/api/projects")) return jsonResponse([archived]);
      return jsonResponse({}, 404);
    });
    renderProjectsApp();
    const card = (await screen.findByText("Wawancara Pendiri Startup Lokal")).closest("article") as HTMLElement;
    expect(within(card).getByText("DIARSIPKAN")).toBeInTheDocument();
    expect(within(card).getByText("Video sumber sudah dihapus untuk menghemat ruang.")).toBeInTheDocument();
    expect(within(card).queryByRole("button", { name: /Cari momen ulang/ })).not.toBeInTheDocument();
    expect(within(card).queryByRole("button", { name: "Ubah" })).not.toBeInTheDocument();
    expect(within(card).queryByRole("button", { name: "Lanjutkan" })).not.toBeInTheDocument();
    expect(within(card).getByRole("button", { name: "Hapus" })).toBeInTheDocument();
  });

  it("shows storage warning with Kelola penyimpanan link above the project list (P-21)", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.endsWith("/api/projects")) return jsonResponse([]);
      if (url.endsWith("/api/system/storage/summary")) {
        return jsonResponse({
          data_total_bytes: 1,
          disk_free_bytes: 1,
          warnings: ["Data Kliplah sudah 2,3 GB, melewati batas 1 GB."],
        });
      }
      return jsonResponse({}, 404);
    });
    renderProjectsApp();
    const main = await screen.findByRole("main");
    const warning = await within(main).findByText("Data Kliplah sudah 2,3 GB, melewati batas 1 GB.");
    const link = within(warning.parentElement as HTMLElement).getByRole("link", { name: "Kelola penyimpanan" });
    expect(link).toHaveAttribute("href", "/penyimpanan");
  });

  it("archived project shows the original video link and Pulihkan video (P-21b)", async () => {
    const archived = makeProject({
      id: "proj-arch",
      status: "archived",
      last_completed_stage: "prepare",
      active_job: null,
    });
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.endsWith("/api/projects")) return jsonResponse([archived]);
      return jsonResponse({}, 404);
    });
    renderProjectsApp();
    const card = (await screen.findByText("Wawancara Pendiri Startup Lokal")).closest("article") as HTMLElement;
    expect(within(card).getByRole("link", { name: "Buka video asli" })).toHaveAttribute(
      "href",
      "https://www.youtube.com/watch?v=abc123",
    );
    expect(within(card).getByRole("button", { name: "Pulihkan video" })).toBeInTheDocument();
  });

  it("restoring project shows progress and Batal calls restore/cancel (P-21b)", async () => {
    const user = userEvent.setup();
    const restoring = makeProject({
      id: "proj-rest",
      status: "restoring",
      last_completed_stage: "prepare",
      active_job: {
        ...makeProject().active_job!,
        id: "job-r",
        type: "restore",
        project_id: "proj-rest",
        status: "running",
        stage: "ingest",
        progress: 0.42,
      },
    });
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.endsWith("/api/projects")) return jsonResponse([restoring]);
      if (url.endsWith("/api/projects/proj-rest/restore/cancel") && init?.method === "POST") {
        return jsonResponse({ project: { ...restoring, status: "archived" }, state: "cancelling" });
      }
      return jsonResponse({}, 404);
    });
    renderProjectsApp();
    const card = (await screen.findByText("Wawancara Pendiri Startup Lokal")).closest("article") as HTMLElement;
    expect(within(card).getByText("MEMULIHKAN")).toBeInTheDocument();
    expect(within(card).getByText("Memulihkan video: Unduh video 42%")).toBeInTheDocument();
    expect(within(card).queryByRole("button", { name: "Pulihkan video" })).not.toBeInTheDocument();
    expect(within(card).queryByRole("button", { name: /Cari momen ulang/ })).not.toBeInTheDocument();
    const batal = within(card).getAllByRole("button", { name: "Batal" });
    await user.click(batal[batal.length - 1]);
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([u, i]) => String(u).endsWith("/restore/cancel") && i?.method === "POST"),
      ).toBe(true),
    );
  });

  it("turns stage trail into buttons with single open panel, aria-expanded/aria-controls, and disabled unstarted stages (V4a)", async () => {
    const user = userEvent.setup();
    const momentsRunningProj = makeProject({
      id: "proj-v4a-trail",
      title: "Video Panel Langkah",
      status: "processing",
      last_completed_stage: "signals",
      stage_timings: {
        ingest: 20,
        audio: 5,
        transcribe: 60,
        translate: 30,
        signals: 10,
      },
      active_job: {
        ...makeProject().active_job!,
        id: "job-v4a",
        project_id: "proj-v4a-trail",
        status: "running",
        stage: "moments",
        progress: 0.45,
        stage_started_at: "2026-11-30T06:00:00Z",
        last_progress_at: "2026-11-30T06:01:00Z",
      },
      current_step: {
        stage: "moments",
        label: "Bagian 9/15 · menit 21:00–24:10",
        activity: "writing",
        part: 9,
        total_parts: 15,
        eta_sec: 3480,
        last_update_at: "2026-11-30T06:01:00Z",
        tokens: 312,
        tok_per_sec: 2.1,
      },
    });

    const fetchedStages: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.endsWith("/api/projects")) return jsonResponse([momentsRunningProj]);
      if (url.includes("/api/projects/proj-v4a-trail/steps?stage=moments")) {
        fetchedStages.push("moments");
        return jsonResponse({
          stages: {
            moments: {
              job_id: "job-v4a",
              eta_sec: 3480,
              steps: [
                {
                  id: "s-run",
                  job_id: "job-v4a",
                  project_id: "proj-v4a-trail",
                  stage: "moments",
                  seq: 1,
                  key: "moments.window",
                  label: "Bagian 9/15 · menit 21:00–24:10",
                  part: 9,
                  total_parts: 15,
                  status: "running",
                  started_at: "2026-11-30T06:00:00Z",
                  finished_at: null,
                  activity: "writing",
                  detail: { tokens: 312, tok_per_sec: 2.1 },
                },
              ],
            },
          },
        });
      }
      if (url.includes("/api/projects/proj-v4a-trail/steps?stage=ingest")) {
        fetchedStages.push("ingest");
        return jsonResponse({ stages: {} });
      }
      return jsonResponse({}, 404);
    });

    renderProjectsApp();
    const card = (await screen.findByText("Video Panel Langkah")).closest("article") as HTMLElement;
    const trail = within(card).getByLabelText("Tahapan proses");
    const momentsBtn = within(trail).getByRole("button", { name: /Momen/i });
    const ingestBtn = within(trail).getByRole("button", { name: /Ingest/i });
    const prepareBtn = within(trail).getByRole("button", { name: /Siapkan/i });

    // Default closed, unstarted stage disabled
    expect(momentsBtn).toHaveAttribute("aria-expanded", "false");
    expect(ingestBtn).toHaveAttribute("aria-expanded", "false");
    expect(prepareBtn).toBeDisabled();
    const panelId = momentsBtn.getAttribute("aria-controls");
    expect(panelId).toBeTruthy();
    const panelEl = document.getElementById(panelId!);
    expect(panelEl).not.toBeNull();
    expect(panelEl).toHaveAttribute("hidden");
    expect(fetchedStages).toEqual([]);

    // Clicking unstarted stage does nothing
    await user.click(prepareBtn);
    expect(fetchedStages).toEqual([]);

    // Clicking Momen opens Momen panel
    await user.click(momentsBtn);
    expect(momentsBtn).toHaveAttribute("aria-expanded", "true");
    expect(panelEl).not.toHaveAttribute("hidden");
    expect(await within(panelEl!).findByText("Bagian 9/15 · menit 21:00–24:10")).toBeInTheDocument();

    // Clicking Ingest switches panel (single open panel per card)
    await user.click(ingestBtn);
    expect(momentsBtn).toHaveAttribute("aria-expanded", "false");
    expect(ingestBtn).toHaveAttribute("aria-expanded", "true");
    expect(
      await within(panelEl!).findByText("Belum ada catatan langkah untuk tahap ini."),
    ).toBeInTheDocument();

    // Clicking Ingest again closes the panel
    await user.click(ingestBtn);
    expect(ingestBtn).toHaveAttribute("aria-expanded", "false");
    expect(panelEl).toHaveAttribute("hidden");
  });

  it("renders compact summary line while processing and respects reading 300s vs 60s stall thresholds (V4a)", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    vi.setSystemTime(new Date("2026-12-05T10:05:20Z"));

    const summaryProj = makeProject({
      id: "proj-v4a-summary",
      title: "Project Ringkas Aktif",
      status: "processing",
      last_completed_stage: "signals",
      active_job: {
        ...makeProject().active_job!,
        id: "job-sum",
        project_id: "proj-v4a-summary",
        status: "running",
        stage: "moments",
        progress: 0.45,
        stage_started_at: "2026-12-05T10:00:00Z",
        last_progress_at: "2026-12-05T10:05:17Z",
      },
      current_step: {
        stage: "moments",
        label: "Bagian 9/15 · menit 21:00–24:10",
        activity: "writing",
        part: 9,
        total_parts: 15,
        eta_sec: 3480,
        last_update_at: "2026-12-05T10:05:17Z",
        tokens: 312,
        tok_per_sec: 2.1,
      },
    });

    const readingOkProj = makeProject({
      id: "proj-read-120",
      title: "Project Membaca 120s",
      status: "processing",
      last_completed_stage: "signals",
      active_job: {
        ...makeProject().active_job!,
        id: "job-r120",
        project_id: "proj-read-120",
        status: "running",
        stage: "moments",
        progress: 0.2,
        stage_started_at: "2026-12-05T10:03:20Z",
        last_progress_at: "2026-12-05T10:03:20Z",
      },
      current_step: {
        stage: "moments",
        label: "Bagian 2/15 · menit 03:00–06:00",
        activity: "reading",
        part: 2,
        total_parts: 15,
        eta_sec: null,
        last_update_at: "2026-12-05T10:03:20Z",
        tokens: null,
        tok_per_sec: null,
      },
    });

    const readingStalledProj = makeProject({
      id: "proj-read-320",
      title: "Project Membaca 320s",
      status: "processing",
      last_completed_stage: "signals",
      active_job: {
        ...makeProject().active_job!,
        id: "job-r320",
        project_id: "proj-read-320",
        status: "running",
        stage: "moments",
        progress: 0.2,
        stage_started_at: "2026-12-05T10:00:00Z",
        last_progress_at: "2026-12-05T10:00:00Z",
      },
      current_step: {
        stage: "moments",
        label: "Bagian 2/15 · menit 03:00–06:00",
        activity: "reading",
        part: 2,
        total_parts: 15,
        eta_sec: null,
        last_update_at: "2026-12-05T10:00:00Z",
        tokens: null,
        tok_per_sec: null,
      },
    });

    const readyProj = makeProject({
      id: "proj-v4a-ready",
      title: "Project Sudah Selesai",
      status: "ready",
      last_completed_stage: "prepare",
      active_job: null,
      current_step: null,
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.endsWith("/api/projects")) {
        return jsonResponse([summaryProj, readingOkProj, readingStalledProj, readyProj]);
      }
      return jsonResponse({}, 404);
    });

    renderProjectsApp();

    const sumCard = (await screen.findByText("Project Ringkas Aktif")).closest("article") as HTMLElement;
    expect(
      within(sumCard).getByText("Momen 45% · sisa tahap ini ±58 mnt · update 3 dtk lalu"),
    ).toBeInTheDocument();

    const readOkCard = screen.getByText("Project Membaca 120s").closest("article") as HTMLElement;
    expect(within(readOkCard).queryByText(/Tidak ada kemajuan sejak/i)).not.toBeInTheDocument();

    const readStallCard = screen.getByText("Project Membaca 320s").closest("article") as HTMLElement;
    expect(
      within(readStallCard).getByText("Tidak ada kemajuan sejak 5m20s lalu"),
    ).toBeInTheDocument();

    const readyCard = screen.getByText("Project Sudah Selesai").closest("article") as HTMLElement;
    expect(within(readyCard).queryByText(/sisa tahap ini/i)).not.toBeInTheDocument();
  });

  it("shows unmeasured compact summary fallback and allows inspecting interrupted stage on failed projects (V4a)", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    vi.setSystemTime(new Date("2026-12-05T10:05:20Z"));

    const audioRunningProj = makeProject({
      id: "proj-audio-sum",
      title: "Project Audio Ringkas",
      status: "processing",
      last_completed_stage: "ingest",
      active_job: {
        ...makeProject().active_job!,
        id: "job-aud-sum",
        project_id: "proj-audio-sum",
        status: "running",
        stage: "audio",
        progress: 0,
        stage_started_at: "2026-12-05T10:05:10Z",
        last_progress_at: "2026-12-05T10:05:17Z",
        progress_detail: null,
      },
      current_step: null,
    });

    const failedMomentsProj = makeProject({
      id: "proj-fail-inspect",
      title: "Project Gagal Di Momen",
      status: "failed",
      last_completed_stage: "signals",
      active_job: null,
      last_error: { code: "OLLAMA_DOWN", message: "Ollama mati." },
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.endsWith("/api/projects")) return jsonResponse([audioRunningProj, failedMomentsProj]);
      return jsonResponse({}, 404);
    });

    renderProjectsApp();

    const audCard = (await screen.findByText("Project Audio Ringkas")).closest("article") as HTMLElement;
    expect(
      within(audCard).getByText("Audio · sisa tahap ini menghitung… · update 3 dtk lalu"),
    ).toBeInTheDocument();

    const failCard = screen.getByText("Project Gagal Di Momen").closest("article") as HTMLElement;
    const failTrail = within(failCard).getByLabelText("Tahapan proses");
    expect(within(failTrail).getByRole("button", { name: /Sinyal/i })).toBeEnabled();
    expect(within(failTrail).getByRole("button", { name: /Momen/i })).toBeEnabled();
    expect(within(failTrail).getByRole("button", { name: /Siapkan/i })).toBeDisabled();
  });

  it("preserves 2px bottom border on .stage-item after border: 0 reset so hover and is-open underlines render", () => {
    const css = readFileSync(resolve(process.cwd(), "src/styles/global.css"), "utf-8");
    const stageItemMatch = /(?:^|\n)\.stage-item\s*\{([^}]*)\}/.exec(css);
    expect(stageItemMatch).not.toBeNull();
    const body = stageItemMatch![1];
    const borderResetIdx = body.indexOf("border: 0;");
    const borderBottomIdx = body.indexOf("border-bottom: 2px solid transparent;");
    expect(borderBottomIdx).toBeGreaterThan(-1);
    if (borderResetIdx !== -1) {
      expect(borderBottomIdx).toBeGreaterThan(borderResetIdx);
    }
    expect(body).toContain("padding: 2px 4px 3px;");
    expect(css).toMatch(/\.stage-item\.is-heaviest\s*\{[^}]*padding-bottom:\s*2px;[^}]*border-bottom:\s*3px solid var\(--accent\);/s);
  });

  it("refetches open Momen panel across moments -> prepare -> ready so '(sementara)' clears and 'jadi klip' appears without page reload (V4a M)", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    vi.setSystemTime(new Date("2026-12-06T10:00:30Z"));
    const user = userEvent.setup();

    let phase: "moments" | "prepare" | "ready" = "moments";
    let momentsStepsCalls = 0;

    const buildProj = (currentPhase: "moments" | "prepare" | "ready") => {
      if (currentPhase === "moments") {
        return makeProject({
          id: "proj-m-trans",
          title: "Video Transisi Momen",
          status: "processing",
          last_completed_stage: "signals",
          stage_timings: { ingest: 15, audio: 4, transcribe: 30, translate: 12, signals: 8 },
          active_job: {
            ...makeProject().active_job!,
            id: "job-m-trans",
            project_id: "proj-m-trans",
            status: "running",
            stage: "moments",
            progress: 0.5,
            stage_started_at: "2026-12-06T10:00:00Z",
            last_progress_at: "2026-12-06T10:00:25Z",
          },
        });
      }
      if (currentPhase === "prepare") {
        return makeProject({
          id: "proj-m-trans",
          title: "Video Transisi Momen",
          status: "processing",
          last_completed_stage: "moments",
          stage_timings: {
            ingest: 15,
            audio: 4,
            transcribe: 30,
            translate: 12,
            signals: 8,
            moments: 45,
          },
          active_job: {
            ...makeProject().active_job!,
            id: "job-m-trans",
            project_id: "proj-m-trans",
            status: "running",
            stage: "prepare",
            progress: 0.2,
            stage_started_at: "2026-12-06T10:00:45Z",
            last_progress_at: "2026-12-06T10:00:50Z",
          },
        });
      }
      return makeProject({
        id: "proj-m-trans",
        title: "Video Transisi Momen",
        status: "ready",
        last_completed_stage: "prepare",
        stage_timings: {
          ingest: 15,
          audio: 4,
          transcribe: 30,
          translate: 12,
          signals: 8,
          moments: 45,
          prepare: 14,
        },
        active_job: null,
        current_step: null,
      });
    };

    const buildMomentsSteps = (currentPhase: "moments" | "prepare" | "ready") => {
      if (currentPhase === "moments") {
        return {
          stages: {
            moments: {
              job_id: "job-m-trans",
              eta_sec: 40,
              steps: [
                {
                  id: "st-w1",
                  job_id: "job-m-trans",
                  project_id: "proj-m-trans",
                  stage: "moments",
                  seq: 1,
                  key: "moments.window",
                  label: "Bagian 1/2 · menit 00:00–03:00",
                  part: 1,
                  total_parts: 2,
                  status: "done",
                  started_at: "2026-12-06T10:00:00Z",
                  finished_at: "2026-12-06T10:00:20Z",
                  activity: null,
                  detail: {
                    candidates: [
                      {
                        start: 62,
                        end: 94,
                        hook: "Puncak cerita pendiri",
                        score: 90,
                        chosen: false,
                        clip_id: null,
                      },
                    ],
                  },
                },
                {
                  id: "st-w2",
                  job_id: "job-m-trans",
                  project_id: "proj-m-trans",
                  stage: "moments",
                  seq: 2,
                  key: "moments.window",
                  label: "Bagian 2/2 · menit 03:00–06:00",
                  part: 2,
                  total_parts: 2,
                  status: "running",
                  started_at: "2026-12-06T10:00:20Z",
                  finished_at: null,
                  activity: "writing",
                  detail: { tokens: 150, tok_per_sec: 3.0 },
                },
              ],
            },
          },
        };
      }
      const clipReady = currentPhase === "ready";
      return {
        stages: {
          moments: {
            job_id: "job-m-trans",
            eta_sec: null,
            steps: [
              {
                id: "st-w1",
                job_id: "job-m-trans",
                project_id: "proj-m-trans",
                stage: "moments",
                seq: 1,
                key: "moments.window",
                label: "Bagian 1/2 · menit 00:00–03:00",
                part: 1,
                total_parts: 2,
                status: "done",
                started_at: "2026-12-06T10:00:00Z",
                finished_at: "2026-12-06T10:00:20Z",
                activity: null,
                detail: {
                  candidates: [
                    {
                      start: 62,
                      end: 94,
                      hook: "Puncak cerita pendiri",
                      score: 90,
                      chosen: clipReady,
                      clip_id: clipReady ? "clip-101" : null,
                    },
                  ],
                },
              },
              {
                id: "st-sel",
                job_id: "job-m-trans",
                project_id: "proj-m-trans",
                stage: "moments",
                seq: 2,
                key: "moments.select",
                label: "Menyeleksi dan menggabungkan kandidat",
                part: null,
                total_parts: null,
                status: "done",
                started_at: "2026-12-06T10:00:40Z",
                finished_at: "2026-12-06T10:00:42Z",
                activity: null,
                detail: { chosen: 1 },
              },
            ],
          },
        },
      };
    };

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.endsWith("/api/projects")) return jsonResponse([buildProj(phase)]);
      if (url.includes("/api/projects/proj-m-trans/steps?stage=moments")) {
        momentsStepsCalls += 1;
        return jsonResponse(buildMomentsSteps(phase));
      }
      return jsonResponse({}, 404);
    });

    renderProjectsApp();
    const card = (await screen.findByText("Video Transisi Momen")).closest("article") as HTMLElement;
    const trail = within(card).getByLabelText("Tahapan proses");
    const momentsBtn = within(trail).getByRole("button", { name: /Momen/i });
    const panelEl = document.getElementById(momentsBtn.getAttribute("aria-controls")!)!;

    await user.click(momentsBtn);
    expect(await within(panelEl).findByText("Momen ditemukan (sementara):")).toBeInTheDocument();
    expect(within(panelEl).queryByRole("link", { name: "jadi klip" })).not.toBeInTheDocument();

    // Advance into prepare (live goes true -> false)
    phase = "prepare";
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });

    await waitFor(() => {
      expect(within(trail).getByRole("button", { name: /Siapkan/i })).toHaveClass("stage-now");
    });
    expect(await within(panelEl).findByText("Menyeleksi dan menggabungkan kandidat")).toBeInTheDocument();
    expect(within(panelEl).getByText("Momen ditemukan:")).toBeInTheDocument();
    expect(within(panelEl).queryByRole("link", { name: "jadi klip" })).not.toBeInTheDocument();

    const callsBeforeReady = momentsStepsCalls;

    // Advance from prepare -> ready (live remains false!)
    phase = "ready";
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });

    const clipLink = await within(panelEl).findByRole("link", { name: "jadi klip" });
    expect(clipLink).toHaveAttribute("href", "/tinjau?highlight=clip-101");
    expect(panelEl.textContent).not.toMatch(/sementara/i);
    expect(momentsStepsCalls).toBe(callsBeforeReady + 1);
  });

  it("refetches Momen panel opened during prepare when project transitions to ready with live=false throughout (V4a M)", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    vi.setSystemTime(new Date("2026-12-06T10:01:00Z"));
    const user = userEvent.setup();

    let isReady = false;
    let momentsStepsCalls = 0;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.endsWith("/api/projects")) {
        return jsonResponse([
          isReady
            ? makeProject({
                id: "proj-prep-ready-row",
                title: "Video Buka Saat Siapkan",
                status: "ready",
                last_completed_stage: "prepare",
                stage_timings: { ingest: 10, audio: 3, transcribe: 20, translate: 8, signals: 5, moments: 30, prepare: 12 },
                active_job: null,
                current_step: null,
              })
            : makeProject({
                id: "proj-prep-ready-row",
                title: "Video Buka Saat Siapkan",
                status: "processing",
                last_completed_stage: "moments",
                stage_timings: { ingest: 10, audio: 3, transcribe: 20, translate: 8, signals: 5, moments: 30 },
                active_job: {
                  ...makeProject().active_job!,
                  id: "job-pr-row",
                  project_id: "proj-prep-ready-row",
                  status: "running",
                  stage: "prepare",
                  progress: 0.3,
                  stage_started_at: "2026-12-06T10:00:50Z",
                  last_progress_at: "2026-12-06T10:00:58Z",
                },
              }),
        ]);
      }
      if (url.includes("/api/projects/proj-prep-ready-row/steps?stage=moments")) {
        momentsStepsCalls += 1;
        return jsonResponse({
          stages: {
            moments: {
              job_id: "job-pr-row",
              eta_sec: null,
              steps: [
                {
                  id: "st-w1",
                  job_id: "job-pr-row",
                  project_id: "proj-prep-ready-row",
                  stage: "moments",
                  seq: 1,
                  key: "moments.window",
                  label: "Bagian 1/1 · menit 00:00–03:00",
                  part: 1,
                  total_parts: 1,
                  status: "done",
                  started_at: "2026-12-06T10:00:00Z",
                  finished_at: "2026-12-06T10:00:30Z",
                  activity: null,
                  detail: {
                    candidates: [
                      {
                        start: 30,
                        end: 65,
                        hook: "Pembuka kunci",
                        score: 89,
                        chosen: isReady,
                        clip_id: isReady ? "clip-prep-1" : null,
                      },
                    ],
                  },
                },
                {
                  id: "st-sel",
                  job_id: "job-pr-row",
                  project_id: "proj-prep-ready-row",
                  stage: "moments",
                  seq: 2,
                  key: "moments.select",
                  label: "Menyeleksi dan menggabungkan kandidat",
                  part: null,
                  total_parts: null,
                  status: "done",
                  started_at: "2026-12-06T10:00:30Z",
                  finished_at: "2026-12-06T10:00:32Z",
                  activity: null,
                  detail: { chosen: 1 },
                },
              ],
            },
          },
        });
      }
      return jsonResponse({}, 404);
    });

    renderProjectsApp();
    const card = (await screen.findByText("Video Buka Saat Siapkan")).closest("article") as HTMLElement;
    const trail = within(card).getByLabelText("Tahapan proses");
    const momentsBtn = within(trail).getByRole("button", { name: /Momen/i });
    const panelEl = document.getElementById(momentsBtn.getAttribute("aria-controls")!)!;

    await user.click(momentsBtn);
    expect(await within(panelEl).findByText("Momen ditemukan:")).toBeInTheDocument();
    expect(within(panelEl).queryByRole("link", { name: "jadi klip" })).not.toBeInTheDocument();
    expect(momentsStepsCalls).toBe(1);

    isReady = true;
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });

    const clipLink = await within(panelEl).findByRole("link", { name: "jadi klip" });
    expect(clipLink).toHaveAttribute("href", "/tinjau?highlight=clip-prep-1");
    expect(panelEl.textContent).not.toMatch(/sementara/i);
    expect(momentsStepsCalls).toBe(2);
  });

  it("does not trigger duplicate /steps refetch when switching from live Momen panel to previously visited Ingest panel (V4a M)", async () => {
    const user = userEvent.setup();
    let ingestCalls = 0;

    const proj = makeProject({
      id: "proj-no-dup",
      title: "Video Tanpa Refetch Ganda",
      status: "processing",
      last_completed_stage: "signals",
      stage_timings: { ingest: 15, audio: 4, transcribe: 30, translate: 12, signals: 8 },
      active_job: {
        ...makeProject().active_job!,
        id: "job-no-dup",
        project_id: "proj-no-dup",
        status: "running",
        stage: "moments",
        progress: 0.4,
      },
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.endsWith("/api/projects")) return jsonResponse([proj]);
      if (url.includes("/api/projects/proj-no-dup/steps?stage=moments")) {
        return jsonResponse({
          stages: {
            moments: {
              job_id: "job-no-dup",
              eta_sec: 90,
              steps: [
                {
                  id: "st-live",
                  job_id: "job-no-dup",
                  project_id: "proj-no-dup",
                  stage: "moments",
                  seq: 1,
                  key: "moments.window",
                  label: "Bagian 1/4 · menit 00:00–03:00",
                  part: 1,
                  total_parts: 4,
                  status: "running",
                  started_at: "2026-12-06T10:00:00Z",
                  finished_at: null,
                  activity: "reading",
                  detail: null,
                },
              ],
            },
          },
        });
      }
      if (url.includes("/api/projects/proj-no-dup/steps?stage=ingest")) {
        ingestCalls += 1;
        return jsonResponse({ stages: {} });
      }
      return jsonResponse({}, 404);
    });

    renderProjectsApp();
    const card = (await screen.findByText("Video Tanpa Refetch Ganda")).closest("article") as HTMLElement;
    const trail = within(card).getByLabelText("Tahapan proses");
    const momentsBtn = within(trail).getByRole("button", { name: /Momen/i });
    const ingestBtn = within(trail).getByRole("button", { name: /Ingest/i });
    const panelEl = document.getElementById(momentsBtn.getAttribute("aria-controls")!)!;

    await user.click(ingestBtn);
    expect(
      await within(panelEl).findByText("Belum ada catatan langkah untuk tahap ini."),
    ).toBeInTheDocument();
    expect(ingestCalls).toBe(1);

    await user.click(momentsBtn);
    expect(await within(panelEl).findByText("Bagian 1/4 · menit 00:00–03:00")).toBeInTheDocument();

    await user.click(ingestBtn);
    expect(
      await within(panelEl).findByText("Belum ada catatan langkah untuk tahap ini."),
    ).toBeInTheDocument();
    await waitFor(() => expect(ingestCalls).toBe(2));
  });

  it("menampilkan Sumber {source_resolution_class}p di baris project hanya bila nilainya ada", async () => {
    const withRes = makeProject({ id: "proj-res", title: "Video 1440p", source_resolution_class: 1440 });
    const withoutRes = makeProject({ id: "proj-nores", title: "Video Tanpa Resolusi", source_resolution_class: null });
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/api/projects")) {
        return jsonResponse([withRes, withoutRes]);
      }
      if (url.endsWith("/api/system/health")) {
        return jsonResponse(HEALTHY_SYSTEM);
      }
      return jsonResponse({}, 404);
    });

    renderProjectsApp();
    const cardWith = (await screen.findByText("Video 1440p")).closest("article") as HTMLElement;
    const cardWithout = (await screen.findByText("Video Tanpa Resolusi")).closest("article") as HTMLElement;

    expect(within(cardWith).getByText("Sumber 1440p")).toBeInTheDocument();
    expect(within(cardWithout).queryByText(/^Sumber \d+p$/)).not.toBeInTheDocument();
  });

  it("ProjectRow: tahap yang berubah menjadi selesai saat rerender mendapat kelas is-just-done, hilang setelah 900 ms", () => {
    vi.useFakeTimers();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrap = (proj: ProjectSummary) => (
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <ProjectRow project={proj} />
        </MemoryRouter>
      </QueryClientProvider>
    );

    const step1 = makeProject({
      id: "proj-flash",
      status: "processing",
      last_completed_stage: "ingest",
      stage_timings: { ingest: 10 },
      active_job: {
        ...makeProject().active_job!,
        id: "job-1",
        project_id: "proj-flash",
        status: "running",
        stage: "audio",
        attempts: 1,
        progress: 0.2,
        stage_started_at: "2026-11-30T05:59:00Z",
        last_progress_at: "2026-11-30T05:59:10Z",
        progress_detail: null,
      },
    });

    const { rerender, container } = render(wrap(step1));
    expect(container.querySelectorAll(".stage-item.is-just-done")).toHaveLength(0);

    const step2 = makeProject({
      ...step1,
      last_completed_stage: "audio",
      stage_timings: { ingest: 10, audio: 5 },
      active_job: {
        ...step1.active_job!,
        stage: "transcribe",
        progress: 0.1,
      },
    });

    rerender(wrap(step2));
    const justDone = container.querySelectorAll(".stage-item.is-just-done");
    expect(justDone).toHaveLength(1);
    expect(justDone[0]).toHaveTextContent("Audio");

    act(() => {
      vi.advanceTimersByTime(900);
    });
    expect(container.querySelectorAll(".stage-item.is-just-done")).toHaveLength(0);
  });

  it("ProjectRow: project yang sudah selesai saat pertama dirender tidak punya is-just-done", () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const doneProj = makeProject({
      id: "proj-done-init",
      status: "ready",
      stage_timings: {
        ingest: 10,
        audio: 5,
        transcribe: 20,
        translate: 8,
        signals: 4,
        moments: 15,
        prepare: 6,
      },
      active_job: null,
    });
    const { container } = render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <ProjectRow project={doneProj} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(container.querySelectorAll(".stage-item.is-just-done")).toHaveLength(0);
  });

  it("ProjectRow: angka persen tahap aktif dibungkus aria-hidden", () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const activeProj = makeProject({
      id: "proj-pct-aria",
      status: "processing",
      stage_timings: { ingest: 10 },
      active_job: {
        ...makeProject().active_job!,
        id: "job-pct",
        project_id: "proj-pct-aria",
        status: "running",
        stage: "transcribe",
        attempts: 1,
        progress: 0.45,
        stage_started_at: "2026-11-30T05:59:00Z",
        last_progress_at: "2026-11-30T05:59:10Z",
        progress_detail: null,
      },
    });
    const { container } = render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <ProjectRow project={activeProj} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const activeDur = container.querySelector(".stage-item.stage-now .stage-dur");
    const hiddenPct = activeDur?.querySelector('[aria-hidden="true"]');
    expect(hiddenPct).not.toBeNull();
    expect(hiddenPct).toHaveTextContent("45%");
  });
});
