import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppRoutes } from "../App";
import type { ClipWithStyleOut } from "../api/clips";
import { ClipEditor } from "../editor/ClipEditor";

function LocationEcho() {
  const loc = useLocation();
  return <div data-testid="navigated-to">{`${loc.pathname}${loc.search}`}</div>;
}

function makeClip(overrides: Partial<ClipWithStyleOut> = {}): ClipWithStyleOut {
  return {
    id: "clip-1",
    project_id: "proj-1",
    kind: "short",
    origin: "auto",
    rank: 2,
    score: 90,
    llm_score: 90,
    heatmap_bonus: 0,
    signal_bonus: 0,
    category: "insight",
    reason: "Bagus",
    pieces: [{ project_id: "proj-1", start: 0, end: 15 }],
    layout_segments: [
      {
        start: 0,
        end: 15,
        layout: "fit_blur",
        params: { y: 0, scale: 1 },
        piece_index: 0,
        user_override: true,
      },
    ],
    auto_layout_segments: null,
    style_override: {},
    style: null,
    overlays: [],
    hook_text: "Hook uji",
    hook_options: ["Hook uji"],
    subtitles: [{ id: 1, start: 0.5, end: 3.0, text: "Halo dunia" }],
    captions: {},
    status: "ready",
    needs_rerender: false,
    output_path: null,
    materials_status: "ready",
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
    effective_style: {
      font: { family: "Poppins" },
      hook: { enabled: true, size: 64 },
      subtitle: { size: 56 },
    },
    materials_stale: false,
    ...overrides,
  };
}

function jsonResponse(data: unknown, status = 200) {
  return Promise.resolve(
    new Response(JSON.stringify(data), {
      status,
      headers: { "Content-Type": "application/json" },
    }),
  );
}

function renderAtEdit(initialEntry = "/siap-render/clip-1/sunting") {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <AppRoutes />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("editor/ClipEditor", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    localStorage.setItem("kliplah-theme", "light");
    fetchMock = vi.fn((url: string, init?: RequestInit) => {
      if (url.includes("/api/clips/clip-1/render") && init?.method === "POST") {
        return jsonResponse({ ...makeClip(), status: "queued" });
      }
      if (url.includes("/api/clips/clip-1")) {
        return jsonResponse(makeClip());
      }
      if (url.includes("/api/projects/proj-1/transcript")) {
        return jsonResponse({ language: "id", duration: 60, sentences: [] });
      }
      if (url.includes("/api/projects/proj-1")) {
        return jsonResponse({
          project: {
            id: "proj-1",
            title: "Proyek Uji",
            source_language: "id",
            facecam_box: null,
            style: {},
          },
          active_job: null,
          ranges: [],
        });
      }
      if (url.includes("/api/render/queue")) {
        return jsonResponse({
          avg_render_sec: 40,
          sample_count: 3,
          paused: false,
          queued_count: 0,
          running_count: 0,
        });
      }
      if (url.includes("/api/system/fonts")) {
        return jsonResponse({ fonts: [] });
      }
      if (url.includes("/api/storage/summary")) {
        return jsonResponse({ warnings: [], total_bytes: 0, projects: [] });
      }
      if (url.includes("/api/clips?")) {
        return jsonResponse({ items: [], total: 0, page: 1, page_size: 20 });
      }
      return jsonResponse({});
    });
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it("renders fullscreen route without AppShell sidebar, uses theme-dark editor-root, and keeps theme preference", async () => {
    const { container } = renderAtEdit();
    await screen.findByText(/Klip #2/i);

    expect(container.querySelector(".shell-side")).toBeNull();
    const root = container.querySelector(".editor-root");
    expect(root).not.toBeNull();
    expect(root?.classList.contains("theme-dark")).toBe(true);
    expect(localStorage.getItem("kliplah-theme")).toBe("light");
  });

  it("renders topbar controls: back link, title, save status, undo/redo, render button, shortcuts button", async () => {
    renderAtEdit();
    await screen.findByText(/Klip #2 · Hook uji/);

    expect(screen.getByRole("link", { name: /Siap render/i })).toHaveAttribute(
      "href",
      "/siap-render",
    );
    expect(screen.getByText("Tersimpan")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Urungkan/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /Ulangi/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /Render klip ini/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Pintasan/i })).toBeInTheDocument();
  });

  it("Render calls flushNow then POST render and navigates to /siap-render?highlight=clip-1; shows error on failure", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/siap-render/clip-1/sunting"]}>
          <Routes>
            <Route path="/siap-render/:clipId/sunting" element={<ClipEditor clipId="clip-1" />} />
            <Route path="/siap-render" element={<LocationEcho />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const renderBtn = await screen.findByRole("button", { name: /Render klip ini/i });
    await act(async () => {
      fireEvent.click(renderBtn);
    });

    await waitFor(() => {
      expect(screen.getByTestId("navigated-to")).toHaveTextContent(
        "/siap-render?highlight=clip-1",
      );
    });
  });

  it("shows error banner when POST render fails", async () => {
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (url.includes("/api/clips/clip-1/render") && init?.method === "POST") {
        return jsonResponse({ detail: "Antrean penuh" }, 500);
      }
      if (url.includes("/api/clips/clip-1")) {
        return jsonResponse(makeClip());
      }
      return jsonResponse({});
    });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/siap-render/clip-1/sunting"]}>
          <Routes>
            <Route path="/siap-render/:clipId/sunting" element={<ClipEditor clipId="clip-1" />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const renderBtn = await screen.findByRole("button", { name: /Render klip ini/i });
    await act(async () => {
      fireEvent.click(renderBtn);
    });
    expect(await screen.findByRole("alert")).toBeInTheDocument();
  });

  it("shows lock notice when clip is queued/rendering and rendered notice when rendered", async () => {
    fetchMock.mockImplementation((url: string) => {
      if (url.includes("/api/clips/clip-1")) {
        return jsonResponse(
          makeClip({
            status: "queued",
            active_render_job: { id: "j1", status: "queued" } as never,
          }),
        );
      }
      return jsonResponse({});
    });
    renderAtEdit();
    expect(
      await screen.findByText(
        "Klip sedang dalam antrean render. Suntingan dibuka lagi setelah render selesai atau dibatalkan.",
      ),
    ).toBeInTheDocument();

    fetchMock.mockImplementation((url: string) => {
      if (url.includes("/api/clips/clip-1")) {
        return jsonResponse(makeClip({ status: "rendered" }));
      }
      return jsonResponse({});
    });
    renderAtEdit();
    expect(
      await screen.findByText(
        "Klip ini sudah dirender; suntingan baru berlaku setelah render ulang.",
      ),
    ).toBeInTheDocument();
  });

  it("shows not-found notice and back link when clip does not exist", async () => {
    fetchMock.mockImplementation((url: string) => {
      if (url.includes("/api/clips/clip-404")) {
        return jsonResponse({ detail: "Not found" }, 404);
      }
      return jsonResponse({});
    });
    renderAtEdit("/siap-render/clip-404/sunting");
    expect(await screen.findByText("Klip tidak ditemukan.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Siap render/i })).toHaveAttribute(
      "href",
      "/siap-render",
    );
  });

  it("on narrow viewport turns library content and properties into toggleable drawers without rejection message", async () => {
    vi.stubGlobal(
      "matchMedia",
      vi.fn().mockImplementation((query: string) => ({
        matches: query.includes("max-width"),
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    );

    const { container } = renderAtEdit();
    await screen.findByText(/Klip #2/);

    expect(container.querySelector(".editor-root")).not.toBeNull();
    const propsToggle = screen.getByRole("button", { name: /Properti/i });
    expect(propsToggle).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(propsToggle);
    expect(propsToggle).toHaveAttribute("aria-expanded", "true");
  });

  it("handles Delete/Ctrl+Z/Ctrl+Y/Esc shortcuts globally and ignores them inside text inputs", async () => {
    renderAtEdit();
    await screen.findByText(/Klip #2/);

    // Select subtitle line 1 in timeline
    const subBlock = screen.getByRole("button", {
      name: /Subtitel: Halo dunia/i,
    });
    fireEvent.click(subBlock);
    expect(subBlock).toHaveAttribute("aria-pressed", "true");

    // Typing inside an input ignores Delete and Esc
    const lineInput = screen.getByLabelText(/Teks subtitel/i);
    fireEvent.keyDown(lineInput, { key: "Delete" });
    expect(screen.getByRole("button", { name: /Subtitel: Halo dunia/i })).toBeInTheDocument();

    // Outside inputs: Delete removes selected line, Ctrl+Z undoes, Ctrl+Y redoes, Esc clears selection
    fireEvent.keyDown(window, { key: "Delete" });
    expect(screen.queryByRole("button", { name: /Subtitel: Halo dunia/i })).toBeNull();

    fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    expect(screen.getByRole("button", { name: /Subtitel: Halo dunia/i })).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "y", ctrlKey: true });
    expect(screen.queryByRole("button", { name: /Subtitel: Halo dunia/i })).toBeNull();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.getByRole("heading", { name: "Ringkasan klip" })).toBeInTheDocument();
  });

  it("Penting 4: Render flushes pending edit first, and aborts render if save fails", async () => {
    let failPatch = false;
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (url.includes("/api/clips/clip-1/render") && init?.method === "POST") {
        return jsonResponse({ ...makeClip(), status: "queued" });
      }
      if (url.includes("/api/clips/clip-1") && init?.method === "PATCH") {
        if (failPatch) {
          return jsonResponse({ detail: "Gagal" }, 422);
        }
        return jsonResponse(makeClip({ hook_text: "Baru" }));
      }
      if (url.includes("/api/clips/clip-1")) {
        return jsonResponse(makeClip());
      }
      return jsonResponse({});
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/siap-render/clip-1/sunting"]}>
          <Routes>
            <Route path="/siap-render/:clipId/sunting" element={<ClipEditor clipId="clip-1" />} />
            <Route path="/siap-render" element={<LocationEcho />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await screen.findByText(/Klip #2/);
    // Make a pending edit (Delete subtitle line 1)
    fireEvent.click(screen.getByRole("button", { name: /Subtitel: Halo dunia/i }));
    fireEvent.keyDown(window, { key: "Delete" });

    failPatch = true;
    const renderBtn = screen.getByRole("button", { name: /Render klip ini/i });
    await act(async () => {
      fireEvent.click(renderBtn);
    });

    expect(
      await screen.findByText("Perubahan belum tersimpan. Simpan dulu sebelum merender."),
    ).toBeInTheDocument();
    expect(
      fetchMock.mock.calls.some(
        (c) => String(c[0]).includes("/api/clips/clip-1/render") && c[1]?.method === "POST",
      ),
    ).toBe(false);

    // Now allow PATCH to succeed and click Render again
    failPatch = false;
    await act(async () => {
      fireEvent.click(renderBtn);
    });
    await waitFor(() => {
      expect(screen.getByTestId("navigated-to")).toHaveTextContent(
        "/siap-render?highlight=clip-1",
      );
    });
    expect(
      fetchMock.mock.calls.some(
        (c) => String(c[0]).includes("/api/clips/clip-1") && c[1]?.method === "PATCH",
      ),
    ).toBe(true);
  });
});
