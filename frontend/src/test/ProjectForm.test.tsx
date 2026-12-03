import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProjectForm } from "../components/ProjectForm";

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

const PROFILES_RESPONSE = {
  general: {
    key: "general",
    label: "Umum",
    min_sec: 20,
    max_sec: 75,
    default_layouts: ["9x16"],
    criteria: [],
    signals: [],
  },
  podcast: {
    key: "podcast",
    label: "Podcast & Wawancara",
    min_sec: 25,
    max_sec: 90,
    default_layouts: ["9x16"],
    criteria: [],
    signals: [],
  },
};

const LANGUAGES_RESPONSE = {
  languages: [
    { code: "id", name_id: "Indonesia", name_en: "Indonesian", whisper: true },
    { code: "en", name_id: "Inggris", name_en: "English", whisper: true },
  ],
  low_confidence_prob: 0.45,
};

const STYLES_RESPONSE = [
  {
    id: "tpl-default",
    name: "Editorial Klasik",
    is_default: true,
    style: {},
    created_at: "2026-11-30T00:00:00Z",
    updated_at: "2026-11-30T00:00:00Z",
  },
  {
    id: "tpl-bold",
    name: "Tegas Kuning",
    is_default: false,
    style: {},
    created_at: "2026-11-30T00:00:00Z",
    updated_at: "2026-11-30T00:00:00Z",
  },
];

const PROBE_RESPONSE = {
  title: "Diskusi Masa Depan AI Lokal",
  channel: "Kanal Teknologi",
  duration: 2712,
  chapters: [],
  has_heatmap: true,
  subtitles: {
    manual: ["en"],
    auto: ["id", "en"],
  },
  has_live_chat: false,
  transcript_source_auto: "youtube_auto",
  source_language_hint: "en",
  subtitle_plan: {
    source: "youtube_auto",
    language: "en",
    needs_translation: true,
  },
  translation_engine: "ollama",
  estimate: {
    process_minutes: 6.5,
    breakdown: { transcribe: 2, moments: 4.5 },
    disk_gb: 1.4,
  },
  warnings: ["Video berdurasi panjang; pertimbangkan mengisi rentang waktu."],
};

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function renderProjectForm() {
  const client = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
      },
    },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <ProjectForm />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("ProjectForm", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("defaults moment_source to ollama, enables api option, and toggles OLLAMA BELUM SIAP warning from /api/system/health", async () => {
    const user = userEvent.setup();

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/health")) {
        return jsonResponse({ ...HEALTHY_SYSTEM, ollama: false, ollama_model: false });
      }
      if (url.endsWith("/api/system/profiles")) {
        return jsonResponse(PROFILES_RESPONSE);
      }
      if (url.endsWith("/api/system/languages")) {
        return jsonResponse(LANGUAGES_RESPONSE);
      }
      if (url.endsWith("/api/styles")) {
        return jsonResponse(STYLES_RESPONSE);
      }
      if (url.endsWith("/api/system/ai-providers")) {
        return jsonResponse({
          providers: [
            { id: "gemini", label: "Gemini", configured: true, model: "gemini-2.5-flash", free_tier_note: "" },
            { id: "ollama", label: "Ollama", configured: true, model: "qwen2.5", free_tier_note: "" },
          ],
          routing: { moments: ["gemini", "ollama"], materials: ["gemini", "ollama"], translate: ["gemini", "ollama"] },
          paid_provider_enabled: false,
        });
      }
      return jsonResponse({}, 404);
    });

    renderProjectForm();

    // Peringatan /health muncul saat ollama: false dan moment_source === "ollama"
    expect(await screen.findByText("OLLAMA BELUM SIAP")).toBeInTheDocument();

    const ollamaRadio = screen.getByRole("radio", { name: /ollama lokal/i });
    const claudeRadio = screen.getByRole("radio", { name: /claude manual/i });
    const apiRadio = screen.getByRole("radio", { name: /penyedia api eksternal/i });

    expect(ollamaRadio).toBeChecked();
    expect(apiRadio).toBeEnabled();
    expect(screen.queryByText(/\(segera\)/i)).not.toBeInTheDocument();

    // Ganti ke claude_manual -> peringatan OLLAMA BELUM SIAP hilang
    await user.click(claudeRadio);
    expect(claudeRadio).toBeChecked();
    expect(screen.queryByText("OLLAMA BELUM SIAP")).not.toBeInTheDocument();

    // Hanya ada satu tombol .btn-signal
    const signalButtons = document.querySelectorAll(".btn-signal");
    expect(signalButtons).toHaveLength(1);
    expect(signalButtons[0]).toHaveTextContent(/mulai proses project/i);
  });

  it("shows Ollama fallback notice when moment_source is api and no external AI provider is configured", async () => {
    const user = userEvent.setup();

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/health")) {
        return jsonResponse(HEALTHY_SYSTEM);
      }
      if (url.endsWith("/api/system/profiles")) {
        return jsonResponse(PROFILES_RESPONSE);
      }
      if (url.endsWith("/api/system/languages")) {
        return jsonResponse(LANGUAGES_RESPONSE);
      }
      if (url.endsWith("/api/styles")) {
        return jsonResponse(STYLES_RESPONSE);
      }
      if (url.endsWith("/api/system/ai-providers")) {
        return jsonResponse({
          providers: [
            { id: "gemini", label: "Gemini", configured: false, model: "gemini-2.5-flash", free_tier_note: "" },
            { id: "groq", label: "Groq", configured: false, model: "llama-3.3-70b", free_tier_note: "" },
            { id: "openrouter", label: "OpenRouter", configured: false, model: "deepseek", free_tier_note: "" },
            { id: "ollama", label: "Ollama", configured: true, model: "qwen2.5", free_tier_note: "" },
          ],
          routing: { moments: ["gemini", "ollama"], materials: ["gemini", "ollama"], translate: ["gemini", "ollama"] },
          paid_provider_enabled: false,
        });
      }
      return jsonResponse({}, 404);
    });

    renderProjectForm();

    const apiRadio = await screen.findByRole("radio", { name: /penyedia api eksternal/i });
    expect(apiRadio).toBeEnabled();
    await user.click(apiRadio);

    expect(
      await screen.findByText(
        "Belum ada penyedia API eksternal terkonfigurasi di .env — sistem akan langsung memakai cadangan lokal Ollama.",
      ),
    ).toBeInTheDocument();
  });

  it("probes YouTube URL via POST /api/projects/probe and renders ProbePanel details and warnings", async () => {
    const user = userEvent.setup();

    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/health")) {
        return jsonResponse(HEALTHY_SYSTEM);
      }
      if (url.endsWith("/api/system/profiles")) {
        return jsonResponse(PROFILES_RESPONSE);
      }
      if (url.endsWith("/api/system/languages")) {
        return jsonResponse(LANGUAGES_RESPONSE);
      }
      if (url.endsWith("/api/styles")) {
        return jsonResponse(STYLES_RESPONSE);
      }
      if (url.endsWith("/api/projects/probe") && init?.method === "POST") {
        return jsonResponse(PROBE_RESPONSE);
      }
      return jsonResponse({}, 404);
    });

    renderProjectForm();

    const urlInput = screen.getByLabelText(/url youtube/i);
    await user.type(urlInput, "https://www.youtube.com/watch?v=test123");

    const probeBtn = screen.getByRole("button", { name: /cek video/i });
    await user.click(probeBtn);

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/projects/probe",
        expect.objectContaining({ method: "POST" }),
      );
    });

    expect(await screen.findByText("Diskusi Masa Depan AI Lokal")).toBeInTheDocument();
    expect(screen.getByText(/Kanal Teknologi/i)).toBeInTheDocument();
    expect(screen.getByText("45:12")).toBeInTheDocument();
    expect(screen.getByText(/6\.5 menit/i)).toBeInTheDocument();
    expect(screen.getByText(/1\.4 GB/i)).toBeInTheDocument();
    expect(
      screen.getByText(/Video berdurasi panjang; pertimbangkan mengisi rentang waktu\./i),
    ).toBeInTheDocument();
  });

  it("submits YouTube JSON payload with parsed ranges and resets form, and submits local upload as FormData", async () => {
    const user = userEvent.setup();
    let capturedJsonBody: Record<string, unknown> | null = null;
    let capturedFormData: FormData | null = null;

    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/health")) {
        return jsonResponse(HEALTHY_SYSTEM);
      }
      if (url.endsWith("/api/system/profiles")) {
        return jsonResponse(PROFILES_RESPONSE);
      }
      if (url.endsWith("/api/system/languages")) {
        return jsonResponse(LANGUAGES_RESPONSE);
      }
      if (url.endsWith("/api/styles")) {
        return jsonResponse(STYLES_RESPONSE);
      }
      if (url.endsWith("/api/projects") && init?.method === "POST") {
        capturedJsonBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return jsonResponse({ project: { id: "proj-new" }, job: { id: "job-new" } }, 201);
      }
      if (url.endsWith("/api/projects/upload") && init?.method === "POST") {
        capturedFormData = init.body as FormData;
        return jsonResponse({ project: { id: "proj-up" }, job: { id: "job-up" } }, 201);
      }
      return jsonResponse({}, 404);
    });

    renderProjectForm();

    // Tunggu template gaya default termuat
    await waitFor(() => {
      expect(screen.getByRole("option", { name: /editorial klasik/i })).toBeInTheDocument();
    });

    await user.type(screen.getByLabelText(/url youtube/i), "https://www.youtube.com/watch?v=abc");
    await user.type(screen.getByLabelText(/cari apa\?/i), "Bahasan AI lokal");
    await user.selectOptions(screen.getByLabelText(/jenis konten/i), "podcast");

    // Tambah rentang
    await user.click(screen.getByRole("button", { name: /\+ tambah rentang/i }));
    const startInputs = screen.getAllByLabelText(/mulai/i);
    const endInputs = screen.getAllByLabelText(/selesai/i);
    await user.type(startInputs[0], "00:05:00");
    await user.type(endInputs[0], "00:15:00");

    await user.click(screen.getByRole("button", { name: /mulai proses project/i }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/projects",
        expect.objectContaining({ method: "POST" }),
      );
    });

    expect(capturedJsonBody).toMatchObject({
      url: "https://www.youtube.com/watch?v=abc",
      content_type: "podcast",
      focus_prompt: "Bahasan AI lokal",
      source_language: null,
      target_language: "id",
      transcript_source: "auto",
      moment_source: "ollama",
      style_template_id: "tpl-default",
      ranges: [[300, 900]],
    });

    expect(await screen.findByText(/project ditambahkan ke antrean\./i)).toBeInTheDocument();
    expect(screen.getByLabelText(/url youtube/i)).toHaveValue("");

    // Beralih ke Unggah file lokal dan kirim FormData
    await user.click(screen.getByRole("radio", { name: /unggah file lokal/i }));
    expect(screen.getByText(/rentang waktu hanya untuk link youtube\./i)).toBeInTheDocument();

    const file = new File(["video-bytes"], "wawancara.mp4", { type: "video/mp4" });
    const fileInput = screen.getByLabelText(/file video lokal/i);
    await user.upload(fileInput, file);

    await user.click(screen.getByRole("button", { name: /mulai proses project/i }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/projects/upload",
        expect.objectContaining({ method: "POST" }),
      );
    });

    expect(capturedFormData).toBeInstanceOf(FormData);
    expect(capturedFormData!.get("file")).toBeInstanceOf(File);
    expect((capturedFormData!.get("file") as File).name).toBe("wawancara.mp4");
    expect(capturedFormData!.get("target_language")).toBe("id");
    expect(capturedFormData!.get("moment_source")).toBe("ollama");
    expect(capturedFormData!.get("ranges")).toBeNull();
  });

  it("shows Indonesian local validation errors and API 400/422 errors", async () => {
    const user = userEvent.setup();

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/health")) {
        return jsonResponse(HEALTHY_SYSTEM);
      }
      if (url.endsWith("/api/system/profiles")) {
        return jsonResponse(PROFILES_RESPONSE);
      }
      if (url.endsWith("/api/system/languages")) {
        return jsonResponse(LANGUAGES_RESPONSE);
      }
      if (url.endsWith("/api/styles")) {
        return jsonResponse(STYLES_RESPONSE);
      }
      if (url.endsWith("/api/projects") && init?.method === "POST") {
        return jsonResponse(
          {
            error: {
              code: "VALIDATION_ERROR",
              message: "URL YouTube tidak dikenali oleh server.",
            },
          },
          422,
        );
      }
      return jsonResponse({}, 404);
    });

    renderProjectForm();

    // 1. URL kosong
    await user.click(screen.getByRole("button", { name: /mulai proses project/i }));
    expect(await screen.findByText(/masukkan link youtube terlebih dahulu/i)).toBeInTheDocument();

    // 2. Rentang terbalik
    await user.type(screen.getByLabelText(/url youtube/i), "https://www.youtube.com/watch?v=abc");
    await user.click(screen.getByRole("button", { name: /\+ tambah rentang/i }));
    await user.type(screen.getByLabelText(/mulai/i), "00:20:00");
    await user.type(screen.getByLabelText(/selesai/i), "00:10:00");
    await user.click(screen.getByRole("button", { name: /mulai proses project/i }));
    expect(
      await screen.findByText(/waktu selesai harus lebih besar dari waktu mulai\./i),
    ).toBeInTheDocument();

    // Hapus baris rentang agar lanjut cek max_clip_sec < min_clip_sec
    await user.click(within(document.body).getByRole("button", { name: /^hapus$/i }));

    // 3. max_clip_sec < min_clip_sec
    await user.type(screen.getByLabelText(/durasi minimal klip/i), "60");
    await user.type(screen.getByLabelText(/durasi maksimal klip/i), "30");
    await user.click(screen.getByRole("button", { name: /mulai proses project/i }));
    expect(
      await screen.findByText(/durasi maksimal klip harus lebih besar atau sama dengan durasi minimal/i),
    ).toBeInTheDocument();

    // Perbaiki durasi lalu kirim -> API 422 error tampil
    await user.clear(screen.getByLabelText(/durasi maksimal klip/i));
    await user.type(screen.getByLabelText(/durasi maksimal klip/i), "90");
    await user.click(screen.getByRole("button", { name: /mulai proses project/i }));
    expect(
      await screen.findByText(/url youtube tidak dikenali oleh server\./i),
    ).toBeInTheDocument();

    // 4. Upload tanpa file
    await user.click(screen.getByRole("radio", { name: /unggah file lokal/i }));
    await user.click(screen.getByRole("button", { name: /mulai proses project/i }));
    expect(
      await screen.findByText(/pilih file video lokal terlebih dahulu\./i),
    ).toBeInTheDocument();
  });
});
