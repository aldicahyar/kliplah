import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProjectForm } from "../components/ProjectForm";
import { NoticeProvider } from "../components/notice/NoticeProvider";
import { capsule } from "./noticeHarness";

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
      <NoticeProvider>
        <MemoryRouter>
          <ProjectForm />
        </MemoryRouter>
      </NoticeProvider>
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
      if (url.endsWith("/api/style-templates")) {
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
      if (url.endsWith("/api/style-templates")) {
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
      if (url.endsWith("/api/style-templates")) {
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

  it("probe panel shows disk warning alongside other warnings (P-21)", async () => {
    const user = userEvent.setup();
    const diskWarning = "Unduhan ini (sekitar 2048 MB) akan membuat sisa disk di bawah batas 20 GB.";
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.endsWith("/api/system/profiles")) return jsonResponse(PROFILES_RESPONSE);
      if (url.endsWith("/api/system/languages")) return jsonResponse(LANGUAGES_RESPONSE);
      if (url.endsWith("/api/style-templates")) return jsonResponse(STYLES_RESPONSE);
      if (url.endsWith("/api/projects/probe") && init?.method === "POST") {
        return jsonResponse({ ...PROBE_RESPONSE, warnings: [...PROBE_RESPONSE.warnings, diskWarning] });
      }
      return jsonResponse({}, 404);
    });
    renderProjectForm();
    await user.type(screen.getByLabelText(/url youtube/i), "https://www.youtube.com/watch?v=test123");
    await user.click(screen.getByRole("button", { name: /cek video/i }));
    expect(await screen.findByText(diskWarning)).toBeInTheDocument();
    expect(screen.getByText(/Video berdurasi panjang/i)).toBeInTheDocument();
  });

  it(
    "submits YouTube JSON payload with parsed ranges and resets form, and submits local upload as FormData",
    async () => {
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
      if (url.endsWith("/api/style-templates")) {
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
      expect(screen.getByLabelText(/template gaya/i)).toHaveTextContent(/editorial klasik/i);
    });

    await user.type(screen.getByLabelText(/url youtube/i), "https://www.youtube.com/watch?v=abc");
    await user.type(screen.getByLabelText(/cari apa\?/i), "Bahasan AI lokal");
    await user.click(screen.getByLabelText(/jenis konten/i));
    const jenisListbox = screen.getByRole("listbox", { name: /jenis konten/i });
    await user.click(within(jenisListbox).getByRole("option", { name: /podcast/i }));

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

    await waitFor(() => expect(capsule()).toHaveTextContent(/project ditambahkan ke antrean\./i));
    expect(screen.getByLabelText(/url youtube/i)).toHaveValue("");

    // Beralih ke Unggah file lokal dan kirim FormData
    await user.click(screen.getByRole("radio", { name: /unggah file lokal/i }));
    expect(screen.queryByText(/rentang waktu hanya untuk link youtube\./i)).not.toBeInTheDocument();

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
  },
  10_000,
  );

  it("sends upload_token instead of re-uploading file when probe-file returns upload_token", async () => {
    const user = userEvent.setup();
    let capturedFormData: FormData | null = null;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.endsWith("/api/system/profiles")) return jsonResponse(PROFILES_RESPONSE);
      if (url.endsWith("/api/system/languages")) return jsonResponse(LANGUAGES_RESPONSE);
      if (url.endsWith("/api/style-templates")) return jsonResponse(STYLES_RESPONSE);
      if (url.endsWith("/api/projects/probe-file") && init?.method === "POST") {
        return jsonResponse({
          filename: "besar.mp4",
          title: "Video Besar",
          duration: 120,
          width: 1920,
          height: 1080,
          has_audio: true,
          chapters: [],
          upload_token: "a".repeat(32),
        });
      }
      if (url.endsWith("/api/projects/upload") && init?.method === "POST") {
        capturedFormData = init.body as FormData;
        return jsonResponse(
          {
            project: {
              id: "proj-tok",
              source_type: "upload",
              youtube_url: null,
              video_id: null,
              original_filename: "besar.mp4",
              title: "Video Besar",
              channel: null,
              duration_sec: 120,
              has_heatmap: false,
              content_type: "general",
              ranges: null,
              focus_prompt: null,
              source_language: null,
              target_language: "id",
              transcript_source: "auto",
              moment_source: "ollama",
              max_clips: 8,
              min_clip_sec: 30,
              max_clip_sec: 90,
              style_template_id: null,
              status: "queued",
              last_completed_stage: null,
              created_at: "2026-12-02T08:00:00Z",
              updated_at: "2026-12-02T08:00:00Z",
            },
            job: { id: "job-tok", status: "queued", stage: null, progress: 0 },
          },
          201,
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    renderProjectForm();
    await user.click(screen.getByRole("radio", { name: /unggah file lokal/i }));
    const file = new File(["video-bytes"], "besar.mp4", { type: "video/mp4" });
    await user.upload(screen.getByLabelText(/file video lokal/i), file);
    await screen.findByText("Video Besar");
    await user.click(screen.getByRole("button", { name: /mulai proses project/i }));

    await waitFor(() => expect(capturedFormData).toBeInstanceOf(FormData));
    expect(capturedFormData!.get("upload_token")).toBe("a".repeat(32));
    expect(capturedFormData!.get("file")).toBeNull();
  });

  it("falls back to sending the file when the upload token is rejected, and shows the RAM warning for Ollama", async () => {
    const user = userEvent.setup();
    const sent: Array<{ token: FormDataEntryValue | null; file: FormDataEntryValue | null }> = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.endsWith("/api/system/profiles")) return jsonResponse(PROFILES_RESPONSE);
      if (url.endsWith("/api/system/languages")) return jsonResponse(LANGUAGES_RESPONSE);
      if (url.endsWith("/api/style-templates")) return jsonResponse(STYLES_RESPONSE);
      if (url.endsWith("/api/projects/probe-file") && init?.method === "POST") {
        return jsonResponse({
          filename: "lama.mp4",
          title: "Video Lama",
          duration: 60,
          width: 1280,
          height: 720,
          has_audio: true,
          chapters: [],
          upload_token: "c".repeat(32),
          ram_warning: "RAM bebas (1.5 GB) kurang dari perkiraan kebutuhan qwen3:4b (4.0 GB)",
        });
      }
      if (url.endsWith("/api/projects/upload") && init?.method === "POST") {
        const body = init.body as FormData;
        sent.push({ token: body.get("upload_token"), file: body.get("file") });
        if (body.get("upload_token")) {
          return jsonResponse(
            { error: { code: "UPLOAD_TOKEN_INVALID", message: "Token unggahan sudah kedaluwarsa." } },
            422,
          );
        }
        return jsonResponse(
          {
            project: { id: "proj-file", source_type: "upload", title: "Video Lama", status: "queued" },
            job: { id: "job-file", status: "queued", stage: null, progress: 0 },
          },
          201,
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    renderProjectForm();
    await user.click(screen.getByRole("radio", { name: /unggah file lokal/i }));
    const file = new File(["video-bytes"], "lama.mp4", { type: "video/mp4" });
    await user.upload(screen.getByLabelText(/file video lokal/i), file);
    await screen.findByText("Video Lama");
    expect(screen.getByText(/RAM bebas \(1\.5 GB\)/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /mulai proses project/i }));

    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[0]).toEqual({ token: "c".repeat(32), file: null });
    expect(sent[1].token).toBeNull();
    expect(sent[1].file).toBeInstanceOf(File);
    await waitFor(() => expect(capsule()).toHaveTextContent("Project ditambahkan ke antrean."));
  });

  it("defaults Bingkai from /api/system/settings and sends selected frame_mode on submit (R-16)", async () => {
    const user = userEvent.setup();
    let capturedBody: Record<string, unknown> | null = null;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.endsWith("/api/system/profiles")) return jsonResponse(PROFILES_RESPONSE);
      if (url.endsWith("/api/system/languages")) return jsonResponse(LANGUAGES_RESPONSE);
      if (url.endsWith("/api/style-templates")) return jsonResponse(STYLES_RESPONSE);
      if (url.endsWith("/api/system/settings")) {
        return jsonResponse({
          moment_source: "ollama",
          max_clips: 8,
          content_type: "general",
          cookies_browser: "",
          encode_threads: 4,
          range_max_height: 720,
          max_upload_gb: 8,
          frame_mode: "full",
        });
      }
      if (url.endsWith("/api/projects") && init?.method === "POST") {
        capturedBody = JSON.parse(String(init.body));
        return jsonResponse(
          {
            project: {
              id: "proj-fm",
              source_type: "youtube",
              youtube_url: "https://www.youtube.com/watch?v=abc123",
              video_id: "abc123",
              original_filename: null,
              title: null,
              channel: null,
              duration_sec: null,
              has_heatmap: false,
              content_type: "general",
              ranges: null,
              focus_prompt: null,
              source_language: null,
              target_language: "id",
              transcript_source: "auto",
              moment_source: "ollama",
              max_clips: 8,
              min_clip_sec: 30,
              max_clip_sec: 90,
              style_template_id: null,
              frame_mode: "face",
              status: "queued",
              last_completed_stage: null,
              created_at: "2026-12-02T08:00:00Z",
              updated_at: "2026-12-02T08:00:00Z",
            },
            job: { id: "job-fm", status: "queued", stage: null, progress: 0 },
          },
          201,
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    renderProjectForm();
    const frameBtn = await screen.findByRole("button", { name: /bingkai/i });
    await waitFor(() => expect(frameBtn).toHaveTextContent(/penuh \+ blur/i));

    await user.click(frameBtn);
    await user.click(screen.getByRole("option", { name: "Fokus wajah" }));
    await user.type(screen.getByLabelText(/url youtube/i), "https://www.youtube.com/watch?v=abc123");
    await user.click(screen.getByRole("button", { name: /mulai proses project/i }));

    await waitFor(() => expect(capturedBody).not.toBeNull());
    expect(capturedBody!.frame_mode).toBe("face");
  });

  it("renders available resolution options after probe, updates size, and sends download_max_height on submit (R-15)", async () => {
    const user = userEvent.setup();
    let capturedBody: Record<string, unknown> | null = null;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.endsWith("/api/system/profiles")) return jsonResponse(PROFILES_RESPONSE);
      if (url.endsWith("/api/system/languages")) return jsonResponse(LANGUAGES_RESPONSE);
      if (url.endsWith("/api/style-templates")) return jsonResponse(STYLES_RESPONSE);
      if (url.endsWith("/api/system/settings")) return jsonResponse({ frame_mode: "auto", max_upload_gb: 8 });
      if (url.endsWith("/api/projects/probe") && init?.method === "POST") {
        return jsonResponse({
          ...PROBE_RESPONSE,
          estimated_download_bytes: 45_000_000,
          default_download_height: 1080,
          resolution_options: [
            { height: 720, label: "720p", estimated_bytes: 25_000_000 },
            { height: 1080, label: "1080p", estimated_bytes: 45_000_000 },
            { height: 1440, label: "1440p", estimated_bytes: 85_000_000 },
          ],
        });
      }
      if (url.endsWith("/api/projects") && init?.method === "POST") {
        capturedBody = JSON.parse(String(init.body));
        return jsonResponse({
          project: {
            id: "proj-res",
            source_type: "youtube",
            youtube_url: "https://www.youtube.com/watch?v=abc123",
            video_id: "abc123",
            original_filename: null,
            title: "Test",
            channel: null,
            duration_sec: 120,
            has_heatmap: false,
            content_type: "general",
            ranges: null,
            focus_prompt: null,
            source_language: null,
            target_language: "id",
            transcript_source: "auto",
            moment_source: "ollama",
            max_clips: 8,
            min_clip_sec: 30,
            max_clip_sec: 90,
            style_template_id: null,
            frame_mode: "auto",
            download_max_height: 1440,
            status: "queued",
            last_completed_stage: null,
            created_at: "2026-12-02T08:00:00Z",
            updated_at: "2026-12-02T08:00:00Z",
          },
          job: { id: "job-res", status: "queued", stage: null, progress: 0 },
        }, 201);
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    renderProjectForm();
    await user.type(screen.getByLabelText(/url youtube/i), "https://www.youtube.com/watch?v=abc123");
    await user.click(screen.getByRole("button", { name: /cek video/i }));

    expect(await screen.findByText(/Fokus wajah lebih tajam/i)).toBeInTheDocument();
    const opt1440 = screen.getByRole("radio", { name: /1440p/i });
    await user.click(opt1440);
    expect(opt1440).toHaveAttribute("aria-checked", "true");
    expect(screen.getByText(/sekitar 81 MB/i)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /mulai proses project/i }));
    await waitFor(() => expect(capturedBody).not.toBeNull());
    expect(capturedBody!.download_max_height).toBe(1440);
  });

  it("loads clickable 'Cari apa?' suggestions asynchronously after probe with source note (R-14)", async () => {
    const user = userEvent.setup();
    let resolveSuggest!: (res: Response) => void;
    let capturedSuggestBody: Record<string, unknown> | null = null;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.endsWith("/api/system/profiles")) return jsonResponse(PROFILES_RESPONSE);
      if (url.endsWith("/api/system/languages")) return jsonResponse(LANGUAGES_RESPONSE);
      if (url.endsWith("/api/style-templates")) return jsonResponse(STYLES_RESPONSE);
      if (url.endsWith("/api/system/settings")) return jsonResponse({ frame_mode: "auto", max_upload_gb: 8 });
      if (url.endsWith("/api/projects/probe") && init?.method === "POST") {
        return jsonResponse(PROBE_RESPONSE);
      }
      if (url.endsWith("/api/projects/suggest-focus") && init?.method === "POST") {
        capturedSuggestBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return new Promise((resolve) => {
          resolveSuggest = resolve;
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    renderProjectForm();
    await user.type(screen.getByLabelText(/url youtube/i), "https://www.youtube.com/watch?v=abc123");
    await user.click(screen.getByRole("button", { name: /cek video/i }));

    expect(await screen.findByText("Menyiapkan saran dari transkrip...")).toBeInTheDocument();
    // Submit button must NOT be blocked while suggestions load
    expect(screen.getByRole("button", { name: /mulai proses project/i })).toBeEnabled();
    expect(capturedSuggestBody).not.toBeNull();
    expect((capturedSuggestBody as Record<string, unknown> | null)?.language).toBe("en");

    resolveSuggest(
      jsonResponse({
        suggestions: ["Debat strategi", "Tips tim kecil"],
        source: "transkrip_otomatis",
        needs_translation: false,
        language: "en",
      }),
    );

    const chip = await screen.findByRole("button", { name: "Debat strategi" });
    expect(screen.getByText("Dari subtitel otomatis; ejaan bisa meleset")).toBeInTheDocument();
    expect(screen.queryByText("Saran tanpa AI")).not.toBeInTheDocument();
    await user.click(chip);
    expect(screen.getByLabelText(/cari apa\?/i)).toHaveValue("Debat strategi");
  });

  it("shows empty-state note when suggest-focus returns kosong", async () => {
    const user = userEvent.setup();

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.endsWith("/api/system/profiles")) return jsonResponse(PROFILES_RESPONSE);
      if (url.endsWith("/api/system/languages")) return jsonResponse(LANGUAGES_RESPONSE);
      if (url.endsWith("/api/style-templates")) return jsonResponse(STYLES_RESPONSE);
      if (url.endsWith("/api/system/settings")) return jsonResponse({ frame_mode: "auto", max_upload_gb: 8 });
      if (url.endsWith("/api/projects/probe") && init?.method === "POST") {
        return jsonResponse(PROBE_RESPONSE);
      }
      if (url.endsWith("/api/projects/suggest-focus") && init?.method === "POST") {
        return jsonResponse({ suggestions: [], source: "kosong", needs_translation: false, language: null });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    renderProjectForm();
    await user.type(screen.getByLabelText(/url youtube/i), "https://www.youtube.com/watch?v=abc123");
    await user.click(screen.getByRole("button", { name: /cek video/i }));

    expect(
      await screen.findByText("Belum ada saran: video ini tidak punya transkrip, bab, atau deskripsi."),
    ).toBeInTheDocument();
  });

  it("shows error note when suggest-focus fails", async () => {
    const user = userEvent.setup();

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.endsWith("/api/system/profiles")) return jsonResponse(PROFILES_RESPONSE);
      if (url.endsWith("/api/system/languages")) return jsonResponse(LANGUAGES_RESPONSE);
      if (url.endsWith("/api/style-templates")) return jsonResponse(STYLES_RESPONSE);
      if (url.endsWith("/api/system/settings")) return jsonResponse({ frame_mode: "auto", max_upload_gb: 8 });
      if (url.endsWith("/api/projects/probe") && init?.method === "POST") {
        return jsonResponse(PROBE_RESPONSE);
      }
      if (url.endsWith("/api/projects/suggest-focus") && init?.method === "POST") {
        return jsonResponse({ error: { code: "INTERNAL", message: "boom" } }, 500);
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    renderProjectForm();
    await user.type(screen.getByLabelText(/url youtube/i), "https://www.youtube.com/watch?v=abc123");
    await user.click(screen.getByRole("button", { name: /cek video/i }));

    expect(
      await screen.findByText("Saran gagal disiapkan. Tekan Cek video untuk mencoba lagi."),
    ).toBeInTheDocument();
  });

  it("translates foreign suggestions and replaces chips", async () => {
    const user = userEvent.setup();
    let resolveTranslate!: (res: Response) => void;
    let capturedTranslateBody: Record<string, unknown> | null = null;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.endsWith("/api/system/profiles")) return jsonResponse(PROFILES_RESPONSE);
      if (url.endsWith("/api/system/languages")) return jsonResponse(LANGUAGES_RESPONSE);
      if (url.endsWith("/api/style-templates")) return jsonResponse(STYLES_RESPONSE);
      if (url.endsWith("/api/system/settings")) return jsonResponse({ frame_mode: "auto", max_upload_gb: 8 });
      if (url.endsWith("/api/projects/probe") && init?.method === "POST") {
        return jsonResponse({ ...PROBE_RESPONSE, source_language_hint: "ko" });
      }
      if (url.endsWith("/api/projects/suggest-focus") && init?.method === "POST") {
        return jsonResponse({
          suggestions: ["김치 찌개"],
          source: "transkrip_otomatis",
          needs_translation: true,
          language: "ko",
        });
      }
      if (url.endsWith("/api/projects/suggest-focus/translate") && init?.method === "POST") {
        capturedTranslateBody = JSON.parse(String(init.body)) as Record<string, unknown>;
        return new Promise((resolve) => {
          resolveTranslate = resolve;
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    renderProjectForm();
    await user.type(screen.getByLabelText(/url youtube/i), "https://www.youtube.com/watch?v=ko123");
    await user.click(screen.getByRole("button", { name: /cek video/i }));

    expect(await screen.findByRole("button", { name: "김치 찌개" })).toBeInTheDocument();
    expect(screen.getByText("Menerjemahkan saran ke bahasa Indonesia...")).toBeInTheDocument();
    expect(capturedTranslateBody).toEqual({ suggestions: ["김치 찌개"], language: "ko" });

    resolveTranslate(jsonResponse({ suggestions: ["Sup kimchi"], translated: true }));

    expect(await screen.findByRole("button", { name: "Sup kimchi" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "김치 찌개" })).not.toBeInTheDocument();
    expect(screen.getByText("Dari subtitel otomatis; ejaan bisa meleset; diterjemahkan AI")).toBeInTheDocument();
  });

  it("keeps original chips when translation fails", async () => {
    const user = userEvent.setup();

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.endsWith("/api/system/profiles")) return jsonResponse(PROFILES_RESPONSE);
      if (url.endsWith("/api/system/languages")) return jsonResponse(LANGUAGES_RESPONSE);
      if (url.endsWith("/api/style-templates")) return jsonResponse(STYLES_RESPONSE);
      if (url.endsWith("/api/system/settings")) return jsonResponse({ frame_mode: "auto", max_upload_gb: 8 });
      if (url.endsWith("/api/projects/probe") && init?.method === "POST") {
        return jsonResponse({ ...PROBE_RESPONSE, source_language_hint: "ko" });
      }
      if (url.endsWith("/api/projects/suggest-focus") && init?.method === "POST") {
        return jsonResponse({
          suggestions: ["김치 찌개"],
          source: "transkrip_otomatis",
          needs_translation: true,
          language: "ko",
        });
      }
      if (url.endsWith("/api/projects/suggest-focus/translate") && init?.method === "POST") {
        return jsonResponse({ suggestions: ["김치 찌개"], translated: false });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    renderProjectForm();
    await user.type(screen.getByLabelText(/url youtube/i), "https://www.youtube.com/watch?v=ko123");
    await user.click(screen.getByRole("button", { name: /cek video/i }));

    expect(await screen.findByText("Belum diterjemahkan: AI tidak tersedia saat ini")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "김치 찌개" })).toBeInTheDocument();
  });

  it("does not change textarea when translation arrives after a click", async () => {
    const user = userEvent.setup();
    let resolveTranslate!: (res: Response) => void;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.endsWith("/api/system/profiles")) return jsonResponse(PROFILES_RESPONSE);
      if (url.endsWith("/api/system/languages")) return jsonResponse(LANGUAGES_RESPONSE);
      if (url.endsWith("/api/style-templates")) return jsonResponse(STYLES_RESPONSE);
      if (url.endsWith("/api/system/settings")) return jsonResponse({ frame_mode: "auto", max_upload_gb: 8 });
      if (url.endsWith("/api/projects/probe") && init?.method === "POST") {
        return jsonResponse({ ...PROBE_RESPONSE, source_language_hint: "ko" });
      }
      if (url.endsWith("/api/projects/suggest-focus") && init?.method === "POST") {
        return jsonResponse({
          suggestions: ["김치 찌개"],
          source: "transkrip_otomatis",
          needs_translation: true,
          language: "ko",
        });
      }
      if (url.endsWith("/api/projects/suggest-focus/translate") && init?.method === "POST") {
        return new Promise((resolve) => {
          resolveTranslate = resolve;
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    renderProjectForm();
    await user.type(screen.getByLabelText(/url youtube/i), "https://www.youtube.com/watch?v=ko123");
    await user.click(screen.getByRole("button", { name: /cek video/i }));

    const chip = await screen.findByRole("button", { name: "김치 찌개" });
    await user.click(chip);
    expect(screen.getByLabelText(/cari apa\?/i)).toHaveValue("김치 찌개");

    resolveTranslate(jsonResponse({ suggestions: ["Sup kimchi"], translated: true }));

    expect(await screen.findByRole("button", { name: "Sup kimchi" })).toBeInTheDocument();
    expect(screen.getByLabelText(/cari apa\?/i)).toHaveValue("김치 찌개");
  });

  it("stale translation is ignored after re-probe", async () => {
    const user = userEvent.setup();
    let resolveTranslateA!: (res: Response) => void;
    let probeCount = 0;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.endsWith("/api/system/profiles")) return jsonResponse(PROFILES_RESPONSE);
      if (url.endsWith("/api/system/languages")) return jsonResponse(LANGUAGES_RESPONSE);
      if (url.endsWith("/api/style-templates")) return jsonResponse(STYLES_RESPONSE);
      if (url.endsWith("/api/system/settings")) return jsonResponse({ frame_mode: "auto", max_upload_gb: 8 });
      if (url.endsWith("/api/projects/probe") && init?.method === "POST") {
        probeCount += 1;
        if (probeCount === 1) {
          return jsonResponse({ ...PROBE_RESPONSE, source_language_hint: "ko" });
        }
        return jsonResponse({ ...PROBE_RESPONSE, source_language_hint: "id" });
      }
      if (url.endsWith("/api/projects/suggest-focus") && init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as { language?: string };
        if (body.language === "ko") {
          return jsonResponse({
            suggestions: ["김치 찌개"],
            source: "transkrip_otomatis",
            needs_translation: true,
            language: "ko",
          });
        }
        return jsonResponse({
          suggestions: ["Minyak tanah"],
          source: "transkrip_otomatis",
          needs_translation: false,
          language: "id",
        });
      }
      if (url.endsWith("/api/projects/suggest-focus/translate") && init?.method === "POST") {
        return new Promise((resolve) => {
          resolveTranslateA = resolve;
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    renderProjectForm();
    const urlInput = screen.getByLabelText(/url youtube/i);
    await user.type(urlInput, "https://www.youtube.com/watch?v=videoA");
    await user.click(screen.getByRole("button", { name: /cek video/i }));

    expect(await screen.findByRole("button", { name: "김치 찌개" })).toBeInTheDocument();

    await user.clear(urlInput);
    await user.type(urlInput, "https://www.youtube.com/watch?v=videoB");
    await user.click(screen.getByRole("button", { name: /cek video/i }));

    expect(await screen.findByRole("button", { name: "Minyak tanah" })).toBeInTheDocument();

    resolveTranslateA(jsonResponse({ suggestions: ["Sup kimchi"], translated: true }));

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Minyak tanah" })).toBeInTheDocument();
    });
    expect(screen.queryByRole("button", { name: "Sup kimchi" })).not.toBeInTheDocument();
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
      if (url.endsWith("/api/style-templates")) {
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

  it("forwards probed title, channel, and duration_sec on matching YouTube submit and resets probe state afterwards", async () => {
    const user = userEvent.setup();
    const submittedPayloads: Array<Record<string, unknown>> = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.endsWith("/api/system/profiles")) return jsonResponse(PROFILES_RESPONSE);
      if (url.endsWith("/api/system/languages")) return jsonResponse(LANGUAGES_RESPONSE);
      if (url.endsWith("/api/style-templates")) return jsonResponse(STYLES_RESPONSE);
      if (url.endsWith("/api/projects/probe") && init?.method === "POST") {
        return jsonResponse(PROBE_RESPONSE);
      }
      if (url.endsWith("/api/projects") && init?.method === "POST") {
        submittedPayloads.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return jsonResponse({ project: { id: "proj-probed" }, job: { id: "job-probed" } }, 201);
      }
      return jsonResponse({}, 404);
    });

    renderProjectForm();

    const urlInput = screen.getByLabelText(/url youtube/i);
    await user.type(urlInput, "https://www.youtube.com/watch?v=test123");
    await user.click(screen.getByRole("button", { name: /cek video/i }));

    expect(await screen.findByText("Diskusi Masa Depan AI Lokal")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /mulai proses project/i }));
    await waitFor(() => {
      expect(submittedPayloads).toHaveLength(1);
    });

    expect(submittedPayloads[0]).toMatchObject({
      url: "https://www.youtube.com/watch?v=test123",
      title: "Diskusi Masa Depan AI Lokal",
      channel: "Kanal Teknologi",
      duration_sec: 2712,
    });

    expect(screen.queryByText("Diskusi Masa Depan AI Lokal")).not.toBeInTheDocument();

    await user.type(urlInput, "https://www.youtube.com/watch?v=second");
    await user.click(screen.getByRole("button", { name: /mulai proses project/i }));
    await waitFor(() => {
      expect(submittedPayloads).toHaveLength(2);
    });

    expect(submittedPayloads[1]).toMatchObject({
      url: "https://www.youtube.com/watch?v=second",
      title: null,
      channel: null,
      duration_sec: null,
    });
  });

  it("sends null probe metadata when YouTube URL changes after probe without re-probing", async () => {
    const user = userEvent.setup();
    const submittedPayloads: Array<Record<string, unknown>> = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.endsWith("/api/system/profiles")) return jsonResponse(PROFILES_RESPONSE);
      if (url.endsWith("/api/system/languages")) return jsonResponse(LANGUAGES_RESPONSE);
      if (url.endsWith("/api/style-templates")) return jsonResponse(STYLES_RESPONSE);
      if (url.endsWith("/api/projects/probe") && init?.method === "POST") {
        return jsonResponse(PROBE_RESPONSE);
      }
      if (url.endsWith("/api/projects") && init?.method === "POST") {
        submittedPayloads.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return jsonResponse({ project: { id: "proj-changed" }, job: { id: "job-changed" } }, 201);
      }
      return jsonResponse({}, 404);
    });

    renderProjectForm();

    const urlInput = screen.getByLabelText(/url youtube/i);
    await user.type(urlInput, "https://www.youtube.com/watch?v=first");
    await user.click(screen.getByRole("button", { name: /cek video/i }));
    expect(await screen.findByText("Diskusi Masa Depan AI Lokal")).toBeInTheDocument();

    await user.clear(urlInput);
    await user.type(urlInput, "https://www.youtube.com/watch?v=different");
    await user.click(screen.getByRole("button", { name: /mulai proses project/i }));

    await waitFor(() => {
      expect(submittedPayloads).toHaveLength(1);
    });

    expect(submittedPayloads[0]).toMatchObject({
      url: "https://www.youtube.com/watch?v=different",
      title: null,
      channel: null,
      duration_sec: null,
    });
  });

  it("renders YouTube chapter & heatmap suggestions only when present and fills fields without submitting (P-01)", async () => {
    const user = userEvent.setup();
    let createCalls = 0;
    let probeVariant: "rich" | "empty" = "rich";

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.endsWith("/api/system/profiles")) return jsonResponse(PROFILES_RESPONSE);
      if (url.endsWith("/api/system/languages")) return jsonResponse(LANGUAGES_RESPONSE);
      if (url.endsWith("/api/style-templates")) return jsonResponse(STYLES_RESPONSE);
      if (url.endsWith("/api/projects/probe") && init?.method === "POST") {
        if (probeVariant === "empty") {
          return jsonResponse({ ...PROBE_RESPONSE, chapters: [], has_heatmap: false, heatmap_ranges: [] });
        }
        return jsonResponse({
          ...PROBE_RESPONSE,
          chapters: [{ start: 60, end: 240, title: "Masalah Orbit" }],
          has_heatmap: true,
          heatmap_ranges: [{ start: 420, end: 495, peak: 0.91 }],
        });
      }
      if (url.endsWith("/api/projects") && init?.method === "POST") {
        createCalls += 1;
        return jsonResponse({ project: { id: "proj-x" }, job: { id: "job-x" } }, 201);
      }
      return jsonResponse({}, 404);
    });

    renderProjectForm();

    await user.type(screen.getByLabelText(/url youtube/i), "https://www.youtube.com/watch?v=rich1");
    await user.click(screen.getByRole("button", { name: /cek video/i }));

    const chapterBtn = await screen.findByRole("button", { name: /Masalah Orbit/i });
    const heatBtn = screen.getByRole("button", { name: /Bagian ramai 00:07:00–00:08:15/i });

    await user.click(chapterBtn);
    expect(createCalls).toBe(0);
    expect(screen.getByLabelText(/cari apa\?/i)).toHaveValue("Masalah Orbit");
    expect(screen.getByLabelText(/mulai/i)).toHaveValue("00:01:00");
    expect(screen.getByLabelText(/selesai/i)).toHaveValue("00:04:00");

    await user.click(heatBtn);
    expect(createCalls).toBe(0);
    const startInputs = screen.getAllByLabelText(/mulai/i);
    const endInputs = screen.getAllByLabelText(/selesai/i);
    expect(startInputs[1]).toHaveValue("00:07:00");
    expect(endInputs[1]).toHaveValue("00:08:15");
    expect(screen.getByLabelText(/cari apa\?/i)).toHaveValue("Masalah Orbit");

    // Re-probe with empty chapters/heatmap hides suggestions completely
    probeVariant = "empty";
    await user.click(screen.getByRole("button", { name: /cek video/i }));
    await waitFor(() => {
      expect(screen.queryByText(/Saran rentang/i)).not.toBeInTheDocument();
    });
  });

  it("supports local file ffprobe card, 'Pilih file video', embedded chapter suggestions, and ranges in upload FormData (P-03)", async () => {
    const user = userEvent.setup();
    let capturedForm: FormData | null = null;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.endsWith("/api/system/profiles")) return jsonResponse(PROFILES_RESPONSE);
      if (url.endsWith("/api/system/languages")) return jsonResponse(LANGUAGES_RESPONSE);
      if (url.endsWith("/api/style-templates")) return jsonResponse(STYLES_RESPONSE);
      if (url.endsWith("/api/projects/probe-file") && init?.method === "POST") {
        return jsonResponse({
          filename: "dokumenter-orbit.mp4",
          title: "Dokumenter Orbit",
          duration: 740,
          width: 1920,
          height: 1080,
          has_audio: true,
          chapters: [{ start: 120, end: 300, title: "Peluncuran Roket" }],
        });
      }
      if (url.endsWith("/api/projects/upload") && init?.method === "POST") {
        capturedForm = init.body as FormData;
        return jsonResponse({ project: { id: "proj-up-1" }, job: { id: "job-up-1" } }, 201);
      }
      return jsonResponse({}, 404);
    });

    renderProjectForm();

    await user.click(screen.getByLabelText(/unggah file lokal/i));
    expect(screen.queryByText(/hanya untuk link YouTube/i)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Pilih file video/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /\+ Tambah rentang/i })).toBeInTheDocument();

    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(["dummy"], "dokumenter-orbit.mp4", { type: "video/mp4" });
    await user.upload(fileInput, file);

    expect(await screen.findByText("Dokumenter Orbit")).toBeInTheDocument();
    expect(screen.getByText(/1920x1080/i)).toBeInTheDocument();
    expect(screen.getByText(/Audio: Tersedia/i)).toBeInTheDocument();

    const chapBtn = screen.getByRole("button", { name: /Peluncuran Roket/i });
    await user.click(chapBtn);
    expect(screen.getByLabelText(/mulai/i)).toHaveValue("00:02:00");
    expect(screen.getByLabelText(/selesai/i)).toHaveValue("00:05:00");

    await user.click(screen.getByRole("button", { name: /mulai proses project/i }));
    await waitFor(() => {
      expect(capturedForm).not.toBeNull();
    });
    expect(capturedForm!.get("ranges")).toBe(JSON.stringify([[120, 300]]));
    expect(capturedForm!.get("title")).toBe("Dokumenter Orbit");
    expect(capturedForm!.get("duration_sec")).toBe("740");
  });

  it("Minor: local file probe errors are shown, the hidden file input is not a Tab stop, and transcript sources fit a local file", async () => {
    const user = userEvent.setup();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.endsWith("/api/system/profiles")) return jsonResponse(PROFILES_RESPONSE);
      if (url.endsWith("/api/system/languages")) return jsonResponse(LANGUAGES_RESPONSE);
      if (url.endsWith("/api/style-templates")) return jsonResponse(STYLES_RESPONSE);
      if (url.endsWith("/api/projects/probe-file") && init?.method === "POST") {
        return jsonResponse(
          { error: { code: "VALIDATION", message: "Gagal membaca metadata file video dengan ffprobe." } },
          422,
        );
      }
      return jsonResponse({}, 404);
    });

    renderProjectForm();
    await user.click(screen.getByLabelText(/unggah file lokal/i));

    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
    expect(fileInput).toHaveAttribute("tabindex", "-1");

    await user.upload(fileInput, new File(["x"], "rusak.mp4", { type: "video/mp4" }));
    expect(await screen.findByText("Gagal membaca metadata file video dengan ffprobe.")).toBeInTheDocument();

    const transcript = screen.getByRole("button", { name: /Sumber transkrip/i });
    expect(transcript).toHaveTextContent("Otomatis (Whisper)");
    expect(transcript).not.toHaveTextContent(/YouTube/);
    await user.click(transcript);
    const list = screen.getByRole("listbox", { name: "Sumber transkrip" });
    expect(within(list).queryByRole("option", { name: /YouTube/ })).toBeNull();
  });

  it("loads style templates from /api/style-templates, selects default template, and hides YouTube suggestions when URL changes (B-03, B-07)", async () => {
    const user = userEvent.setup();
    const seenUrls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      seenUrls.push(url);
      if (url.endsWith("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.endsWith("/api/system/profiles")) return jsonResponse(PROFILES_RESPONSE);
      if (url.endsWith("/api/system/languages")) return jsonResponse(LANGUAGES_RESPONSE);
      if (url.endsWith("/api/style-templates")) {
        return jsonResponse([
          { id: "classic", name: "Klasik", is_default: false },
          { id: "editorial-bold", name: "Editorial Tegas", is_default: true },
        ]);
      }
      if (url.endsWith("/api/projects/probe")) {
        return jsonResponse({
          ...PROBE_RESPONSE,
          title: "Video A",
          channel: "Kanal A",
          chapters: [{ start: 60, end: 180, title: "Bab Video A" }],
          heatmap_ranges: [{ start: 300, end: 360, peak: 0.9 }],
        });
      }
      return jsonResponse({}, 404);
    });

    renderProjectForm();

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /Template gaya/i })).toHaveTextContent("Editorial Tegas");
    });
    expect(seenUrls.some((u) => u.endsWith("/api/style-templates"))).toBe(true);
    expect(seenUrls.some((u) => u.endsWith("/api/styles"))).toBe(false);

    const urlInput = screen.getByLabelText(/URL YouTube/i);
    await user.type(urlInput, "https://www.youtube.com/watch?v=VideoA11111");
    await user.click(screen.getByRole("button", { name: /cek video/i }));

    expect(await screen.findByText(/Bab Video A/i)).toBeInTheDocument();

    // Change URL without re-probing -> suggestions from Video A must disappear (B-07)
    await user.clear(urlInput);
    await user.type(urlInput, "https://www.youtube.com/watch?v=VideoB22222");

    expect(screen.queryByText(/Bab Video A/i)).not.toBeInTheDocument();
  });

  it("shows estimated download size after probe", async () => {
    const user = userEvent.setup();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/profiles")) return jsonResponse(PROFILES_RESPONSE);
      if (url.endsWith("/api/system/languages")) return jsonResponse(LANGUAGES_RESPONSE);
      if (url.endsWith("/api/style-templates")) return jsonResponse([]);
      if (url.endsWith("/api/projects/probe")) {
        return jsonResponse({ ...PROBE_RESPONSE, estimated_download_bytes: 289_406_976 });
      }
      return jsonResponse({}, 404);
    });

    renderProjectForm();
    await user.type(screen.getByLabelText(/URL YouTube/i), "https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    await user.click(screen.getByRole("button", { name: /cek video/i }));

    expect(await screen.findByText("Perkiraan unduhan: sekitar 276 MB")).toBeInTheDocument();
  });

  it("shows unknown size when probe has none", async () => {
    const user = userEvent.setup();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/profiles")) return jsonResponse(PROFILES_RESPONSE);
      if (url.endsWith("/api/system/languages")) return jsonResponse(LANGUAGES_RESPONSE);
      if (url.endsWith("/api/style-templates")) return jsonResponse([]);
      if (url.endsWith("/api/projects/probe")) {
        return jsonResponse({ ...PROBE_RESPONSE, estimated_download_bytes: null });
      }
      return jsonResponse({}, 404);
    });

    renderProjectForm();
    await user.type(screen.getByLabelText(/URL YouTube/i), "https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    await user.click(screen.getByRole("button", { name: /cek video/i }));

    expect(await screen.findByText("Ukuran unduhan belum diketahui")).toBeInTheDocument();
  });

  it("ffmpeg tidak ada: peringatan ffmpeg tampil dan tombol Mulai tetap aktif", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/health")) {
        return jsonResponse({ ...HEALTHY_SYSTEM, ffmpeg: false, ffmpeg_has_libass: false });
      }
      if (url.endsWith("/api/system/profiles")) return jsonResponse(PROFILES_RESPONSE);
      if (url.endsWith("/api/system/languages")) return jsonResponse(LANGUAGES_RESPONSE);
      if (url.endsWith("/api/style-templates")) return jsonResponse([]);
      return jsonResponse({}, 404);
    });

    renderProjectForm();
    expect(
      await screen.findByText("ffmpeg tidak ditemukan. Unduhan dan render akan gagal sampai ffmpeg terpasang."),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Mulai proses project/i })).toBeEnabled();
  });

  it("ffmpeg tanpa libass: catatan libass tampil", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/health")) {
        return jsonResponse({ ...HEALTHY_SYSTEM, ffmpeg: true, ffmpeg_has_libass: false });
      }
      if (url.endsWith("/api/system/profiles")) return jsonResponse(PROFILES_RESPONSE);
      if (url.endsWith("/api/system/languages")) return jsonResponse(LANGUAGES_RESPONSE);
      if (url.endsWith("/api/style-templates")) return jsonResponse([]);
      return jsonResponse({}, 404);
    });

    renderProjectForm();
    expect(
      await screen.findByText("ffmpeg tanpa libass: subtitle tidak bisa dibakar ke video."),
    ).toBeInTheDocument();
  });

  it("model transkrip belum terunduh + sumber auto: catatan tampil dengan nama model", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/health")) {
        return jsonResponse({
          ...HEALTHY_SYSTEM,
          whisper_model: "large-v3-turbo",
          whisper_model_cached: false,
        });
      }
      if (url.endsWith("/api/system/profiles")) return jsonResponse(PROFILES_RESPONSE);
      if (url.endsWith("/api/system/languages")) return jsonResponse(LANGUAGES_RESPONSE);
      if (url.endsWith("/api/style-templates")) return jsonResponse([]);
      return jsonResponse({}, 404);
    });

    renderProjectForm();
    expect(
      await screen.findByText(
        "Model transkrip large-v3-turbo belum terunduh; project pertama akan mengunduhnya lebih dulu.",
      ),
    ).toBeInTheDocument();
  });

  it("model transkrip belum terunduh + sumber youtube_manual: catatan tidak tampil", async () => {
    const user = userEvent.setup();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/health")) {
        return jsonResponse({
          ...HEALTHY_SYSTEM,
          whisper_model: "large-v3-turbo",
          whisper_model_cached: false,
        });
      }
      if (url.endsWith("/api/system/profiles")) return jsonResponse(PROFILES_RESPONSE);
      if (url.endsWith("/api/system/languages")) return jsonResponse(LANGUAGES_RESPONSE);
      if (url.endsWith("/api/style-templates")) return jsonResponse([]);
      return jsonResponse({}, 404);
    });

    renderProjectForm();
    expect(
      await screen.findByText(
        "Model transkrip large-v3-turbo belum terunduh; project pertama akan mengunduhnya lebih dulu.",
      ),
    ).toBeInTheDocument();

    const trigger = screen.getByLabelText("Sumber transkrip");
    await user.click(trigger);
    await user.click(screen.getByRole("option", { name: /Subtitel manual YouTube/i }));

    expect(
      screen.queryByText(
        "Model transkrip large-v3-turbo belum terunduh; project pertama akan mengunduhnya lebih dulu.",
      ),
    ).not.toBeInTheDocument();
  });

  it("health lengkap: tidak ada ketiga peringatan", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/health")) {
        return jsonResponse({
          ...HEALTHY_SYSTEM,
          whisper_model: "medium",
          whisper_model_cached: true,
        });
      }
      if (url.endsWith("/api/system/profiles")) return jsonResponse(PROFILES_RESPONSE);
      if (url.endsWith("/api/system/languages")) return jsonResponse(LANGUAGES_RESPONSE);
      if (url.endsWith("/api/style-templates")) return jsonResponse([]);
      return jsonResponse({}, 404);
    });

    renderProjectForm();
    await waitFor(() => {
      expect(screen.getByRole("button", { name: /Mulai proses project/i })).toBeEnabled();
    });
    expect(
      screen.queryByText("ffmpeg tidak ditemukan. Unduhan dan render akan gagal sampai ffmpeg terpasang."),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText("ffmpeg tanpa libass: subtitle tidak bisa dibakar ke video."),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/belum terunduh; project pertama akan mengunduhnya lebih dulu\./)).not.toBeInTheDocument();
  });

  it("V20b: sends clip_aspect in both YouTube JSON and local upload FormData", async () => {
    const user = userEvent.setup();
    let ytBody: Record<string, unknown> | null = null;
    let uploadedAspect: FormDataEntryValue | null = null;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      const method = init?.method ?? "GET";
      if (url.endsWith("/api/system/health")) return jsonResponse(HEALTHY_SYSTEM);
      if (url.endsWith("/api/system/profiles")) return jsonResponse(PROFILES_RESPONSE);
      if (url.endsWith("/api/system/languages")) return jsonResponse(LANGUAGES_RESPONSE);
      if (url.endsWith("/api/style-templates")) return jsonResponse(STYLES_RESPONSE);
      if (url.endsWith("/api/projects") && method === "POST") {
        ytBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        return jsonResponse({ id: "p-yt" }, 201);
      }
      if (url.endsWith("/api/projects/probe-file") && method === "POST") {
        return jsonResponse({ title: "Video lokal", duration: 60, upload_token: "tok-1" });
      }
      if (url.endsWith("/api/projects/upload") && method === "POST") {
        if (init?.body instanceof FormData) {
          uploadedAspect = init.body.get("clip_aspect");
        }
        return jsonResponse({ id: "p-up" }, 201);
      }
      return jsonResponse({}, 404);
    });

    renderProjectForm();
    const aspectGroup = await screen.findByRole("radiogroup", { name: "Rasio awal klip" });
    expect(within(aspectGroup).getByRole("radio", { name: /9:16/ })).toBeChecked();
    await user.click(within(aspectGroup).getByRole("radio", { name: /16:9/ }));
    await user.type(screen.getByLabelText("URL YouTube"), "https://www.youtube.com/watch?v=abc123");
    await user.click(screen.getByRole("button", { name: /Mulai proses project/i }));
    await waitFor(() => expect(ytBody).not.toBeNull());
    expect(ytBody).toMatchObject({ clip_aspect: "16:9" });

    await user.click(screen.getByRole("radio", { name: "Unggah file lokal" }));
    const fileInput = screen.getByLabelText("File video lokal", { selector: "input" }) as HTMLInputElement;
    const file = new File(["video"], "uji.mp4", { type: "video/mp4" });
    await user.upload(fileInput, file);
    await waitFor(() => expect(screen.getByText(/uji\.mp4/)).toBeInTheDocument());
    await user.click(screen.getByRole("button", { name: /Mulai proses project/i }));
    await waitFor(() => expect(uploadedAspect).toBe("16:9"));
  });
});
