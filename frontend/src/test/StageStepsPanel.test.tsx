import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createElement, type ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PROJECT_KEYS, useProjectSteps, type ProjectSteps } from "../api/projects";
import { StageStepsPanel } from "../components/StageStepsPanel";

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function createWrapper(client: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return createElement(
      QueryClientProvider,
      { client },
      createElement(MemoryRouter, null, children),
    );
  };
}

function renderPanel(props: { projectId: string; stage: string; live: boolean }) {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
    },
  });
  return {
    client,
    ...render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <StageStepsPanel {...props} />
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  };
}

describe("useProjectSteps & StageStepsPanel", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("useProjectSteps stays disabled when stage is null or projectId is empty, and polls every 2000ms only when live", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => jsonResponse({ stages: {} }));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = createWrapper(client);

    const { result: disabledStage } = renderHook(
      () => useProjectSteps("proj-1", null, { live: true }),
      { wrapper },
    );
    const { result: disabledProject } = renderHook(
      () => useProjectSteps("", "moments", { live: true }),
      { wrapper },
    );
    expect(disabledStage.current.fetchStatus).toBe("idle");
    expect(disabledProject.current.fetchStatus).toBe("idle");
    expect(fetchSpy).not.toHaveBeenCalled();

    const { result: liveHook } = renderHook(
      () => useProjectSteps("proj-1", "moments", { live: true }),
      { wrapper },
    );
    await waitFor(() => expect(liveHook.current.isSuccess).toBe(true));
    expect(fetchSpy).toHaveBeenCalledWith(
      "/api/projects/proj-1/steps?stage=moments",
      expect.any(Object),
    );
    const liveQuery = client.getQueryCache().find({
      queryKey: PROJECT_KEYS.steps("proj-1", "moments"),
    });
    expect((liveQuery?.options as { refetchInterval?: number | false })?.refetchInterval).toBe(2000);

    const { result: historyHook } = renderHook(
      () => useProjectSteps("proj-2", "ingest", { live: false }),
      { wrapper },
    );
    await waitFor(() => expect(historyHook.current.isSuccess).toBe(true));
    const historyQuery = client.getQueryCache().find({
      queryKey: PROJECT_KEYS.steps("proj-2", "ingest"),
    });
    expect((historyQuery?.options as { refetchInterval?: number | false })?.refetchInterval).toBe(false);
  });

  it("renders empty state when backend returns no recorded steps for the stage", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(jsonResponse({ stages: {} }));
    renderPanel({ projectId: "proj-empty", stage: "audio", live: false });

    expect(
      await screen.findByText("Belum ada catatan langkah untuk tahap ini."),
    ).toBeInTheDocument();
  });

  it("renders running Momen step with activity checklist, token rate, done summary toggle, and provisional candidates", async () => {
    const user = userEvent.setup();
    const payload: ProjectSteps = {
      stages: {
        moments: {
          job_id: "job-1",
          eta_sec: 3480,
          steps: [
            {
              id: "st-1",
              job_id: "job-1",
              project_id: "proj-1",
              stage: "moments",
              seq: 1,
              key: "moments.window",
              label: "Bagian 1/15 · menit 00:00–03:00",
              part: 1,
              total_parts: 15,
              status: "done",
              started_at: "2026-12-05T10:00:00Z",
              finished_at: "2026-12-05T10:09:40Z",
              activity: null,
              detail: {
                candidates: [
                  { start: 62, end: 94, hook: "Opening penting", score: 82, chosen: false, clip_id: null },
                ],
              },
            },
            {
              id: "st-2",
              job_id: "job-1",
              project_id: "proj-1",
              stage: "moments",
              seq: 2,
              key: "moments.window",
              label: "Bagian 2/15 · menit 03:00–06:00",
              part: 2,
              total_parts: 15,
              status: "retried",
              started_at: "2026-12-05T10:09:40Z",
              finished_at: "2026-12-05T10:11:00Z",
              activity: null,
              detail: {
                error: "Timeout dari Ollama",
                candidates: [
                  { start: 200, end: 230, hook: "Kandidat lama jangan muncul", score: 50 },
                ],
              },
            },
            {
              id: "st-2a",
              job_id: "job-1",
              project_id: "proj-1",
              stage: "moments",
              seq: 3,
              key: "moments.window_half",
              label: "Bagian 2 · belahan 1 dari 2",
              part: 1,
              total_parts: 2,
              status: "done",
              started_at: "2026-12-05T10:11:00Z",
              finished_at: "2026-12-05T10:15:00Z",
              activity: null,
              detail: {
                candidates: [
                  { start: 192, end: 221, hook: "Kenapa GTA sulit ditiru", score: 91, chosen: false, clip_id: null },
                ],
              },
            },
            {
              id: "st-9",
              job_id: "job-1",
              project_id: "proj-1",
              stage: "moments",
              seq: 4,
              key: "moments.window",
              label: "Bagian 9/15 · menit 21:00–24:10",
              part: 9,
              total_parts: 15,
              status: "running",
              started_at: "2026-12-05T10:15:00Z",
              finished_at: null,
              activity: "writing",
              detail: { tokens: 312, tok_per_sec: 2.1 },
            },
          ],
        },
      },
    };

    vi.spyOn(globalThis, "fetch").mockResolvedValue(jsonResponse(payload));
    renderPanel({ projectId: "proj-1", stage: "moments", live: true });

    expect(await screen.findByText("Bagian 9/15 · menit 21:00–24:10")).toBeInTheDocument();

    // Activity checklist: reading done, writing running with tokens/rate, checking pending
    const readRow = screen
      .getByText("AI membaca bagian ini… (biasanya 1–3 mnt)")
      .closest("li");
    expect(readRow).toHaveTextContent("✓");
    const writeRow = screen
      .getByText("AI menulis jawaban · 312 token · 2,1 token/dtk")
      .closest("li");
    expect(writeRow).toHaveTextContent("●");
    const checkRow = screen.getByText("Memeriksa kandidat").closest("li");
    expect(checkRow).toHaveTextContent("○");

    // Completed summary line + per-part toggle
    expect(
      screen.getByText(
        "Selesai: bagian 1–2 · rata-rata 9 mnt 40 dtk · 2 kandidat · bagian 2 dicoba ulang",
      ),
    ).toBeInTheDocument();

    const toggleBtn = screen.getByRole("button", { name: "Lihat per bagian" });
    expect(toggleBtn).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("Timeout dari Ollama")).not.toBeInTheDocument();

    await user.click(toggleBtn);
    expect(toggleBtn).toHaveAttribute("aria-expanded", "true");
    expect(toggleBtn).toHaveTextContent("Sembunyikan per bagian");
    expect(screen.getByText("Timeout dari Ollama")).toBeInTheDocument();
    expect(screen.getByText("Bagian 1/15 · menit 00:00–03:00")).toBeInTheDocument();

    // Provisional candidates list (excludes retried parent candidate, includes half candidate labeled bagian 2)
    expect(screen.getByText("Momen ditemukan (sementara):")).toBeInTheDocument();
    expect(screen.getByText("03:12–03:41")).toBeInTheDocument();
    expect(screen.getByText("Kenapa GTA sulit ditiru")).toBeInTheDocument();
    expect(screen.getByText("bagian 2")).toBeInTheDocument();
    expect(screen.queryByText("Kandidat lama jangan muncul")).not.toBeInTheDocument();
  });

  it("renders finished Momen stage without 'sementara' and links chosen candidates with 'jadi klip' to /tinjau?highlight=", async () => {
    const payload: ProjectSteps = {
      stages: {
        moments: {
          job_id: "job-1",
          eta_sec: null,
          steps: [
            {
              id: "st-1",
              job_id: "job-1",
              project_id: "proj-1",
              stage: "moments",
              seq: 1,
              key: "moments.window",
              label: "Bagian 1 dari 2 · menit 00:00–05:00",
              part: 1,
              total_parts: 2,
              status: "done",
              started_at: "2026-12-05T10:00:00Z",
              finished_at: "2026-12-05T10:01:20Z",
              activity: null,
              detail: {
                candidates: [
                  {
                    start: 192,
                    end: 221,
                    hook: "Kenapa GTA sulit ditiru",
                    score: 92,
                    chosen: true,
                    clip_id: "clip-42",
                  },
                  {
                    start: 240,
                    end: 270,
                    hook: "Komentar pengembang",
                    score: 65,
                    chosen: false,
                    clip_id: null,
                  },
                ],
              },
            },
            {
              id: "st-sel",
              job_id: "job-1",
              project_id: "proj-1",
              stage: "moments",
              seq: 2,
              key: "moments.select",
              label: "Menyeleksi dan menggabungkan kandidat",
              part: null,
              total_parts: null,
              status: "done",
              started_at: "2026-12-05T10:01:20Z",
              finished_at: "2026-12-05T10:01:22Z",
              activity: null,
              detail: { chosen: 1 },
            },
            {
              id: "st-mat",
              job_id: "job-1",
              project_id: "proj-1",
              stage: "moments",
              seq: 3,
              key: "moments.materials",
              label: "Bahan klip 1 dari 1",
              part: 1,
              total_parts: 1,
              status: "done",
              started_at: "2026-12-05T10:01:22Z",
              finished_at: "2026-12-05T10:01:35Z",
              activity: null,
              detail: null,
            },
          ],
        },
      },
    };

    vi.spyOn(globalThis, "fetch").mockResolvedValue(jsonResponse(payload));
    const { container } = renderPanel({ projectId: "proj-1", stage: "moments", live: false });

    expect(await screen.findByText("Momen ditemukan:")).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/sementara/i);

    const chosenRow = screen.getByText("Kenapa GTA sulit ditiru").closest("li")!;
    const link = within(chosenRow).getByRole("link", { name: "jadi klip" });
    expect(link).toHaveAttribute("href", "/tinjau?highlight=clip-42");

    const unchosenRow = screen.getByText("Komentar pengembang").closest("li")!;
    expect(within(unchosenRow).queryByRole("link", { name: "jadi klip" })).not.toBeInTheDocument();

    expect(screen.getByText("Menyeleksi dan menggabungkan kandidat")).toBeInTheDocument();
    expect(screen.getByText("Bahan klip 1 dari 1")).toBeInTheDocument();
  });

  it("renders prepare.clip activity checklist (reframe -> layout -> thumbnail)", async () => {
    const payload: ProjectSteps = {
      stages: {
        prepare: {
          job_id: "job-prep",
          eta_sec: 12,
          steps: [
            {
              id: "st-p",
              job_id: "job-prep",
              project_id: "proj-1",
              stage: "prepare",
              seq: 1,
              key: "prepare.clip",
              label: "Klip 2 dari 4",
              part: 2,
              total_parts: 4,
              status: "running",
              started_at: "2026-12-05T10:00:00Z",
              finished_at: null,
              activity: "layout",
              detail: null,
            },
          ],
        },
      },
    };
    vi.spyOn(globalThis, "fetch").mockResolvedValue(jsonResponse(payload));
    renderPanel({ projectId: "proj-1", stage: "prepare", live: true });

    expect(await screen.findByText("Klip 2 dari 4")).toBeInTheDocument();
    expect(screen.getByText("Deteksi wajah").closest("li")).toHaveTextContent("✓");
    expect(screen.getByText("Tata letak").closest("li")).toHaveTextContent("●");
    expect(screen.getByText("Thumbnail").closest("li")).toHaveTextContent("○");
  });

  it("renders error state with Muat ulang retry and displays failed/interrupted parts without duplication", async () => {
    const user = userEvent.setup();
    let calls = 0;
    const failedPayload: ProjectSteps = {
      stages: {
        moments: {
          job_id: "job-fail",
          eta_sec: null,
          steps: [
            {
              id: "st-fail-1",
              job_id: "job-fail",
              project_id: "proj-err",
              stage: "moments",
              seq: 1,
              key: "moments.window",
              label: "Bagian 1/4 · menit 00:00–03:00",
              part: 1,
              total_parts: 4,
              status: "failed",
              started_at: "2026-12-05T10:00:00Z",
              finished_at: "2026-12-05T10:00:30Z",
              activity: null,
              detail: { error: "Ollama kehabisan memori" },
            },
          ],
        },
      },
    };

    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      calls += 1;
      if (calls === 1) {
        return jsonResponse(
          { error: { code: "DB_ERROR", message: "Gagal baca langkah." } },
          500,
        );
      }
      return jsonResponse(failedPayload);
    });

    renderPanel({ projectId: "proj-err", stage: "moments", live: false });

    expect(await screen.findByText("Gagal baca langkah.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Muat ulang" }));

    expect(await screen.findAllByText("Bagian 1/4 · menit 00:00–03:00")).toHaveLength(1);
    expect(screen.getAllByText("Ollama kehabisan memori")).toHaveLength(1);
    expect(screen.getByText("Bagian 1/4 · menit 00:00–03:00").closest("li")).toHaveTextContent("×");
  });

  it("keeps '(sementara)' on candidates when Momen failed or was interrupted mid-stage before moments.select", async () => {
    const failedMidPayload: ProjectSteps = {
      stages: {
        moments: {
          job_id: "job-mid-fail",
          eta_sec: null,
          steps: [
            {
              id: "st-w1",
              job_id: "job-mid-fail",
              project_id: "proj-mid-fail",
              stage: "moments",
              seq: 1,
              key: "moments.window",
              label: "Bagian 1/4 · menit 00:00–03:00",
              part: 1,
              total_parts: 4,
              status: "done",
              started_at: "2026-12-05T10:00:00Z",
              finished_at: "2026-12-05T10:01:00Z",
              activity: null,
              detail: {
                candidates: [
                  { start: 62, end: 94, hook: "Kandidat sebelum gagal", score: 85, chosen: false, clip_id: null },
                ],
              },
            },
            {
              id: "st-w2",
              job_id: "job-mid-fail",
              project_id: "proj-mid-fail",
              stage: "moments",
              seq: 2,
              key: "moments.window",
              label: "Bagian 2/4 · menit 03:00–06:00",
              part: 2,
              total_parts: 4,
              status: "failed",
              started_at: "2026-12-05T10:01:00Z",
              finished_at: "2026-12-05T10:01:20Z",
              activity: null,
              detail: { error: "Ollama kehabisan memori" },
            },
          ],
        },
      },
    };

    const interruptedMidPayload: ProjectSteps = {
      stages: {
        moments: {
          job_id: "job-mid-int",
          eta_sec: null,
          steps: [
            {
              id: "st-i1",
              job_id: "job-mid-int",
              project_id: "proj-mid-int",
              stage: "moments",
              seq: 1,
              key: "moments.window",
              label: "Bagian 1/4 · menit 00:00–03:00",
              part: 1,
              total_parts: 4,
              status: "done",
              started_at: "2026-12-05T10:00:00Z",
              finished_at: "2026-12-05T10:01:00Z",
              activity: null,
              detail: {
                candidates: [
                  { start: 120, end: 152, hook: "Kandidat sebelum putus", score: 80, chosen: false, clip_id: null },
                ],
              },
            },
            {
              id: "st-i2",
              job_id: "job-mid-int",
              project_id: "proj-mid-int",
              stage: "moments",
              seq: 2,
              key: "moments.window",
              label: "Bagian 2/4 · menit 03:00–06:00",
              part: 2,
              total_parts: 4,
              status: "interrupted",
              started_at: "2026-12-05T10:01:00Z",
              finished_at: "2026-12-05T10:01:10Z",
              activity: null,
              detail: null,
            },
          ],
        },
      },
    };

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.includes("proj-mid-fail")) return jsonResponse(failedMidPayload);
      return jsonResponse(interruptedMidPayload);
    });

    const first = renderPanel({ projectId: "proj-mid-fail", stage: "moments", live: false });
    expect(await within(first.container).findByText("Momen ditemukan (sementara):")).toBeInTheDocument();
    expect(within(first.container).getByText("Kandidat sebelum gagal")).toBeInTheDocument();
    first.unmount();

    const second = renderPanel({ projectId: "proj-mid-int", stage: "moments", live: false });
    expect(await within(second.container).findByText("Momen ditemukan (sementara):")).toBeInTheDocument();
    expect(within(second.container).getByText("Kandidat sebelum putus")).toBeInTheDocument();
  });

  it("omits '(sementara)' on partial Momen when 1 window failed but moments.select finished done", async () => {
    const partialDonePayload: ProjectSteps = {
      stages: {
        moments: {
          job_id: "job-partial",
          eta_sec: null,
          steps: [
            {
              id: "st-p1",
              job_id: "job-partial",
              project_id: "proj-partial",
              stage: "moments",
              seq: 1,
              key: "moments.window",
              label: "Bagian 1/2 · menit 00:00–03:00",
              part: 1,
              total_parts: 2,
              status: "done",
              started_at: "2026-12-05T10:00:00Z",
              finished_at: "2026-12-05T10:01:00Z",
              activity: null,
              detail: {
                candidates: [
                  {
                    start: 62,
                    end: 94,
                    hook: "Momen terpilih sebagian",
                    score: 90,
                    chosen: true,
                    clip_id: "clip-99",
                  },
                ],
              },
            },
            {
              id: "st-p2",
              job_id: "job-partial",
              project_id: "proj-partial",
              stage: "moments",
              seq: 2,
              key: "moments.window",
              label: "Bagian 2/2 · menit 03:00–06:00",
              part: 2,
              total_parts: 2,
              status: "failed",
              started_at: "2026-12-05T10:01:00Z",
              finished_at: "2026-12-05T10:01:15Z",
              activity: null,
              detail: { error: "Timeout" },
            },
            {
              id: "st-sel",
              job_id: "job-partial",
              project_id: "proj-partial",
              stage: "moments",
              seq: 3,
              key: "moments.select",
              label: "Menyeleksi dan menggabungkan kandidat",
              part: null,
              total_parts: null,
              status: "done",
              started_at: "2026-12-05T10:01:15Z",
              finished_at: "2026-12-05T10:01:17Z",
              activity: null,
              detail: { chosen: 1 },
            },
            {
              id: "st-mat",
              job_id: "job-partial",
              project_id: "proj-partial",
              stage: "moments",
              seq: 4,
              key: "moments.materials",
              label: "Bahan klip 1 dari 1",
              part: 1,
              total_parts: 1,
              status: "done",
              started_at: "2026-12-05T10:01:17Z",
              finished_at: "2026-12-05T10:01:25Z",
              activity: null,
              detail: null,
            },
          ],
        },
      },
    };

    vi.spyOn(globalThis, "fetch").mockImplementation(async () => jsonResponse(partialDonePayload));
    const { container } = renderPanel({ projectId: "proj-partial", stage: "moments", live: false });

    expect(await screen.findByText("Momen ditemukan:")).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/sementara/i);
    expect(screen.getByRole("link", { name: "jadi klip" })).toHaveAttribute(
      "href",
      "/tinjau?highlight=clip-99",
    );
  });
});
