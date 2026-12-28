import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppRoutes } from "../App";
import { NoticeProvider } from "../components/notice/NoticeProvider";
import { capsule, queryCapsule } from "./noticeHarness";

const HEALTHY_SYSTEM = {
  ffmpeg: true,
  ffmpeg_has_libass: true,
  ollama: true,
  ollama_model: true,
  whisper_model: "large-v3-turbo",
  whisper_model_cached: true,
  disk_free_gb: 24.5,
  data_dir: "C:/kliplah-data",
  db: true,
};

const DEFAULT_SETTINGS = {
  moment_source: "claude_manual",
  max_clips: 5,
  content_type: "general",
  cookies_browser: "chrome",
  encode_threads: 4,
  range_max_height: 720,
  default_download_height: 1080,
  whisper_model: "large-v3-turbo",
};

const DEFAULT_AI_PROVIDERS = {
  providers: [
    {
      id: "gemini" as const,
      label: "Google Gemini",
      configured: true,
      model: "gemini-2.5-flash",
      free_tier_note: "Gratis 15 RPM / 1M token per menit",
    },
    {
      id: "groq" as const,
      label: "Groq",
      configured: false,
      model: "openai/gpt-oss-120b",
      free_tier_note: "gpt-oss-120b · 8K token/menit, 200K/hari · hanya tugas ringkas",
    },
    {
      id: "openrouter" as const,
      label: "OpenRouter",
      configured: true,
      model: "meta-llama/llama-3.3-70b-instruct:free",
      free_tier_note: "Model gratis berbatas kuota harian",
    },
    {
      id: "paid" as const,
      label: "Penyedia Berbayar Opsional",
      configured: false,
      model: "gpt-4.1-mini",
      free_tier_note: "Aktif hanya jika diizinkan di ujung rantai",
    },
    {
      id: "ollama" as const,
      label: "Ollama Lokal",
      configured: true,
      model: "qwen2.5:7b",
      free_tier_note: "Berjalan lokal tanpa kuota eksternal",
    },
  ],
  routing: {
    moments: ["gemini", "openrouter", "ollama"],
    materials: ["groq", "gemini", "openrouter", "ollama"],
    translate: ["groq", "gemini", "openrouter", "ollama"],
  },
  paid_provider_enabled: false,
};

const DEFAULT_PLATFORM_LIMITS = {
  tiktok: {
    max_sec: 60,
    estimated: true,
    note: "Batas durasi aman untuk akun standar",
  },
  reels: {
    max_sec: 90,
    estimated: false,
    note: "Batas Reels standar",
  },
  shorts: {
    max_sec: 180,
    estimated: true,
    note: "YouTube Shorts mendukung hingga 3 menit",
  },
};

const DEFAULT_RENDER_QUEUE = {
  paused: false,
  queued_count: 0,
  running_count: 0,
  ready_count: 1,
  running_clip_id: null,
  avg_render_sec: null,
  sample_count: 0,
  fallback_min_sec: 14,
  fallback_max_sec: 70,
};

const DEFAULT_PROFILES = {
  general: { key: "general", label: "Umum", min_sec: 15, max_sec: 90, default_layouts: [], criteria: [], signals: [] },
  podcast: { key: "podcast", label: "Podcast", min_sec: 20, max_sec: 90, default_layouts: [], criteria: [], signals: [] },
};

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function createTestQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
}

function renderSettingsPage() {
  const queryClient = createTestQueryClient();
  return render(
    <QueryClientProvider client={queryClient}>
      <NoticeProvider>
        <MemoryRouter initialEntries={["/pengaturan"]}>
          <AppRoutes />
        </MemoryRouter>
      </NoticeProvider>
    </QueryClientProvider>,
  );
}

function setupDefaultFetchMock(overrides?: {
  health?: Record<string, unknown>;
  onPutSettings?: (body: unknown) => Response | Promise<Response>;
  onPutAiProviders?: (body: unknown) => Response | Promise<Response>;
  onPutPlatformLimits?: (body: unknown) => Response | Promise<Response>;
}) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
    const method = (init?.method ?? "GET").toUpperCase();

    if (url.endsWith("/api/system/health")) {
      return jsonResponse(overrides?.health ?? HEALTHY_SYSTEM);
    }
    if (url.endsWith("/api/system/render-queue")) {
      return jsonResponse(DEFAULT_RENDER_QUEUE);
    }
    if (url.endsWith("/api/system/profiles")) {
      return jsonResponse(DEFAULT_PROFILES);
    }
    if (url.endsWith("/api/system/settings") && method === "GET") {
      return jsonResponse(DEFAULT_SETTINGS);
    }
    if (url.endsWith("/api/system/settings") && method === "PUT") {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      if (overrides?.onPutSettings) {
        return overrides.onPutSettings(body);
      }
      return jsonResponse({ ...DEFAULT_SETTINGS, ...body });
    }
    if (url.endsWith("/api/system/ai-providers") && method === "GET") {
      return jsonResponse(DEFAULT_AI_PROVIDERS);
    }
    if (url.endsWith("/api/system/ai-providers") && method === "PUT") {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      if (overrides?.onPutAiProviders) {
        return overrides.onPutAiProviders(body);
      }
      return jsonResponse({
        ...DEFAULT_AI_PROVIDERS,
        routing: {
          moments: body.moments ?? DEFAULT_AI_PROVIDERS.routing.moments,
          materials: body.materials ?? DEFAULT_AI_PROVIDERS.routing.materials,
          translate: body.translate ?? DEFAULT_AI_PROVIDERS.routing.translate,
        },
        paid_provider_enabled:
          typeof body.paid_provider_enabled === "boolean"
            ? body.paid_provider_enabled
            : DEFAULT_AI_PROVIDERS.paid_provider_enabled,
      });
    }
    if (url.endsWith("/api/system/platform-limits") && method === "GET") {
      return jsonResponse(DEFAULT_PLATFORM_LIMITS);
    }
    if (url.endsWith("/api/system/platform-limits") && method === "PUT") {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      if (overrides?.onPutPlatformLimits) {
        return overrides.onPutPlatformLimits(body);
      }
      return jsonResponse({
        tiktok: body.tiktok ?? DEFAULT_PLATFORM_LIMITS.tiktok,
        reels: body.reels ?? DEFAULT_PLATFORM_LIMITS.reels,
        shorts: body.shorts ?? DEFAULT_PLATFORM_LIMITS.shorts,
      });
    }

    return jsonResponse({ error: { code: "NOT_FOUND", message: "Tidak ditemukan" } }, 404);
  });
}

describe("SettingsPage (/pengaturan)", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("loads settings, ai-providers, and platform-limits and renders all 3 sections without decorative numbers or API key inputs", async () => {
    setupDefaultFetchMock();
    renderSettingsPage();

    expect(await screen.findByRole("heading", { name: "Pengaturan" })).toBeInTheDocument();

    const sectionHeadings = await Promise.all([
      screen.findByRole("heading", { name: "Pengaturan Pipeline & Antrean Render" }),
      screen.findByRole("heading", { name: "Penyedia AI & Rantai Tugas" }),
      screen.findByRole("heading", { name: "Batas Durasi per Platform" }),
    ]);

    for (const heading of sectionHeadings) {
      expect(heading.textContent).not.toMatch(/^\s*(0?\d+[.)]|\d+\s)/);
    }

    // Provider status rows & notes
    expect(screen.getAllByText("Google Gemini").length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("Groq").length).toBeGreaterThanOrEqual(1);
    expect(
      screen.getByText("gpt-oss-120b · 8K token/menit, 200K/hari · hanya tugas ringkas"),
    ).toBeInTheDocument();
    expect(screen.getAllByText("TERKONFIGURASI DI .ENV").length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("BELUM DIATUR").length).toBeGreaterThanOrEqual(1);

    // Zero API key inputs anywhere in the DOM
    const allInputs = Array.from(document.querySelectorAll("input"));
    for (const input of allInputs) {
      const typeAttr = (input.getAttribute("type") ?? "text").toLowerCase();
      expect(typeAttr).not.toBe("password");
      const nameAndLabel = `${input.getAttribute("name") ?? ""} ${input.getAttribute("id") ?? ""} ${input.getAttribute("placeholder") ?? ""}`.toLowerCase();
      expect(nameAndLabel).not.toMatch(/api[_-]?key|secret|token/);
    }

    // Platform limits table
    expect(screen.getByText("TikTok")).toBeInTheDocument();
    expect(screen.getByText("Instagram Reels")).toBeInTheDocument();
    expect(screen.getByText("YouTube Shorts")).toBeInTheDocument();
    expect(screen.getAllByText("perkiraan, cek ulang").length).toBe(2);
    expect(screen.getByText("terverifikasi")).toBeInTheDocument();

    // Only one primary .btn-signal button
    const signalButtons = document.querySelectorAll("button.btn-signal");
    expect(signalButtons).toHaveLength(1);
    expect(signalButtons[0]).toHaveTextContent("Simpan pengaturan");
  });

  it("edits platform limit (TikTok 60 -> 90) and saves via PUT /api/system/platform-limits with success notice", async () => {
    const user = userEvent.setup();
    let capturedBody: unknown = null;
    const fetchSpy = setupDefaultFetchMock({
      onPutPlatformLimits: (body) => {
        capturedBody = body;
        return jsonResponse({
          ...DEFAULT_PLATFORM_LIMITS,
          tiktok: {
            ...DEFAULT_PLATFORM_LIMITS.tiktok,
            ...(body as { tiktok?: Record<string, unknown> }).tiktok,
          },
        });
      },
    });

    renderSettingsPage();
    await screen.findByRole("heading", { name: "Batas Durasi per Platform" });

    const tiktokInput = screen.getByLabelText("Batas detik TikTok");
    await user.clear(tiktokInput);
    await user.type(tiktokInput, "90");

    await user.click(screen.getByRole("button", { name: "Simpan pengaturan" }));

    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith(
        "/api/system/platform-limits",
        expect.objectContaining({ method: "PUT" }),
      );
    });

    expect(capturedBody).toEqual(
      expect.objectContaining({
        tiktok: expect.objectContaining({
          max_sec: 90,
        }),
      }),
    );

    await waitFor(() => expect(capsule()).toHaveTextContent("Pengaturan tersimpan."));
  });

  it("toggles paid_provider_enabled and reorders routing, then calls PUT /api/system/ai-providers", async () => {
    const user = userEvent.setup();
    let capturedBody: unknown = null;
    const fetchSpy = setupDefaultFetchMock({
      onPutAiProviders: (body) => {
        capturedBody = body;
        return jsonResponse({
          ...DEFAULT_AI_PROVIDERS,
          routing: {
            moments: (body as { moments?: string[] }).moments ?? DEFAULT_AI_PROVIDERS.routing.moments,
            materials:
              (body as { materials?: string[] }).materials ?? DEFAULT_AI_PROVIDERS.routing.materials,
            translate:
              (body as { translate?: string[] }).translate ?? DEFAULT_AI_PROVIDERS.routing.translate,
          },
          paid_provider_enabled: Boolean(
            (body as { paid_provider_enabled?: boolean }).paid_provider_enabled,
          ),
        });
      },
    });

    renderSettingsPage();
    await screen.findByRole("heading", { name: "Penyedia AI & Rantai Tugas" });

    const paidCheckbox = screen.getByLabelText(
      "Aktifkan penyedia berbayar opsional di ujung rantai (sebelum Ollama)",
    );
    await user.click(paidCheckbox);

    const momentsRoutingGroup = screen.getByRole("region", { name: "Rantai tugas Deteksi Momen" });
    const firstDraggable = within(momentsRoutingGroup)
      .getByText("Google Gemini")
      .closest("[draggable='true']");
    expect(firstDraggable).not.toBeNull();
    fireEvent.keyDown(firstDraggable!, { key: "ArrowDown" });

    await user.click(screen.getByRole("button", { name: "Simpan pengaturan" }));

    await waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledWith(
        "/api/system/ai-providers",
        expect.objectContaining({ method: "PUT" }),
      );
    });

    expect(capturedBody).toEqual(
      expect.objectContaining({
        paid_provider_enabled: true,
        moments: ["openrouter", "gemini", "ollama"],
      }),
    );

    await waitFor(() => expect(capsule()).toHaveTextContent("Pengaturan tersimpan."));
  });

  it("displays Indonesian error message in StatusNotice when backend returns 422", async () => {
    const user = userEvent.setup();
    setupDefaultFetchMock({
      onPutAiProviders: () =>
        jsonResponse(
          {
            error: {
              code: "VALIDATION_ERROR",
              message: "Groq tidak diperbolehkan pada rantai tugas moments.",
            },
          },
          422,
        ),
    });

    renderSettingsPage();
    await screen.findByRole("heading", { name: "Penyedia AI & Rantai Tugas" });

    const paidCheckbox = screen.getByLabelText(
      "Aktifkan penyedia berbayar opsional di ujung rantai (sebelum Ollama)",
    );
    await user.click(paidCheckbox);
    await user.click(screen.getByRole("button", { name: "Simpan pengaturan" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Groq tidak diperbolehkan pada rantai tugas moments.");
  });

  it("a failed save shows a page alert that stays", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      setupDefaultFetchMock({
        onPutPlatformLimits: () => jsonResponse({ error: { code: "DB_ERR", message: "Basis data sibuk." } }, 500),
      });
      renderSettingsPage();
      await screen.findByRole("heading", { name: "Batas Durasi per Platform" });
      const input = screen.getByLabelText("Batas detik YouTube Shorts");
      await user.clear(input);
      await user.type(input, "75");
      await user.click(screen.getByRole("button", { name: "Simpan batas durasi" }));
      expect(await screen.findByRole("alert")).toHaveTextContent("Basis data sibuk.");
      expect(queryCapsule()).toBeNull();
      act(() => {
        vi.advanceTimersByTime(10000);
      });
      expect(screen.getByRole("alert")).toHaveTextContent("Basis data sibuk.");
    } finally {
      vi.useRealTimers();
    }
  });

  it("updates YouTube Shorts limit from 60 to 75 via Simpan batas durasi and reports in the capsule", async () => {
    const user = userEvent.setup();
    let capturedBody: Record<string, unknown> | null = null;
    let currentLimits = { ...DEFAULT_PLATFORM_LIMITS };
    setupDefaultFetchMock({
      onPutPlatformLimits: (rawBody) => {
        const body = rawBody as Record<string, unknown>;
        capturedBody = body;
        currentLimits = {
          tiktok: (body.tiktok as typeof DEFAULT_PLATFORM_LIMITS.tiktok) ?? currentLimits.tiktok,
          reels: (body.reels as typeof DEFAULT_PLATFORM_LIMITS.reels) ?? currentLimits.reels,
          shorts: (body.shorts as typeof DEFAULT_PLATFORM_LIMITS.shorts) ?? currentLimits.shorts,
        };
        return jsonResponse(currentLimits);
      },
    });
    const baseFetch = vi.mocked(globalThis.fetch);
    const wrappedImpl = baseFetch.getMockImplementation()!;
    baseFetch.mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.endsWith("/api/system/platform-limits") && method === "GET") {
        return jsonResponse(currentLimits);
      }
      return wrappedImpl(input, init);
    });

    renderSettingsPage();
    await screen.findByRole("heading", { name: "Batas Durasi per Platform" });

    const shortsInput = screen.getByLabelText("Batas detik YouTube Shorts") as HTMLInputElement;
    await user.clear(shortsInput);
    await user.type(shortsInput, "75");

    await user.click(screen.getByRole("button", { name: "Simpan batas durasi" }));

    await waitFor(() => {
      expect(capturedBody).toEqual(
        expect.objectContaining({
          shorts: expect.objectContaining({ max_sec: 75 }),
        }),
      );
    });

    await waitFor(() => expect(capsule()).toHaveTextContent("Batas durasi platform tersimpan."));
    expect(await screen.findByText("75 detik")).toBeInTheDocument();
  });

  it("supports drag-and-drop reordering on AI routing chains and custom dropdown selection", async () => {
    const user = userEvent.setup();
    let capturedRouting: Record<string, unknown> | null = null;
    setupDefaultFetchMock({
      onPutAiProviders: (rawBody) => {
        const body = rawBody as Record<string, unknown>;
        capturedRouting = body;
        return jsonResponse({
          ...DEFAULT_AI_PROVIDERS,
          routing: {
            moments: body.moments ?? DEFAULT_AI_PROVIDERS.routing.moments,
            materials: body.materials ?? DEFAULT_AI_PROVIDERS.routing.materials,
            translate: body.translate ?? DEFAULT_AI_PROVIDERS.routing.translate,
          },
        });
      },
    });

    renderSettingsPage();
    await screen.findByRole("heading", { name: "Penyedia AI & Rantai Tugas" });

    // Custom dropdown selection for moment_source
    const dropdownTrigger = screen.getByRole("button", { name: "Sumber deteksi momen" });
    await user.click(dropdownTrigger);
    const listbox = screen.getByRole("listbox", { name: "Sumber deteksi momen" });
    await user.click(within(listbox).getByRole("option", { name: /Ollama Lokal/i }));
    expect(dropdownTrigger).toHaveTextContent("Ollama Lokal");

    // Drag & drop reorder on Deteksi Momen (Google Gemini <-> OpenRouter)
    const momentsSection = screen.getByRole("region", { name: "Rantai tugas Deteksi Momen" });
    const geminiRow = within(momentsSection).getByText("Google Gemini").closest("[draggable='true']");
    const openRouterRow = within(momentsSection).getByText("OpenRouter").closest("[draggable='true']");
    expect(geminiRow).not.toBeNull();
    expect(openRouterRow).not.toBeNull();

    const dataTransfer = {
      effectAllowed: "move",
      dropEffect: "move",
      setData: vi.fn(),
      getData: vi.fn(() => "moments:0"),
    };
    fireEvent.dragStart(geminiRow!, { dataTransfer });
    fireEvent.dragOver(openRouterRow!, { dataTransfer });
    fireEvent.drop(openRouterRow!, { dataTransfer });
    fireEvent.dragEnd(geminiRow!, { dataTransfer });

    await user.click(screen.getByRole("button", { name: "Simpan pengaturan" }));

    await waitFor(() => {
      expect(capturedRouting).toEqual(
        expect.objectContaining({
          moments: ["openrouter", "gemini", "ollama"],
        }),
      );
    });
  });

  it("menampilkan pilihan model transkrip dengan tiga opsi", async () => {
    const user = userEvent.setup();
    setupDefaultFetchMock();
    renderSettingsPage();

    const trigger = await screen.findByRole("button", { name: "Model transkrip (Whisper)" });
    await user.click(trigger);
    const listbox = screen.getByRole("listbox", { name: "Model transkrip (Whisper)" });
    expect(within(listbox).getByRole("option", { name: "Cepat (small), kurang akurat" })).toBeInTheDocument();
    expect(within(listbox).getByRole("option", { name: "Sedang (medium)" })).toBeInTheDocument();
    expect(
      within(listbox).getByRole("option", { name: /Akurat \(large-v3-turbo\), sekitar 1,1x durasi video/ }),
    ).toBeInTheDocument();
    expect(screen.getByText("Berlaku untuk project baru.")).toBeInTheDocument();
    expect(screen.getByText("Sudah diunduh")).toBeInTheDocument();
  });

  it("menyimpan whisper_model yang dipilih", async () => {
    const user = userEvent.setup();
    let capturedBody: Record<string, unknown> | null = null;
    setupDefaultFetchMock({
      onPutSettings: (body) => {
        capturedBody = body as Record<string, unknown>;
        return jsonResponse({ ...DEFAULT_SETTINGS, ...(body as Record<string, unknown>) });
      },
    });
    renderSettingsPage();

    const trigger = await screen.findByRole("button", { name: "Model transkrip (Whisper)" });
    await user.click(trigger);
    const listbox = screen.getByRole("listbox", { name: "Model transkrip (Whisper)" });
    await user.click(within(listbox).getByRole("option", { name: "Cepat (small), kurang akurat" }));

    await user.click(screen.getByRole("button", { name: "Simpan pengaturan" }));

    await waitFor(() => {
      expect(capturedBody).toEqual(expect.objectContaining({ whisper_model: "small" }));
    });
  });

  it("menampilkan status belum diunduh", async () => {
    setupDefaultFetchMock({
      health: { ...HEALTHY_SYSTEM, whisper_model: "large-v3-turbo", whisper_model_cached: false },
    });
    renderSettingsPage();
    expect(await screen.findByText("Belum diunduh, sekitar 1,6 GB saat pertama dipakai")).toBeInTheDocument();
  });

  it("dropdown Resolusi unduhan bawaan menggantikan Tinggi maksimum segmen dan menyimpan default_download_height", async () => {
    const user = userEvent.setup();
    let capturedBody: Record<string, unknown> | null = null;
    setupDefaultFetchMock({
      onPutSettings: (body) => {
        capturedBody = body as Record<string, unknown>;
        return jsonResponse({ ...DEFAULT_SETTINGS, ...(body as Record<string, unknown>) });
      },
    });
    renderSettingsPage();

    const trigger = await screen.findByRole("button", { name: "Resolusi unduhan bawaan" });
    expect(trigger).toHaveTextContent("1080p");
    expect(screen.queryByLabelText(/Tinggi maksimum segmen/i)).not.toBeInTheDocument();

    await user.click(trigger);
    const listbox = screen.getByRole("listbox", { name: "Resolusi unduhan bawaan" });
    await user.click(within(listbox).getByRole("option", { name: "1440p" }));

    await user.click(screen.getByRole("button", { name: "Simpan pengaturan" }));

    await waitFor(() => {
      expect(capturedBody).toEqual(expect.objectContaining({ default_download_height: 1440 }));
    });
    expect(capturedBody).not.toHaveProperty("range_max_height");
  });
});
