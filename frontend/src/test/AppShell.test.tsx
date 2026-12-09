/// <reference types="node" />
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppRoutes } from "../App";
import { AppShell, type SystemHealth } from "../components/AppShell";

const HEALTHY: SystemHealth = {
  ffmpeg: true,
  ffmpeg_has_libass: true,
  ollama: true,
  ollama_model: true,
  whisper_model_cached: true,
  disk_free_gb: 24.5,
  data_dir: "C:/kliplah-data",
  db: true,
};

function createTestQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
      },
    },
  });
}

function renderShell(
  ui: React.ReactNode,
  { initialRoute = "/" }: { initialRoute?: string } = {},
) {
  const client = createTestQueryClient();
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[initialRoute]}>{ui}</MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("AppShell & editorial foundation", () => {
  beforeEach(() => {
    window.localStorage.clear();
    document.documentElement.className = "";
  });

  it("renders all 6 editorial navigation routes as plain words without decorative numbering or badges", () => {
    renderShell(
      <AppShell health={HEALTHY}>
        <div>Konten uji</div>
      </AppShell>,
    );

    const nav = screen.getByRole("navigation", { name: /navigasi/i });
    const links = within(nav).getAllByRole("link");
    expect(links).toHaveLength(6);

    const expected = [
      { label: "Project", href: "/" },
      { label: "Antrean tinjau", href: "/tinjau" },
      { label: "Siap render", href: "/siap-render" },
      { label: "Selesai render", href: "/selesai" },
      { label: "Ditolak", href: "/ditolak" },
      { label: "Pengaturan", href: "/pengaturan" },
    ];

    expected.forEach((item, index) => {
      const link = links[index];
      expect(link).toHaveTextContent(item.label);
      expect(link).toHaveAttribute("href", item.href);
      expect(link.textContent?.trim()).toBe(item.label);
      expect(link.textContent).not.toMatch(/\d/);
    });
  });

  it("renders a skip link targeting #main-content", () => {
    renderShell(
      <AppShell health={HEALTHY}>
        <div>Isi utama</div>
      </AppShell>,
    );

    const skipLink = screen.getByRole("link", { name: /lewati ke konten utama/i });
    expect(skipLink).toHaveAttribute("href", "#main-content");

    const main = screen.getByRole("main");
    expect(main).toHaveAttribute("id", "main-content");
  });

  it("defaults to Gelap (.theme-dark) and persists ThemeSwitch selection to localStorage", async () => {
    const user = userEvent.setup();
    const { unmount } = renderShell(
      <AppShell health={HEALTHY}>
        <div>Isi</div>
      </AppShell>,
    );

    expect(document.documentElement).toHaveClass("theme-dark");
    expect(document.documentElement).not.toHaveClass("theme-light");
    const themeGroup = screen.getByRole("group", { name: "Tema" });
    const gelapBtn = within(themeGroup).getByRole("button", { name: "Gelap" });
    const terangBtn = within(themeGroup).getByRole("button", { name: "Terang" });
    const autoBtn = within(themeGroup).getByRole("button", { name: "Otomatis" });
    expect(gelapBtn).toHaveAttribute("aria-pressed", "true");
    expect(terangBtn).toHaveAttribute("aria-pressed", "false");
    expect(autoBtn).toHaveAttribute("aria-pressed", "false");

    await user.click(terangBtn);

    expect(document.documentElement).toHaveClass("theme-light");
    expect(document.documentElement).not.toHaveClass("theme-dark");
    expect(window.localStorage.getItem("kliplah:theme")).toBe("light");
    expect(terangBtn).toHaveAttribute("aria-pressed", "true");

    unmount();

    renderShell(
      <AppShell health={HEALTHY}>
        <div>Isi ulang</div>
      </AppShell>,
    );
    expect(document.documentElement).toHaveClass("theme-light");

    const toDarkBtn = within(screen.getByRole("group", { name: "Tema" })).getByRole("button", { name: "Gelap" });
    await user.click(toDarkBtn);

    expect(document.documentElement).toHaveClass("theme-dark");
    expect(window.localStorage.getItem("kliplah:theme")).toBe("dark");
  });

  it("fetches /api/system/health and renders an uppercase StatusNotice warning when ffmpeg_has_libass is false", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          ...HEALTHY,
          ffmpeg_has_libass: false,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    renderShell(
      <AppShell>
        <div>Isi utama</div>
      </AppShell>,
    );

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/LIBASS/i);
  });

  it("renders uppercase StatusNotice warnings when ffmpeg is missing or disk space is below 2 GB, and hides notice when healthy", () => {
    const { rerender } = renderShell(
      <AppShell health={{ ...HEALTHY, ffmpeg: false, disk_free_gb: 1.4 }}>
        <div>Konten</div>
      </AppShell>,
    );

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent(/FFMPEG/i);
    expect(alert).toHaveTextContent(/DISK/i);

    rerender(
      <QueryClientProvider client={createTestQueryClient()}>
        <MemoryRouter>
          <AppShell health={HEALTHY}>
            <div>Konten sehat</div>
          </AppShell>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("handles /api/system/health network failure gracefully without crashing", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new Error("Network error"));

    renderShell(
      <AppShell>
        <div>Konten tetap tampil</div>
      </AppShell>,
    );

    expect(screen.getByText("Konten tetap tampil")).toBeInTheDocument();
  });

  it("renders standalone without QueryClientProvider via HealthEffectObserver without throwing", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          ...HEALTHY,
          ffmpeg_has_libass: false,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    render(
      <MemoryRouter>
        <AppShell>
          <div>Konten mandiri</div>
        </AppShell>
      </MemoryRouter>,
    );

    expect(screen.getByText("Konten mandiri")).toBeInTheDocument();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/LIBASS/i);
  });

  it("keeps children mounted when health prop transitions from undefined to resolved", () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify(HEALTHY), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );

    const client = createTestQueryClient();
    const { rerender } = render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <AppShell>
            <div data-testid="stable-child">Anak stabil</div>
          </AppShell>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const firstNode = screen.getByTestId("stable-child");

    rerender(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <AppShell health={HEALTHY}>
            <div data-testid="stable-child">Anak stabil</div>
          </AppShell>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(screen.getByTestId("stable-child")).toBe(firstNode);
  });

  it("renders optional summary prose and sidebarExtra filter slot in the olive rail", () => {
    renderShell(
      <AppShell
        health={HEALTHY}
        summary="Dua belas klip menunggu keputusan."
        sidebarExtra={<div>Filter uji</div>}
      >
        <div>Konten</div>
      </AppShell>,
    );

    const rail = screen.getByRole("complementary");
    expect(within(rail).getByText("Dua belas klip menunggu keputusan.")).toBeInTheDocument();
    expect(within(rail).getByText("Filter uji")).toBeInTheDocument();
  });

  it("wires all 6 AppRoutes and marks active route with aria-current=page", () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify(HEALTHY), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );

    renderShell(<AppRoutes />, { initialRoute: "/tinjau" });

    expect(screen.getByRole("heading", { name: "Antrean tinjau" })).toBeInTheDocument();
    const activeLink = screen.getByRole("link", { name: "Antrean tinjau" });
    expect(activeLink).toHaveAttribute("aria-current", "page");
  });

  it("enforces local-only Fontshare WOFF2 fonts and editorial design tokens in stylesheets and index.html", () => {
    const indexHtml = readFileSync(resolve(process.cwd(), "index.html"), "utf-8");
    expect(indexHtml).toContain('class="theme-dark"');
    expect(indexHtml).not.toMatch(/https?:\/\//i);

    const fontsCss = readFileSync(resolve(process.cwd(), "src/styles/fonts.css"), "utf-8");
    expect(fontsCss).not.toMatch(/https?:\/\//i);
    expect(fontsCss).toContain("/fonts/erode/Erode-Semibold.woff2");
    expect(fontsCss).toContain("/fonts/gambetta/Gambetta-Regular.woff2");
    expect(fontsCss).toContain("/fonts/general-sans/GeneralSans-Regular.woff2");
    expect(fontsCss).toContain("/fonts/recia/Recia-Medium.woff2");

    const tokensCss = readFileSync(resolve(process.cwd(), "src/styles/tokens.css"), "utf-8");
    expect(tokensCss).toContain(".theme-dark");
    expect(tokensCss).toContain("#1C1D14");
    expect(tokensCss).toContain(".theme-light");
    expect(tokensCss).toContain("#D8C7A3");
    expect(tokensCss).toContain("#FFD21F");

    const globalCss = readFileSync(resolve(process.cwd(), "src/styles/global.css"), "utf-8");
    expect(globalCss).toContain("border-radius: 0");
    expect(globalCss).toContain("box-shadow: none");
    expect(globalCss).toContain("outline: 3px solid #FFD21F");
    expect(globalCss).toContain("tabular-nums");
    expect(globalCss).toContain(".rail-link.is-active:focus-visible");
    expect(globalCss).toContain(".link-act.is-sub:focus-visible");
    expect(globalCss).toContain('input[type="checkbox"]:focus-visible');
    expect(globalCss).toContain("#main-content:focus-visible");
    expect(globalCss.indexOf(".rail-link.is-active:focus-visible")).toBeGreaterThan(
      globalCss.indexOf(".rail-link.is-active {"),
    );
    expect(globalCss.indexOf(".link-act.is-sub:focus-visible")).toBeGreaterThan(
      globalCss.indexOf(".link-act.is-sub {"),
    );
  });

  it("toggles sidebar with hamburger button, persists in localStorage safely, and defaults collapsed on narrow viewports (P-02)", async () => {
    const user = userEvent.setup();
    const matchMediaSpy = vi
      .spyOn(window, "matchMedia")
      .mockImplementation((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }));

    const { unmount } = renderShell(
      <AppShell health={HEALTHY}>
        <div>Konten utama</div>
      </AppShell>,
    );

    const sidebar = document.getElementById("editorial-sidebar");
    expect(sidebar).not.toBeNull();
    expect(sidebar).not.toHaveAttribute("hidden");

    const hideBtn = screen.getByRole("button", { name: /sembunyikan menu samping/i });
    expect(hideBtn).toHaveAttribute("aria-expanded", "true");
    expect(hideBtn).toHaveAttribute("aria-controls", "editorial-sidebar");

    await user.click(hideBtn);

    expect(window.localStorage.getItem("kliplah:sidebar-collapsed")).toBe("1");
    expect(document.querySelector(".newsroom-grid")).toHaveClass("is-sidebar-collapsed");
    expect(sidebar).toHaveAttribute("hidden");

    const reopenBtn = screen.getByRole("button", { name: /tampilkan menu samping/i });
    expect(reopenBtn).toHaveAttribute("aria-expanded", "false");
    expect(reopenBtn).toHaveAttribute("aria-controls", "editorial-sidebar");

    unmount();

    // Re-mounting reads persisted "1" cleanly, then clicking reopen restores sidebar even if setItem throws
    const setItemSpy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("Quota exceeded", "QuotaExceededError");
    });

    const firstReopenRender = renderShell(
      <AppShell health={HEALTHY}>
        <div>Konten lagi</div>
      </AppShell>,
    );
    expect(document.querySelector(".newsroom-grid")).toHaveClass("is-sidebar-collapsed");
    await user.click(screen.getByRole("button", { name: /tampilkan menu samping/i }));
    expect(document.querySelector(".newsroom-grid")).not.toHaveClass("is-sidebar-collapsed");
    firstReopenRender.unmount();

    setItemSpy.mockRestore();
    window.localStorage.clear();

    // Narrow viewport (<= 900px) defaults collapsed when localStorage has no saved preference
    matchMediaSpy.mockImplementation((query: string) => ({
      matches: query.includes("max-width: 900px"),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    renderShell(
      <AppShell health={HEALTHY}>
        <div>Konten sempit</div>
      </AppShell>,
    );
    expect(document.getElementById("editorial-sidebar")).toHaveAttribute("hidden");
    expect(screen.getByRole("button", { name: /tampilkan menu samping/i })).toBeInTheDocument();
  });

  it("uses editorial card-stack startViewTransition on sidebar navigation and respects prefers-reduced-motion (P-04)", async () => {
    const user = userEvent.setup();
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify(HEALTHY), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );

    const startViewTransition = vi.fn((cb: () => void) => {
      cb();
      return {
        finished: Promise.resolve(),
        ready: Promise.resolve(),
        updateCallbackDone: Promise.resolve(),
        skipTransition: vi.fn(),
      };
    });
    Object.defineProperty(document, "startViewTransition", {
      configurable: true,
      writable: true,
      value: startViewTransition,
    });

    const matchMediaSpy = vi
      .spyOn(window, "matchMedia")
      .mockImplementation((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }));

    renderShell(<AppRoutes />, { initialRoute: "/" });
    await user.click(screen.getByRole("link", { name: "Antrean tinjau" }));

    expect(startViewTransition).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("heading", { name: "Antrean tinjau" })).toBeInTheDocument();

    // Under prefers-reduced-motion: reduce, navigation must bypass startViewTransition
    startViewTransition.mockClear();
    matchMediaSpy.mockImplementation((query: string) => ({
      matches: query.includes("prefers-reduced-motion"),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    await user.click(screen.getByRole("link", { name: "Ditolak" }));
    expect(startViewTransition).not.toHaveBeenCalled();
    expect(screen.getByRole("heading", { name: "Ditolak" })).toBeInTheDocument();

    const globalCss = readFileSync(resolve(process.cwd(), "src/styles/global.css"), "utf-8");
    expect(globalCss).toContain("view-transition-name: page-sheet");
    expect(globalCss).toContain("::view-transition-new(page-sheet)");
    expect(globalCss).toContain("::view-transition-old(page-sheet)");
    expect(globalCss).toContain("@keyframes sheetSlideIn");

    delete (document as unknown as Record<string, unknown>).startViewTransition;
  });

  it("expands sidebar search morph on click or Ctrl+K / '/', loads paginated corpus, navigates with ?highlight=, and restores focus on Esc (P-05)", async () => {
    const user = userEvent.setup();
    const fetchCalls: string[] = [];

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      fetchCalls.push(url);
      if (url.includes("/api/system/health")) {
        return new Response(JSON.stringify(HEALTHY), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.includes("/api/projects")) {
        return new Response(
          JSON.stringify([
            {
              id: "proj-cari-1",
              source_type: "youtube",
              youtube_url: "https://youtube.com/watch?v=1",
              video_id: "1",
              original_filename: null,
              title: "Siniar Teknologi Lokal",
              channel: "Kanal Malam",
              duration_sec: 900,
              has_heatmap: false,
              content_type: "podcast",
              ranges: null,
              focus_prompt: null,
              source_language: "id",
              target_language: "id",
              transcript_source: "whisper",
              moment_source: "ollama",
              max_clips: 5,
              min_clip_sec: 15,
              max_clip_sec: 60,
              style: {},
              style_template_id: null,
              facecam_box: null,
              signals_available: {},
              status: "ready",
              last_completed_stage: "prepare",
              stage_timings: null,
              whisper_model: "medium",
              keep_source: false,
              source_deleted_at: null,
              last_activity_at: "2026-12-03T01:00:00Z",
              first_opened_at: null,
              active_job: null,
              clip_counts: {
                total: 1,
                proposed: 0,
                ready: 0,
                approved: 0,
                rendering: 0,
                rendered: 0,
                render_failed: 0,
                rejected: 1,
              },
              created_at: "2026-12-03T01:00:00Z",
              updated_at: "2026-12-03T01:00:00Z",
              last_error: null,
            },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/api/clips")) {
        return new Response(
          JSON.stringify({
            items: [
              {
                id: "clip-cari-1",
                project_id: "proj-cari-1",
                range_index: 0,
                pieces: [{ start: 10, end: 30 }],
                score: 85,
                reason: null,
                hook_text: "Cara Kerja Sistem Lokal",
                hook_options: ["Cara Kerja Sistem Lokal"],
                captions: {},
                status: "rejected",
                style_override: null,
                output_path: null,
                thumbnail_path: null,
                last_error: null,
                generated_by_model: "gemma",
                created_at: "2026-12-03T01:00:00Z",
                updated_at: "2026-12-03T01:00:00Z",
                duration_sec: 20,
                project_title: "Siniar Teknologi Lokal",
                project_content_type: "podcast",
                platform_uploads: {
                  tiktok: { uploaded: false, uploaded_at: null },
                  reels: { uploaded: false, uploaded_at: null },
                  shorts: { uploaded: false, uploaded_at: null },
                },
                active_render_job: null,
              },
            ],
            total: 1,
            page: 1,
            page_size: 100,
            status_counts: {
              total: 1,
              proposed: 0,
              ready: 0,
              approved: 0,
              rendering: 0,
              rendered: 0,
              render_failed: 0,
              rejected: 1,
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({}), { status: 404 });
    });

    renderShell(
      <AppShell health={HEALTHY}>
        <div>
          <input aria-label="Input uji fokus" />
        </div>
      </AppShell>,
    );

    // Search corpus does not load before first open
    expect(fetchCalls.some((u) => u.includes("/api/clips"))).toBe(false);

    // Typing '/' while typing inside an <input> must NOT open search
    const input = screen.getByLabelText("Input uji fokus");
    input.focus();
    await user.keyboard("/");
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();

    // Global Ctrl+K opens search morph
    await user.keyboard("{Control>}k{/Control}");
    const searchInput = await screen.findByRole("combobox", { name: /cari project, klip/i });
    expect(searchInput).toHaveFocus();

    await user.type(searchInput, "sistem lokal");
    const clipResult = await screen.findByRole("option", { name: /Cara Kerja Sistem Lokal/i });
    expect(clipResult).toHaveTextContent(/Siniar Teknologi Lokal/i);
    expect(clipResult).toHaveTextContent(/Ditolak/i);

    // Minor: the close button's accessible name contains its visible text "Esc"
    expect(screen.getByRole("button", { name: /^Esc,/ })).toBeInTheDocument();
    const clipFetchesAfterFirstOpen = fetchCalls.filter((u) => u.includes("/api/clips")).length;

    // Esc closes search and restores focus cleanly back to previous element
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    expect(input).toHaveFocus();

    // Collapsing sidebar and pressing '/' outside inputs still opens search
    await user.click(screen.getByRole("button", { name: /sembunyikan menu samping/i }));
    document.body.focus();
    await user.keyboard("/");
    expect(await screen.findByRole("combobox", { name: /cari project, klip/i })).toBeInTheDocument();
    // Minor: reopening right away reuses the fresh corpus instead of reloading every clip page
    expect(fetchCalls.filter((u) => u.includes("/api/clips")).length).toBe(clipFetchesAfterFirstOpen);
  });

  it("Minor: when clips fail to load, projects still show and the notice says only part failed", async () => {
    const user = userEvent.setup();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      const json = (body: unknown, status = 200) =>
        new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
      if (url.includes("/api/system/health")) return json(HEALTHY);
      if (url.includes("/api/projects")) {
        return json([{ id: "proj-sebagian", title: "Siniar Tetap Muncul", channel: "Kanal", status: "ready" }]);
      }
      if (url.includes("/api/clips")) return json({ error: { code: "UNKNOWN", message: "rusak" } }, 500);
      return json({}, 404);
    });

    renderShell(
      <AppShell health={HEALTHY}>
        <div />
      </AppShell>,
    );
    await user.keyboard("{Control>}k{/Control}");
    const searchInput = await screen.findByRole("combobox", { name: /cari project, klip/i });
    await user.type(searchInput, "siniar");
    expect(await screen.findByRole("option", { name: /Siniar Tetap Muncul/i })).toBeInTheDocument();
    expect(screen.getByText(/Sebagian data gagal dimuat/i)).toBeInTheDocument();
  });

  it("navigates via Enter from SearchMorph to the clip's route and highlights the matching row (P-05)", async () => {
    const user = userEvent.setup();

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/system/health")) {
        return new Response(JSON.stringify(HEALTHY), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.includes("/api/system/platform-limits")) {
        return new Response(
          JSON.stringify({
            tiktok: { max_sec: 180, estimated: false },
            reels: { max_sec: 90, estimated: false },
            shorts: { max_sec: 60, estimated: false },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/api/projects")) {
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.includes("/api/clips")) {
        return new Response(
          JSON.stringify({
            items: [
              {
                id: "clip-nav-1",
                project_id: "proj-nav-1",
                range_index: 0,
                pieces: [{ start: 0, end: 25 }],
                score: 90,
                reason: null,
                hook_text: "Sorotan Pencarian Editorial",
                hook_options: ["Sorotan Pencarian Editorial"],
                captions: {},
                status: "rejected",
                style_override: null,
                output_path: null,
                thumbnail_path: null,
                last_error: null,
                generated_by_model: "gemma",
                created_at: "2026-12-03T01:00:00Z",
                updated_at: "2026-12-03T01:00:00Z",
                duration_sec: 25,
                project_title: "Project Navigasi",
                project_content_type: "podcast",
                platform_uploads: {
                  tiktok: { uploaded: false, uploaded_at: null },
                  reels: { uploaded: false, uploaded_at: null },
                  shorts: { uploaded: false, uploaded_at: null },
                },
                active_render_job: null,
              },
            ],
            total: 1,
            page: 1,
            page_size: 100,
            status_counts: {
              total: 1,
              proposed: 0,
              ready: 0,
              approved: 0,
              rendering: 0,
              rendered: 0,
              render_failed: 0,
              rejected: 1,
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({}), { status: 404 });
    });

    renderShell(<AppRoutes />, { initialRoute: "/pengaturan" });
    await user.click(screen.getByRole("button", { name: /cari project, klip/i }));
    const searchInput = await screen.findByRole("combobox", { name: /cari project, klip/i });
    await user.type(searchInput, "sorotan pencarian");
    await screen.findByRole("option", { name: /Sorotan Pencarian Editorial/i });

    await user.keyboard("{Enter}");

    expect(await screen.findByRole("heading", { name: "Ditolak" })).toBeInTheDocument();
    const highlightedArticle = await screen.findByRole("heading", {
      name: "Sorotan Pencarian Editorial",
    });
    expect(highlightedArticle.closest("article")).toHaveAttribute("data-highlighted", "true");
    expect(highlightedArticle.closest("article")).toHaveClass("is-search-highlighted");
  });

  it("keeps sidebar DOM node mounted across routes, moves focus to new h1, and exposes filters/queue/theme when collapsed (B-04, B-05, B-01)", async () => {
    const user = userEvent.setup();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      const okJson = (data: unknown) =>
        new Response(JSON.stringify(data), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      if (url.endsWith("/api/system/health")) return okJson(HEALTHY);
      if (url.endsWith("/api/system/render-queue")) return okJson({ paused: false });
      if (url.endsWith("/api/style-templates")) return okJson([]);
      if (url.endsWith("/api/projects")) return okJson([]);
      if (url.includes("/api/clips")) {
        return okJson({
          items: [],
          total: 0,
          page: 1,
          page_size: 20,
          status_counts: {
            proposed: 0,
            ready: 0,
            approved: 0,
            rendering: 0,
            rendered: 0,
            render_failed: 0,
            rejected: 0,
          },
        });
      }
      return new Response(JSON.stringify({}), {
        status: 404,
        headers: { "Content-Type": "application/json" },
      });
    });

    let h1InsideTransitionCallback: string | null = null;
    Object.defineProperty(document, "startViewTransition", {
      configurable: true,
      value: (cb: () => Promise<void> | void) => {
        const finished = Promise.resolve(cb()).then(() => {
          h1InsideTransitionCallback = document.querySelector("#main-content h1")?.textContent ?? null;
        });
        return {
          finished,
          ready: Promise.resolve(),
          updateCallbackDone: finished,
          skipTransition: () => {},
        };
      },
    });

    renderShell(<AppRoutes />, { initialRoute: "/" });
    const asideBefore = document.getElementById("editorial-sidebar") as HTMLElement & { __marker?: string };
    asideBefore.__marker = "persisted";

    await user.click(screen.getByRole("link", { name: "Antrean tinjau" }));

    const newH1 = await screen.findByRole("heading", { level: 1, name: "Antrean tinjau" });
    const asideAfter = document.getElementById("editorial-sidebar") as HTMLElement & { __marker?: string };
    // B-04: Sidebar DOM node is preserved (not remounted) & focus moves to new main h1
    expect(asideAfter).toBe(asideBefore);
    expect(asideAfter.__marker).toBe("persisted");
    // focus moves in a requestAnimationFrame after the route renders
    await waitFor(() => expect(document.activeElement).toBe(newH1));
    await waitFor(() => {
      const announcements = Array.from(document.querySelectorAll('[aria-live="polite"]'))
        .map((el) => el.textContent ?? "")
        .join(" ");
      expect(announcements).toMatch(/Antrean tinjau/i);
    });
    // B-01: Async startViewTransition captures the NEW page h1
    await waitFor(() => {
      expect(h1InsideTransitionCallback).toBe("Antrean tinjau");
    });

    // B-05: Collapsing sidebar keeps theme toggle, render queue pause, and page filters accessible
    await user.click(screen.getByRole("button", { name: /Sembunyikan menu samping/i }));
    const utilityBar = document.querySelector(".main-utility-bar") as HTMLElement;
    const utilityThemeGroup = within(utilityBar).getByRole("group", { name: "Tema" });
    expect(within(utilityThemeGroup).getByRole("button", { name: "Terang" })).toBeInTheDocument();
    expect(await within(utilityBar).findByRole("button", { name: /Jeda/i })).toBeInTheDocument();

    const filterToggle = screen.getByRole("button", { name: /Saring/i });
    await user.click(filterToggle);
    expect(screen.getByLabelText("Project")).toBeInTheDocument();
  });

  it("exposes combobox/listbox/option ARIA on SearchMorph and closes on Escape from result buttons (B-08)", async () => {
    const user = userEvent.setup();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/projects")) {
        return new Response(
          JSON.stringify([{ id: "p-b08", title: "Proyek Uji A11y", status: "ready", content_type: "podcast", source_type: "youtube", clip_counts: { proposed: 0, ready: 0, approved: 0, rendering: 0, rendered: 0, render_failed: 0, rejected: 0 } }]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/api/clips")) {
        return new Response(
          JSON.stringify({ items: [], total: 0, page: 1, page_size: 100 }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({}), { status: 404 });
    });

    renderShell(<AppRoutes />, { initialRoute: "/" });
    const searchBtn = screen.getByRole("button", { name: /cari project, klip/i });
    await user.click(searchBtn);

    const combo = await screen.findByRole("combobox", { name: /cari project, klip/i });
    expect(combo).toHaveAttribute("aria-expanded", "true");
    const listbox = screen.getByRole("listbox", { name: "Hasil pencarian" });
    expect(combo).toHaveAttribute("aria-controls", listbox.id);

    const opt = await within(listbox).findByRole("option", { name: /Proyek Uji A11y/i });
    expect(opt).toHaveAttribute("aria-selected", "true");
    expect(combo).toHaveAttribute("aria-activedescendant", opt.id);

    // Focusing a result option inside the panel and pressing Escape must still close SearchMorph and restore trigger focus
    opt.focus();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByRole("button", { name: /cari project, klip/i }));
    });
  });

  it("renders SearchMorph inside a centered modal dialog outside sidebar/utility clipping across pages", async () => {
    const user = userEvent.setup();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      const okJson = (data: unknown) =>
        new Response(JSON.stringify(data), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      if (url.endsWith("/api/system/health")) return okJson(HEALTHY);
      if (url.endsWith("/api/projects")) return okJson([]);
      if (url.includes("/api/clips")) {
        return okJson({ items: [], total: 0, page: 1, page_size: 100 });
      }
      return new Response(JSON.stringify({}), { status: 404 });
    });

    renderShell(<AppRoutes />, { initialRoute: "/" });
    await user.click(screen.getByRole("button", { name: /Sembunyikan menu samping/i }));
    await user.click(screen.getByRole("button", { name: /cari project, klip/i }));

    const dialog = await screen.findByRole("dialog", { name: /Pencarian cepat/i });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    // Must NOT be clipped inside .main-utility-bar or #editorial-sidebar
    expect(dialog.closest(".main-utility-bar")).toBeNull();
    expect(dialog.closest("#editorial-sidebar")).toBeNull();

    // Clicking backdrop closes modal
    const backdrop = dialog.closest(".search-modal-backdrop") as HTMLElement;
    expect(backdrop).not.toBeNull();
    await user.click(backdrop);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("renders full-bleed .newsroom-grid with sticky .olive-rail and .reading-sheet-inner reading measure container", async () => {
    renderShell(<AppRoutes />, { initialRoute: "/" });
    const grid = document.querySelector(".newsroom-grid");
    const rail = document.querySelector("aside.olive-rail");
    const main = document.querySelector("main.reading-sheet");
    const inner = main?.querySelector(".reading-sheet-inner");
    expect(grid).not.toBeNull();
    expect(rail).not.toBeNull();
    expect(main).not.toBeNull();
    expect(inner).not.toBeNull();
  });

  it("sidebar shows storage warning with link when summary has warnings (P-21)", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/storage/summary")) {
        return new Response(
          JSON.stringify({ data_total_bytes: 1, disk_free_bytes: 1, warnings: ["Sisa disk tinggal 12,0 GB, di bawah batas 20 GB."] }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("{}", { status: 404, headers: { "Content-Type": "application/json" } });
    });
    renderShell(
      <AppShell health={HEALTHY} summary="Ringkasan uji">
        <div>Konten uji</div>
      </AppShell>,
    );
    const aside = document.querySelector("aside") as HTMLElement;
    const warning = await within(aside).findByText("Sisa disk tinggal 12,0 GB, di bawah batas 20 GB.");
    expect(within(warning.parentElement as HTMLElement).getByRole("link", { name: "Kelola penyimpanan" })).toHaveAttribute(
      "href",
      "/penyimpanan",
    );
  });

  it("no storage warning when summary is clean (P-21)", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/storage/summary")) {
        return new Response(JSON.stringify({ data_total_bytes: 1, disk_free_bytes: 1, warnings: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("{}", { status: 404, headers: { "Content-Type": "application/json" } });
    });
    renderShell(
      <AppShell health={HEALTHY} summary="Ringkasan uji">
        <div>Konten uji</div>
      </AppShell>,
    );
    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([u]) => String(u).endsWith("/api/system/storage/summary"))).toBe(true),
    );
    expect(screen.queryByRole("link", { name: "Kelola penyimpanan" })).not.toBeInTheDocument();
  });

  it("AppShell menampilkan model dari health", () => {
    renderShell(
      <AppShell health={{ ...HEALTHY, whisper_model: "large-v3-turbo" }}>
        <div>Konten uji</div>
      </AppShell>,
    );
    const aside = document.querySelector("aside") as HTMLElement;
    expect(within(aside).getByText(/large-v3-turbo/)).toBeInTheDocument();
  });

  it("AppShell: health belum datang menampilkan LoadingRule 'Memeriksa status sistem', bukan teks kapital", () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise(() => {}));
    renderShell(
      <AppShell>
        <div>Konten uji</div>
      </AppShell>,
    );
    const aside = document.querySelector("aside") as HTMLElement;
    expect(within(aside).queryByText("MEMERIKSA STATUS SISTEM")).toBeNull();
    const status = within(aside).getByRole("status");
    expect(status).toHaveTextContent("Memeriksa status sistem");
    expect(within(status).getByText("Memeriksa status sistem")).toHaveClass("sr-only");
  });

  it("AppShell: setelah health datang, refetch tidak mengembalikan keadaan memeriksa", async () => {
    const pendingResolvers: Array<(res: Response) => void> = [];
    let healthCall = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
      if (url.endsWith("/api/system/health")) {
        healthCall += 1;
        if (healthCall === 1) {
          return new Response(JSON.stringify(HEALTHY), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Promise<Response>((resolve) => {
          pendingResolvers.push(resolve);
        });
      }
      return new Response("{}", { status: 404, headers: { "Content-Type": "application/json" } });
    });

    const client = createTestQueryClient();
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/"]}>
          <AppShell>
            <div>Konten uji</div>
          </AppShell>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const aside = document.querySelector("aside") as HTMLElement;
    expect(await within(aside).findByText("SISTEM DAN PENYIMPANAN SIAP")).toBeInTheDocument();

    void client.invalidateQueries({ queryKey: ["system", "health"] });
    await waitFor(() => expect(healthCall).toBeGreaterThanOrEqual(2));

    expect(within(aside).getByText("SISTEM DAN PENYIMPANAN SIAP")).toBeInTheDocument();
    expect(within(aside).queryByText("Memeriksa status sistem")).toBeNull();

    for (const resolve of pendingResolvers) {
      resolve(
        new Response(JSON.stringify(HEALTHY), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    }
  });

  it("AppShell: pilih Otomatis mengikuti prefers-color-scheme dan berubah saat media query berubah", async () => {
    const user = userEvent.setup();
    let prefersLight = true;
    const listeners = new Set<(event: MediaQueryListEvent) => void>();
    const originalMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query === "(prefers-color-scheme: light)" ? prefersLight : false,
      media: query,
      onchange: null,
      addEventListener: (_type: string, cb: (event: MediaQueryListEvent) => void) => {
        listeners.add(cb);
      },
      removeEventListener: (_type: string, cb: (event: MediaQueryListEvent) => void) => {
        listeners.delete(cb);
      },
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => true,
    }));

    try {
      renderShell(
        <AppShell health={HEALTHY}>
          <div>Konten uji</div>
        </AppShell>,
      );

      const autoBtn = screen.getByRole("button", { name: "Otomatis" });
      await user.click(autoBtn);

      expect(window.localStorage.getItem("kliplah:theme")).toBe("auto");
      expect(autoBtn).toHaveAttribute("aria-pressed", "true");
      expect(document.documentElement).toHaveClass("theme-light");

      prefersLight = false;
      for (const listener of listeners) {
        listener({ matches: false } as MediaQueryListEvent);
      }

      await waitFor(() => {
        expect(document.documentElement).toHaveClass("theme-dark");
      });
    } finally {
      window.matchMedia = originalMatchMedia;
    }
  });

  it("[ menutup dan membuka sidebar di layar lebar dan menyimpan nilainya", async () => {
    const user = userEvent.setup();
    renderShell(
      <AppShell health={HEALTHY}>
        <div>Konten utama</div>
      </AppShell>,
    );

    const sidebar = document.getElementById("editorial-sidebar") as HTMLElement;
    expect(sidebar).not.toHaveAttribute("hidden");

    await user.keyboard("[[");
    expect(sidebar).toHaveAttribute("hidden");
    expect(window.localStorage.getItem("kliplah:sidebar-collapsed")).toBe("1");

    await user.keyboard("[[");
    expect(sidebar).not.toHaveAttribute("hidden");
    expect(window.localStorage.getItem("kliplah:sidebar-collapsed")).toBe("0");
  });

  it("[ diabaikan saat fokus di input/textarea, dengan pengubah, atau saat modal terbuka", async () => {
    const user = userEvent.setup();
    renderShell(
      <AppShell health={HEALTHY}>
        <div>
          <input aria-label="Kotak uji" />
          <textarea aria-label="Area uji" />
        </div>
      </AppShell>,
    );

    const sidebar = document.getElementById("editorial-sidebar") as HTMLElement;
    const input = screen.getByLabelText("Kotak uji");
    input.focus();
    await user.keyboard("[[");
    expect(sidebar).not.toHaveAttribute("hidden");

    const textarea = screen.getByLabelText("Area uji");
    textarea.focus();
    await user.keyboard("[[");
    expect(sidebar).not.toHaveAttribute("hidden");

    (document.activeElement as HTMLElement | null)?.blur();
    await user.keyboard("{Control>}[[{/Control}");
    expect(sidebar).not.toHaveAttribute("hidden");
    await user.keyboard("{Alt>}[[{/Alt}");
    expect(sidebar).not.toHaveAttribute("hidden");

    const modal = document.createElement("div");
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    document.body.appendChild(modal);
    try {
      await user.keyboard("[[");
      expect(sidebar).not.toHaveAttribute("hidden");
    } finally {
      modal.remove();
    }
  });

  it("layar sempit: bawaan tertutup walau tersimpan '0'; Menu membuka lembar, Esc/lapisan/navigasi menutup, Tab berputar, dan resize ke lebar memulihkan", async () => {
    const user = userEvent.setup();
    window.localStorage.setItem("kliplah:sidebar-collapsed", "0");

    let isNarrow = true;
    const narrowListeners = new Set<(event: MediaQueryListEvent) => void>();
    const originalMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query === "(max-width: 900px)" ? isNarrow : query === "(prefers-reduced-motion: reduce)",
      media: query,
      onchange: null,
      addEventListener: (_type: string, cb: (event: MediaQueryListEvent) => void) => {
        if (query === "(max-width: 900px)") narrowListeners.add(cb);
      },
      removeEventListener: (_type: string, cb: (event: MediaQueryListEvent) => void) => {
        if (query === "(max-width: 900px)") narrowListeners.delete(cb);
      },
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => true,
    }));

    try {
      renderShell(<AppRoutes />, { initialRoute: "/" });

      const sidebar = document.getElementById("editorial-sidebar") as HTMLElement;
      expect(sidebar).toHaveAttribute("hidden");
      expect(sidebar).toHaveClass("is-sheet");

      const menuBtn = screen.getByRole("button", { name: /Tampilkan menu samping \(\[\)/i });
      await user.click(menuBtn);

      expect(sidebar).not.toHaveAttribute("hidden");
      expect(sidebar).toHaveClass("is-sheet", "is-open");
      expect(document.querySelector(".sidebar-scrim")).not.toBeNull();
      expect(document.body.style.overflow).toBe("hidden");
      expect(window.localStorage.getItem("kliplah:sidebar-collapsed")).toBe("0");

      const closeBtn = screen.getByRole("button", { name: /Sembunyikan menu samping/i });
      await waitFor(() => expect(document.activeElement).toBe(closeBtn));

      // Tab trap: Shift+Tab from first focusable wraps to last; Tab from last wraps to first
      const focusables = Array.from(
        sidebar.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      );
      const firstFocusable = focusables[0];
      const lastFocusable = focusables[focusables.length - 1];
      lastFocusable.focus();
      await user.tab();
      expect(document.activeElement).toBe(firstFocusable);
      await user.tab({ shift: true });
      expect(document.activeElement).toBe(lastFocusable);

      // Esc closes and restores focus to Menu button
      await user.keyboard("{Escape}");
      expect(sidebar).toHaveAttribute("hidden");
      expect(document.querySelector(".sidebar-scrim")).toBeNull();
      expect(document.body.style.overflow).toBe("");
      await waitFor(() => {
        expect(document.activeElement).toBe(
          screen.getByRole("button", { name: /Tampilkan menu samping/i }),
        );
      });

      // Clicking scrim closes sheet
      await user.click(screen.getByRole("button", { name: /Tampilkan menu samping/i }));
      const scrim = document.querySelector(".sidebar-scrim") as HTMLElement;
      await user.click(scrim);
      expect(sidebar).toHaveAttribute("hidden");

      // Selecting a nav link closes sheet and moves focus to new h1
      await user.click(screen.getByRole("button", { name: /Tampilkan menu samping/i }));
      await user.click(within(sidebar).getByRole("link", { name: "Ditolak" }));
      expect(sidebar).toHaveAttribute("hidden");
      const ditolakH1 = await screen.findByRole("heading", { level: 1, name: "Ditolak" });
      await waitFor(() => expect(document.activeElement).toBe(ditolakH1));

      // Open sheet then resize viewport to wide (> 900px)
      await user.click(screen.getByRole("button", { name: /Tampilkan menu samping/i }));
      expect(document.body.style.overflow).toBe("hidden");
      isNarrow = false;
      for (const listener of narrowListeners) {
        listener({ matches: false } as MediaQueryListEvent);
      }
      await waitFor(() => {
        expect(document.querySelector(".sidebar-scrim")).toBeNull();
        expect(document.body.style.overflow).toBe("");
        expect(sidebar).not.toHaveClass("is-sheet");
        expect(sidebar).not.toHaveAttribute("hidden");
      });
      expect(window.localStorage.getItem("kliplah:sidebar-collapsed")).toBe("0");
    } finally {
      window.matchMedia = originalMatchMedia;
      document.body.style.overflow = "";
    }
  });
});
