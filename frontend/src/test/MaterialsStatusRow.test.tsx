import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { ClipCrossItem } from "../api/clips";
import { MaterialsStatusRow } from "../components/MaterialsStatusRow";
import { NO_COVER, NO_SOURCE_LABEL, soloGroup } from "./clipFixtures";

function makeClip(overrides: Partial<ClipCrossItem> = {}): ClipCrossItem {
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
    reason: "Alasan",
    pieces: [{ project_id: "proj-1", start: 0, end: 30 }],
    layout_segments: [],
    style_override: {},
    style: null,
    overlays: [],
    hook_text: "Hook awal",
    hook_options: ["Hook awal", "Opsi 2"],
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

function renderWithClient(ui: React.ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

describe("MaterialsStatusRow", () => {
  it("shows stale notice, running state, failed alert + Coba lagi, and rendering disabled state", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ ...makeClip(), materials_status: "running" }), {
        status: 202,
        headers: { "Content-Type": "application/json" },
      }),
    );

    const { rerender } = renderWithClient(
      <MaterialsStatusRow clip={makeClip({ materials_stale: true })} />,
    );
    expect(
      screen.getByText("Isi klip berubah sejak hook dan caption dibuat."),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Buat ulang hook dan caption" }),
    ).toBeEnabled();

    rerender(
      <QueryClientProvider client={new QueryClient()}>
        <MaterialsStatusRow clip={makeClip({ materials_status: "running" })} />
      </QueryClientProvider>,
    );
    expect(
      screen.getByText("Membuat ulang hook dan caption... (biasanya 2-5 menit)"),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Buat ulang hook dan caption" }),
    ).toBeDisabled();

    rerender(
      <QueryClientProvider client={new QueryClient()}>
        <MaterialsStatusRow
          clip={makeClip({
            materials_status: "failed",
            materials_error: "Ollama tidak tersedia.",
          })}
        />
      </QueryClientProvider>,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("Ollama tidak tersedia.");
    await user.click(screen.getByRole("button", { name: "Coba lagi" }));
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/clips/clip-1/materials",
      expect.objectContaining({ method: "POST" }),
    );

    rerender(
      <QueryClientProvider client={new QueryClient()}>
        <MaterialsStatusRow clip={makeClip({ status: "rendering" })} />
      </QueryClientProvider>,
    );
    expect(
      screen.getByRole("button", { name: "Buat ulang hook dan caption" }),
    ).toBeDisabled();
  });

  it("shows protected hook notice when running finishes with edited hook_text and new options", () => {
    const qc = new QueryClient();
    const { rerender } = render(
      <QueryClientProvider client={qc}>
        <MaterialsStatusRow
          clip={makeClip({
            materials_status: "running",
            edited_fields: ["hook_text"],
            hook_options: ["Lama 1", "Lama 2"],
          })}
        />
      </QueryClientProvider>,
    );

    rerender(
      <QueryClientProvider client={qc}>
        <MaterialsStatusRow
          clip={makeClip({
            materials_status: "idle",
            edited_fields: ["hook_text"],
            hook_options: ["Baru 1", "Baru 2"],
          })}
        />
      </QueryClientProvider>,
    );

    expect(
      screen.getByText("Hook kamu tetap dipakai; opsi AI baru tersedia."),
    ).toBeInTheDocument();
  });
});
