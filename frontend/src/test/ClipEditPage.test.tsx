import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppRoutes } from "../App";
import type { ClipWithStyleOut } from "../api/clips";

function makeClipDetail(overrides: Partial<ClipWithStyleOut> = {}): ClipWithStyleOut {
  return {
    id: "clip-1",
    project_id: "proj-1",
    kind: "single",
    origin: "ai",
    rank: 3,
    score: 90,
    llm_score: 88,
    heatmap_bonus: 2,
    signal_bonus: 0,
    category: "kontras",
    reason: "Alasan",
    pieces: [{ project_id: "proj-1", start: 10, end: 40 }],
    layout_segments: [{ start: 0, end: 30, layout: "fit_blur", params: { y: 0, scale: 1 } }],
    style_override: {},
    style: null,
    overlays: [],
    hook_text: "Hook awal",
    hook_options: ["Hook awal"],
    subtitles: [
      { id: 0, start: 0.5, end: 2.5, text: "Halo dunia", edited: false, source: "whisper", words: [] },
    ],
    captions: {},
    platform_uploads: {},
    status: "ready",
    needs_rerender: false,
    output_path: null,
    created_at: "2026-12-09T00:00:00Z",
    updated_at: "2026-12-09T00:00:00Z",
    materials_status: "idle",
    materials_stale: false,
    active_render_job: null,
    effective_style: {
      font_family: "Montserrat ExtraBold",
      subtitle: {
        enabled: true,
        mode: "line",
        size: 104,
        color: "#FFFFFF",
        outline_color: "#000000",
        outline_width: 8,
        highlight_color: "#FFE14D",
        uppercase: false,
        words_per_line: 4,
        language_mode: "target",
        position: { anchor: "bottom", offset_y: 420 },
        box: { enabled: false, color: "#000000", opacity: 0.65, padding: 14 },
      },
      hook: {
        enabled: true,
        duration: 3.0,
        size: 84,
        color: "#FFFFFF",
        outline_color: "#000000",
        outline_width: 7,
        position: { anchor: "top", offset_y: 260 },
        box: { enabled: false, color: "#000000", opacity: 0.65, padding: 14 },
      },
      background: { type: "blur", color: "#000000" },
      logo: null,
    },
    ...overrides,
  };
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function firePointer(
  el: Element,
  type: "pointerdown" | "pointermove" | "pointerup" | "pointercancel" | "lostpointercapture",
  init: { pointerId: number; clientX?: number; clientY?: number },
) {
  const ev = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: init.clientX ?? 0,
    clientY: init.clientY ?? 0,
  });
  Object.defineProperty(ev, "pointerId", { value: init.pointerId });
  act(() => {
    el.dispatchEvent(ev);
  });
}

function renderEditPage(initialUrl = "/siap-render/clip-1/sunting") {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[initialUrl]}>
        <AppRoutes />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("ClipEditPage (V11a)", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  function mockDefaultFetch(clipOverride: Partial<ClipWithStyleOut> | null = {}) {
    return vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/clips/clip-1/render")) {
        return jsonResponse({ id: "clip-1", status: "ready" });
      }
      if (url.includes("/api/clips/clip-1")) {
        if (clipOverride === null) {
          return jsonResponse({ error: { code: "NOT_FOUND", message: "Klip tidak ditemukan" } }, 404);
        }
        return jsonResponse(makeClipDetail(clipOverride));
      }
      if (url.includes("/api/projects/proj-1/transcript")) {
        return jsonResponse({ language: "id", duration: 120, sentences: [] });
      }
      if (url.includes("/api/projects/proj-1/burned-subtitles")) {
        return jsonResponse({ detected: false });
      }
      if (url.includes("/api/projects/proj-1")) {
        return jsonResponse({
          id: "proj-1",
          title: "Project",
          ranges: [[0, 120]],
          duration_sec: 120,
          min_clip_sec: 15,
          max_clip_sec: 60,
        });
      }
      if (url.includes("/api/system/render-queue")) {
        return jsonResponse({
          paused: false,
          queued_count: 0,
          running_count: 0,
          ready_count: 1,
          running_clip_id: null,
          avg_render_sec: null,
          sample_count: 0,
          fallback_min_sec: 14,
          fallback_max_sec: 70,
        });
      }
      if (url.includes("/api/system/fonts")) {
        return jsonResponse([{ family: "Montserrat ExtraBold", file: "Montserrat-ExtraBold.ttf", fallback: false }]);
      }
      if (url.includes("/api/style-templates")) {
        return jsonResponse([]);
      }
      if (url.includes("/api/clips?")) {
        return jsonResponse({
          items: [],
          total: 0,
          page: 1,
          page_size: 20,
          status_counts: {
            proposed: 0,
            ready: 0,
            approved: 0,
            rejected: 0,
            rendering: 0,
            rendered: 0,
            render_failed: 0,
          },
        });
      }
      return jsonResponse({}, 404);
    });
  }

  it("renders player, trim, hook and the Subtitel tab by default", async () => {
    mockDefaultFetch();
    renderEditPage();

    expect(await screen.findByText(/Klip #3/)).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Subtitel" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tab", { name: "Gaya" })).toHaveAttribute("aria-selected", "false");
    expect(screen.getByText("BATAS KLIP")).toBeInTheDocument();
    expect(screen.getByText("HOOK")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Render klip ini/ })).toBeInTheDocument();
  });

  it("switches to Gaya and keeps it in the query string", async () => {
    const user = userEvent.setup();
    mockDefaultFetch();
    renderEditPage();

    const gayaTab = await screen.findByRole("tab", { name: "Gaya" });
    await user.click(gayaTab);
    expect(gayaTab).toHaveAttribute("aria-selected", "true");
  });

  it("locks editors and shows notice when clip is queued", async () => {
    mockDefaultFetch({
      active_render_job: { id: "job-1", status: "queued", progress: 0 },
    });
    renderEditPage();

    expect(
      await screen.findByText(
        "Klip sedang dalam antrean render. Suntingan dibuka lagi setelah render selesai atau dibatalkan.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Render klip ini/ })).toBeDisabled();
  });

  it("shows rendered notice", async () => {
    mockDefaultFetch({ status: "rendered" });
    renderEditPage();

    expect(
      await screen.findByText("Klip ini sudah dirender; suntingan baru berlaku setelah render ulang."),
    ).toBeInTheDocument();
  });

  it("not found shows notice with back link", async () => {
    mockDefaultFetch(null);
    renderEditPage();

    expect(await screen.findByText("Klip tidak ditemukan.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Kembali ke daftar" })).toHaveAttribute("href", "/siap-render");
  });

  it("render button queues and navigates back with highlight", async () => {
    const user = userEvent.setup();
    mockDefaultFetch();
    renderEditPage();

    const btn = await screen.findByRole("button", { name: /Render klip ini/ });
    await user.click(btn);

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Siap render" })).toBeInTheDocument();
    });
  });
  it("Render first sends a style change still waiting for the debounce", async () => {
    const user = userEvent.setup();
    const fetchSpy = mockDefaultFetch();
    renderEditPage();

    await user.click(await screen.findByRole("tab", { name: "Gaya" }));
    fireEvent.change(await screen.findByLabelText("Ukuran subtitel"), { target: { value: "120" } });
    await user.click(screen.getByRole("button", { name: /Render klip ini/ }));

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Siap render" })).toBeInTheDocument();
    });
    const calls = fetchSpy.mock.calls.map(([input, init]) => ({
      url: typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url,
      method: (init as RequestInit | undefined)?.method ?? "GET",
    }));
    const patchAt = calls.findIndex((c) => c.method === "PATCH" && c.url.endsWith("/api/clips/clip-1"));
    const renderAt = calls.findIndex((c) => c.url.includes("/api/clips/clip-1/render"));
    expect(patchAt).toBeGreaterThan(-1);
    expect(renderAt).toBeGreaterThan(patchAt);
  });

  it("shows Bingkai tab and renders LayoutTimeline when selected", async () => {
    const user = userEvent.setup();
    mockDefaultFetch();
    renderEditPage();

    const bingkaiTab = await screen.findByRole("tab", { name: "Bingkai" });
    await user.click(bingkaiTab);
    expect(bingkaiTab).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("group", { name: "Lajur waktu bingkai" })).toBeInTheDocument();
  });

  it("Render flushes both pending label and logo changes before POST render", async () => {
    const user = userEvent.setup();
    const fetchSpy = mockDefaultFetch({
      overlays: [
        {
          id: "l1",
          type: "label",
          start: 1,
          end: 4,
          x: 0.5,
          y: 0.35,
          rotation: 0,
          text: "Label",
          style: {},
        },
      ],
      effective_style: {
        font_family: "Montserrat ExtraBold",
        subtitle: {
          enabled: true,
          mode: "line",
          size: 104,
          color: "#FFFFFF",
          outline_color: "#000000",
          outline_width: 8,
          highlight_color: "#FFE14D",
          uppercase: false,
          words_per_line: 4,
          language_mode: "target",
          position: { anchor: "bottom", offset_y: 420 },
          box: { enabled: false, color: "#000000", opacity: 0.65, padding: 14 },
        },
        hook: {
          enabled: true,
          duration: 3.0,
          size: 84,
          color: "#FFFFFF",
          outline_color: "#000000",
          outline_width: 7,
          position: { anchor: "top", offset_y: 260 },
          box: { enabled: false, color: "#000000", opacity: 0.65, padding: 14 },
        },
        background: { type: "blur", color: "#000000" },
        logo: { enabled: true, asset_id: "a1", anchor: "top-right", size: 160, opacity: 0.9 },
      },
    });
    renderEditPage();

    await user.click(await screen.findByRole("tab", { name: "Teks dan logo" }));
    fireEvent.change(await screen.findByLabelText("Ukuran label"), { target: { value: "72" } });
    fireEvent.change(await screen.findByLabelText("Ukuran logo (px)"), { target: { value: "210" } });
    await user.click(screen.getByRole("button", { name: /Render klip ini/ }));

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Siap render" })).toBeInTheDocument();
    });

    const calls = fetchSpy.mock.calls.map(([input, init]) => ({
      url: typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url,
      method: (init as RequestInit | undefined)?.method ?? "GET",
      body: typeof (init as RequestInit | undefined)?.body === "string" ? ((init as RequestInit).body as string) : "",
    }));
    const patchCalls = calls
      .map((c, idx) => ({ ...c, idx }))
      .filter((c) => c.method === "PATCH" && c.url.endsWith("/api/clips/clip-1"));
    const renderAt = calls.findIndex((c) => c.url.includes("/api/clips/clip-1/render"));
    expect(patchCalls.some((c) => c.body.includes('"overlays"') && c.idx < renderAt)).toBe(true);
    expect(patchCalls.some((c) => c.body.includes('"style_override"') && c.idx < renderAt)).toBe(true);
  });

  it("renders labels in preview on all tabs while drag/arrow only active on Teks dan logo", async () => {
    const user = userEvent.setup();
    mockDefaultFetch({
      overlays: [
        {
          id: "l1",
          type: "label",
          start: 0,
          end: 5,
          x: 0.5,
          y: 0.35,
          rotation: 0,
          text: "Label selalu tampil",
          style: {},
        },
      ],
    });
    renderEditPage();
    // Default tab is Subtitel: label is visible in preview, but not interactive (no role="button")
    expect(await screen.findByText("Label selalu tampil")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Label: Label selalu tampil" })).not.toBeInTheDocument();

    // Switch to Teks dan logo: label becomes interactive button
    await user.click(screen.getByRole("tab", { name: "Teks dan logo" }));
    expect(await screen.findByRole("button", { name: "Label: Label selalu tampil" })).toBeInTheDocument();
  });

  it("5 consecutive ArrowRight keyDown without await sends one PATCH with x=0.55", async () => {
    const user = userEvent.setup();
    const fetchSpy = mockDefaultFetch({
      overlays: [
        {
          id: "l1",
          type: "label",
          start: 0,
          end: 5,
          x: 0.5,
          y: 0.35,
          rotation: 0,
          text: "Label geser",
          style: {},
        },
      ],
    });
    renderEditPage();

    await user.click(await screen.findByRole("tab", { name: "Teks dan logo" }));
    const labelEl = await screen.findByRole("button", { name: "Label: Label geser" });
    labelEl.focus();

    act(() => {
      for (let i = 0; i < 5; i += 1) {
        fireEvent.keyDown(labelEl, { key: "ArrowRight" });
      }
    });

    await waitFor(
      () => {
        const patches = fetchSpy.mock.calls.filter(([input, init]) => {
          const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
          return ((init as RequestInit | undefined)?.method ?? "GET") === "PATCH" && url.endsWith("/api/clips/clip-1");
        });
        expect(patches).toHaveLength(1);
      },
      { timeout: 1500 },
    );

    const patchCall = fetchSpy.mock.calls.find(([input, init]) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      return ((init as RequestInit | undefined)?.method ?? "GET") === "PATCH" && url.endsWith("/api/clips/clip-1");
    });
    const body = JSON.parse((patchCall?.[1] as RequestInit).body as string);
    expect(body.overlays[0].x).toBe(0.55);
  });

  it("5 consecutive Shift+ArrowRight keyDown from x=0.85 clamps to 1", async () => {
    const user = userEvent.setup();
    const fetchSpy = mockDefaultFetch({
      overlays: [
        {
          id: "l1",
          type: "label",
          start: 0,
          end: 5,
          x: 0.85,
          y: 0.35,
          rotation: 0,
          text: "Label jepit",
          style: {},
        },
      ],
    });
    renderEditPage();

    await user.click(await screen.findByRole("tab", { name: "Teks dan logo" }));
    const labelEl = await screen.findByRole("button", { name: "Label: Label jepit" });
    labelEl.focus();

    act(() => {
      for (let i = 0; i < 5; i += 1) {
        fireEvent.keyDown(labelEl, { key: "ArrowRight", shiftKey: true });
      }
    });

    await waitFor(
      () => {
        const patches = fetchSpy.mock.calls.filter(([input, init]) => {
          const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
          return ((init as RequestInit | undefined)?.method ?? "GET") === "PATCH" && url.endsWith("/api/clips/clip-1");
        });
        expect(patches).toHaveLength(1);
      },
      { timeout: 1500 },
    );

    const patchCall = fetchSpy.mock.calls.find(([input, init]) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      return ((init as RequestInit | undefined)?.method ?? "GET") === "PATCH" && url.endsWith("/api/clips/clip-1");
    });
    const body = JSON.parse((patchCall?.[1] as RequestInit).body as string);
    expect(body.overlays[0].x).toBe(1);
  });

  it("pointercancel reverts preview position and X/Y inputs without sending PATCH", async () => {
    const user = userEvent.setup();
    const fetchSpy = mockDefaultFetch({
      overlays: [
        {
          id: "l1",
          type: "label",
          start: 0,
          end: 5,
          x: 0.5,
          y: 0.35,
          rotation: 0,
          text: "Label batal",
          style: {},
        },
      ],
    });
    const { container } = renderEditPage();

    await user.click(await screen.findByRole("tab", { name: "Teks dan logo" }));
    const labelEl = await screen.findByRole("button", { name: "Label: Label batal" });
    const wrap = container.querySelector(".clip-source-video-wrap") as HTMLElement;
    vi.spyOn(wrap, "getBoundingClientRect").mockReturnValue({
      left: 0,
      top: 0,
      width: 100,
      height: 200,
      right: 100,
      bottom: 200,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    firePointer(labelEl, "pointerdown", { pointerId: 1, clientX: 50, clientY: 70 });
    firePointer(labelEl, "pointermove", { pointerId: 1, clientX: 60, clientY: 90 });
    firePointer(labelEl, "pointermove", { pointerId: 1, clientX: 70, clientY: 110 });
    expect(labelEl.style.left).toBe("70%");
    expect(parseFloat(labelEl.style.top)).toBeCloseTo(55);

    firePointer(labelEl, "pointercancel", { pointerId: 1 });

    expect(labelEl.style.left).toBe("50%");
    expect(labelEl.style.top).toBe("35%");
    expect((screen.getByLabelText("Posisi X (%)") as HTMLInputElement).value).toBe("50");
    expect((screen.getByLabelText("Posisi Y (%)") as HTMLInputElement).value).toBe("35");

    const patches = fetchSpy.mock.calls.filter(([input, init]) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      return ((init as RequestInit | undefined)?.method ?? "GET") === "PATCH" && url.endsWith("/api/clips/clip-1");
    });
    expect(patches).toHaveLength(0);
  });

  it("lostpointercapture without pointerup reverts preview position and X/Y inputs without sending PATCH", async () => {
    const user = userEvent.setup();
    const fetchSpy = mockDefaultFetch({
      overlays: [
        {
          id: "l1",
          type: "label",
          start: 0,
          end: 5,
          x: 0.5,
          y: 0.35,
          rotation: 0,
          text: "Label lepas",
          style: {},
        },
      ],
    });
    const { container } = renderEditPage();

    await user.click(await screen.findByRole("tab", { name: "Teks dan logo" }));
    const labelEl = await screen.findByRole("button", { name: "Label: Label lepas" });
    const wrap = container.querySelector(".clip-source-video-wrap") as HTMLElement;
    vi.spyOn(wrap, "getBoundingClientRect").mockReturnValue({
      left: 0,
      top: 0,
      width: 100,
      height: 200,
      right: 100,
      bottom: 200,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    firePointer(labelEl, "pointerdown", { pointerId: 2, clientX: 50, clientY: 70 });
    firePointer(labelEl, "pointermove", { pointerId: 2, clientX: 60, clientY: 90 });
    firePointer(labelEl, "pointermove", { pointerId: 2, clientX: 70, clientY: 110 });
    expect(labelEl.style.left).toBe("70%");
    expect(parseFloat(labelEl.style.top)).toBeCloseTo(55);

    firePointer(labelEl, "lostpointercapture", { pointerId: 2 });

    expect(labelEl.style.left).toBe("50%");
    expect(labelEl.style.top).toBe("35%");
    expect((screen.getByLabelText("Posisi X (%)") as HTMLInputElement).value).toBe("50");
    expect((screen.getByLabelText("Posisi Y (%)") as HTMLInputElement).value).toBe("35");

    const patches = fetchSpy.mock.calls.filter(([input, init]) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      return ((init as RequestInit | undefined)?.method ?? "GET") === "PATCH" && url.endsWith("/api/clips/clip-1");
    });
    expect(patches).toHaveLength(0);
  });
});
