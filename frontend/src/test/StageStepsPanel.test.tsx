import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createElement, type ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PROJECT_KEYS, useProjectSteps, type ProjectSteps } from "../api/projects";
import { StageStepsPanel, type StageStepsPanelProps } from "../components/StageStepsPanel";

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

function renderPanel(props: StageStepsPanelProps) {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
    },
  });
  const wrap = (nextProps: StageStepsPanelProps) => (
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <StageStepsPanel {...nextProps} />
      </MemoryRouter>
    </QueryClientProvider>
  );
  const result = render(wrap(props));
  return {
    client,
    ...result,
    rerenderPanel: (nextProps: StageStepsPanelProps) => result.rerender(wrap(nextProps)),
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

  it("refetches /steps?stage=moments across moments -> prepare -> ready even when live stays false on prepare -> ready, clearing '(sementara)' and showing 'jadi klip'", async () => {
    let phase: "moments" | "prepare" | "ready" = "moments";
    let momentsCalls = 0;

    const makeSteps = (currentPhase: "moments" | "prepare" | "ready"): ProjectSteps => {
      if (currentPhase === "moments") {
        return {
          stages: {
            moments: {
              job_id: "job-trans",
              eta_sec: 120,
              steps: [
                {
                  id: "st-w1",
                  job_id: "job-trans",
                  project_id: "proj-trans",
                  stage: "moments",
                  seq: 1,
                  key: "moments.window",
                  label: "Bagian 1/2 · menit 00:00–03:00",
                  part: 1,
                  total_parts: 2,
                  status: "done",
                  started_at: "2026-12-06T10:00:00Z",
                  finished_at: "2026-12-06T10:01:00Z",
                  activity: null,
                  detail: {
                    candidates: [
                      {
                        start: 60,
                        end: 90,
                        hook: "Momen puncak wawancara",
                        score: 91,
                        chosen: false,
                        clip_id: null,
                      },
                    ],
                  },
                },
                {
                  id: "st-w2",
                  job_id: "job-trans",
                  project_id: "proj-trans",
                  stage: "moments",
                  seq: 2,
                  key: "moments.window",
                  label: "Bagian 2/2 · menit 03:00–06:00",
                  part: 2,
                  total_parts: 2,
                  status: "running",
                  started_at: "2026-12-06T10:01:00Z",
                  finished_at: null,
                  activity: "writing",
                  detail: { tokens: 120, tok_per_sec: 2.0 },
                },
              ],
            },
          },
        };
      }
      const clipAssigned = currentPhase === "ready";
      return {
        stages: {
          moments: {
            job_id: "job-trans",
            eta_sec: null,
            steps: [
              {
                id: "st-w1",
                job_id: "job-trans",
                project_id: "proj-trans",
                stage: "moments",
                seq: 1,
                key: "moments.window",
                label: "Bagian 1/2 · menit 00:00–03:00",
                part: 1,
                total_parts: 2,
                status: "done",
                started_at: "2026-12-06T10:00:00Z",
                finished_at: "2026-12-06T10:01:00Z",
                activity: null,
                detail: {
                  candidates: [
                    {
                      start: 60,
                      end: 90,
                      hook: "Momen puncak wawancara",
                      score: 91,
                      chosen: clipAssigned,
                      clip_id: clipAssigned ? "clip-42" : null,
                    },
                  ],
                },
              },
              {
                id: "st-sel",
                job_id: "job-trans",
                project_id: "proj-trans",
                stage: "moments",
                seq: 2,
                key: "moments.select",
                label: "Menyeleksi dan menggabungkan kandidat",
                part: null,
                total_parts: null,
                status: "done",
                started_at: "2026-12-06T10:01:00Z",
                finished_at: "2026-12-06T10:01:05Z",
                activity: null,
                detail: { chosen: 1 },
              },
              {
                id: "st-mat",
                job_id: "job-trans",
                project_id: "proj-trans",
                stage: "moments",
                seq: 3,
                key: "moments.materials",
                label: "Bahan klip 1 dari 1",
                part: 1,
                total_parts: 1,
                status: "done",
                started_at: "2026-12-06T10:01:05Z",
                finished_at: "2026-12-06T10:01:20Z",
                activity: null,
                detail: null,
              },
            ],
          },
        },
      };
    };

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.includes("/api/projects/proj-trans/steps?stage=moments")) {
        momentsCalls += 1;
        return jsonResponse(makeSteps(phase));
      }
      return jsonResponse({}, 404);
    });

    const { container, rerenderPanel } = renderPanel({
      projectId: "proj-trans",
      stage: "moments",
      live: true,
      activeStage: "moments",
      projectStatus: "processing",
    });

    expect(await screen.findByText("Momen ditemukan (sementara):")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "jadi klip" })).not.toBeInTheDocument();
    expect(momentsCalls).toBe(1);

    // Transition moments -> prepare (live flips true -> false, clips not saved yet)
    phase = "prepare";
    rerenderPanel({
      projectId: "proj-trans",
      stage: "moments",
      live: false,
      activeStage: "prepare",
      projectStatus: "processing",
    });

    expect(await screen.findByText("Momen ditemukan:")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "jadi klip" })).not.toBeInTheDocument();
    expect(momentsCalls).toBe(2);

    // Transition prepare -> ready (live stays false!)
    phase = "ready";
    rerenderPanel({
      projectId: "proj-trans",
      stage: "moments",
      live: false,
      activeStage: null,
      projectStatus: "ready",
    });

    const link = await screen.findByRole("link", { name: "jadi klip" });
    expect(link).toHaveAttribute("href", "/tinjau?highlight=clip-42");
    expect(container.textContent).not.toMatch(/sementara/i);
    expect(momentsCalls).toBe(3);

    // Re-rendering with unchanged ready props must not trigger an extra refetch
    rerenderPanel({
      projectId: "proj-trans",
      stage: "moments",
      live: false,
      activeStage: null,
      projectStatus: "ready",
    });
    await waitFor(() => expect(momentsCalls).toBe(3));
  });

  it("refetches /steps?stage=moments when opened during prepare and project transitions to ready with live=false throughout", async () => {
    let ready = false;
    let momentsCalls = 0;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.includes("/api/projects/proj-prep-ready/steps?stage=moments")) {
        momentsCalls += 1;
        return jsonResponse({
          stages: {
            moments: {
              job_id: "job-pr",
              eta_sec: null,
              steps: [
                {
                  id: "st-w1",
                  job_id: "job-pr",
                  project_id: "proj-prep-ready",
                  stage: "moments",
                  seq: 1,
                  key: "moments.window",
                  label: "Bagian 1/1 · menit 00:00–03:00",
                  part: 1,
                  total_parts: 1,
                  status: "done",
                  started_at: "2026-12-06T10:00:00Z",
                  finished_at: "2026-12-06T10:01:00Z",
                  activity: null,
                  detail: {
                    candidates: [
                      {
                        start: 45,
                        end: 78,
                        hook: "Klip siap setelah prepare",
                        score: 88,
                        chosen: ready,
                        clip_id: ready ? "clip-77" : null,
                      },
                    ],
                  },
                },
                {
                  id: "st-sel",
                  job_id: "job-pr",
                  project_id: "proj-prep-ready",
                  stage: "moments",
                  seq: 2,
                  key: "moments.select",
                  label: "Menyeleksi dan menggabungkan kandidat",
                  part: null,
                  total_parts: null,
                  status: "done",
                  started_at: "2026-12-06T10:01:00Z",
                  finished_at: "2026-12-06T10:01:02Z",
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

    const { container, rerenderPanel } = renderPanel({
      projectId: "proj-prep-ready",
      stage: "moments",
      live: false,
      activeStage: "prepare",
      projectStatus: "processing",
    });

    expect(await screen.findByText("Momen ditemukan:")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "jadi klip" })).not.toBeInTheDocument();
    expect(momentsCalls).toBe(1);

    ready = true;
    rerenderPanel({
      projectId: "proj-prep-ready",
      stage: "moments",
      live: false,
      activeStage: null,
      projectStatus: "ready",
    });

    const link = await screen.findByRole("link", { name: "jadi klip" });
    expect(link).toHaveAttribute("href", "/tinjau?highlight=clip-77");
    expect(container.textContent).not.toMatch(/sementara/i);
    expect(momentsCalls).toBe(2);
  });

  it("does not trigger a duplicate refetch when switching from a live stage to a previously visited non-live stage", async () => {
    let momentsCalls = 0;
    let ingestCalls = 0;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.includes("/api/projects/proj-switch/steps?stage=moments")) {
        momentsCalls += 1;
        return jsonResponse({
          stages: {
            moments: {
              job_id: "job-sw",
              eta_sec: 60,
              steps: [
                {
                  id: "st-run",
                  job_id: "job-sw",
                  project_id: "proj-switch",
                  stage: "moments",
                  seq: 1,
                  key: "moments.window",
                  label: "Bagian 1/3 · menit 00:00–03:00",
                  part: 1,
                  total_parts: 3,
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
      if (url.includes("/api/projects/proj-switch/steps?stage=ingest")) {
        ingestCalls += 1;
        return jsonResponse({ stages: {} });
      }
      return jsonResponse({}, 404);
    });

    const { rerenderPanel } = renderPanel({
      projectId: "proj-switch",
      stage: "ingest",
      live: false,
      activeStage: "moments",
      projectStatus: "processing",
    });

    expect(
      await screen.findByText("Belum ada catatan langkah untuk tahap ini."),
    ).toBeInTheDocument();
    expect(ingestCalls).toBe(1);

    rerenderPanel({
      projectId: "proj-switch",
      stage: "moments",
      live: true,
      activeStage: "moments",
      projectStatus: "processing",
    });

    expect(await screen.findByText("Bagian 1/3 · menit 00:00–03:00")).toBeInTheDocument();
    expect(momentsCalls).toBe(1);

    // Switch back to cached non-live stage while live flips true -> false: must only fetch once (not abort + duplicate refetch)
    rerenderPanel({
      projectId: "proj-switch",
      stage: "ingest",
      live: false,
      activeStage: "moments",
      projectStatus: "processing",
    });

    expect(
      await screen.findByText("Belum ada catatan langkah untuk tahap ini."),
    ).toBeInTheDocument();
    await waitFor(() => expect(ingestCalls).toBe(2));
  });

  it("renders V4b step payloads for ingest, audio, transcribe, translate (failed part), and signals with Indonesian labels, icons, error text, and zero emojis", async () => {
    const user = userEvent.setup();

    const rangedIngestPayload: ProjectSteps = {
      stages: {
        ingest: {
          job_id: "job-v4b",
          eta_sec: null,
          steps: [
            {
              id: "ing-info",
              job_id: "job-v4b",
              project_id: "proj-v4b-ing-range",
              stage: "ingest",
              seq: 1,
              key: "ingest.info",
              label: "Mengambil info video",
              part: null,
              total_parts: null,
              status: "done",
              started_at: "2026-12-06T10:00:00Z",
              finished_at: "2026-12-06T10:00:03Z",
              activity: null,
              detail: null,
            },
            {
              id: "ing-r1",
              job_id: "job-v4b",
              project_id: "proj-v4b-ing-range",
              stage: "ingest",
              seq: 2,
              key: "ingest.range",
              label: "Rentang 1 dari 2",
              part: 1,
              total_parts: 2,
              status: "cached",
              started_at: "2026-12-06T10:00:03Z",
              finished_at: "2026-12-06T10:00:03Z",
              activity: null,
              detail: null,
            },
            {
              id: "ing-r2",
              job_id: "job-v4b",
              project_id: "proj-v4b-ing-range",
              stage: "ingest",
              seq: 3,
              key: "ingest.range",
              label: "Rentang 2 dari 2",
              part: 2,
              total_parts: 2,
              status: "done",
              started_at: "2026-12-06T10:00:03Z",
              finished_at: "2026-12-06T10:00:15Z",
              activity: null,
              detail: { downloaded_bytes: 1024, total_bytes: 1024 },
            },
          ],
        },
      },
    };

    const singleIngestPayload: ProjectSteps = {
      stages: {
        ingest: {
          job_id: "job-v4b-dl",
          eta_sec: null,
          steps: [
            {
              id: "ing-dl",
              job_id: "job-v4b-dl",
              project_id: "proj-v4b-ing-dl",
              stage: "ingest",
              seq: 1,
              key: "ingest.downloading",
              label: "Mengunduh",
              part: null,
              total_parts: null,
              status: "done",
              started_at: "2026-12-06T10:00:00Z",
              finished_at: "2026-12-06T10:00:20Z",
              activity: null,
              detail: { downloaded_bytes: 2048, total_bytes: 2048 },
            },
            {
              id: "ing-merge",
              job_id: "job-v4b-dl",
              project_id: "proj-v4b-ing-dl",
              stage: "ingest",
              seq: 2,
              key: "ingest.merging",
              label: "Menggabungkan",
              part: null,
              total_parts: null,
              status: "done",
              started_at: "2026-12-06T10:00:20Z",
              finished_at: "2026-12-06T10:00:24Z",
              activity: null,
              detail: null,
            },
          ],
        },
      },
    };

    const audioPayload: ProjectSteps = {
      stages: {
        audio: {
          job_id: "job-v4b",
          eta_sec: null,
          steps: [
            {
              id: "aud-1",
              job_id: "job-v4b",
              project_id: "proj-v4b-audio",
              stage: "audio",
              seq: 1,
              key: "audio.extract",
              label: "Mengekstrak audio rentang 1 dari 2",
              part: 1,
              total_parts: 2,
              status: "cached",
              started_at: "2026-12-06T10:01:00Z",
              finished_at: "2026-12-06T10:01:00Z",
              activity: null,
              detail: null,
            },
            {
              id: "aud-2",
              job_id: "job-v4b",
              project_id: "proj-v4b-audio",
              stage: "audio",
              seq: 2,
              key: "audio.extract",
              label: "Mengekstrak audio rentang 2 dari 2",
              part: 2,
              total_parts: 2,
              status: "done",
              started_at: "2026-12-06T10:01:00Z",
              finished_at: "2026-12-06T10:01:08Z",
              activity: null,
              detail: null,
            },
            {
              id: "aud-sil",
              job_id: "job-v4b",
              project_id: "proj-v4b-audio",
              stage: "audio",
              seq: 3,
              key: "audio.silence",
              label: "Mendeteksi jeda hening",
              part: null,
              total_parts: null,
              status: "done",
              started_at: "2026-12-06T10:01:08Z",
              finished_at: "2026-12-06T10:01:11Z",
              activity: null,
              detail: null,
            },
          ],
        },
      },
    };

    const transcribePayload: ProjectSteps = {
      stages: {
        transcribe: {
          job_id: "job-v4b",
          eta_sec: 45,
          steps: [
            {
              id: "tr-load",
              job_id: "job-v4b",
              project_id: "proj-v4b-transcribe",
              stage: "transcribe",
              seq: 1,
              key: "transcribe.load",
              label: "Memuat model Whisper",
              part: null,
              total_parts: null,
              status: "done",
              started_at: "2026-12-06T10:02:00Z",
              finished_at: "2026-12-06T10:02:05Z",
              activity: null,
              detail: null,
            },
            {
              id: "tr-wh",
              job_id: "job-v4b",
              project_id: "proj-v4b-transcribe",
              stage: "transcribe",
              seq: 2,
              key: "transcribe.whisper",
              label: "Mentranskrip · menit 01:15 dari 02:30",
              part: null,
              total_parts: null,
              status: "running",
              started_at: "2026-12-06T10:02:05Z",
              finished_at: null,
              activity: null,
              detail: { progress: 0.5 },
            },
          ],
        },
      },
    };

    const translatePayload: ProjectSteps = {
      stages: {
        translate: {
          job_id: "job-v4b",
          eta_sec: null,
          steps: [
            {
              id: "tl-1",
              job_id: "job-v4b",
              project_id: "proj-v4b-translate",
              stage: "translate",
              seq: 1,
              key: "translate.batch",
              label: "Kelompok 1 dari 3",
              part: 1,
              total_parts: 3,
              status: "cached",
              started_at: "2026-12-06T10:03:00Z",
              finished_at: "2026-12-06T10:03:00Z",
              activity: null,
              detail: null,
            },
            {
              id: "tl-2",
              job_id: "job-v4b",
              project_id: "proj-v4b-translate",
              stage: "translate",
              seq: 2,
              key: "translate.batch",
              label: "Kelompok 2 dari 3",
              part: 2,
              total_parts: 3,
              status: "done",
              started_at: "2026-12-06T10:03:00Z",
              finished_at: "2026-12-06T10:03:10Z",
              activity: null,
              detail: null,
            },
            {
              id: "tl-3",
              job_id: "job-v4b",
              project_id: "proj-v4b-translate",
              stage: "translate",
              seq: 3,
              key: "translate.batch",
              label: "Kelompok 3 dari 3",
              part: 3,
              total_parts: 3,
              status: "failed",
              started_at: "2026-12-06T10:03:10Z",
              finished_at: "2026-12-06T10:03:14Z",
              activity: null,
              detail: { error: "1 kalimat gagal diterjemahkan" },
            },
          ],
        },
      },
    };

    const signalsLivePayload: ProjectSteps = {
      stages: {
        signals: {
          job_id: "job-v4b",
          eta_sec: null,
          steps: [
            {
              id: "sig-hm",
              job_id: "job-v4b",
              project_id: "proj-v4b-signals",
              stage: "signals",
              seq: 1,
              key: "signals.heatmap",
              label: "Membaca heatmap YouTube",
              part: null,
              total_parts: null,
              status: "done",
              started_at: "2026-12-06T10:04:00Z",
              finished_at: "2026-12-06T10:04:01Z",
              activity: null,
              detail: null,
            },
            {
              id: "sig-chat",
              job_id: "job-v4b",
              project_id: "proj-v4b-signals",
              stage: "signals",
              seq: 2,
              key: "signals.chat",
              label: "Membaca live chat",
              part: null,
              total_parts: null,
              status: "failed",
              started_at: "2026-12-06T10:04:01Z",
              finished_at: "2026-12-06T10:04:04Z",
              activity: null,
              detail: { error: "Live chat tidak tersedia" },
            },
            {
              id: "sig-aud",
              job_id: "job-v4b",
              project_id: "proj-v4b-signals",
              stage: "signals",
              seq: 3,
              key: "signals.audio",
              label: "Mencari puncak suara",
              part: null,
              total_parts: null,
              status: "done",
              started_at: "2026-12-06T10:04:04Z",
              finished_at: "2026-12-06T10:04:06Z",
              activity: null,
              detail: null,
            },
          ],
        },
      },
    };

    const signalsCachedPayload: ProjectSteps = {
      stages: {
        signals: {
          job_id: "job-v4b-cached",
          eta_sec: null,
          steps: [
            {
              id: "sig-cached",
              job_id: "job-v4b-cached",
              project_id: "proj-v4b-signals-cached",
              stage: "signals",
              seq: 1,
              key: "signals.cached",
              label: "Sinyal dari cache",
              part: null,
              total_parts: null,
              status: "cached",
              started_at: "2026-12-06T10:05:00Z",
              finished_at: "2026-12-06T10:05:00Z",
              activity: null,
              detail: null,
            },
          ],
        },
      },
    };

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.includes("proj-v4b-ing-range")) return jsonResponse(rangedIngestPayload);
      if (url.includes("proj-v4b-ing-dl")) return jsonResponse(singleIngestPayload);
      if (url.includes("proj-v4b-audio")) return jsonResponse(audioPayload);
      if (url.includes("proj-v4b-transcribe")) return jsonResponse(transcribePayload);
      if (url.includes("proj-v4b-translate")) return jsonResponse(translatePayload);
      if (url.includes("proj-v4b-signals-cached")) return jsonResponse(signalsCachedPayload);
      if (url.includes("proj-v4b-signals")) return jsonResponse(signalsLivePayload);
      return jsonResponse({ stages: {} });
    });

    // 1. Ingest (ranged: info + cached/done ranges behind toggle)
    const ingRange = renderPanel({ projectId: "proj-v4b-ing-range", stage: "ingest", live: false });
    expect(await within(ingRange.container).findByText("Mengambil info video")).toBeInTheDocument();
    expect(within(ingRange.container).getByText("Mengambil info video").closest("li")).toHaveTextContent("✓");
    expect(within(ingRange.container).getByText("Selesai: bagian 1–2 · rata-rata 12 dtk")).toBeInTheDocument();
    await user.click(within(ingRange.container).getByRole("button", { name: "Lihat per bagian" }));
    const range1Row = within(ingRange.container).getByText("Rentang 1 dari 2").closest("li")!;
    expect(range1Row).toHaveTextContent("=");
    expect(range1Row).toHaveTextContent("dari cache");
    expect(within(ingRange.container).getByText("Rentang 2 dari 2").closest("li")).toHaveTextContent("✓");
    expect(ingRange.container.textContent).not.toMatch(/\p{Extended_Pictographic}/u);
    ingRange.unmount();

    // 2. Ingest (downloading + merging)
    const ingSingle = renderPanel({ projectId: "proj-v4b-ing-dl", stage: "ingest", live: false });
    expect(await within(ingSingle.container).findByText("Mengunduh")).toBeInTheDocument();
    expect(within(ingSingle.container).getByText("Mengunduh").closest("li")).toHaveTextContent("✓");
    expect(within(ingSingle.container).getByText("Menggabungkan").closest("li")).toHaveTextContent("✓");
    expect(ingSingle.container.textContent).not.toMatch(/\p{Extended_Pictographic}/u);
    ingSingle.unmount();

    // 3. Audio (ranged extract + silence)
    const aud = renderPanel({ projectId: "proj-v4b-audio", stage: "audio", live: false });
    expect(await within(aud.container).findByText("Mendeteksi jeda hening")).toBeInTheDocument();
    expect(within(aud.container).getByText("Mendeteksi jeda hening").closest("li")).toHaveTextContent("✓");
    expect(within(aud.container).getByText("Selesai: bagian 1–2 · rata-rata 8 dtk")).toBeInTheDocument();
    await user.click(within(aud.container).getByRole("button", { name: "Lihat per bagian" }));
    const aud1Row = within(aud.container).getByText("Mengekstrak audio rentang 1 dari 2").closest("li")!;
    expect(aud1Row).toHaveTextContent("=");
    expect(aud1Row).toHaveTextContent("dari cache");
    expect(within(aud.container).getByText("Mengekstrak audio rentang 2 dari 2").closest("li")).toHaveTextContent("✓");
    expect(aud.container.textContent).not.toMatch(/\p{Extended_Pictographic}/u);
    aud.unmount();

    // 4. Transcribe (load done + running whisper minutes label)
    const tr = renderPanel({ projectId: "proj-v4b-transcribe", stage: "transcribe", live: true });
    expect(await within(tr.container).findByText("Mentranskrip · menit 01:15 dari 02:30")).toBeInTheDocument();
    expect(within(tr.container).getByText("Sedang berjalan").closest("li")).toHaveTextContent("●");
    expect(within(tr.container).getByText("Memuat model Whisper").closest("li")).toHaveTextContent("✓");
    expect(tr.container.textContent).not.toMatch(/\p{Extended_Pictographic}/u);
    tr.unmount();

    // 5. Translate (done summary + failed translate.batch surfaced immediately with error detail)
    const tl = renderPanel({ projectId: "proj-v4b-translate", stage: "translate", live: false });
    expect(await within(tl.container).findByText("Selesai: bagian 1–2 · rata-rata 10 dtk")).toBeInTheDocument();
    const failedBatchRow = within(tl.container).getByText("Kelompok 3 dari 3").closest("li")!;
    expect(failedBatchRow).toHaveTextContent("×");
    expect(failedBatchRow).toHaveTextContent("gagal");
    expect(within(failedBatchRow).getByText("1 kalimat gagal diterjemahkan")).toBeInTheDocument();
    await user.click(within(tl.container).getByRole("button", { name: "Lihat per bagian" }));
    expect(within(tl.container).getByText("Kelompok 1 dari 3").closest("li")).toHaveTextContent("=");
    expect(within(tl.container).getByText("Kelompok 2 dari 3").closest("li")).toHaveTextContent("✓");
    expect(within(tl.container).getAllByText("Kelompok 3 dari 3")).toHaveLength(1);
    expect(tl.container.textContent).not.toMatch(/\p{Extended_Pictographic}/u);
    tl.unmount();

    // 6. Signals (live/failed chat + cached signals)
    const sig = renderPanel({ projectId: "proj-v4b-signals", stage: "signals", live: false });
    expect(await within(sig.container).findByText("Membaca heatmap YouTube")).toBeInTheDocument();
    expect(within(sig.container).getByText("Membaca heatmap YouTube").closest("li")).toHaveTextContent("✓");
    const sigChatRow = within(sig.container).getByText("Membaca live chat").closest("li")!;
    expect(sigChatRow).toHaveTextContent("×");
    expect(sigChatRow).toHaveTextContent("gagal");
    expect(within(sigChatRow).getByText("Live chat tidak tersedia")).toBeInTheDocument();
    expect(within(sig.container).getByText("Mencari puncak suara").closest("li")).toHaveTextContent("✓");
    expect(sig.container.textContent).not.toMatch(/\p{Extended_Pictographic}/u);
    sig.unmount();

    const sigCached = renderPanel({ projectId: "proj-v4b-signals-cached", stage: "signals", live: false });
    expect(await within(sigCached.container).findByText("Sinyal dari cache")).toBeInTheDocument();
    const sigCachedRow = within(sigCached.container).getByText("Sinyal dari cache").closest("li")!;
    expect(sigCachedRow).toHaveTextContent("=");
    expect(sigCachedRow).toHaveTextContent("dari cache");
    expect(sigCached.container.textContent).not.toMatch(/\p{Extended_Pictographic}/u);
  });

  it("excludes prepare.proxy (including ranged parts) from prepare.clip summary and toggle list", async () => {
    const user = userEvent.setup();
    const preparePayload: ProjectSteps = {
      stages: {
        prepare: {
          job_id: "job-prep-proxy",
          eta_sec: null,
          steps: [
            {
              id: "pr-c1",
              job_id: "job-prep-proxy",
              project_id: "proj-prep",
              stage: "prepare",
              seq: 1,
              key: "prepare.clip",
              label: "Klip 1 dari 2",
              part: 1,
              total_parts: 2,
              status: "done",
              started_at: "2026-12-06T10:00:00Z",
              finished_at: "2026-12-06T10:00:06Z",
              activity: null,
              detail: null,
            },
            {
              id: "pr-c2",
              job_id: "job-prep-proxy",
              project_id: "proj-prep",
              stage: "prepare",
              seq: 2,
              key: "prepare.clip",
              label: "Klip 2 dari 2",
              part: 2,
              total_parts: 2,
              status: "done",
              started_at: "2026-12-06T10:00:06Z",
              finished_at: "2026-12-06T10:00:10Z",
              activity: null,
              detail: null,
            },
            {
              id: "pr-p1",
              job_id: "job-prep-proxy",
              project_id: "proj-prep",
              stage: "prepare",
              seq: 3,
              key: "prepare.proxy",
              label: "Membuat pratinjau rentang 1 dari 2",
              part: 1,
              total_parts: 2,
              status: "cached",
              started_at: "2026-12-06T10:00:10Z",
              finished_at: "2026-12-06T10:00:10Z",
              activity: null,
              detail: null,
            },
            {
              id: "pr-p2",
              job_id: "job-prep-proxy",
              project_id: "proj-prep",
              stage: "prepare",
              seq: 4,
              key: "prepare.proxy",
              label: "Membuat pratinjau rentang 2 dari 2",
              part: 2,
              total_parts: 2,
              status: "done",
              started_at: "2026-12-06T10:00:10Z",
              finished_at: "2026-12-06T10:00:40Z",
              activity: null,
              detail: null,
            },
          ],
        },
      },
    };

    vi.spyOn(globalThis, "fetch").mockImplementation(async () => jsonResponse(preparePayload));
    renderPanel({ projectId: "proj-prep", stage: "prepare", live: false });

    // Summary averages ONLY prepare.clip (6s + 4s => 5 dtk), NOT prepare.proxy (30s)
    expect(await screen.findByText("Selesai: bagian 1–2 · rata-rata 5 dtk")).toBeInTheDocument();
    expect(screen.getByText("Membuat pratinjau rentang 1 dari 2").closest("li")).toHaveTextContent("=");
    expect(screen.getByText("Membuat pratinjau rentang 2 dari 2").closest("li")).toHaveTextContent("✓");
    expect(screen.queryByText("Klip 1 dari 2")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Lihat per bagian" }));
    expect(screen.getByText("Klip 1 dari 2")).toBeInTheDocument();
    expect(screen.getByText("Klip 2 dari 2")).toBeInTheDocument();
    // Proxy rows appear once (in otherSteps), never duplicated inside the prepare.clip parts toggle
    expect(screen.getAllByText("Membuat pratinjau rentang 1 dari 2")).toHaveLength(1);
    expect(screen.getAllByText("Membuat pratinjau rentang 2 dari 2")).toHaveLength(1);
  });

  it("renders signals.none skipped step instead of empty-state message", async () => {
    const signalsSkippedPayload: ProjectSteps = {
      stages: {
        signals: {
          job_id: "job-sig-none",
          eta_sec: null,
          steps: [
            {
              id: "sn-1",
              job_id: "job-sig-none",
              project_id: "proj-sig-none",
              stage: "signals",
              seq: 1,
              key: "signals.none",
              label: "Tidak ada sinyal yang berlaku untuk video ini",
              part: null,
              total_parts: null,
              status: "skipped",
              started_at: "2026-12-06T10:00:00Z",
              finished_at: "2026-12-06T10:00:00Z",
              activity: null,
              detail: null,
            },
          ],
        },
      },
    };

    vi.spyOn(globalThis, "fetch").mockImplementation(async () => jsonResponse(signalsSkippedPayload));
    const { container } = renderPanel({ projectId: "proj-sig-none", stage: "signals", live: false });

    const row = (await screen.findByText("Tidak ada sinyal yang berlaku untuk video ini")).closest("li")!;
    expect(row).toHaveTextContent("–");
    expect(row).toHaveTextContent("dilewati");
    expect(screen.queryByText(/Belum ada catatan langkah/i)).not.toBeInTheDocument();
    expect(container.textContent).not.toMatch(/\p{Extended_Pictographic}/u);
  });
});
