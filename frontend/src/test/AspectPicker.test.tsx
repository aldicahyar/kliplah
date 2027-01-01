import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AspectPicker } from "../editor/aspect/AspectPicker";
import { CANVASES } from "../editor/canvas";
import type { EditDoc } from "../editor/doc";
import { sourceBox } from "../lib/framing";
import { DEFAULT_AUDIO } from "../editor/audio/clipAudio";

function makeDoc(overrides: Partial<EditDoc> = {}): EditDoc {
  return {
    aspect: "9:16",
    hook_text: "Hook uji",
    hook_marks: [],
    pieces: [{ project_id: "p1", start: 0, end: 15 }],
    subtitles: [
      { id: 1, start: 0, end: 3, text: "Baris pertama", words: [], edited: false },
      { id: 2, start: 3, end: 6, text: "Baris kedua", words: [], edited: false },
    ],
    layout_segments: [
      {
        start: 0,
        end: 15,
        layout: "face_crop",
        params: { x: 0.5, zoom: 1 },
        piece_index: 0,
        user_override: true,
      },
    ],
    overlays: [],
    effects: [],
    audio: DEFAULT_AUDIO,
    source_label_on: false,
    source_credit_on: false,
    cover: null,
    bumpers: null,
    style: {
      font: { family: "Poppins" },
      hook: { enabled: true, duration_sec: 3, size: 72, color: "#FFFFFF" },
      subtitle: { enabled: true, size: 72, color: "#FFFFFF" },
      logo: null,
    },
    ...overrides,
  };
}

function makeFakeVideo(overrides: Partial<{ readyState: number; videoWidth: number; videoHeight: number }> = {}) {
  const listeners = new Map<string, Set<EventListener>>();
  const video = {
    readyState: 4,
    videoWidth: 1920,
    videoHeight: 1080,
    addEventListener: vi.fn((type: string, fn: EventListener) => {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(fn);
    }),
    removeEventListener: vi.fn((type: string, fn: EventListener) => {
      listeners.get(type)?.delete(fn);
    }),
    ...overrides,
  };
  return video as unknown as HTMLVideoElement;
}

function mockCanvas2d(drawImageImpl?: (...args: unknown[]) => void) {
  const drawImage = vi.fn(drawImageImpl ?? (() => undefined));
  const ctx = {
    fillStyle: "",
    filter: "",
    fillRect: vi.fn(),
    drawImage,
    clearRect: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
  };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
    ctx as unknown as CanvasRenderingContext2D,
  );
  return { ctx, drawImage };
}

function renderPicker(overrides: Partial<Parameters<typeof AspectPicker>[0]> = {}) {
  const onChange = vi.fn();
  const onDuplicate = vi.fn(async () => true);
  const onOpenClip = vi.fn(async () => true);
  const doc = overrides.doc ?? makeDoc();
  const props: Parameters<typeof AspectPicker>[0] = {
    clipId: "clip-1",
    members: [{ id: "clip-1", aspect: doc.aspect, status: "ready" }],
    onOpenClip,
    doc,
    playerTime: 1,
    effectiveStyle: doc.style,
    getFrameSource: () => makeFakeVideo(),
    locked: false,
    trimPending: false,
    onChange,
    onDuplicate,
    duplicating: false,
    error: null,
    ...overrides,
  };
  const view = render(<AspectPicker {...props} />);
  return { ...view, onChange, onDuplicate, onOpenClip };
}

describe("editor/aspect/AspectPicker", () => {
  it("lists 8 radio tiles in table order with Sekarang badge, keyboard nav, Esc, and focus return", () => {
    mockCanvas2d();
    renderPicker({ doc: makeDoc({ aspect: "16:9" }) });
    const trigger = screen.getByRole("button", { name: "Rasio: 16:9" });
    trigger.focus();
    fireEvent.click(trigger);

    const dialog = screen.getByRole("dialog", { name: "Rasio klip" });
    expect(dialog).toHaveAccessibleDescription(
      "Pilih rasio, lalu ganti klip ini atau buat versinya.",
    );

    const radios = screen.getAllByRole("radio");
    expect(radios).toHaveLength(CANVASES.length);
    CANVASES.forEach((canvas, idx) => {
      expect(radios[idx]).toHaveTextContent(canvas.id);
      expect(radios[idx]).toHaveTextContent(canvas.note);
    });
    const currentIdx = CANVASES.findIndex((c) => c.id === "16:9");
    expect(radios[currentIdx]).toHaveAttribute("aria-checked", "true");
    expect(radios[currentIdx]).toHaveTextContent("Sekarang");
    expect(radios[currentIdx]).toHaveFocus();

    fireEvent.keyDown(radios[currentIdx], { key: "Home" });
    expect(radios[0]).toHaveFocus();
    fireEvent.keyDown(radios[0], { key: "ArrowRight" });
    expect(radios[1]).toHaveFocus();
    fireEvent.keyDown(radios[1], { key: "End" });
    expect(radios[radios.length - 1]).toHaveFocus();

    fireEvent(dialog, new Event("cancel", { cancelable: true }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(trigger).toHaveFocus();
  });

  it("tile clicks only mark selection; Change respects current/locked/trimPending and closes on apply", () => {
    mockCanvas2d();
    const { onChange, rerender } = renderPicker({ doc: makeDoc({ aspect: "9:16" }) });
    fireEvent.click(screen.getByRole("button", { name: "Rasio: 9:16" }));

    const changeBtn = screen.getByRole("button", { name: "Ganti rasio klip ini" });
    const dupBtn = screen.getByRole("button", { name: "Gandakan ke rasio ini" });
    expect(changeBtn).toBeDisabled();
    expect(dupBtn).toBeDisabled();

    const radio169 = screen.getByRole("radio", { name: /16:9/ });
    fireEvent.click(radio169);
    expect(onChange).not.toHaveBeenCalled();
    expect(radio169).toHaveAttribute("aria-checked", "true");
    expect(changeBtn).toBeEnabled();
    expect(dupBtn).toBeEnabled();

    fireEvent.click(changeBtn);
    expect(onChange).toHaveBeenCalledExactlyOnceWith("16:9");
    expect(screen.queryByRole("dialog")).toBeNull();

    // Locked disables Change
    rerender(
      <AspectPicker
        clipId="clip-1"
        members={[{ id: "clip-1", aspect: "9:16", status: "ready" }]}
        onOpenClip={vi.fn(async () => true)}
        doc={makeDoc({ aspect: "9:16" })}
        playerTime={1}
        effectiveStyle={makeDoc().style}
        getFrameSource={() => makeFakeVideo()}
        locked={true}
        trimPending={false}
        onChange={onChange}
        onDuplicate={vi.fn(async () => true)}
        duplicating={false}
        error={null}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Rasio: 9:16" }));
    fireEvent.click(screen.getByRole("radio", { name: /16:9/ }));
    expect(screen.getByRole("button", { name: "Ganti rasio klip ini" })).toBeDisabled();

    // trimPending disables Change
    rerender(
      <AspectPicker
        clipId="clip-1"
        members={[{ id: "clip-1", aspect: "9:16", status: "ready" }]}
        onOpenClip={vi.fn(async () => true)}
        doc={makeDoc({ aspect: "9:16" })}
        playerTime={1}
        effectiveStyle={makeDoc().style}
        getFrameSource={() => makeFakeVideo()}
        locked={false}
        trimPending={true}
        onChange={onChange}
        onDuplicate={vi.fn(async () => true)}
        duplicating={false}
        error={null}
      />,
    );
    expect(screen.getByRole("button", { name: "Ganti rasio klip ini" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Gandakan ke rasio ini" })).toBeDisabled();
  });

  it("duplicates unused aspect, shows Menggandakan..., keeps open on error with role=alert", async () => {
    mockCanvas2d();
    const onDuplicate = vi.fn(async () => false);
    const { rerender } = renderPicker({
      doc: makeDoc({ aspect: "9:16" }),
      onDuplicate,
      error: null,
    });
    fireEvent.click(screen.getByRole("button", { name: "Rasio: 9:16" }));
    fireEvent.click(screen.getByRole("radio", { name: /16:9/ }));
    fireEvent.click(screen.getByRole("button", { name: "Gandakan ke rasio ini" }));
    await waitFor(() => expect(onDuplicate).toHaveBeenCalledExactlyOnceWith("16:9"));
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    rerender(
      <AspectPicker
        clipId="clip-1"
        members={[{ id: "clip-1", aspect: "9:16", status: "ready" }]}
        onOpenClip={vi.fn(async () => true)}
        doc={makeDoc({ aspect: "9:16" })}
        playerTime={1}
        effectiveStyle={makeDoc().style}
        getFrameSource={() => makeFakeVideo()}
        locked={false}
        trimPending={false}
        onChange={vi.fn()}
        onDuplicate={onDuplicate}
        duplicating={true}
        error="Klip belum bisa digandakan karena project ini sedang dianalisis. Tunggu sampai analisisnya selesai."
      />,
    );
    expect(screen.getByRole("button", { name: "Menggandakan..." })).toBeDisabled();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Klip belum bisa digandakan karena project ini sedang dianalisis. Tunggu sampai analisisnya selesai.",
    );
  });

  it("closes after a successful duplicate even if it was reopened meanwhile", async () => {
    let finish: (ok: boolean) => void = () => undefined;
    renderPicker({ onDuplicate: () => new Promise<boolean>((done) => (finish = done)) });
    const trigger = () => screen.getByRole("button", { name: "Rasio: 9:16" });
    fireEvent.click(trigger());
    fireEvent.click(screen.getByRole("radio", { name: /16:9/ }));
    fireEvent.click(screen.getByRole("button", { name: /Gandakan/i }));
    fireEvent.click(screen.getByRole("button", { name: /Tutup/i }));
    fireEvent.click(trigger());
    await act(async () => finish(true));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("calls onClearError when closing, reopening, or selecting a different tile", () => {
    mockCanvas2d();
    const onClearError = vi.fn();
    renderPicker({ doc: makeDoc({ aspect: "9:16" }), onClearError });
    fireEvent.click(screen.getByRole("button", { name: "Rasio: 9:16" }));
    expect(onClearError).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("radio", { name: /16:9/ }));
    expect(onClearError).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole("button", { name: "Tutup (Esc)" }));
    expect(onClearError).toHaveBeenCalledTimes(3);
  });

  it("tiles render without a video frame (null, readyState 0, and drawImage throw)", () => {
    // 1. null source
    mockCanvas2d();
    const { unmount } = renderPicker({ getFrameSource: () => null });
    fireEvent.click(screen.getByRole("button", { name: "Rasio: 9:16" }));
    expect(screen.getAllByRole("radio")).toHaveLength(CANVASES.length);
    expect(screen.getAllByText("Hook uji").length).toBeGreaterThanOrEqual(CANVASES.length);
    unmount();

    // 2. readyState 0: the hook and subtitle still show, but nothing is drawn from the unready video
    const { drawImage: drawUnready } = mockCanvas2d();
    const v2 = renderPicker({ getFrameSource: () => makeFakeVideo({ readyState: 0 }) });
    fireEvent.click(screen.getByRole("button", { name: "Rasio: 9:16" }));
    expect(screen.getAllByRole("radio")).toHaveLength(CANVASES.length);
    expect(screen.getAllByText("Hook uji").length).toBeGreaterThanOrEqual(CANVASES.length);
    expect(drawUnready).not.toHaveBeenCalled();
    v2.unmount();

    // 3. drawImage throws
    mockCanvas2d(() => {
      throw new Error("tainted canvas");
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    renderPicker({ getFrameSource: () => makeFakeVideo() });
    fireEvent.click(screen.getByRole("button", { name: "Rasio: 9:16" }));
    expect(screen.getAllByRole("radio")).toHaveLength(CANVASES.length);
    expect(screen.getAllByText("Hook uji").length).toBeGreaterThanOrEqual(CANVASES.length);
    warn.mockRestore();
  });

  it("draws 21:9 face_crop using sourceBox, keeps hook past duration, falls back to first subtitle, and hides empty text", () => {
    const { drawImage } = mockCanvas2d();
    const doc = makeDoc({
      hook_text: "Hook lewat waktu",
      layout_segments: [
        {
          start: 0,
          end: 20,
          layout: "face_crop",
          params: { x: 0.5, zoom: 1 },
          piece_index: 0,
          user_override: true,
        },
      ],
    });
    const { unmount } = renderPicker({
      doc,
      playerTime: 10, // past hook duration (3s) and past all subtitles (0-6s)
      effectiveStyle: doc.style,
      getFrameSource: () => makeFakeVideo({ videoWidth: 1920, videoHeight: 1080 }),
    });
    fireEvent.click(screen.getByRole("button", { name: "Rasio: 9:16" }));

    const wideCanvas = CANVASES.find((c) => c.id === "21:9")!;
    const expected = sourceBox("face_crop", { x: 0.5, zoom: 1 }, { width: 1920, height: 1080 }, wideCanvas);
    const wideTile = screen.getByRole("radio", { name: /21:9/ });
    const canvasEl = wideTile.querySelector("canvas") as HTMLCanvasElement;
    const scaleX = canvasEl.width / wideCanvas.width;
    const scaleY = canvasEl.height / wideCanvas.height;
    expect(drawImage).toHaveBeenCalledWith(
      expect.anything(),
      expect.closeTo(expected.x * scaleX, 1),
      expect.closeTo(expected.y * scaleY, 1),
      expect.closeTo(expected.width * scaleX, 1),
      expect.closeTo(expected.height * scaleY, 1),
    );
    expect(wideTile).toHaveTextContent("Hook lewat waktu");
    expect(wideTile).toHaveTextContent("Baris pertama");
    unmount();

    const emptyDoc = makeDoc({ hook_text: "   ", subtitles: [] });
    renderPicker({ doc: emptyDoc, effectiveStyle: emptyDoc.style });
    fireEvent.click(screen.getByRole("button", { name: "Rasio: 9:16" }));
    const emptyTile = screen.getByRole("radio", { name: /16:9/ });
    expect(emptyTile.querySelector(".clip-hook-overlay")).toBeNull();
    expect(emptyTile.querySelector(".clip-subtitle-overlay")).toBeNull();
  });

  it("frames tiles with the original source size, not the proxy size", () => {
    const { drawImage } = mockCanvas2d();
    const source = { width: 1080, height: 1920 };
    const params = { x: 0.95, zoom: 2.5, focus_y: 0.1 };
    renderPicker({
      doc: makeDoc({
        layout_segments: [
          { start: 0, end: 15, layout: "face_crop", params, piece_index: 0, user_override: true },
        ],
      }),
      sourceSize: source,
      getFrameSource: () => makeFakeVideo({ videoWidth: 270, videoHeight: 480 }),
    });
    fireEvent.click(screen.getByRole("button", { name: "Rasio: 9:16" }));
    const canvas = CANVASES.find((c) => c.id === "2.39:1")!;
    const tile = screen.getByRole("radio", { name: /2\.39:1/ }).querySelector("canvas") as HTMLCanvasElement;
    const box = sourceBox("face_crop", params, source, canvas);
    const scaleX = tile.width / canvas.width;
    const scaleY = tile.height / canvas.height;
    expect(drawImage).toHaveBeenCalledWith(
      expect.anything(),
      expect.closeTo(box.x * scaleX, 3),
      expect.closeTo(box.y * scaleY, 3),
      expect.closeTo(box.width * scaleX, 3),
      expect.closeTo(box.height * scaleY, 3),
    );
  });

  it("still draws sharp foreground when fit_blur backdrop draw fails and restores ctx", () => {
    let calls = 0;
    const { ctx, drawImage } = mockCanvas2d(() => {
      calls += 1;
      if (calls % 2 === 1) throw new Error("filter failed");
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const blurDoc = makeDoc({
      layout_segments: [
        { start: 0, end: 15, layout: "fit_blur", params: { y: 0, scale: 1 }, piece_index: 0, user_override: true },
      ],
    });
    renderPicker({ doc: blurDoc, effectiveStyle: blurDoc.style });
    fireEvent.click(screen.getByRole("button", { name: "Rasio: 9:16" }));
    expect(drawImage.mock.calls.length).toBeGreaterThanOrEqual(CANVASES.length * 2);
    expect(ctx.restore).toHaveBeenCalledTimes(CANVASES.length);
    warn.mockRestore();
  });

  it("renders original text in original mode inside AspectTile", () => {
    mockCanvas2d();
    const origDoc = makeDoc({
      subtitles: [{ id: 1, start: 0, end: 5, text: "Terjemahan", text_original: "Original line", words: [], edited: false }],
      style: {
        font: { family: "Poppins" },
        hook: { enabled: false },
        subtitle: { enabled: true, size: 72, color: "#FFFFFF", language_mode: "original" },
        logo: null,
      },
    });
    renderPicker({ doc: origDoc, effectiveStyle: origDoc.style });
    fireEvent.click(screen.getByRole("button", { name: "Rasio: 9:16" }));
    const tile169 = screen.getByRole("radio", { name: /16:9/ });
    expect(tile169).toHaveTextContent("Original line");
    expect(tile169).not.toHaveTextContent("Terjemahan");
  });

  it("keeps the clip's own ratio marked Sekarang when an old twin has the same ratio", () => {
    mockCanvas2d();
    renderPicker({
      clipId: "w1",
      doc: makeDoc({ aspect: "16:9" }),
      members: [
        { id: "prim", aspect: "9:16", status: "ready" },
        { id: "w1", aspect: "16:9", status: "ready" },
        { id: "w2", aspect: "16:9", status: "ready" },
      ],
    });
    fireEvent.click(screen.getByRole("button", { name: "Rasio: 16:9" }));
    const own = screen.getByRole("radio", { name: /16:9/ });
    expect(own).toHaveTextContent("Sekarang");
    expect(own).toHaveAttribute("aria-checked", "true");
    expect(own).not.toHaveAttribute("aria-disabled");
    expect(screen.queryByRole("button", { name: "Buka versi 16:9" })).toBeNull();
  });

  it("marks used ratios aria-disabled with Sudah ada and external Buka button, skips selection, keeps arrow nav", async () => {
    mockCanvas2d();
    const onOpenClip = vi.fn(async () => false);
    const { rerender } = renderPicker({
      clipId: "prim",
      doc: makeDoc({ aspect: "9:16" }),
      members: [
        { id: "prim", aspect: "9:16", status: "ready" },
        { id: "w1", aspect: "16:9", status: "ready" },
        { id: "w2", aspect: "16:9", status: "ready" },
      ],
      onOpenClip,
    });
    fireEvent.click(screen.getByRole("button", { name: "Rasio: 9:16" }));

    const radios = screen.getAllByRole("radio");
    expect(radios).toHaveLength(CANVASES.length);
    const tile169 = screen.getByRole("radio", { name: /16:9/ });
    expect(tile169).toHaveAttribute("aria-disabled", "true");
    expect(tile169).toHaveTextContent("Sudah ada");

    // Cannot select via click, Enter, or Space
    fireEvent.click(tile169);
    expect(tile169).toHaveAttribute("aria-checked", "false");
    fireEvent.keyDown(tile169, { key: "Enter" });
    fireEvent.keyDown(tile169, { key: " " });
    expect(tile169).toHaveAttribute("aria-checked", "false");

    // Arrow key still passes over the aria-disabled tile
    const idx169 = CANVASES.findIndex((c) => c.id === "16:9");
    radios[idx169 - 1].focus();
    fireEvent.keyDown(radios[idx169 - 1], { key: "ArrowRight" });
    expect(tile169).toHaveFocus();
    fireEvent.keyDown(tile169, { key: "ArrowRight" });
    expect(radios[idx169 + 1]).toHaveFocus();

    // External Buka button targets first matching version; failed save keeps gallery open with message
    const openBtn = screen.getByRole("button", { name: "Buka versi 16:9" });
    expect(tile169.contains(openBtn)).toBe(false);
    await act(async () => {
      fireEvent.click(openBtn);
    });
    expect(onOpenClip).toHaveBeenCalledExactlyOnceWith("w1");
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Perubahan belum tersimpan. Simpan dulu sebelum membuka versi lain.",
    );

    // Opened from a version: primary clip's tile reads "Buka klip 9:16"
    rerender(
      <AspectPicker
        clipId="w1"
        doc={makeDoc({ aspect: "16:9" })}
        members={[
          { id: "prim", aspect: "9:16", status: "ready" },
          { id: "w1", aspect: "16:9", status: "ready" },
        ]}
        onOpenClip={vi.fn(async () => true)}
        playerTime={1}
        effectiveStyle={makeDoc().style}
        getFrameSource={() => makeFakeVideo()}
        locked={false}
        trimPending={false}
        onChange={vi.fn()}
        onDuplicate={vi.fn(async () => true)}
        duplicating={false}
        error={null}
      />,
    );
    expect(screen.getByRole("button", { name: "Buka klip 9:16" })).toBeInTheDocument();
  });

  it("hides ordinary hook when a title panel is active on the clip", () => {
    mockCanvas2d();
    const doc = makeDoc({
      hook_text: "Kenapa dokter susah komunikasi?",
      style: {
        ...makeDoc().style,
        title_panel: {
          enabled: true,
          look: "krem-merah",
          font_family: "Montserrat ExtraBold",
          size: 135,
          background: "#F4E9CF",
          color: "#111111",
          accent: "#D7261E",
        },
      },
    });
    renderPicker({ doc, effectiveStyle: doc.style });
    fireEvent.click(screen.getByRole("button", { name: "Rasio: 9:16" }));
    const dialog = screen.getByRole("dialog", { name: "Rasio klip" });
    expect(dialog.querySelectorAll('[data-testid="title-panel-layer"]').length).toBe(CANVASES.length);
    expect(dialog.querySelector(".clip-hook-overlay")).toBeNull();
  });
});
