import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StageRatesSection } from "../components/StageRatesSection";

const MOCK_RATES_RESPONSE = {
  app_whisper_model: "small",
  app_moment_source: "ollama",
  app_max_clips: 8,
  rates: [
    { stage: "ingest", group: "utuh", model: null, sec_per_min: 4, fixed_sec: 0, samples: 5, source: "history" },
    { stage: "audio", group: "utuh", model: null, sec_per_min: 0.2, fixed_sec: 0, samples: 5, source: "history" },
    { stage: "transcribe", group: "utuh", model: "small", sec_per_min: 28, fixed_sec: 0, samples: 3, source: "history" },
    { stage: "transcribe", group: "utuh", model: "large-v3-turbo", sec_per_min: 78, fixed_sec: 0, samples: 1, source: "formula" },
    { stage: "moments", group: "utuh", model: null, sec_per_min: 84, fixed_sec: 0, samples: 5, source: "history" },
    { stage: "prepare", group: "utuh", model: null, sec_per_min: 27, fixed_sec: 0, samples: 5, source: "history" },
    { stage: "ingest", group: "potongan", model: null, sec_per_min: 39, fixed_sec: 0, samples: 3, source: "history" },
    { stage: "audio", group: "potongan", model: null, sec_per_min: 0.3, fixed_sec: 0, samples: 3, source: "history" },
    { stage: "transcribe", group: "potongan", model: "small", sec_per_min: 38, fixed_sec: 0, samples: 3, source: "history" },
    { stage: "transcribe", group: "potongan", model: "large-v3-turbo", sec_per_min: 78, fixed_sec: 0, samples: 0, source: "formula" },
    { stage: "moments", group: "potongan", model: null, sec_per_min: 337, fixed_sec: 0, samples: 3, source: "history" },
    { stage: "prepare", group: "potongan", model: null, sec_per_min: 33, fixed_sec: 0, samples: 3, source: "history" },
  ],
};

function renderSection() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <StageRatesSection />
    </QueryClientProvider>,
  );
}

describe("StageRatesSection", () => {
  const originalNotification = globalThis.Notification;

  beforeEach(() => {
    window.localStorage.clear();
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      status: 200,
      json: () => Promise.resolve(MOCK_RATES_RESPONSE),
      text: () => Promise.resolve(JSON.stringify(MOCK_RATES_RESPONSE)),
    } as Response);
    Object.defineProperty(globalThis, "Notification", {
      value: {
        permission: "default",
        requestPermission: vi.fn().mockResolvedValue("granted"),
      },
      configurable: true,
      writable: true,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (originalNotification === undefined) {
      delete (globalThis as { Notification?: unknown }).Notification;
    } else {
      Object.defineProperty(globalThis, "Notification", {
        value: originalNotification,
        configurable: true,
        writable: true,
      });
    }
  });

  it("menampilkan tabel dua kelompok dan baris per model", async () => {
    renderSection();
    await waitFor(() => expect(screen.getByText("Transkripsi small")).toBeInTheDocument());
    expect(screen.getByText("Transkripsi large-v3-turbo")).toBeInTheDocument();
    expect(screen.getByText("~84 dtk/menit · 5 proj")).toBeInTheDocument();
    expect(screen.getAllByText(/rumus/).length).toBeGreaterThan(0);
    expect(screen.getByText(/~72 menit/)).toBeInTheDocument();
  });

  it("mengubah menit memperbarui total", async () => {
    const user = userEvent.setup();
    renderSection();
    await waitFor(() => expect(screen.getByText("Transkripsi small")).toBeInTheDocument());

    const input = screen.getByLabelText(/perkiraan total untuk video/i);
    await user.clear(input);
    await user.type(input, "60");
    expect(screen.getByText(/~143 menit/)).toBeInTheDocument();
  });

  it("izin ditolak mengembalikan sakelar ke mati", async () => {
    const user = userEvent.setup();
    Object.defineProperty(globalThis, "Notification", {
      value: {
        permission: "default",
        requestPermission: vi.fn().mockResolvedValue("denied"),
      },
      configurable: true,
      writable: true,
    });

    renderSection();
    await waitFor(() => expect(screen.getByText("Transkripsi small")).toBeInTheDocument());

    const checkbox = screen.getByRole("checkbox", {
      name: /beri tahu saat project selesai atau gagal/i,
    });
    await user.click(checkbox);
    await waitFor(() =>
      expect(screen.getByText("Izin ditolak di browser; ubah di pengaturan situs")).toBeInTheDocument(),
    );
    expect(checkbox).not.toBeChecked();
  });

  it("tanpa Notification sakelar nonaktif", async () => {
    delete (globalThis as { Notification?: unknown }).Notification;
    renderSection();
    await waitFor(() => expect(screen.getByText("Transkripsi small")).toBeInTheDocument());

    const checkbox = screen.getByRole("checkbox", {
      name: /beri tahu saat project selesai atau gagal/i,
    });
    expect(checkbox).toBeDisabled();
    expect(screen.getByText("Browser ini tidak mendukung pemberitahuan")).toBeInTheDocument();
  });

  it("sakelar mati bila izin sudah dicabut walau tersimpan menyala", async () => {
    window.localStorage.setItem("kliplah.notify.enabled", "1");
    (globalThis.Notification as unknown as { permission: string }).permission = "denied";
    renderSection();
    await waitFor(() => expect(screen.getByText("Transkripsi small")).toBeInTheDocument());
    expect(
      screen.getByRole("checkbox", { name: /beri tahu saat project selesai atau gagal/i }),
    ).not.toBeChecked();
  });

  it("sakelar menyala bila tersimpan dan izin diberikan", async () => {
    window.localStorage.setItem("kliplah.notify.enabled", "1");
    (globalThis.Notification as unknown as { permission: string }).permission = "granted";
    renderSection();
    await waitFor(() => expect(screen.getByText("Transkripsi small")).toBeInTheDocument());
    expect(
      screen.getByRole("checkbox", { name: /beri tahu saat project selesai atau gagal/i }),
    ).toBeChecked();
  });

  it("section diberi nama dari judulnya", async () => {
    renderSection();
    expect(screen.getByRole("region", { name: "Durasi per Tahap" })).toBeInTheDocument();
  });

  it("baris ingest memuat catatan per menit video 1080p dan baris transcribe tidak", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      status: 200,
      json: () =>
        Promise.resolve({
          ...MOCK_RATES_RESPONSE,
          rates: MOCK_RATES_RESPONSE.rates.map((r) => ({
            ...r,
            per_height: r.stage === "ingest" || r.stage === "prepare" ? 1080 : null,
          })),
        }),
      text: () => Promise.resolve("{}"),
    } as Response);

    renderSection();
    await waitFor(() => expect(screen.getByText("Unduh & siapkan")).toBeInTheDocument());
    const ingestRow = screen.getByText("Unduh & siapkan").closest("tr")!;
    const transcribeRow = screen.getByText("Transkripsi small").closest("tr")!;
    expect(ingestRow).toHaveTextContent("per menit video 1080p");
    expect(transcribeRow).not.toHaveTextContent("per menit video 1080p");
  });
});
