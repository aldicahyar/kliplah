import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppRoutes } from "../App";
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
    status: "processing",
    last_completed_stage: "translate",
    whisper_model: "medium",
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
      <MemoryRouter initialEntries={["/"]}>
        <AppRoutes />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("ProjectsPage (/)", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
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
    for (const label of ["Ingest", "Audio", "Transkrip", "Terjemah", "Sinyal", "Momen", "Siapkan"]) {
      expect(rowScope.getByText(new RegExp(label, "i"))).toBeInTheDocument();
    }
    const activeStage = rowScope.getByText(/Sinyal/i).closest(".stage-now");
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
});
