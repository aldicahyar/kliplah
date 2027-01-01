import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppRoutes } from "../App";
import type { ClipWithStyleOut } from "../api/clips";
import { ClipEditor } from "../editor/ClipEditor";
import { VersionDeleteProvider } from "../components/clipGroup/VersionDeleteProvider";
import { NoticeProvider } from "../components/notice/NoticeProvider";
import { CARD, PREVIEW as BUMPER_PREVIEW } from "./bumperHelpers";
import { NO_COVER, NO_SOURCE_LABEL, YOUTUBE_SOURCE, soloGroup } from "./clipFixtures";
import { COVER, FRAME_BASE, PREVIEW, materials } from "./coverHelpers";

function LocationEcho() {
  const loc = useLocation();
  return <div data-testid="navigated-to">{`${loc.pathname}${loc.search}`}</div>;
}

function makeClip(overrides: Partial<ClipWithStyleOut> = {}): ClipWithStyleOut {
  return {
    id: "clip-1",
    project_id: "proj-1",
    kind: "short",
    aspect: "9:16",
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
      font_family: "Poppins",
      hook: { enabled: true, size: 64 },
      subtitle: { size: 56 },
    },
    materials_stale: false,
    ...NO_SOURCE_LABEL,
    ...NO_COVER,
    group: soloGroup("clip-1", "9:16", "ready"),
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
      <NoticeProvider>
        <VersionDeleteProvider>
          <MemoryRouter initialEntries={[initialEntry]}>
            <AppRoutes />
          </MemoryRouter>
        </VersionDeleteProvider>
      </NoticeProvider>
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

  it("loads the file of the clip's own font, never another font under its name", async () => {
    const loaded: string[] = [];
    vi.stubGlobal(
      "FontFace",
      class {
        constructor(family: string, source: string) {
          loaded.push(`${family} ${source}`);
        }
        load() {
          return Promise.resolve(this);
        }
      },
    );
    Object.defineProperty(document, "fonts", { value: { add: vi.fn() }, configurable: true });
    const respond = fetchMock.getMockImplementation();
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (url.includes("/api/system/fonts")) {
        return jsonResponse({
          fonts: [
            { family: "Anton", file: "Anton.ttf", file_url: "/fonts/anton" },
            { family: "Rubik Bold", file: "Rubik.ttf", file_url: "/fonts/rubik" },
          ],
        });
      }
      if (url.endsWith("/api/clips/clip-1")) {
        const clip = makeClip();
        return jsonResponse(
          makeClip({ effective_style: { ...clip.effective_style, font_family: "Rubik Bold" } }),
        );
      }
      return respond?.(url, init);
    });
    renderAtEdit();
    await screen.findByText(/Klip #2/i);
    // Anton belongs to the title panel gallery that is open with the editor.
    await waitFor(() =>
      expect([...loaded].sort()).toEqual(["Anton url(/fonts/anton)", "Rubik Bold url(/fonts/rubik)"]),
    );
    Reflect.deleteProperty(document, "fonts");
  });

  it("applying a style preset saves once and one undo restores look and caption lines", async () => {
    const preset = {
      id: "satu-kata",
      name: "Satu Kata",
      description: "Uji.",
      style: { font_family: "Bebas Neue", subtitle: { words_per_line: 1 } },
    };
    const savedClip = makeClip();
    const patches: Array<Record<string, unknown>> = [];
    const respond = fetchMock.getMockImplementation();
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (url.includes("/api/system/style-presets")) return jsonResponse({ presets: [preset] });
      if (url.includes("/api/clips/clip-1") && init?.method === "PATCH") {
        const patch = JSON.parse(String(init.body));
        patches.push(patch);
        return jsonResponse(
          makeClip({
            subtitles: patch.subtitles,
            effective_style: { ...savedClip.effective_style, ...patch.style_override },
          }),
        );
      }
      return respond?.(url, init);
    });
    renderAtEdit();
    await screen.findByText(/Klip #2/i);
    fireEvent.click(screen.getByRole("button", { name: "Gaya" }));
    fireEvent.click(await screen.findByRole("button", { name: "Terapkan preset Satu Kata: Uji." }));

    await waitFor(() => expect(patches).toHaveLength(1), { timeout: 3000 });
    expect(patches[0].style_override).toMatchObject({ font_family: "Bebas Neue" });
    expect(patches[0].subtitles).toMatchObject([{ text: "Halo" }, { text: "dunia" }]);
    await screen.findByText("Tersimpan");

    fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    expect(screen.getByRole("button", { name: /Urungkan/i })).toBeDisabled();
    await waitFor(() => expect(patches).toHaveLength(2), { timeout: 3000 });
    expect(patches[1].style_override).toEqual(savedClip.effective_style);
    expect(patches[1].subtitles).toEqual(savedClip.subtitles);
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

  it("ignores editor shortcuts while an animation picker is open", async () => {
    renderAtEdit();
    await screen.findByText(/Klip #2/);
    fireEvent.click(screen.getByRole("button", { name: /Subtitel: Halo dunia/i }));
    fireEvent.click(screen.getByRole("button", { name: "Animasi baris: Ikuti klip" }));
    const tile = screen.getByRole("radio", { name: "Per kata" });

    for (const target of [tile, document.body]) {
      fireEvent.keyDown(target, { key: "Delete" });
      fireEvent.keyDown(target, { key: "Escape" });
      fireEvent.keyDown(target, { key: "?" });
    }
    expect(screen.getByRole("textbox", { name: /Teks subtitel/i })).toHaveValue("Halo dunia");
    expect(screen.queryByRole("dialog", { name: "Daftar pintasan" })).toBeNull();

    // One pick is one undo step; undo pressed behind an open picker does nothing.
    fireEvent.click(tile);
    fireEvent.click(screen.getByRole("button", { name: "Animasi baris: Per kata" }));
    fireEvent.keyDown(document.body, { key: "z", ctrlKey: true });
    expect(screen.getByRole("radio", { name: "Per kata" })).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "Tutup (Esc)" }));
    fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    expect(screen.getByRole("button", { name: "Animasi baris: Ikuti klip" })).toBeInTheDocument();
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

  it("Task 4: dragging a label in timeline produces one history entry and one PATCH {overlays} after 800ms", async () => {
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      cb(0);
      return 1;
    });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());

    const clipWithLabel = makeClip({
      overlays: [
        {
          id: "lbl-1",
          type: "label",
          start: 2,
          end: 5,
          x: 0.5,
          y: 0.35,
          rotation: 0,
          text: "Label uji",
          style: {},
        },
      ],
    });
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (url.includes("/api/clips/clip-1") && init?.method === "PATCH") {
        const body = JSON.parse(String(init.body));
        return jsonResponse({ ...clipWithLabel, ...body });
      }
      if (url.includes("/api/clips/clip-1")) {
        return jsonResponse(clipWithLabel);
      }
      if (url.includes("/api/projects/proj-1/transcript")) {
        return jsonResponse({ language: "id", duration: 60, sentences: [] });
      }
      if (url.includes("/api/projects/proj-1")) {
        return jsonResponse({
          project: { id: "proj-1", title: "P", source_language: "id", facecam_box: null, style: {} },
          active_job: null,
          ranges: [],
        });
      }
      return jsonResponse({});
    });

    const { container } = renderAtEdit();
    await screen.findByText(/Klip #2/);

    const lbl = container.querySelector('[data-lane="teks"][data-id="lbl-1"]') as HTMLElement;
    expect(lbl).not.toBeNull();
    vi.spyOn(lbl, "getBoundingClientRect").mockReturnValue({
      left: 80,
      top: 0,
      width: 120,
      height: 20,
      right: 200,
      bottom: 20,
      x: 80,
      y: 0,
      toJSON: () => {},
    });

    // view.pxPerSec defaults to 53.33 (fit 800px / 15s) -> move 54px right (~1s)
    fireEvent(lbl, new MouseEvent("pointerdown", { bubbles: true, clientX: 140 }));
    fireEvent(lbl, new MouseEvent("pointermove", { bubbles: true, clientX: 160 }));
    fireEvent(lbl, new MouseEvent("pointermove", { bubbles: true, clientX: 194 }));
    fireEvent(lbl, new MouseEvent("pointerup", { bubbles: true, clientX: 194 }));

    await act(async () => {
      await new Promise((r) => setTimeout(r, 900));
    });

    const patches = fetchMock.mock.calls.filter(
      (c) => String(c[0]).includes("/api/clips/clip-1") && c[1]?.method === "PATCH",
    );
    expect(patches).toHaveLength(1);
    const patchBody = JSON.parse(String(patches[0][1]?.body));
    expect(Object.keys(patchBody)).toEqual(["overlays"]);
    expect(patchBody.overlays[0].start).toBeGreaterThan(2);

    // Undo restores original [2, 5] in one step
    fireEvent.click(screen.getByRole("button", { name: "Urungkan" }));
    const restored = container.querySelector('[data-lane="teks"][data-id="lbl-1"]') as HTMLElement;
    expect(restored.getAttribute("aria-label")).toContain("00:02,00 sampai 00:05,00");
  });

  it("Task 5: dragging Video end sends one {pieces} PATCH, and 422 failure shows error banner and keeps old bounds", async () => {
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      cb(0);
      return 1;
    });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());

    const baseClip = makeClip({
      pieces: [{ project_id: "proj-1", start: 10, end: 25 }],
    });
    let failTrim = false;
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (url.includes("/api/clips/clip-1") && init?.method === "PATCH") {
        if (failTrim) {
          return jsonResponse(
            { error: { code: "INVALID", message: "Potongan melewati batas unduhan" } },
            422,
          );
        }
        const body = JSON.parse(String(init.body));
        return jsonResponse({ ...baseClip, pieces: body.pieces });
      }
      if (url.includes("/api/clips/clip-1")) {
        return jsonResponse(baseClip);
      }
      if (url.includes("/api/projects/proj-1/transcript")) {
        return jsonResponse({ language: "id", duration: 60, sentences: [] });
      }
      if (url.includes("/api/projects/proj-1")) {
        return jsonResponse({
          project: { id: "proj-1", title: "P", source_language: "id", duration_sec: 60, facecam_box: null, style: {} },
          active_job: null,
          ranges: [{ start: 5, end: 40 }],
        });
      }
      return jsonResponse({});
    });

    const { container } = renderAtEdit();
    await screen.findByText(/Klip #2/);

    const piece0 = container.querySelector('[data-lane="video"][data-id="0"]') as HTMLElement;
    const endHandle = piece0.querySelector('[data-zone="end"]') as HTMLElement;
    vi.spyOn(piece0, "getBoundingClientRect").mockReturnValue({
      left: 266,
      top: 0,
      width: 800,
      height: 20,
      right: 1066,
      bottom: 20,
      x: 266,
      y: 0,
      toJSON: () => {},
    });

    // Success trim: +106px (~2s at 53.33 px/s)
    fireEvent(endHandle, new MouseEvent("pointerdown", { bubbles: true, clientX: 1064 }));
    fireEvent(endHandle, new MouseEvent("pointermove", { bubbles: true, clientX: 1170 }));
    await act(async () => {
      fireEvent(endHandle, new MouseEvent("pointerup", { bubbles: true, clientX: 1170 }));
    });

    const patches = fetchMock.mock.calls.filter(
      (c) => String(c[0]).includes("/api/clips/clip-1") && c[1]?.method === "PATCH",
    );
    expect(patches).toHaveLength(1);
    const body = JSON.parse(String(patches[0][1]?.body));
    expect(Object.keys(body)).toEqual(["pieces"]);
    expect(body.pieces[0].end).toBeGreaterThan(25);

    // Failed 422 trim: shows error banner and keeps old bounds
    failTrim = true;
    const piece0After = container.querySelector('[data-lane="video"][data-id="0"]') as HTMLElement;
    const endHandleAfter = piece0After.querySelector('[data-zone="end"]') as HTMLElement;
    fireEvent(endHandleAfter, new MouseEvent("pointerdown", { bubbles: true, clientX: 1064 }));
    fireEvent(endHandleAfter, new MouseEvent("pointermove", { bubbles: true, clientX: 964 }));
    await act(async () => {
      fireEvent(endHandleAfter, new MouseEvent("pointerup", { bubbles: true, clientX: 964 }));
    });

    expect(
      await screen.findByText(
        "Gagal memangkas klip: Potongan melewati batas unduhan. Batas klip tidak berubah.",
      ),
    ).toBeInTheDocument();
    expect(container.querySelector(".editor-timeline-trim-ghost")).toBeNull();
    const videoBlock = container.querySelector('[data-lane="video"][data-id="0"]') as HTMLElement;
    expect(videoBlock.getAttribute("aria-label")).toContain("00:00,00 sampai 00:16,99");
  });

  it("Penting 4: trim error banner shows new backend message even when a prior saveError existed", async () => {
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      cb(0);
      return 1;
    });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());

    const baseClip = makeClip({
      pieces: [{ project_id: "proj-1", start: 10, end: 25 }],
    });
    let patchCount = 0;
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (url.includes("/api/clips/clip-1") && init?.method === "PATCH") {
        patchCount += 1;
        if (patchCount === 1) {
          return jsonResponse({ error: { code: "ERR", message: "Galat simpan lama" } }, 422);
        }
        if (patchCount === 2) {
          // Flush retry succeeds so trim proceeds
          return jsonResponse({ ...baseClip, hook_text: "Diubah" });
        }
        return jsonResponse({ error: { code: "ERR", message: "Galat pangkas baru" } }, 422);
      }
      if (url.includes("/api/clips/clip-1")) {
        return jsonResponse(baseClip);
      }
      if (url.includes("/api/projects/proj-1/transcript")) {
        return jsonResponse({ language: "id", duration: 60, sentences: [] });
      }
      if (url.includes("/api/projects/proj-1")) {
        return jsonResponse({
          project: { id: "proj-1", title: "P", source_language: "id", duration_sec: 60, facecam_box: null, style: {} },
          active_job: null,
          ranges: [{ start: 5, end: 40 }],
        });
      }
      return jsonResponse({});
    });

    const { container } = renderAtEdit();
    await screen.findByText(/Klip #2/);

    // Trigger a prior save error (delete line 1 -> autosave -> 422 "Galat simpan lama")
    fireEvent.click(screen.getByRole("button", { name: /Subtitel: Halo dunia/i }));
    fireEvent.keyDown(window, { key: "Delete" });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 900));
    });
    expect(await screen.findByText("Galat simpan lama")).toBeInTheDocument();

    // Now drag Video end to trim -> flush succeeds, trim fails with "Galat pangkas baru"
    const piece0 = container.querySelector('[data-lane="video"][data-id="0"]') as HTMLElement;
    const endHandle = piece0.querySelector('[data-zone="end"]') as HTMLElement;
    vi.spyOn(piece0, "getBoundingClientRect").mockReturnValue({
      left: 266,
      top: 0,
      width: 800,
      height: 20,
      right: 1066,
      bottom: 20,
      x: 266,
      y: 0,
      toJSON: () => {},
    });
    fireEvent(endHandle, new MouseEvent("pointerdown", { bubbles: true, clientX: 1064 }));
    fireEvent(endHandle, new MouseEvent("pointermove", { bubbles: true, clientX: 1170 }));
    await act(async () => {
      fireEvent(endHandle, new MouseEvent("pointerup", { bubbles: true, clientX: 1170 }));
    });

    expect(
      await screen.findByText("Gagal memangkas klip: Galat pangkas baru. Batas klip tidak berubah."),
    ).toBeInTheDocument();
  });

  it("Task 6: handles S/Ctrl+B, Q/W, Ctrl+D, N, Ctrl+= with preventDefault and respects locked", async () => {
    const clipWithLabel = makeClip({
      overlays: [
        {
          id: "lbl-1",
          type: "label",
          start: 2,
          end: 6,
          x: 0.5,
          y: 0.35,
          rotation: 0,
          text: "Label uji",
          style: {},
        },
      ],
    });
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (url.includes("/api/clips/clip-1") && init?.method === "PATCH") {
        const body = JSON.parse(String(init.body));
        return jsonResponse({ ...clipWithLabel, ...body });
      }
      if (url.includes("/api/clips/clip-1")) {
        return jsonResponse(clipWithLabel);
      }
      if (url.includes("/api/projects/proj-1/transcript")) {
        return jsonResponse({ language: "id", duration: 60, sentences: [] });
      }
      if (url.includes("/api/projects/proj-1")) {
        return jsonResponse({
          project: { id: "proj-1", title: "P", source_language: "id", duration_sec: 60, facecam_box: null, style: {} },
          active_job: null,
          ranges: [],
        });
      }
      return jsonResponse({});
    });

    const { container } = renderAtEdit();
    await screen.findByText(/Klip #2/);

    // Move playhead to 4s via ruler click
    const ruler = container.querySelector(".editor-timeline-ruler") as HTMLElement;
    vi.spyOn(ruler, "getBoundingClientRect").mockReturnValue({
      left: 0,
      top: 0,
      width: 800,
      height: 24,
      right: 800,
      bottom: 24,
      x: 0,
      y: 0,
      toJSON: () => {},
    });
    // pxPerSec at 800w / 15s = 53.33 -> 4s = 213.3px
    fireEvent(ruler, new MouseEvent("pointerdown", { bubbles: true, clientX: 213.3 }));

    // Select label and press S -> splits label at 4s (2 labels)
    fireEvent.click(container.querySelector('[data-lane="teks"][data-id="lbl-1"]') as HTMLElement);
    const sEvt = new KeyboardEvent("keydown", { key: "s", bubbles: true, cancelable: true });
    act(() => {
      window.dispatchEvent(sEvt);
    });
    expect(sEvt.defaultPrevented).toBe(true);
    expect(container.querySelectorAll('[data-lane="teks"][data-kind="overlay"]')).toHaveLength(2);

    // Ctrl+D duplicates selected label and selects the copy
    const dEvt = new KeyboardEvent("keydown", { key: "d", ctrlKey: true, bubbles: true, cancelable: true });
    act(() => {
      window.dispatchEvent(dEvt);
    });
    expect(dEvt.defaultPrevented).toBe(true);
    expect(container.querySelectorAll('[data-lane="teks"][data-kind="overlay"]')).toHaveLength(3);

    // N toggles magnet and writes localStorage
    const nEvt = new KeyboardEvent("keydown", { key: "n", bubbles: true, cancelable: true });
    act(() => {
      window.dispatchEvent(nEvt);
    });
    expect(nEvt.defaultPrevented).toBe(true);
    expect(localStorage.getItem("kliplah:editor-snap")).toBe("0");

    // Ctrl+= zooms in
    const zoomInput = screen.getByRole("slider", { name: "Zoom lajur waktu" }) as HTMLInputElement;
    const beforeZoom = Number(zoomInput.value);
    const zoomEvt = new KeyboardEvent("keydown", { key: "=", ctrlKey: true, bubbles: true, cancelable: true });
    act(() => {
      window.dispatchEvent(zoomEvt);
    });
    expect(zoomEvt.defaultPrevented).toBe(true);
    expect(Number(zoomInput.value)).toBeGreaterThan(beforeZoom);

    // W on Video sends one {pieces} PATCH
    fireEvent.click(container.querySelector('[data-lane="video"][data-id="0"]') as HTMLElement);
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "w", bubbles: true, cancelable: true }));
    });
    const patches = fetchMock.mock.calls.filter(
      (c) => String(c[0]).includes("/api/clips/clip-1") && c[1]?.method === "PATCH",
    );
    expect(patches.length).toBeGreaterThanOrEqual(1);
    const lastPatch = patches[patches.length - 1];
    expect(Object.keys(JSON.parse(String(lastPatch[1]?.body)))).toEqual(["pieces"]);
  });

  it("Task 7: Alt+Arrow sequence within 400ms commits once and sends one PATCH; Alt+Arrow preventsDefault and does not seek", async () => {
    const clipWithLabel = makeClip({
      overlays: [
        {
          id: "lbl-1",
          type: "label",
          start: 2,
          end: 6,
          x: 0.5,
          y: 0.35,
          rotation: 0,
          text: "Label uji",
          style: {},
        },
      ],
    });
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (url.includes("/api/clips/clip-1") && init?.method === "PATCH") {
        const body = JSON.parse(String(init.body));
        return jsonResponse({ ...clipWithLabel, ...body });
      }
      if (url.includes("/api/clips/clip-1")) {
        return jsonResponse(clipWithLabel);
      }
      if (url.includes("/api/projects/proj-1/transcript")) {
        return jsonResponse({ language: "id", duration: 60, sentences: [] });
      }
      if (url.includes("/api/projects/proj-1")) {
        return jsonResponse({
          project: { id: "proj-1", title: "P", source_language: "id", duration_sec: 60, facecam_box: null, style: {} },
          active_job: null,
          ranges: [],
        });
      }
      return jsonResponse({});
    });

    const { container } = renderAtEdit();
    await screen.findByText(/Klip #2/);

    const lbl = container.querySelector('[data-lane="teks"][data-id="lbl-1"]') as HTMLElement;
    lbl.focus();

    const ev1 = new KeyboardEvent("keydown", { key: "ArrowRight", altKey: true, bubbles: true, cancelable: true });
    const ev2 = new KeyboardEvent("keydown", { key: "ArrowRight", altKey: true, bubbles: true, cancelable: true });
    act(() => {
      lbl.dispatchEvent(ev1);
      lbl.dispatchEvent(ev2);
    });
    expect(ev1.defaultPrevented).toBe(true);
    expect(ev2.defaultPrevented).toBe(true);

    // Wait 400ms commit + 800ms autosave
    await act(async () => {
      await new Promise((r) => setTimeout(r, 1350));
    });

    const patches = fetchMock.mock.calls.filter(
      (c) => String(c[0]).includes("/api/clips/clip-1") && c[1]?.method === "PATCH",
    );
    expect(patches).toHaveLength(1);
    const body = JSON.parse(String(patches[0][1]?.body));
    expect(body.overlays[0].start).toBe(2.2);
    expect(body.overlays[0].end).toBe(6.2);

    // Undo reverts both 0.1s nudges in one step
    fireEvent.click(screen.getByRole("button", { name: "Urungkan" }));
    const restored = container.querySelector('[data-lane="teks"][data-id="lbl-1"]') as HTMLElement;
    expect(restored.getAttribute("aria-label")).toContain("00:02,00 sampai 00:06,00");
  });

  it("Minor 3: EditorLibrary uses updated onCategory after viewport becomes narrow so clicking category opens drawer", async () => {
    let listener: ((e: MediaQueryListEvent) => void) | null = null;
    const mql = {
      matches: false,
      media: "(max-width: 960px)",
      addEventListener: (_: string, cb: (e: MediaQueryListEvent) => void) => {
        listener = cb;
      },
      removeEventListener: vi.fn(),
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    };
    vi.stubGlobal("matchMedia", vi.fn(() => mql));

    const { container } = renderAtEdit();
    await screen.findByText(/Klip #2/);
    expect(container.querySelector(".editor-library.is-drawer")).toBeNull();

    // Viewport narrows
    act(() => {
      listener?.({ matches: true } as MediaQueryListEvent);
    });
    const lib = container.querySelector(".editor-library") as HTMLElement;
    expect(lib.classList.contains("is-drawer")).toBe(true);
    expect(lib.classList.contains("is-open")).toBe(false);

    // Click category "Subtitel" -> must open drawer
    fireEvent.click(screen.getByRole("button", { name: "Subtitel" }));
    expect(lib.classList.contains("is-open")).toBe(true);
  });

  it("V13c Task 2: rapid arrow nudges on focused stage label produce 1 history entry and 1 PATCH", async () => {
    const clipWithLabel = makeClip({
      overlays: [
        {
          id: "lbl-1",
          type: "label",
          start: 0,
          end: 5,
          x: 0.5,
          y: 0.35,
          rotation: 0,
          text: "Catatan",
          style: { size: 56, color: "#FFFFFF" },
        },
      ],
    });
    const fetchMock = vi.mocked(globalThis.fetch);
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes("/api/clips/clip-1") && init?.method === "PATCH") {
        const body = JSON.parse(String(init.body));
        return jsonResponse({ ...clipWithLabel, ...body });
      }
      if (url.includes("/api/clips/clip-1")) {
        return jsonResponse(clipWithLabel);
      }
      if (url.includes("/api/projects/proj-1/transcript")) {
        return jsonResponse({ language: "id", duration: 60, sentences: [] });
      }
      if (url.includes("/api/projects/proj-1")) {
        return jsonResponse({
          project: { id: "proj-1", title: "P", source_language: "id", duration_sec: 60, facecam_box: null, style: {} },
          active_job: null,
          ranges: [],
        });
      }
      return jsonResponse({});
    });

    const { container } = renderAtEdit();
    await screen.findByText(/Klip #2/);

    const timelineLbl = container.querySelector('[data-lane="teks"][data-id="lbl-1"]') as HTMLElement;
    fireEvent.click(timelineLbl);
    const stageLbl = container.querySelector('.editor-stage-canvas [data-stage-key="overlay:lbl-1"]') as HTMLElement;
    expect(stageLbl).not.toBeNull();
    stageLbl.focus();

    act(() => {
      stageLbl.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
      stageLbl.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
    });

    await act(async () => {
      await new Promise((r) => setTimeout(r, 1350));
    });

    const patches = fetchMock.mock.calls.filter(
      (c) => String(c[0]).includes("/api/clips/clip-1") && c[1]?.method === "PATCH",
    );
    expect(patches).toHaveLength(1);
    const body = JSON.parse(String(patches[0][1]?.body));
    expect(body.overlays[0].x).toBe(0.52);

    // ArrowRight outside stage advances playhead by 1 frame (00:00,00 -> 00:00,03)
    expect(screen.getByText("00:00,00 / 00:15,00")).toBeInTheDocument();
    document.body.focus();
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
    });
    expect(stageLbl.style.left).toBe("52%");
    expect(screen.getByText("00:00,03 / 00:15,00")).toBeInTheDocument();
  });

  it("V13c Task 3: typing Space/Delete/S/Q/W/J/K/L inside inline stage textarea does not trigger editor shortcuts", async () => {
    const pauseSpy = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    const clipWithLabel = makeClip({
      overlays: [
        {
          id: "lbl-1",
          type: "label",
          start: 0,
          end: 5,
          x: 0.5,
          y: 0.35,
          rotation: 0,
          text: "Catatan",
          style: { size: 56, color: "#FFFFFF" },
        },
      ],
    });
    const fetchMock = vi.mocked(globalThis.fetch);
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/api/clips/clip-1")) return jsonResponse(clipWithLabel);
      if (url.includes("/api/projects/proj-1/transcript")) {
        return jsonResponse({ language: "id", duration: 60, sentences: [] });
      }
      if (url.includes("/api/projects/proj-1")) {
        return jsonResponse({
          project: { id: "proj-1", title: "P", source_language: "id", duration_sec: 60, facecam_box: null, style: {} },
          active_job: null,
          ranges: [],
        });
      }
      return jsonResponse({});
    });

    const { container } = renderAtEdit();
    await screen.findByText(/Klip #2/);

    const stageLbl = container.querySelector('.editor-stage-canvas [data-stage-key="overlay:lbl-1"]') as HTMLElement;
    fireEvent.doubleClick(stageLbl);
    const ta = container.querySelector("textarea.editor-stage-inline-input") as HTMLTextAreaElement;
    expect(ta).not.toBeNull();

    // Typing Delete/Space/S/Q/W/J/K/L inside textarea must NOT delete, seek, or pause
    for (const key of [" ", "Delete", "s", "q", "w", "j", "k", "l"]) {
      const ev = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
      ta.dispatchEvent(ev);
      expect(ev.defaultPrevented).toBe(false);
    }
    fireEvent.change(ta, { target: { value: "Catatan jkl" } });
    expect(ta.value).toBe("Catatan jkl");
    expect(pauseSpy).not.toHaveBeenCalled();
    expect(screen.getByText("00:00,00 / 00:15,00")).toBeInTheDocument();
    expect(container.querySelector('[data-stage-key="overlay:lbl-1"]')).not.toBeNull();
    pauseSpy.mockRestore();
  });

  it("V13c Task 5: J/K/L playback shortcuts, ? opens shortcut panel with focus, Esc closes & restores focus without clearing selection", async () => {
    const pauseSpy = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    const { container } = renderAtEdit();
    await screen.findByText(/Klip #2/);

    // Select a subtitle block so we can verify Esc closes panel without clearing selection
    const subBlock = container.querySelector('[data-lane="subtitel"][data-id="1"]') as HTMLElement;
    fireEvent.click(subBlock);
    expect(subBlock.getAttribute("aria-pressed")).toBe("true");

    // L seeks forward 1s (00:00,00 -> 00:01,00), K calls pause, J seeks back 1s (00:01,00 -> 00:00,00)
    const evL = new KeyboardEvent("keydown", { key: "l", bubbles: true, cancelable: true });
    act(() => { window.dispatchEvent(evL); });
    expect(evL.defaultPrevented).toBe(true);
    expect(screen.getByText("00:01,00 / 00:15,00")).toBeInTheDocument();

    const evK = new KeyboardEvent("keydown", { key: "k", bubbles: true, cancelable: true });
    act(() => { window.dispatchEvent(evK); });
    expect(evK.defaultPrevented).toBe(true);
    expect(pauseSpy).toHaveBeenCalledTimes(1);

    const evJ = new KeyboardEvent("keydown", { key: "j", bubbles: true, cancelable: true });
    act(() => { window.dispatchEvent(evJ); });
    expect(evJ.defaultPrevented).toBe(true);
    expect(screen.getByText("00:00,00 / 00:15,00")).toBeInTheDocument();
    pauseSpy.mockRestore();

    // ? opens shortcut panel and moves focus to panel
    const shortcutBtn = screen.getByRole("button", { name: "Pintasan (?)" });
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "?", shiftKey: true, bubbles: true, cancelable: true }));
    });
    const panel = screen.getByRole("dialog", { name: "Daftar pintasan" });
    expect(document.activeElement).toBe(panel);
    expect(panel.textContent).toContain("J / K / L");

    // Esc closes panel, returns focus to Pintasan (?) button, and preserves selection
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(screen.queryByRole("dialog", { name: "Daftar pintasan" })).toBeNull();
    expect(document.activeElement).toBe(shortcutBtn);
    expect(subBlock.getAttribute("aria-pressed")).toBe("true");
  });

  it("Minor 5: focused stage element that is NOT selected lets ArrowRight move playhead without nudging element", async () => {
    const clipWithLabel = makeClip({
      overlays: [
        {
          id: "lbl-1",
          type: "label",
          start: 0,
          end: 5,
          x: 0.5,
          y: 0.35,
          rotation: 0,
          text: "Catatan",
          style: { size: 56, color: "#FFFFFF" },
        },
      ],
    });
    const fetchMock = vi.mocked(globalThis.fetch);
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/api/clips/clip-1")) return jsonResponse(clipWithLabel);
      if (url.includes("/api/projects/proj-1/transcript")) {
        return jsonResponse({ language: "id", duration: 60, sentences: [] });
      }
      if (url.includes("/api/projects/proj-1")) {
        return jsonResponse({
          project: { id: "proj-1", title: "P", source_language: "id", duration_sec: 60, facecam_box: null, style: {} },
          active_job: null,
          ranges: [],
        });
      }
      return jsonResponse({});
    });

    const { container } = renderAtEdit();
    await screen.findByText(/Klip #2/);

    const stageLbl = container.querySelector('.editor-stage-canvas [data-stage-key="overlay:lbl-1"]') as HTMLElement;
    stageLbl.focus(); // Focused via Tab, selection is still null

    expect(screen.getByText("00:00,00 / 00:15,00")).toBeInTheDocument();
    act(() => {
      stageLbl.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
    });
    expect(stageLbl.style.left).toBe("50%");
    expect(screen.getByText("00:00,03 / 00:15,00")).toBeInTheDocument();
  });

  it("V15d Item 6: ClipEditor clears stale transition selection on undo while keeping valid zoom selection across unrelated undo/redo", async () => {
    const clip = makeClip({
      effects: [{ id: "z1", type: "zoom", start: 1, end: 4, scale: 1.4, x: 0.5, y: 0.5, motion: "smooth" }],
      layout_segments: [
        { start: 0, end: 5, layout: "fit_blur", params: { y: 0, scale: 1 }, piece_index: 0, user_override: false },
        { start: 5, end: 15, layout: "face_crop", params: { x: 0.5, zoom: 1 }, piece_index: 0, user_override: false },
      ],
    });
    const fetchMock = vi.mocked(globalThis.fetch);
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/api/clips/clip-1")) return jsonResponse(clip);
      if (url.includes("/api/projects/proj-1/transcript")) {
        return jsonResponse({ language: "id", duration: 60, sentences: [] });
      }
      if (url.includes("/api/projects/proj-1")) {
        return jsonResponse({
          project: { id: "proj-1", title: "P", source_language: "id", duration_sec: 60, facecam_box: null, style: {} },
          active_job: null,
          ranges: [],
        });
      }
      return jsonResponse({});
    });

    renderAtEdit();
    await screen.findByText(/Klip #2/);

    const propsPanel = screen.getByRole("complementary", { name: "Panel properti" });

    // 1) Open Efek tab, add transition -> Transisi panel shows -> Undo clears stale selection and panel
    fireEvent.click(screen.getByRole("button", { name: "Efek" }));
    fireEvent.click(screen.getByRole("button", { name: "Celup hitam" }));
    expect(await within(propsPanel).findByRole("heading", { name: "Transisi" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Urungkan" }));
    expect(within(propsPanel).queryByRole("heading", { name: "Transisi" })).toBeNull();
    expect(within(propsPanel).queryByLabelText("Durasi")).toBeNull();

    // Redoing must NOT revive the cleared stale transition selection (fails without ClipEditor stale cleanup)
    fireEvent.click(screen.getByRole("button", { name: "Ulangi" }));
    expect(within(propsPanel).queryByRole("heading", { name: "Transisi" })).toBeNull();
    expect(within(propsPanel).queryByLabelText("Durasi")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Urungkan" }));

    // 2) Select existing zoom -> unrelated redo/undo keeps zoom selection & Zoom panel active
    fireEvent.click(screen.getByRole("button", { name: "Zoom 1,4x, halus" }));
    expect(within(propsPanel).getByRole("heading", { name: "Zoom" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Ulangi" }));
    expect(within(propsPanel).getByRole("heading", { name: "Zoom" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Urungkan" }));
    expect(within(propsPanel).getByRole("heading", { name: "Zoom" })).toBeInTheDocument();
  });

  it("undo to a used aspect shows the server's reason in the save error spot", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const clip = makeClip({ aspect: "9:16" });
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes("/api/clips/clip-1") && init?.method === "PATCH") {
        return jsonResponse(
          {
            error: {
              code: "INVALID_STATE",
              message: "Versi 9:16 sudah ada. Buka versi itu atau pilih rasio lain.",
            },
          },
          409,
        );
      }
      if (url.includes("/api/clips/clip-1")) return jsonResponse(clip);
      if (url.includes("/api/projects/proj-1/transcript")) {
        return jsonResponse({ language: "id", duration: 60, sentences: [] });
      }
      if (url.includes("/api/projects/proj-1")) {
        return jsonResponse({
          project: { id: "proj-1", title: "P", source_language: "id", duration_sec: 60, facecam_box: null, style: {} },
          active_job: null,
          ranges: [],
        });
      }
      return jsonResponse({});
    });

    renderAtEdit();
    await screen.findByText(/Klip #2/);

    fireEvent.click(screen.getByRole("button", { name: "Rasio: 9:16" }));
    fireEvent.click(screen.getByRole("radio", { name: /16:9/ }));
    fireEvent.click(screen.getByRole("button", { name: "Ganti rasio klip ini" }));
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    expect(await screen.findByText("Versi 9:16 sudah ada. Buka versi itu atau pilih rasio lain.")).toBeInTheDocument();
    vi.useRealTimers();
  });

  it("immediately marks a duplicated aspect as Sudah ada without reloading the page", async () => {
    const prim = makeClip({
      id: "clip-1",
      aspect: "9:16",
      group: { primary_id: "clip-1", members: [{ id: "clip-1", aspect: "9:16", status: "ready" }] },
    });
    const dupGroup = {
      primary_id: "clip-1",
      members: [
        { id: "clip-1", aspect: "9:16", status: "ready" },
        { id: "dup-169", aspect: "16:9", status: "ready" },
      ],
    };
    const dup = makeClip({ id: "dup-169", aspect: "16:9", group: dupGroup });
    let duplicated = false;
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes("/api/clips/clip-1/duplicate") && init?.method === "POST") {
        duplicated = true;
        return jsonResponse(dup, 201);
      }
      if (url.includes("/api/clips/clip-1")) {
        return jsonResponse(duplicated ? { ...prim, group: dupGroup } : prim);
      }
      if (url.includes("/api/projects/proj-1/transcript")) {
        return jsonResponse({ language: "id", duration: 60, sentences: [] });
      }
      if (url.includes("/api/projects/proj-1")) {
        return jsonResponse({
          project: { id: "proj-1", title: "P", source_language: "id", duration_sec: 60, facecam_box: null, style: {} },
          active_job: null,
          ranges: [],
        });
      }
      return jsonResponse({});
    });

    renderAtEdit();
    await screen.findByText(/Klip #2/);
    fireEvent.click(screen.getByRole("button", { name: "Rasio: 9:16" }));
    fireEvent.click(screen.getByRole("radio", { name: /16:9/ }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Gandakan ke rasio ini" }));
    });
    fireEvent.click(screen.getByRole("button", { name: "Rasio: 9:16" }));
    const tile169 = screen.getByRole("radio", { name: /16:9/ });
    expect(tile169).toHaveAttribute("aria-disabled", "true");
    expect(tile169).toHaveTextContent("Sudah ada");
  });

  function stubSound() {
    const gain = () => ({
      gain: { value: 1, setTargetAtTime: vi.fn(), setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn() },
      connect: vi.fn(),
      disconnect: vi.fn(),
    });
    vi.stubGlobal(
      "AudioContext",
      vi.fn(() => ({
        currentTime: 0,
        state: "running",
        destination: {},
        createGain: gain,
        createMediaElementSource: () => ({ connect: vi.fn(), disconnect: vi.fn() }),
        decodeAudioData: () => Promise.reject(new Error("tanpa audio di tes")),
        resume: () => Promise.resolve(),
        close: () => Promise.resolve(),
      })),
    );
    const answerOther = fetchMock.getMockImplementation();
    let saved: Record<string, unknown> = {};
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (url.startsWith("/api/clips?")) return jsonResponse({ items: [], total: 0 });
      if (url === "/api/clips/clip-1") {
        if (init?.method === "PATCH") saved = { ...saved, ...JSON.parse(String(init.body)) };
        return jsonResponse({ ...makeClip(), ...saved });
      }
      if (url.endsWith("/voice-loudness")) {
        return jsonResponse({ lufs: -20, gain_db: 6, quiet: [{ start: 1, end: 3 }] });
      }
      if (url === "/api/projects") return jsonResponse([]);
      if (url.startsWith("/api/assets") && url.includes("music")) {
        return jsonResponse({ assets: [
          { id: "m1", type: "music", url: "/m1.flac", name: "Santai sore", duration_sec: 9, hidden: false },
        ] });
      }
      return answerOther?.(url, init);
    });
  }

  it("places the first song at the remembered volume and offers it to other clips", async () => {
    localStorage.setItem("kliplah.audio.volumes", JSON.stringify({ music: 12, sfx: 80 }));
    stubSound();
    renderAtEdit("/siap-render/clip-1/sunting?bagian=audio");
    fireEvent.click(await screen.findByRole("tab", { name: "Musik" }));
    fireEvent.click(await screen.findByRole("button", { name: "Pakai Santai sore" }));
    expect(await screen.findByRole("slider", { name: "Volume musik" })).toHaveValue("12");
    fireEvent.click(screen.getByRole("button", { name: "Pakai di klip lain" }));
    const dialog = await screen.findByRole("dialog", { name: "Pakai musik ini di klip lain" });
    expect(dialog).toHaveTextContent("Lagu: Santai sore. Musik 12%");
  });

  it("does not use the quiet parts of the old trim while an undone trim is being saved", async () => {
    stubSound();
    const music = { asset_id: "m1", start: 0, end: null, offset: 0, fade_in: 0.5, fade_out: 1.5, auto_level: true };
    const answer = fetchMock.getMockImplementation();
    let holdSaves = false;
    let saved: Record<string, unknown> = {
      audio: { voice_volume: 100, music_volume: 20, sfx_volume: 80, music, sfx: [] },
    };
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (url !== "/api/clips/clip-1") return answer?.(url, init);
      if (init?.method === "PATCH") {
        if (holdSaves) return new Promise(() => {});
        saved = { ...saved, ...JSON.parse(String(init.body)) };
      }
      return jsonResponse({ ...makeClip(), ...saved });
    });
    const { container } = renderAtEdit("/siap-render/clip-1/sunting?bagian=audio");
    await waitFor(() => expect(container.querySelectorAll(".editor-audio-quiet")).toHaveLength(1));
    const piece = container.querySelector('[data-lane="video"][data-id="0"]') as HTMLElement;
    const handle = piece.querySelector('[data-zone="end"]') as HTMLElement;
    fireEvent(handle, new MouseEvent("pointerdown", { bubbles: true, clientX: 1064 }));
    fireEvent(window, new MouseEvent("pointermove", { bubbles: true, clientX: 964 }));
    await act(async () => {
      fireEvent(window, new MouseEvent("pointerup", { bubbles: true, clientX: 964 }));
    });
    await waitFor(() => expect(saved.pieces).toBeDefined());
    await waitFor(() => expect(container.querySelectorAll(".editor-audio-quiet")).toHaveLength(1));
    holdSaves = true;
    fireEvent.click(screen.getByRole("button", { name: /Urungkan/ }));
    expect(container.querySelectorAll(".editor-audio-quiet")).toHaveLength(0);
  });

  it("raises the first song in the quiet part by itself until the switch is turned off", async () => {
    stubSound();
    renderAtEdit("/siap-render/clip-1/sunting?bagian=audio");
    fireEvent.click(await screen.findByRole("tab", { name: "Musik" }));
    fireEvent.click(await screen.findByRole("button", { name: "Pakai Santai sore" }));
    const rises = await screen.findByRole("checkbox", { name: "Naik otomatis saat sepi" });
    expect(rises).toBeChecked();
    expect(await screen.findByText("Musik naik di 1 bagian yang sepi.")).toBeInTheDocument();
    fireEvent.click(rises);
    expect(rises).not.toBeChecked();
    const sent = () =>
      fetchMock.mock.calls
        .filter(([, init]) => init?.method === "PATCH")
        .map(([, init]) => JSON.parse(String(init?.body)).audio?.music?.auto_level);
    await waitFor(() => expect(sent().at(-1)).toBe(false), { timeout: 3000 });
    fireEvent.click(screen.getByRole("button", { name: /Urungkan/ }));
    expect(screen.getByRole("checkbox", { name: "Naik otomatis saat sepi" })).toBeChecked();
  });
});

describe("ClipEditor source label", () => {
  const RENAMED = { ...YOUTUBE_SOURCE, name: "Sari", label_text: "YT: Sari", origin: "manual", overridden: true };
  let previewRequests: number;

  beforeEach(() => {
    previewRequests = 0;
    let source: unknown = YOUTUBE_SOURCE;
    const project = () => ({ id: "proj-1", title: "Proyek Uji", facecam_box: null, style: {}, source });
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init?: RequestInit) => {
        if (url.includes("/api/clips/clip-1/preview")) {
          previewRequests += 1;
          return jsonResponse({ state: "ready", key: "k", window_start: 0, window_end: 8, url: "/preview.mp4" });
        }
        if (url.includes("/api/clips/clip-1")) return jsonResponse(makeClip({ source_label_on: true }));
        if (url.includes("/transcript")) return jsonResponse({ language: "id", duration: 60, sentences: [] });
        if (url === "/api/projects/proj-1" && init?.method === "PATCH") {
          source = RENAMED;
          return jsonResponse(project());
        }
        if (url.includes("/api/projects/proj-1")) {
          return jsonResponse({ project: project(), active_job: null, ranges: [] });
        }
        return jsonResponse({ fonts: [], presets: [], names: [], sounds: [] });
      }),
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  const stageLabel = () => screen.findByRole("group", { name: "Label sumber" });

  it("shows the project's name on the stage and lets go of the label when it is switched off", async () => {
    renderAtEdit("/siap-render/clip-1/sunting?bagian=sumber");
    expect(await stageLabel()).toHaveTextContent("YT: Budi");
    fireEvent.click(screen.getByRole("button", { name: /^Label sumber, / }));
    expect(await screen.findByRole("heading", { name: "Label sumber" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: "Tampilkan di video" }));
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Label sumber" })).toBeNull());
    expect(screen.queryByRole("group", { name: "Label sumber" })).toBeNull();
  });

  it("renaming drops the cached render preview", async () => {
    const { container } = renderAtEdit("/siap-render/clip-1/sunting?bagian=sumber");
    await stageLabel();
    const canvas = container.querySelector(".editor-stage-canvas");
    if (!canvas) throw new Error("stage canvas is missing");
    const dwell = async (x: number) => {
      const move = new MouseEvent("pointermove", { bubbles: true, clientX: x, clientY: 200 });
      Object.defineProperty(move, "pointerType", { value: "mouse" });
      act(() => void canvas.dispatchEvent(move));
      await act(() => vi.advanceTimersByTimeAsync(800));
    };
    vi.useFakeTimers();
    await dwell(100);
    await dwell(150);
    expect(previewRequests).toBe(1);
    vi.useRealTimers();

    const field = screen.getByRole("textbox", { name: "Nama sumber" });
    fireEvent.change(field, { target: { value: "Sari" } });
    fireEvent.blur(field);
    await waitFor(async () => expect(await stageLabel()).toHaveTextContent("YT: Sari"));
    vi.useFakeTimers();
    await dwell(200);
    expect(previewRequests).toBe(2);
  });
});

/** The preview is asked for after a pause of up to 600 ms, on top of drawing the whole editor. */
const PREVIEW_WAIT = { timeout: 5000 };

describe("cover menu in the editor", () => {
  const cover = { ...COVER, base: { ...FRAME_BASE, project_id: "proj-1", source_t: 5 } };

  beforeEach(() => {
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    vi.stubGlobal("fetch", (url: string) => {
      if (url.endsWith("/cover/preview")) return jsonResponse(PREVIEW);
      if (url.endsWith("/cover")) return jsonResponse(materials());
      if (url.includes("/api/clips/clip-1")) return jsonResponse(makeClip({ cover, cover_state: "ok" }));
      if (url.includes("/transcript")) return jsonResponse({ language: "id", duration: 60, sentences: [] });
      if (url.includes("/api/projects/proj-1")) {
        return jsonResponse({
          project: { id: "proj-1", title: "Proyek Uji", source_language: "id", facecam_box: null, style: {} },
          active_job: null,
          ranges: [],
        });
      }
      return jsonResponse({ fonts: [], sounds: [] });
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it("lays the cover over the same video, gives way to playing, and leaves with the menu", async () => {
    const { container } = renderAtEdit("/siap-render/clip-1/sunting?bagian=sampul");
    expect(await screen.findByRole("img", { name: "Pratinjau sampul" }, PREVIEW_WAIT)).toHaveAttribute("src", PREVIEW.url);
    const video = container.querySelector(".editor-stage video");
    expect(video).not.toBeNull();
    expect(video?.closest("[inert]")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Teks" }).closest("[inert]")).toBeNull();
    expect(container.querySelectorAll("[inert] .editor-timeline-track")).toHaveLength(0);
    expect(container.querySelectorAll(".editor-timeline-track").length).toBeGreaterThan(0);

    act(() => {
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: " ", code: "Space", bubbles: true, cancelable: true }));
    });
    expect(screen.queryByRole("img", { name: "Pratinjau sampul" })).toBeNull();
    expect(video?.closest("[inert]")).toBeNull();

    const stage = within(screen.getByRole("group", { name: "Tampilan panggung" }));
    fireEvent.click(stage.getByRole("button", { name: "Sampul" }));
    expect(video?.closest("[inert]")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Teks" }));
    expect(screen.queryByRole("group", { name: "Tampilan panggung" })).toBeNull();
    expect(video?.closest("[inert]")).toBeNull();
    expect(container.querySelector(".editor-stage video")).toBe(video);
  });
});

describe("bumper menu in the editor", () => {
  const card = { ...CARD, pictures: [{ ...FRAME_BASE, project_id: "proj-1", source_t: 5 }] };
  let clip: ClipWithStyleOut;

  beforeEach(() => {
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    clip = makeClip({ bumpers: { intro: card, outro: null } });
    vi.stubGlobal("fetch", (url: string) => {
      if (url.includes("/bumpers/") && url.endsWith("/preview")) return jsonResponse(BUMPER_PREVIEW);
      if (url.endsWith("/cover")) return jsonResponse(materials());
      if (url.includes("/api/clips/clip-1")) return jsonResponse(clip);
      if (url.includes("/transcript")) return jsonResponse({ language: "id", duration: 60, sentences: [] });
      if (url.includes("/api/projects/proj-1")) {
        const project = { id: "proj-1", title: "Proyek Uji", source_language: "id", facecam_box: null, style: {}, source: YOUTUBE_SOURCE };
        return jsonResponse({ project, active_job: null, ranges: [] });
      }
      return jsonResponse({ fonts: [], sounds: [], assets: [] });
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it("lays the bumper over the video, tells the total, and leaves with the menu", async () => {
    const { container } = renderAtEdit("/siap-render/clip-1/sunting?bagian=bumper");
    expect(await screen.findByLabelText("Pratinjau bumper", {}, PREVIEW_WAIT)).toHaveAttribute("src", BUMPER_PREVIEW.url);
    expect(screen.getByText("Intro 2,0 dtk + klip 15,0 dtk = 17,0 dtk")).toBeInTheDocument();
    const video = container.querySelector(".cover-underlay video");
    expect(video?.closest("[inert]")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Teks" }));
    expect(screen.queryByLabelText("Pratinjau bumper")).toBeNull();
    expect(video?.closest("[inert]")).toBeNull();
    expect(container.querySelector(".cover-underlay video")).toBe(video);
  });

  it("plays everything: bumper, clip, bumper, without the menu's own preview in between", async () => {
    clip = { ...clip, bumpers: { intro: card, outro: { ...card, preset: "part_dua" } } };
    const { container } = renderAtEdit("/siap-render/clip-1/sunting?bagian=bumper");
    await screen.findByLabelText("Pratinjau bumper", {}, PREVIEW_WAIT);
    const video = container.querySelector(".cover-underlay video");
    fireEvent.click(screen.getByRole("button", { name: "Putar semua" }));
    const intro = await screen.findByLabelText("Intro");
    expect(screen.queryByLabelText("Pratinjau bumper")).toBeNull();
    expect(video?.closest("[inert]")).not.toBeNull();
    fireEvent.ended(intro);
    expect(video?.closest("[inert]")).toBeNull();
    expect(container.querySelector(".play-all-stage")).toHaveAttribute("hidden");
    fireEvent.click(screen.getByRole("button", { name: "Berhenti" }));
    expect(container.querySelector(".play-all-stage")).toBeNull();
    expect(screen.queryByLabelText("Pratinjau bumper")).toBeNull(); // it would play by itself
  });

  it("stops playing everything when the bumper is looked at", async () => {
    renderAtEdit("/siap-render/clip-1/sunting?bagian=bumper");
    await screen.findByLabelText("Pratinjau bumper", {}, PREVIEW_WAIT);
    fireEvent.click(screen.getByRole("button", { name: "Putar semua" }));
    await screen.findByLabelText("Intro");
    const stage = within(screen.getByRole("group", { name: "Tampilan panggung" }));
    fireEvent.click(stage.getByRole("button", { name: "Bumper" }));
    expect(screen.queryByLabelText("Intro")).toBeNull();
    expect(screen.getByRole("button", { name: "Putar semua" })).toBeInTheDocument();
    expect(screen.getByLabelText("Pratinjau bumper")).toBeInTheDocument();
  });

  it("the source label leaves the clip for an outro card, and comes back without one", async () => {
    const effective_style = { ...clip.effective_style, source_label: { timing: "outro" } };
    const style_override = { source_label: { timing: "outro" } };
    const outro = { ...card, preset: "part_dua" as const };
    clip = { ...clip, effective_style, style_override, source_label_on: true, bumpers: { intro: null, outro } };
    renderAtEdit("/siap-render/clip-1/sunting?bagian=bumper");
    await screen.findByText(/Klip 15,0 dtk/);
    fireEvent.click(screen.getByRole("button", { name: "Outro: Part 2" }));
    expect(screen.queryByRole("button", { name: /^Label sumber, / })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Tidak ada" }));
    expect(screen.getByRole("button", { name: /^Label sumber, 00:12/ })).toBeInTheDocument();
  });
});
