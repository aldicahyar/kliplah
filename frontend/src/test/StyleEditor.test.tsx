import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ClipPatch, ClipWithStyleOut } from "../api/clips";
import { ANCHOR_OPTIONS, StyleEditor } from "../components/StyleEditor";

function baseStyle() {
  return {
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
  };
}

function makeClip(overrides: Partial<ClipWithStyleOut> = {}): ClipWithStyleOut {
  return {
    id: "clip-1",
    project_id: "proj-1",
    kind: "single",
    origin: "ai",
    rank: 1,
    score: 90,
    llm_score: 88,
    heatmap_bonus: 2,
    signal_bonus: 0,
    category: "kontras",
    reason: "Alasan",
    pieces: [{ project_id: "proj-1", start: 0, end: 10 }],
    layout_segments: [],
    style_override: {},
    style: null,
    overlays: [],
    hook_text: "Hook",
    hook_options: ["Hook"],
    subtitles: [{ id: 0, start: 0, end: 2, text: "Halo", edited: false, source: "whisper", words: [] }],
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
    effective_style: baseStyle(),
    ...overrides,
  };
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function setup(clip: ClipWithStyleOut, opts: { locked?: boolean } = {}) {
  const patches: ClipPatch[] = [];
  const onDraftStyle = vi.fn();
  const enqueue = vi.fn(async (build: (latest: ClipWithStyleOut) => ClipPatch | null) => {
    const patch = build(clip);
    if (patch) patches.push(patch);
    return clip;
  });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

  const utils = render(
    <QueryClientProvider client={qc}>
      <StyleEditor
        clip={clip}
        locked={opts.locked ?? false}
        enqueue={enqueue}
        onDraftStyle={onDraftStyle}
      />
    </QueryClientProvider>,
  );
  return { ...utils, patches, enqueue, onDraftStyle };
}

describe("StyleEditor (V11a)", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/system/fonts")) {
        return jsonResponse({
          fonts: [
            { family: "Montserrat ExtraBold", file: "Montserrat-ExtraBold.ttf", file_url: "/api/system/fonts/Montserrat-ExtraBold.ttf" },
            { family: "Geist", file: "Geist-Bold.ttf", file_url: "/api/system/fonts/Geist-Bold.ttf" },
          ],
        });
      }
      if (url.includes("/api/style-templates")) {
        return jsonResponse([
          {
            id: "tpl-1",
            name: "Templat Kuning",
            style: { ...baseStyle(), subtitle: { ...baseStyle().subtitle, color: "#FFE14D" } },
          },
        ]);
      }
      if (url.includes("/api/clips/clip-1/save-as-template")) {
        const body = JSON.parse(String((input as RequestInit | undefined)?.body ?? "{}"));
        return jsonResponse({ id: "tpl-new", name: body.name || "Templatku", style: baseStyle() });
      }
      return jsonResponse({}, 404);
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("debounces number input 400 ms then saves full style_override and updates draft", () => {
    vi.useFakeTimers();
    const { patches, onDraftStyle } = setup(makeClip());

    const sizeInput = screen.getByLabelText("Ukuran subtitel") as HTMLInputElement;
    fireEvent.change(sizeInput, { target: { value: "120" } });

    expect(onDraftStyle).toHaveBeenCalled();
    expect(patches).toHaveLength(0);

    act(() => {
      vi.advanceTimersByTime(420);
    });

    expect(patches).toHaveLength(1);
    expect((patches[0].style_override as Record<string, Record<string, unknown>>).subtitle.size).toBe(120);
  });

  it("failed save puts the server value back and clears the preview draft (spec 5.5)", async () => {
    const user = userEvent.setup();
    const clip = makeClip();
    const onDraftStyle = vi.fn();
    const enqueue = vi.fn(async (build: (latest: ClipWithStyleOut) => ClipPatch | null) => {
      build(clip);
      return null;
    });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <StyleEditor clip={clip} locked={false} enqueue={enqueue} onDraftStyle={onDraftStyle} />
      </QueryClientProvider>,
    );
    const toggle = screen.getByLabelText("Huruf kapital") as HTMLInputElement;
    await user.click(toggle);
    await act(async () => {});
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(toggle.checked).toBe(false);
    expect(onDraftStyle).toHaveBeenLastCalledWith(null);
  });

  it("a save response for another field keeps the value being typed", () => {
    vi.useFakeTimers();
    const clip = makeClip();
    const enqueue = vi.fn(async () => clip);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = (c: ClipWithStyleOut) => (
      <QueryClientProvider client={qc}>
        <StyleEditor clip={c} locked={false} enqueue={enqueue} />
      </QueryClientProvider>
    );
    const { rerender } = render(view(clip));
    fireEvent.change(screen.getByLabelText("Ukuran subtitel"), { target: { value: "120" } });

    const other = makeClip({
      effective_style: { ...baseStyle(), subtitle: { ...baseStyle().subtitle, uppercase: true } },
    });
    rerender(view(other));

    expect((screen.getByLabelText("Ukuran subtitel") as HTMLInputElement).value).toBe("120");
    expect((screen.getByLabelText("Huruf kapital") as HTMLInputElement).checked).toBe(true);
  });

  it("unmount sends a change still waiting for the 400 ms debounce", () => {
    vi.useFakeTimers();
    const { patches, onDraftStyle, unmount } = setup(makeClip());
    fireEvent.change(screen.getByLabelText("Ukuran subtitel"), { target: { value: "120" } });
    expect(patches).toHaveLength(0);
    unmount();
    expect(patches).toHaveLength(1);
    expect((patches[0].style_override as Record<string, Record<string, unknown>>).subtitle.size).toBe(120);
    expect(onDraftStyle).toHaveBeenLastCalledWith(null);
  });

  it("position anchors use the backend values top, middle, bottom", () => {
    expect(ANCHOR_OPTIONS.map((o) => o.value)).toEqual(["top", "middle", "bottom"]);
  });

  it("toggle saves immediately", async () => {
    const user = userEvent.setup();
    const { patches } = setup(makeClip());

    const toggle = screen.getByLabelText("Huruf kapital");
    await user.click(toggle);

    expect(patches).toHaveLength(1);
    expect((patches[0].style_override as Record<string, Record<string, unknown>>).subtitle.uppercase).toBe(true);
  });

  it("shows highlight color only in highlight_word mode and language_mode only when translated lines exist", () => {
    const s1 = setup(makeClip());
    expect(screen.queryByLabelText("Warna sorotan")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Mode bahasa")).not.toBeInTheDocument();
    expect(screen.queryByText(/words_per_line|Kata per baris/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/speaker_emoji|Emoji pembicara/i)).not.toBeInTheDocument();
    expect(screen.getByLabelText("Warna latar polos")).toBeInTheDocument();
    s1.unmount();

    setup(
      makeClip({
        subtitles: [
          { id: 0, start: 0, end: 2, text: "Halo", source: "translated", text_original: "Hello", words: [] },
        ],
        effective_style: {
          ...baseStyle(),
          subtitle: { ...baseStyle().subtitle, mode: "highlight_word" },
        },
      }),
    );
    expect(screen.getByLabelText("Warna sorotan")).toBeInTheDocument();
    expect(screen.getByLabelText("Mode bahasa")).toBeInTheDocument();
  });

  it("shows override count status and Kembalikan ke gaya project sends {}", async () => {
    const user = userEvent.setup();
    const s1 = setup(makeClip({ style_override: {} }));
    expect(screen.getByText("Klip ini memakai gaya project.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Kembalikan ke gaya project" })).toBeDisabled();
    s1.unmount();

    const { patches } = setup(
      makeClip({
        style_override: { subtitle: { color: "#FFE14D", size: 120 } },
      }),
    );
    expect(
      screen.getByText("Klip ini punya gaya sendiri (2 pengaturan berbeda dari project)."),
    ).toBeInTheDocument();
    const resetBtn = screen.getByRole("button", { name: "Kembalikan ke gaya project" });
    expect(resetBtn).toBeEnabled();
    await user.click(resetBtn);
    expect(patches[0].style_override).toEqual({});
  });

  it("apply template sends template style and shows logo note", async () => {
    const user = userEvent.setup();
    const { patches } = setup(makeClip());

    await screen.findByText("Templat Kuning");
    expect(
      screen.getByText("Templat tanpa logo akan menghapus logo project dari klip ini."),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Terapkan ke klip ini" }));
    expect(patches).toHaveLength(1);
    expect((patches[0].style_override as Record<string, Record<string, unknown>>).subtitle.color).toBe("#FFE14D");
  });

  it("save as template posts name and shows confirmation or backend error", async () => {
    const user = userEvent.setup();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/system/fonts")) return jsonResponse({ fonts: [] });
      if (url.includes("/api/style-templates")) return jsonResponse([]);
      if (url.includes("/api/clips/clip-1/save-as-template")) {
        return jsonResponse({ id: "tpl-2", name: "Gaya Baru", style: baseStyle() });
      }
      return jsonResponse({}, 404);
    });

    setup(makeClip());
    await user.type(screen.getByLabelText("Nama templat"), "Gaya Baru");
    await user.click(screen.getByRole("button", { name: "Simpan sebagai templat" }));

    expect(
      await screen.findByText('Templat "Gaya Baru" tersimpan. Bisa dipilih saat membuat project baru.'),
    ).toBeInTheDocument();

    // Error case
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/clips/clip-1/save-as-template")) {
        return jsonResponse({ error: { code: "CONFLICT", message: "Nama templat sudah ada." } }, 409);
      }
      return jsonResponse({}, 404);
    });

    await user.click(screen.getByRole("button", { name: "Simpan sebagai templat" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Nama templat sudah ada.");
  });

  it("disables all inputs when locked", () => {
    setup(makeClip(), { locked: true });
    expect(screen.getByLabelText("Ukuran subtitel")).toBeDisabled();
    expect(screen.getByLabelText("Huruf kapital")).toBeDisabled();
    expect(screen.getByLabelText("Warna latar polos")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Simpan sebagai templat" })).toBeDisabled();
  });
});
