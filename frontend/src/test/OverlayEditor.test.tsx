import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ClipPatch, ClipWithStyleOut } from "../api/clips";
import { OverlayEditor } from "../components/OverlayEditor";

function makeClip(overrides: Partial<ClipWithStyleOut> = {}): ClipWithStyleOut {
  return {
    id: "clip-1",
    project_id: "proj-1",
    kind: "single",
    origin: "ai",
    rank: 1,
    score: 90,
    llm_score: 90,
    heatmap_bonus: 0,
    signal_bonus: 0,
    category: "edukasi",
    reason: "Bagus",
    pieces: [{ project_id: "proj-1", start: 0, end: 30 }],
    layout_segments: [{ start: 0, end: 30, layout: "fit_blur", params: { y: 0, scale: 1 } }],
    style_override: {},
    style: null,
    overlays: [
      {
        id: "l1",
        type: "label",
        start: 1,
        end: 4,
        x: 0.5,
        y: 0.35,
        rotation: 0,
        text: "Tonton terus",
        style: { size: 56, color: "#FFFFFF", box: { enabled: false, color: "#000000", opacity: 0.6 } },
      },
    ],
    hook_text: "Hook",
    hook_options: [],
    subtitles: [],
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
    effective_style: {},
    ...overrides,
  };
}

function renderEditor(
  clip: ClipWithStyleOut,
  opts: {
    locked?: boolean;
    playerTime?: number;
    enqueue?: ReturnType<typeof vi.fn>;
    seek?: ReturnType<typeof vi.fn>;
    selectedId?: string | null;
    onSelectId?: ReturnType<typeof vi.fn>;
    onDraftOverlays?: ReturnType<typeof vi.fn>;
    registerFlush?: ReturnType<typeof vi.fn>;
    registerMove?: (
      fn:
        | ((
            id: string,
            x: number,
            y: number,
            final: boolean,
            opts?: { debounce?: boolean },
          ) => void)
        | null,
    ) => void;
  } = {},
) {
  const enqueue = opts.enqueue ?? vi.fn(async (build: (latest: ClipWithStyleOut) => ClipPatch | null) => {
    const patch = build(clip);
    if (!patch) return null;
    return { ...clip, overlays: patch.overlays ?? clip.overlays };
  });
  const seek = opts.seek ?? vi.fn();
  const utils = render(
    <OverlayEditor
      clip={clip}
      locked={opts.locked ?? false}
      enqueue={enqueue}
      playerTime={opts.playerTime ?? 6}
      seek={seek}
      selectedId={opts.selectedId}
      onSelectId={opts.onSelectId}
      onDraftOverlays={opts.onDraftOverlays}
      registerFlush={opts.registerFlush}
      registerMove={opts.registerMove}
    />,
  );
  return { ...utils, enqueue, seek };
}

describe("OverlayEditor", () => {
  afterEach(() => {
    vi.useRealTimers();
  });
  it("add label at player time", async () => {
    const user = userEvent.setup();
    const clip = makeClip({ overlays: [] });
    let sentPatch = null as ClipPatch | null;
    const enqueue = vi.fn(async (build: (latest: ClipWithStyleOut) => ClipPatch | null) => {
      sentPatch = build(clip);
      return clip;
    });
    renderEditor(clip, { playerTime: 6, enqueue });
    await user.click(screen.getByRole("button", { name: "Tambah teks" }));
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(sentPatch?.overlays).toHaveLength(1);
    expect(sentPatch?.overlays?.[0]).toMatchObject({
      type: "label",
      text: "Teks baru",
      start: 6,
      end: 9,
      x: 0.5,
      y: 0.35,
    });
  });

  it("edit text saves on blur", async () => {
    const user = userEvent.setup();
    const clip = makeClip();
    let sentPatch = null as ClipPatch | null;
    const enqueue = vi.fn(async (build: (latest: ClipWithStyleOut) => ClipPatch | null) => {
      sentPatch = build(clip);
      return clip;
    });
    renderEditor(clip, { enqueue });
    const input = screen.getByLabelText("Teks label");
    await user.clear(input);
    await user.type(input, "Judul baru");
    expect(enqueue).not.toHaveBeenCalled();
    fireEvent.blur(input);
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(sentPatch?.overlays?.[0]).toMatchObject({ id: "l1", text: "Judul baru" });
  });

  it("empty text not saved", async () => {
    const user = userEvent.setup();
    const clip = makeClip();
    const enqueue = vi.fn(async () => clip);
    renderEditor(clip, { enqueue });
    const input = screen.getByLabelText("Teks label") as HTMLInputElement;
    await user.clear(input);
    fireEvent.blur(input);
    expect(enqueue).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent("Teks label tidak boleh kosong.");
    expect(input.value).toBe("Tonton terus");
  });

  it("style keys match backend", async () => {
    const user = userEvent.setup();
    const clip = makeClip();
    let sentPatch = null as ClipPatch | null;
    const enqueue = vi.fn(async (build: (latest: ClipWithStyleOut) => ClipPatch | null) => {
      sentPatch = build(clip);
      return clip;
    });
    renderEditor(clip, { enqueue });
    await user.click(screen.getByLabelText("Kotak latar"));
    expect(sentPatch?.overlays?.[0]).toMatchObject({
      style: {
        size: 56,
        color: "#FFFFFF",
        box: { enabled: true, color: "#000000", opacity: 0.6 },
      },
    });
  });

  it("X/Y percent inputs clamp 0-100", () => {
    vi.useFakeTimers();
    const clip = makeClip();
    let sentPatch = null as ClipPatch | null;
    const enqueue = vi.fn(async (build: (latest: ClipWithStyleOut) => ClipPatch | null) => {
      sentPatch = build(clip);
      return clip;
    });
    renderEditor(clip, { enqueue });
    const xInput = screen.getByLabelText("Posisi X (%)");
    fireEvent.change(xInput, { target: { value: "150" } });
    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(sentPatch?.overlays?.[0]).toMatchObject({ x: 1 });
    vi.useRealTimers();
  });

  it("delete with Urungkan", async () => {
    const user = userEvent.setup();
    let currentClip = makeClip();
    const enqueue = vi.fn(async (build: (latest: ClipWithStyleOut) => ClipPatch | null) => {
      const patch = build(currentClip);
      if (!patch) return null;
      currentClip = {
        ...currentClip,
        overlays: (patch.overlays ?? currentClip.overlays) as ClipWithStyleOut["overlays"],
      };
      return currentClip;
    });
    const { rerender } = renderEditor(currentClip, { enqueue });
    await user.click(screen.getByRole("button", { name: "Hapus" }));
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(currentClip.overlays).toHaveLength(0);

    rerender(
      <OverlayEditor
        clip={currentClip}
        locked={false}
        enqueue={enqueue}
        playerTime={6}
        seek={vi.fn()}
      />,
    );
    const undoBtn = await screen.findByRole("button", { name: "Urungkan" });
    await user.click(undoBtn);
    expect(currentClip.overlays).toHaveLength(1);
    expect(currentClip.overlays?.[0]).toMatchObject({ id: "l1", text: "Tonton terus" });
  });

  it("existing emoji overlay kept when editing a label", async () => {
    const user = userEvent.setup();
    const clip = makeClip({
      overlays: [
        { id: "e1", type: "emoji", start: 0, end: 2, x: 0.2, y: 0.2, rotation: 0, emoji: "🔥", style: {} },
        { id: "l1", type: "label", start: 1, end: 4, x: 0.5, y: 0.35, rotation: 0, text: "Tonton terus", style: {} },
      ],
    });
    let sentPatch = null as ClipPatch | null;
    const enqueue = vi.fn(async (build: (latest: ClipWithStyleOut) => ClipPatch | null) => {
      sentPatch = build(clip);
      return clip;
    });
    renderEditor(clip, { enqueue, selectedId: "l1" });
    expect(screen.getByText("Emoji")).toBeInTheDocument();
    const input = screen.getByLabelText("Teks label");
    await user.clear(input);
    await user.type(input, "Baru");
    fireEvent.blur(input);
    expect(sentPatch?.overlays).toHaveLength(2);
    expect(sentPatch?.overlays?.[0]).toMatchObject({ id: "e1", type: "emoji", emoji: "🔥" });
    expect(sentPatch?.overlays?.[1]).toMatchObject({ id: "l1", text: "Baru" });
  });

  it("locked disables all", () => {
    renderEditor(makeClip(), { locked: true });
    expect(screen.getByRole("button", { name: "Tambah teks" })).toBeDisabled();
    expect(screen.getByLabelText("Teks label")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Hapus" })).toBeDisabled();
  });

  it("label list item button has accessible name with text and time range", () => {
    renderEditor(makeClip());
    expect(
      screen.getByRole("button", { name: /Pilih label: Tonton terus, 00:01,00–00:04,00/ }),
    ).toBeInTheDocument();
  });

  it("empty X/Y input is not sent and reverts to saved value on blur, and label size is clamped >= 16", () => {
    vi.useFakeTimers();
    const clip = makeClip();
    let sentPatch = null as ClipPatch | null;
    const enqueue = vi.fn(async (build: (latest: ClipWithStyleOut) => ClipPatch | null) => {
      sentPatch = build(clip);
      return clip;
    });
    renderEditor(clip, { enqueue });
    const xInput = screen.getByLabelText("Posisi X (%)") as HTMLInputElement;
    fireEvent.change(xInput, { target: { value: "" } });
    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(enqueue).not.toHaveBeenCalled();
    fireEvent.blur(xInput);
    expect(xInput.value).toBe("50");

    fireEvent.change(screen.getByLabelText("Ukuran label"), { target: { value: "8" } });
    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(sentPatch?.overlays?.[0]).toMatchObject({ style: { size: 16 } });
    vi.useRealTimers();
  });

  it("commitText keeps new text in input and preview while PATCH is pending and reverts on failure", async () => {
    const user = userEvent.setup();
    const clip = makeClip();
    let resolvePatch!: (v: ClipWithStyleOut | null) => void;
    const enqueue = vi.fn(
      () =>
        new Promise<ClipWithStyleOut | null>((resolve) => {
          resolvePatch = resolve;
        }),
    );
    const onDraftOverlays = vi.fn();
    renderEditor(clip, { enqueue, onDraftOverlays });
    const input = screen.getByLabelText("Teks label") as HTMLInputElement;
    await user.clear(input);
    await user.type(input, "Teks baru");
    fireEvent.blur(input);

    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(input.value).toBe("Teks baru");
    const lastDraft = onDraftOverlays.mock.calls.at(-1)?.[0];
    expect(lastDraft?.[0]?.text).toBe("Teks baru");

    await act(async () => {
      resolvePatch(null);
    });
    expect(input.value).toBe("Tonton terus");
    expect(screen.getByRole("alert")).toBeInTheDocument();
  });

  it("5 arrow presses with held PATCH send one PATCH x=0.55 and never jump back", async () => {
    vi.useFakeTimers();
    const clip = makeClip();
    let moveFn:
      | ((id: string, x: number, y: number, final: boolean, opts?: { debounce?: boolean }) => void)
      | null = null;
    let resolvePatch!: (v: ClipWithStyleOut | null) => void;
    let sentPatch = null as ClipPatch | null;
    const enqueue = vi.fn(
      (build: (latest: ClipWithStyleOut) => ClipPatch | null) =>
        new Promise<ClipWithStyleOut | null>((resolve) => {
          sentPatch = build(clip);
          resolvePatch = resolve;
        }),
    );
    const onDraftOverlays = vi.fn();
    renderEditor(clip, {
      enqueue,
      onDraftOverlays,
      registerMove: (fn) => {
        moveFn = fn;
      },
    });

    for (let i = 1; i <= 5; i += 1) {
      act(() => {
        moveFn?.("l1", 0.5 + i * 0.01, 0.35, false, { debounce: true });
      });
    }
    expect(enqueue).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(sentPatch?.overlays?.[0]).toMatchObject({ x: 0.55, y: 0.35 });
    const draftDuringFlight = onDraftOverlays.mock.calls.at(-1)?.[0];
    expect(draftDuringFlight?.[0]?.x).toBe(0.55);

    await act(async () => {
      resolvePatch({ ...clip, overlays: (sentPatch?.overlays ?? clip.overlays) as ClipWithStyleOut["overlays"] });
    });
    vi.useRealTimers();
  });

  it("pending label size debounce + drag end keeps draft size and saves both once", async () => {
    vi.useFakeTimers();
    const clip = makeClip();
    let moveFn:
      | ((id: string, x: number, y: number, final: boolean, opts?: { debounce?: boolean }) => void)
      | null = null;
    let sentPatch = null as ClipPatch | null;
    const enqueue = vi.fn(async (build: (latest: ClipWithStyleOut) => ClipPatch | null) => {
      sentPatch = build(clip);
      return { ...clip, overlays: sentPatch?.overlays ?? clip.overlays };
    });
    const onDraftOverlays = vi.fn();
    renderEditor(clip, {
      enqueue,
      onDraftOverlays,
      registerMove: (fn) => {
        moveFn = fn;
      },
    });

    fireEvent.change(screen.getByLabelText("Ukuran label"), { target: { value: "72" } });
    act(() => {
      moveFn?.("l1", 0.6, 0.4, false);
      moveFn?.("l1", 0.7, 0.45, false);
    });
    expect(enqueue).not.toHaveBeenCalled();
    const draftWhileDragging = onDraftOverlays.mock.calls.at(-1)?.[0];
    expect(draftWhileDragging?.[0]).toMatchObject({ x: 0.7, y: 0.45, style: { size: 72 } });

    await act(async () => {
      moveFn?.("l1", 0.7, 0.45, true);
    });
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(sentPatch?.overlays?.[0]).toMatchObject({ x: 0.7, y: 0.45, style: { size: 72 } });
    vi.useRealTimers();
  });

  it("typing ' sampai' at end of saved text keeps space and saves full text on blur", async () => {
    const user = userEvent.setup();
    const clip = makeClip();
    let sentPatch = null as ClipPatch | null;
    const enqueue = vi.fn(async (build: (latest: ClipWithStyleOut) => ClipPatch | null) => {
      sentPatch = build(clip);
      return clip;
    });
    renderEditor(clip, { enqueue });
    const input = screen.getByLabelText("Teks label") as HTMLInputElement;
    await user.type(input, " sampai");
    expect(input.value).toBe("Tonton terus sampai");
    expect(enqueue).not.toHaveBeenCalled();

    fireEvent.blur(input);
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(sentPatch?.overlays?.[0]).toMatchObject({ id: "l1", text: "Tonton terus sampai" });
  });

  it("typing a trailing space at end of saved text does not drop the space", async () => {
    const user = userEvent.setup();
    const clip = makeClip();
    renderEditor(clip);
    const input = screen.getByLabelText("Teks label") as HTMLInputElement;
    await user.type(input, " ");
    expect(input.value).toBe("Tonton terus ");
  });
});
