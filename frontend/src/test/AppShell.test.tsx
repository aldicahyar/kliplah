/// <reference types="node" />
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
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

  it("defaults to Mode Gelap (.theme-dark) and persists toggles to Mode Terang (.theme-light) in localStorage", async () => {
    const user = userEvent.setup();
    const { unmount } = renderShell(
      <AppShell health={HEALTHY}>
        <div>Isi</div>
      </AppShell>,
    );

    expect(document.documentElement).toHaveClass("theme-dark");
    expect(document.documentElement).not.toHaveClass("theme-light");
    expect(screen.getByText(/mode gelap/i)).toBeInTheDocument();

    const toLightBtn = screen.getByRole("button", { name: /mode terang/i });
    await user.click(toLightBtn);

    expect(document.documentElement).toHaveClass("theme-light");
    expect(document.documentElement).not.toHaveClass("theme-dark");
    expect(window.localStorage.getItem("kliplah:theme")).toBe("light");

    unmount();

    renderShell(
      <AppShell health={HEALTHY}>
        <div>Isi ulang</div>
      </AppShell>,
    );
    expect(document.documentElement).toHaveClass("theme-light");

    const toDarkBtn = screen.getByRole("button", { name: /mode gelap/i });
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
});
