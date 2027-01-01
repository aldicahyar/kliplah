import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ClipWithStyleOut } from "../api/clips";
import { DEFAULT_AUDIO } from "../editor/audio/clipAudio";
import type { DocContext, EditAction, EditDoc } from "../editor/doc";
import { PropertiesPanel } from "../editor/properties/PropertiesPanel";
import type { Selection } from "../editor/selection";
import { openPicker, renderWithClient } from "./animationPickerHelpers";
import { NO_COVER, NO_SOURCE_LABEL, soloGroup } from "./clipFixtures";
import { keywordControls } from "./keywordControls";

function makeClip(overrides: Partial<ClipWithStyleOut> = {}): ClipWithStyleOut {
  return {
    id: "clip-1",
    project_id: "proj-1",
    kind: "short",
    aspect: "9:16",
    origin: "auto",
    rank: 1,
    score: 90,
    llm_score: 90,
    heatmap_bonus: 0,
    signal_bonus: 0,
    category: "insight",
    reason: "Bagus",
    pieces: [{ project_id: "proj-1", start: 10, end: 30 }],
    layout_segments: [],
    auto_layout_segments: null,
    style_override: {},
    style: null,
    overlays: [],
    hook_text: "Judul hook",
    hook_options: ["Judul hook", "Opsi hook kedua"],
    subtitles: [],
    captions: {},
    status: "ready",
    needs_rerender: false,
    output_path: null,
    materials_status: "ready",
    materials_pieces: [{ project_id: "proj-1", start: 8, end: 32 }],
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
    effective_style: {},
    materials_stale: true,
    ...NO_SOURCE_LABEL,
    ...NO_COVER,
    group: soloGroup("clip-1", "9:16", "ready"),
    ...overrides,
  };
}

function makeDoc(overrides: Partial<EditDoc> = {}): EditDoc {
  return {
    aspect: "9:16",
    pieces: [{ project_id: "proj-1", start: 10, end: 30 }],
    hook_text: "Judul hook",
    hook_marks: [],
    effects: [],
    audio: DEFAULT_AUDIO,
    source_label_on: false,
    source_credit_on: false,
    cover: null,
    bumpers: null,
    subtitles: [
      { id: 1, start: 1.0, end: 4.0, text: "Baris pertama" },
    ],
    overlays: [
      {
        id: "lbl-1",
        type: "label",
        start: 2.0,
        end: 5.0,
        x: 0.5,
        y: 0.35,
        rotation: 0,
        text: "Label uji",
        style: {
          size: 48,
          color: "#FFFFFF",
          box: { enabled: false, color: "#000000", opacity: 0.6, padding: 16 },
        },
      },
      {
        id: "arr-1",
        type: "arrow",
        start: 1.0,
        end: 3.0,
        x: 0.2,
        y: 0.4,
        rotation: 0,
        style: { size: 48 },
      },
    ],
    layout_segments: [
      {
        start: 0,
        end: 10,
        layout: "face_crop",
        params: { x: 0.5, zoom: 1.2 },
        piece_index: 0,
        user_override: true,
      },
      {
        start: 10,
        end: 20,
        layout: "stack",
        params: {},
        piece_index: 0,
        user_override: false,
      },
    ],
    style: {
      hook: {
        enabled: true,
        duration: 5,
        size: 64,
        color: "#FFFFFF",
        outline_color: "#000000",
        position: { anchor: "top", offset_y: 120 },
        box: { enabled: false, color: "#000000", opacity: 0.6 },
      },
      logo: {
        enabled: true,
        asset_id: "logo-1",
        anchor: "top-right",
        size: 160,
        opacity: 0.9,
      },
    },
    ...overrides,
  };
}

const defaultCtx: DocContext = {
  duration: 20,
  language: "id",
  boundaries: [],
  hasFacecam: false,
  autoLayout: null,
};

function renderProps(
  selection: Selection,
  opts: {
    doc?: EditDoc;
    ctx?: DocContext;
    dispatch?: (a: EditAction) => void;
    preview?: (a: EditAction) => void;
    commit?: () => void;
    trim?: (p: ClipWithStyleOut["pieces"]) => Promise<void>;
    onOpenStyle?: () => void;
    onSelect?: (s: Selection) => void;
    sourceSize?: { width: number; height: number } | null;
  } = {},
) {
  const dispatch = opts.dispatch ?? vi.fn();
  const preview = opts.preview ?? vi.fn();
  const commit = opts.commit ?? vi.fn();
  const trim = opts.trim ?? vi.fn().mockResolvedValue(undefined);
  const onOpenStyle = opts.onOpenStyle ?? vi.fn();
  const onSelect = opts.onSelect ?? vi.fn();

  return {
    dispatch,
    preview,
    commit,
    trim,
    onOpenStyle,
    onSelect,
    ...renderWithClient(
      <PropertiesPanel keywords={keywordControls(dispatch)}
        clip={makeClip()}
        doc={opts.doc ?? makeDoc()}
        ctx={opts.ctx ?? defaultCtx}
        locked={false}
        trimPending={false}
        selection={selection}
        onSelect={onSelect}
        dispatch={dispatch}
        preview={preview}
        commit={commit}
        trim={trim as never}
        sentences={[]}
        sourceDuration={60}
        sourceSize={opts.sourceSize}
        onOpenStyle={onOpenStyle}
      />,
    ),
  };
}

it("line picker samples split the line by its own language", () => {
  vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response("[]"))));
  const doc = makeDoc({
    subtitles: [{ id: 1, start: 1, end: 4, text: "Rahasia sukses", source: "translated" }],
    style: { subtitle: { language_mode: "original" } },
  });
  renderWithClient(
    <PropertiesPanel keywords={keywordControls()}
      clip={makeClip()}
      doc={doc}
      ctx={{ ...defaultCtx, language: "ja", captionLanguages: { source: "ja", target: "id" } }}
      locked={false}
      trimPending={false}
      selection={{ kind: "line", id: 1 }}
      onSelect={() => {}}
      dispatch={() => {}}
      preview={() => {}}
      commit={() => {}}
      trim={async () => ({ status: "ok" })}
      sentences={[]}
      sourceDuration={60}
      onOpenStyle={() => {}}
    />,
  );
  openPicker("Animasi baris: Ikuti klip");
  expect(screen.getByRole("radio", { name: "Ikuti klip" })).toHaveTextContent("Rahasia sukses");
  vi.unstubAllGlobals();
});

describe("editor/PropertiesPanel", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("Label: edits text, enforces min size 16, reverts empty X/Y to previous value, and nudges start/end by 0.1s", async () => {
    vi.useFakeTimers();
    const { dispatch, preview, commit } = renderProps({ kind: "overlay", id: "lbl-1" });

    const xInput = screen.getByLabelText(/Posisi X/i) as HTMLInputElement;
    fireEvent.change(xInput, { target: { value: "" } });
    fireEvent.blur(xInput);
    expect(xInput.value).toBe("50");

    const sizeInput = screen.getByLabelText(/Ukuran teks/i) as HTMLInputElement;
    fireEvent.change(sizeInput, { target: { value: "2" } });
    expect(sizeInput.value).toBe("2");
    fireEvent.change(sizeInput, { target: { value: "24" } });
    expect(sizeInput.value).toBe("24");
    expect(preview).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "updateOverlay",
        id: "lbl-1",
        patch: expect.objectContaining({
          style: expect.objectContaining({ size: 24 }),
        }),
      }),
    );

    fireEvent.change(sizeInput, { target: { value: "8" } });
    fireEvent.blur(sizeInput);
    expect(sizeInput.value).toBe("16");
    expect(preview).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "updateOverlay",
        id: "lbl-1",
        patch: expect.objectContaining({
          style: expect.objectContaining({ size: 16 }),
        }),
      }),
    );

    const rotInput = screen.getByLabelText(/Rotasi/i) as HTMLInputElement;
    fireEvent.change(rotInput, { target: { value: "-15" } });
    expect(rotInput.value).toBe("-15");
    expect(preview).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "updateOverlay",
        id: "lbl-1",
        patch: { rotation: -15 },
      }),
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(450);
    });
    expect(commit).toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Tambah awal 0,1 detik" }));
    expect(dispatch).toHaveBeenCalledWith({
      type: "updateOverlay",
      id: "lbl-1",
      patch: { start: 2.1 },
    });
  });

  it("Hook: edits hook text, picks hook_options, and toggles full-clip duration", () => {
    const { dispatch } = renderProps({ kind: "hook" });
    fireEvent.click(screen.getByRole("button", { name: "Opsi hook kedua" }));
    expect(dispatch).toHaveBeenCalledWith({
      type: "setHookText",
      text: "Opsi hook kedua",
    });

    fireEvent.click(screen.getByLabelText(/Sepanjang klip/i));
    expect(dispatch).toHaveBeenCalledWith({
      type: "setStyle",
      path: ["hook", "duration"],
      value: "full",
    });
  });

  it("Minor 6: HookProps clamps negative middle offset_y to 0..800 when switching anchor to top", () => {
    const doc = makeDoc({
      style: {
        font: { family: "Poppins" },
        hook: { enabled: true, size: 64, position: { anchor: "middle", offset_y: -300 } },
        subtitle: { enabled: true, size: 56 },
      },
    });
    const { dispatch } = renderProps({ kind: "hook" }, { doc });
    const anchorSelect = screen.getByLabelText(/Posisi vertikal/i);
    fireEvent.change(anchorSelect, { target: { value: "top" } });
    expect(dispatch).toHaveBeenCalledWith({
      type: "setStyle",
      path: ["hook", "position"],
      value: { anchor: "top", offset_y: 0 },
    });
  });

  it("Line: edits subtitle text/time and opens Style category via 'Gaya semua subtitel'", () => {
    const { dispatch, onOpenStyle } = renderProps({ kind: "line", id: 1 });
    const textInput = screen.getByLabelText(/Teks subtitel/i);
    fireEvent.change(textInput, { target: { value: "Baris diubah" } });
    fireEvent.blur(textInput);
    expect(dispatch).toHaveBeenCalledWith({
      type: "updateLine",
      id: 1,
      text: "Baris diubah",
    });

    fireEvent.click(screen.getByRole("button", { name: /Gaya semua subtitel/i }));
    expect(onOpenStyle).toHaveBeenCalledTimes(1);
  });

  it("Part: always shows segment layout option (including stack as disabled) and updates LAYOUT_PARAM_RANGES", () => {
    renderProps({ kind: "part", index: 1 });
    const select = screen.getByLabelText(/Tata letak bagian/i) as HTMLSelectElement;
    expect(select.value).toBe("stack");
    const stackOpt = screen.getByRole("option", { name: /Tumpuk dua sumber/i }) as HTMLOptionElement;
    expect(stackOpt.disabled).toBe(true);

    const { preview: preview2 } = renderProps({ kind: "part", index: 0 });
    const zoomInput = screen.getByLabelText(/Zoom/i);
    fireEvent.change(zoomInput, { target: { value: "2.5" } });
    expect(preview2).toHaveBeenCalledWith({
      type: "setPartParam",
      index: 0,
      key: "zoom",
      value: 2.5,
    });
  });

  it.each([
    ["one source", "proj-1", true],
    ["two sources", "proj-2", false],
  ])("Part: knobs without room in a clip cut from %s (playhead elsewhere)", (_, secondProject, disabled) => {
    const segment = { layout: "face_crop" as const, params: { x: 0.5, zoom: 1 }, user_override: true };
    renderProps(
      { kind: "part", index: 1 },
      {
        sourceSize: { width: 1920, height: 1080 },
        doc: makeDoc({
          pieces: [
            { project_id: "proj-1", start: 10, end: 20 },
            { project_id: secondProject, start: 40, end: 50 },
          ],
          layout_segments: [
            { ...segment, start: 0, end: 10, piece_index: 0 },
            { ...segment, start: 10, end: 20, piece_index: 1 },
          ],
        }),
      },
    );
    const focusY = screen.getByLabelText("Posisi atas-bawah");
    if (disabled) expect(focusY).toBeDisabled();
    else expect(focusY).toBeEnabled();
  });

  it("Logo: supports 5 anchors, min size 24, and opacity", () => {
    const { dispatch, preview } = renderProps({ kind: "logo" });
    const anchorSelect = screen.getByLabelText(/Posisi sudut/i);
    fireEvent.change(anchorSelect, { target: { value: "bottom-left" } });
    expect(dispatch).toHaveBeenCalledWith({
      type: "setLogo",
      logo: expect.objectContaining({ anchor: "bottom-left" }),
    });

    const sizeInput = screen.getByLabelText(/Ukuran logo/i) as HTMLInputElement;
    fireEvent.change(sizeInput, { target: { value: "10" } });
    fireEvent.blur(sizeInput);
    expect(sizeInput.value).toBe("24");
    expect(preview).toHaveBeenCalledWith({
      type: "setLogo",
      logo: expect.objectContaining({ size: 24 }),
    });
  });

  it("Null selection: shows clip summary, nudge bounds via trim(), and restore original bounds when materials_stale", () => {
    const { trim } = renderProps(null);
    expect(screen.getByText(/Ringkasan klip/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Kurangi awal 0,5 detik" }));
    expect(trim).toHaveBeenCalledWith([{ project_id: "proj-1", start: 10.5, end: 30 }]);

    fireEvent.click(screen.getByRole("button", { name: "Kembalikan" }));
    expect(trim).toHaveBeenCalledWith([{ project_id: "proj-1", start: 8, end: 32 }]);
  });

  it("Other overlay (arrow/emoji): shows display times and Hapus button", () => {
    const { dispatch, onSelect } = renderProps({ kind: "overlay", id: "arr-1" });
    expect(screen.getByRole("heading", { name: "Panah lama" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Hapus/i }));
    expect(dispatch).toHaveBeenCalledWith({ type: "removeOverlay", id: "arr-1" });
    expect(onSelect).toHaveBeenCalledWith(null);
  });

  it("V15b: Part panel renders Warna section and dispatches setPartColor", () => {
    const { dispatch } = renderProps({ kind: "part", index: 0 });
    const warnaSelect = screen.getByLabelText("Warna") as HTMLSelectElement;
    expect(warnaSelect.value).toBe("inherit");
    fireEvent.change(warnaSelect, { target: { value: "none" } });
    expect(dispatch).toHaveBeenCalledWith({
      type: "setPartColor",
      index: 0,
      color: { mode: "none" },
    });
  });
});

it("opens the source label panel for the selected label", () => {
  renderWithClient(
    <PropertiesPanel keywords={keywordControls()}
      clip={makeClip()}
      doc={makeDoc()}
      ctx={defaultCtx}
      locked={false}
      trimPending={false}
      selection={{ kind: "source" }}
      onSelect={vi.fn()}
      dispatch={vi.fn()}
      preview={vi.fn()}
      commit={vi.fn()}
      trim={vi.fn()}
      sentences={[]}
      sourceDuration={60}
      projectStyle={{ source_label: { size: 77 } }}
      onOpenStyle={vi.fn()}
    />,
  );
  expect(screen.getByRole("heading", { name: "Label sumber" })).toBeInTheDocument();
  expect(screen.getByRole("slider", { name: "Ukuran (px)" })).toHaveValue("77");
});
