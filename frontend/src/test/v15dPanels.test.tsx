import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import type { ClipWithStyleOut } from "../api/clips";
import { DEFAULT_AUDIO } from "../editor/audio/clipAudio";
import { reduceDoc, type DocContext, type EditAction, type EditDoc } from "../editor/doc";
import { emptyHistory, pushHistory, undoHistory } from "../editor/history";
import { TransitionProps } from "../editor/properties/TransitionProps";
import { ZoomProps } from "../editor/properties/ZoomProps";
import {
  EDITOR_CATEGORIES,
  EditorLibrary,
  parseEditorCategory,
  type EditorCategory,
} from "../editor/library/EditorLibrary";
import { PropertiesPanel } from "../editor/properties/PropertiesPanel";
import type { Selection } from "../editor/selection";
import { PREVIEW_SECOND_SHOT_TRANSFORM, type EffectPreviewTarget } from "../editor/effectPreview";
import type { ZoomEffect } from "../editor/videoEffects";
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
    pieces: [{ project_id: "proj-1", start: 0, end: 20 }],
    layout_segments: [
      { start: 0, end: 10, layout: "fit_blur", params: { y: 0, scale: 1 }, piece_index: 0, user_override: true },
      { start: 10, end: 20, layout: "face_crop", params: { x: 0.5, zoom: 1 }, piece_index: 0, user_override: true },
    ],
    auto_layout_segments: null,
    style_override: {},
    style: null,
    overlays: [],
    effects: [],
    hook_text: "Judul",
    hook_options: ["Judul"],
    subtitles: [],
    captions: {},
    status: "ready",
    needs_rerender: false,
    output_path: null,
    materials_status: "ready",
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
    effective_style: {},
    materials_stale: false,
    ...NO_SOURCE_LABEL,
    ...NO_COVER,
    group: soloGroup("clip-1", "9:16", "ready"),
    ...overrides,
  };
}

function makeDoc(overrides: Partial<EditDoc> = {}): EditDoc {
  return {
    aspect: "9:16",
    pieces: [{ project_id: "proj-1", start: 0, end: 20 }],
    hook_text: "Judul",
    hook_marks: [],
    subtitles: [],
    overlays: [],
    effects: [],
    audio: DEFAULT_AUDIO,
    source_label_on: false,
    source_credit_on: false,
    cover: null,
    bumpers: null,
    layout_segments: [
      { start: 0, end: 10, layout: "fit_blur", params: { y: 0, scale: 1 }, piece_index: 0, user_override: true },
      { start: 10, end: 20, layout: "face_crop", params: { x: 0.5, zoom: 1 }, piece_index: 0, user_override: true },
    ],
    style: { font: { family: "Poppins" }, hook: { enabled: true }, subtitle: { enabled: true } },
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

function renderLibrary(
  doc: EditDoc,
  opts: {
    cat?: EditorCategory;
    playerTime?: number;
    playerPlaying?: boolean;
    selection?: Selection;
    locked?: boolean;
    dispatch?: (a: EditAction) => void;
    onSelect?: (s: Selection) => void;
    getFrameSource?: () => HTMLVideoElement | null;
    onPreviewEffect?: (target: EffectPreviewTarget | null) => void;
  } = {},
) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const dispatch = opts.dispatch ?? vi.fn();
  const onSelect = opts.onSelect ?? vi.fn();
  const res = render(
    <QueryClientProvider client={qc}>
      <EditorLibrary keywords={keywordControls(dispatch)}
        category={opts.cat ?? "efek"}
        onCategory={vi.fn()}
        projectId="proj-1"
        source={null}
        clipId="clip-1"
        doc={doc}
        ctx={defaultCtx}
        locked={opts.locked ?? false}
        playerTime={opts.playerTime ?? 3.0}
        playerPlaying={opts.playerPlaying}
        selection={opts.selection ?? null}
        onSelect={onSelect}
        seek={vi.fn()}
        dispatch={dispatch}
        preview={vi.fn()}
        commit={vi.fn()}
        projectStyle={{}}
        getFrameSource={opts.getFrameSource}
        onPreviewEffect={opts.onPreviewEffect}
      />
    </QueryClientProvider>,
  );
  return { ...res, dispatch, onSelect };
}

function renderProps(
  doc: EditDoc,
  selection: Selection,
  opts: {
    locked?: boolean;
    dispatch?: (a: EditAction) => void;
    preview?: (a: EditAction) => void;
    commit?: () => void;
    onSelect?: (s: Selection) => void;
  } = {},
) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const dispatch = opts.dispatch ?? vi.fn();
  const preview = opts.preview ?? vi.fn();
  const commit = opts.commit ?? vi.fn();
  const onSelect = opts.onSelect ?? vi.fn();
  const res = render(
    <QueryClientProvider client={qc}>
      <PropertiesPanel keywords={keywordControls(dispatch)}
        clip={makeClip()}
        doc={doc}
        ctx={defaultCtx}
        locked={opts.locked ?? false}
        trimPending={false}
        selection={selection}
        onSelect={onSelect}
        dispatch={dispatch}
        preview={preview}
        commit={commit}
        trim={vi.fn(async () => ({ status: "skipped" as const }))}
        sentences={[]}
        sourceDuration={20}
        onOpenStyle={vi.fn()}
      />
    </QueryClientProvider>,
  );
  return { ...res, dispatch, preview, commit, onSelect };
}

describe("V15d EffectLibrary, ZoomProps, and TransitionProps", () => {
  it("Efek category appears right after Stiker and parses ?bagian=efek", () => {
    expect(EDITOR_CATEGORIES.map((c) => c.id)).toEqual([
      "teks",
      "stiker",
      "audio",
      "efek",
      "subtitel",
      "logo",
      "sumber",
      "sampul",
      "bumper",
      "bingkai",
      "filter",
      "gaya",
    ]);
    expect(EDITOR_CATEGORIES.find((c) => c.id === "efek")?.label).toBe("Efek");
    expect(parseEditorCategory("efek")).toBe("efek");
  });

  it("zoom tile adds block at playhead and selects it", () => {
    const dispatch = vi.fn<(a: EditAction) => void>();
    const onSelect = vi.fn();
    renderLibrary(makeDoc(), { playerTime: 4.5, dispatch, onSelect });

    expect(screen.getByRole("heading", { name: "Zoom" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Transisi" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Halus" }));
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ type: "addZoom", t: 4.5, motion: "smooth" }),
    );
    const firstAction = dispatch.mock.calls[0]?.[0];
    expect(firstAction?.type).toBe("addZoom");
    if (firstAction?.type !== "addZoom" || !firstAction.id) {
      throw new Error("Expected addZoom action with generated id");
    }
    expect(onSelect).toHaveBeenCalledWith({ kind: "effect", id: firstAction.id });
  });

  it("zoom tiles disabled with exact reason text", () => {
    // 1. Inside an existing block
    const docInside = makeDoc({
      effects: [
        { id: "z1", type: "zoom", start: 2.0, end: 5.0, scale: 1.3, motion: "smooth", x: 0.5, y: 0.5 },
      ],
    });
    const r1 = renderLibrary(docInside, { playerTime: 3.0 });
    expect(screen.getByText("Sudah ada zoom di posisi ini")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Punch-in" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Halus" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Pelan" })).toBeDisabled();
    r1.unmount();

    // 2. No room < 0.2s
    const r2 = renderLibrary(docInside, { playerTime: 19.9 });
    expect(screen.getByText("Ruang kosong kurang dari 0,2 detik")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Halus" })).toBeDisabled();
    r2.unmount();

    // 3. Cap 30 zoom
    const thirty: ZoomEffect[] = Array.from({ length: 30 }, (_, i) => ({
      id: `b${i}`,
      type: "zoom",
      start: i * 0.5,
      end: i * 0.5 + 0.3,
      scale: 1.3,
      motion: "instant",
      x: 0.5,
      y: 0.5,
    }));
    renderLibrary(makeDoc({ effects: thirty }), { playerTime: 16.5 });
    expect(screen.getByText("Batas 30 zoom per klip")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Pelan" })).toBeDisabled();
  });

  it("transition tile sets nearest join and selects it", () => {
    const dispatch = vi.fn();
    const onSelect = vi.fn();
    const doc = makeDoc({
      layout_segments: [
        { start: 0, end: 4, layout: "fit_blur", params: {}, piece_index: 0, user_override: false },
        { start: 4, end: 12, layout: "face_crop", params: {}, piece_index: 0, user_override: false },
        { start: 12, end: 20, layout: "fit_blur", params: {}, piece_index: 0, user_override: false },
      ],
    });
    renderLibrary(doc, { playerTime: 11.2, dispatch, onSelect });

    fireEvent.click(screen.getByRole("button", { name: "Kilat" }));
    expect(dispatch).toHaveBeenCalledWith({
      type: "setTransition",
      index: 2,
      transition: { type: "flash", duration: 0.2 },
    });
    expect(onSelect).toHaveBeenCalledWith({ kind: "transition", index: 2 });
  });

  it("transition tiles disabled without joins", () => {
    const singleSegDoc = makeDoc({
      layout_segments: [
        { start: 0, end: 20, layout: "fit_blur", params: {}, piece_index: 0, user_override: false },
      ],
    });
    renderLibrary(singleSegDoc);
    expect(screen.getByText("Belum ada sambungan. Potong bagian bingkai dulu.")).toBeInTheDocument();
    for (const label of ["Celup hitam", "Celup putih", "Kilat", "Zoom tembus"]) {
      expect(screen.getByRole("button", { name: label })).toBeDisabled();
    }
  });

  it("Pakai di semua sambungan enabled only with transition selected", () => {
    const docWithTr = makeDoc({
      layout_segments: [
        { start: 0, end: 10, layout: "fit_blur", params: {}, piece_index: 0, user_override: false },
        {
          start: 10,
          end: 20,
          layout: "face_crop",
          params: {},
          piece_index: 0,
          user_override: false,
          transition: { type: "dip_black", duration: 0.4 },
        },
      ],
    });

    const rNoSel = renderLibrary(docWithTr, { selection: null });
    expect(screen.getByRole("button", { name: "Pakai di semua sambungan" })).toBeDisabled();
    rNoSel.unmount();

    const dispatch = vi.fn();
    renderLibrary(docWithTr, { selection: { kind: "transition", index: 1 }, dispatch });
    const applyAll = screen.getByRole("button", { name: "Pakai di semua sambungan" });
    expect(applyAll).toBeEnabled();
    fireEvent.click(applyAll);
    expect(dispatch).toHaveBeenCalledWith({
      type: "applyTransitionToAll",
      transition: { type: "dip_black", duration: 0.4 },
    });
  });

  it("zoom panel fields and ranges", () => {
    const dispatch = vi.fn();
    const doc = makeDoc({
      effects: [
        { id: "z1", type: "zoom", start: 2.0, end: 5.0, scale: 1.3, motion: "smooth", x: 0.72, y: 0.25 },
      ],
    });
    renderProps(doc, { kind: "effect", id: "z1" }, { dispatch });

    expect(screen.getByRole("heading", { name: "Zoom" })).toBeInTheDocument();
    expect(screen.getByText("Tampil")).toBeInTheDocument();
    expect(screen.getByLabelText("Gerak")).toBeInTheDocument();
    const besar = screen.getByLabelText<HTMLInputElement>("Besar");
    expect(besar.min).toBe("1.1");
    expect(besar.max).toBe("2");
    expect(besar.step).toBe("0.05");
    expect(screen.getByText("Pusat")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Kembali ke tengah" }));
    expect(dispatch).toHaveBeenCalledWith({
      type: "updateZoom",
      id: "z1",
      patch: { x: 0.5, y: 0.5 },
    });

    fireEvent.click(screen.getByRole("button", { name: "Hapus" }));
    expect(dispatch).toHaveBeenCalledWith({ type: "removeEffect", id: "z1" });
  });

  it("one slider drag creates one history entry for Besar and Durasi", () => {
    function Harness({ mode }: { mode: "zoom" | "transition" }) {
      const initialDoc = makeDoc({
        effects: [
          { id: "z1", type: "zoom", start: 2.0, end: 5.0, scale: 1.3, motion: "smooth", x: 0.5, y: 0.5 },
        ],
        layout_segments: [
          { start: 0, end: 10, layout: "fit_blur", params: {}, piece_index: 0, user_override: false },
          {
            start: 10,
            end: 20,
            layout: "face_crop",
            params: {},
            piece_index: 0,
            user_override: false,
            transition: { type: "dip_black", duration: 0.4 },
          },
        ],
      });
      const [doc, setDoc] = useState(initialDoc);
      const [baseDoc, setBaseDoc] = useState(initialDoc);
      const [hist, setHist] = useState(emptyHistory());
      const sel: Selection = mode === "zoom" ? { kind: "effect", id: "z1" } : { kind: "transition", index: 1 };
      return (
        <div>
          <span data-testid="hist-count">{hist.past.length}</span>
          <PropertiesPanel keywords={keywordControls()}
            clip={makeClip()}
            doc={doc}
            ctx={defaultCtx}
            locked={false}
            trimPending={false}
            selection={sel}
            onSelect={vi.fn()}
            dispatch={(a) => {
              const next = reduceDoc(doc, a, defaultCtx);
              setHist((h) => pushHistory(h, doc));
              setDoc(next);
              setBaseDoc(next);
            }}
            preview={(a) => setDoc((d) => reduceDoc(d, a, defaultCtx))}
            commit={() => {
              setHist((h) => pushHistory(h, baseDoc));
              setBaseDoc(doc);
            }}
            trim={vi.fn(async () => ({ status: "skipped" as const }))}
            sentences={[]}
            sourceDuration={20}
            onOpenStyle={vi.fn()}
          />
        </div>
      );
    }

    const rz = render(<Harness mode="zoom" />);
    const besar = screen.getByLabelText("Besar");
    fireEvent.pointerDown(besar, { pointerId: 1 });
    fireEvent.change(besar, { target: { value: "1.45" } });
    fireEvent.change(besar, { target: { value: "1.6" } });
    expect(screen.getByTestId("hist-count").textContent).toBe("0");
    fireEvent.pointerUp(besar);
    expect(screen.getByTestId("hist-count").textContent).toBe("1");
    rz.unmount();

    const rt = render(<Harness mode="transition" />);
    const durasi = screen.getByLabelText("Durasi");
    fireEvent.pointerDown(durasi, { pointerId: 2 });
    fireEvent.change(durasi, { target: { value: "0.55" } });
    fireEvent.change(durasi, { target: { value: "0.7" } });
    expect(screen.getByTestId("hist-count").textContent).toBe("0");
    fireEvent.pointerUp(durasi);
    expect(screen.getByTestId("hist-count").textContent).toBe("1");
    rt.unmount();
  });

  it("shortened duration note shown when adjacent parts are short", () => {
    const doc = makeDoc({
      layout_segments: [
        { start: 0, end: 0.3, layout: "fit_blur", params: {}, piece_index: 0, user_override: false },
        {
          start: 0.3,
          end: 0.6,
          layout: "face_crop",
          params: {},
          piece_index: 0,
          user_override: false,
          transition: { type: "dip_black", duration: 1.0 },
        },
        {
          start: 0.6,
          end: 5.0,
          layout: "fit_blur",
          params: {},
          piece_index: 0,
          user_override: false,
          transition: { type: "dip_white", duration: 1.0 },
        },
      ],
    });
    renderProps(doc, { kind: "transition", index: 1 });
    expect(screen.getByRole("heading", { name: "Transisi" })).toBeInTheDocument();
    expect(screen.getByText("Sambungan")).toBeInTheDocument();
    expect(screen.getByLabelText("Jenis")).toBeInTheDocument();
    expect(screen.getByText("1,00 dtk")).toBeInTheDocument();
    expect(screen.getByText("Dipendekkan menjadi 0,30 dtk karena bagian terlalu pendek")).toBeInTheDocument();
  });

  it("locked editor disables all EffectLibrary, ZoomProps, and TransitionProps controls", () => {
    const doc = makeDoc({
      effects: [
        { id: "z1", type: "zoom", start: 2.0, end: 5.0, scale: 1.3, motion: "smooth", x: 0.5, y: 0.5 },
      ],
      layout_segments: [
        { start: 0, end: 10, layout: "fit_blur", params: {}, piece_index: 0, user_override: false },
        {
          start: 10,
          end: 20,
          layout: "face_crop",
          params: {},
          piece_index: 0,
          user_override: false,
          transition: { type: "dip_black", duration: 0.4 },
        },
      ],
    });
    const rLib = renderLibrary(doc, { locked: true, selection: { kind: "transition", index: 1 } });
    for (const label of ["Punch-in", "Halus", "Pelan", "Celup hitam", "Pakai di semua sambungan"]) {
      expect(screen.getByRole("button", { name: label })).toBeDisabled();
    }
    rLib.unmount();

    const rZ = renderProps(doc, { kind: "effect", id: "z1" }, { locked: true });
    expect(screen.getByLabelText("Gerak")).toBeDisabled();
    expect(screen.getByLabelText("Besar")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Kembali ke tengah" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Hapus" })).toBeDisabled();
    rZ.unmount();

    renderProps(doc, { kind: "transition", index: 1 }, { locked: true });
    expect(screen.getByLabelText("Jenis")).toBeDisabled();
    expect(screen.getByLabelText("Durasi")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Pakai di semua sambungan" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Hapus" })).toBeDisabled();
  });

  it("Item 4: selection change mid-drag keeps ZoomProps Besar target z1 with one history entry", () => {
    function Harness() {
      const initial = makeDoc({
        effects: [
          { id: "z1", type: "zoom", start: 1, end: 4, scale: 1.3, motion: "smooth", x: 0.5, y: 0.5 },
          { id: "z2", type: "zoom", start: 6, end: 9, scale: 1.6, motion: "instant", x: 0.5, y: 0.5 },
        ],
      });
      const [doc, setDoc] = useState(initial);
      const [baseDoc, setBaseDoc] = useState(initial);
      const [hist, setHist] = useState(emptyHistory());
      const [sel, setSel] = useState<Selection>({ kind: "effect", id: "z1" });
      return (
        <div>
          <span data-testid="hist">{hist.past.length}</span>
          <span data-testid="z1-scale">{doc.effects[0].scale}</span>
          <span data-testid="z2-scale">{doc.effects[1].scale}</span>
          <button type="button" onClick={() => setSel({ kind: "effect", id: "z2" })}>
            Switch z2
          </button>
          <PropertiesPanel keywords={keywordControls()}
            clip={makeClip()}
            doc={doc}
            ctx={defaultCtx}
            locked={false}
            trimPending={false}
            selection={sel}
            onSelect={setSel}
            dispatch={(a) => {
              const next = reduceDoc(doc, a, defaultCtx);
              setHist((h) => pushHistory(h, doc));
              setDoc(next);
              setBaseDoc(next);
            }}
            preview={(a) => setDoc((d) => reduceDoc(d, a, defaultCtx))}
            commit={() => {
              setHist((h) => pushHistory(h, baseDoc));
              setBaseDoc(doc);
            }}
            trim={vi.fn(async () => ({ status: "skipped" as const }))}
            sentences={[]}
            sourceDuration={20}
            onOpenStyle={vi.fn()}
          />
        </div>
      );
    }
    render(<Harness />);
    const besar = screen.getByLabelText<HTMLInputElement>("Besar");
    fireEvent.pointerDown(besar, { pointerId: 1 });
    fireEvent.change(besar, { target: { value: "1.45" } });
    fireEvent.click(screen.getByRole("button", { name: "Switch z2" }));
    fireEvent.change(besar, { target: { value: "1.8" } });
    fireEvent.pointerUp(window);
    expect(Number(screen.getByTestId("z1-scale").textContent)).toBeCloseTo(1.45, 3);
    expect(Number(screen.getByTestId("z2-scale").textContent)).toBeCloseTo(1.6, 3);
    expect(screen.getByLabelText("Besar")).toHaveValue("1.6");
    expect(screen.getByTestId("hist").textContent).toBe("1");

    // Also verify ZoomProps internal pointerdown ID lock when props change without unmounting
    const zDocs = {
      current: makeDoc({
        effects: [
          { id: "z1", type: "zoom", start: 1, end: 4, scale: 1.3, motion: "smooth", x: 0.5, y: 0.5 },
          { id: "z2", type: "zoom", start: 6, end: 9, scale: 1.6, motion: "instant", x: 0.5, y: 0.5 },
        ],
      }),
    };
    let histCount = 0;
    const { rerender } = render(
      <ZoomProps
        zoom={zDocs.current.effects[0]}
        locked={false}
        dispatch={(a) => {
          histCount += 1;
          zDocs.current = reduceDoc(zDocs.current, a, defaultCtx);
        }}
        preview={(a) => {
          zDocs.current = reduceDoc(zDocs.current, a, defaultCtx);
        }}
        commit={() => {
          histCount += 1;
        }}
        onSelect={vi.fn()}
      />,
    );
    const directBesar = screen.getAllByLabelText("Besar").at(-1);
    if (!directBesar) throw new Error("Missing Besar input");
    fireEvent.pointerDown(directBesar, { pointerId: 2 });
    fireEvent.change(directBesar, { target: { value: "1.45" } });
    rerender(
      <ZoomProps
        zoom={zDocs.current.effects[1]}
        locked={false}
        dispatch={(a) => {
          histCount += 1;
          zDocs.current = reduceDoc(zDocs.current, a, defaultCtx);
        }}
        preview={(a) => {
          zDocs.current = reduceDoc(zDocs.current, a, defaultCtx);
        }}
        commit={() => {
          histCount += 1;
        }}
        onSelect={vi.fn()}
      />,
    );
    fireEvent.change(directBesar, { target: { value: "1.8" } });
    fireEvent.pointerUp(window);
    expect(zDocs.current.effects[0].scale).toBeCloseTo(1.8, 3);
    expect(zDocs.current.effects[1].scale).toBeCloseTo(1.6, 3);
    expect(histCount).toBe(1);
  });

  it("Item 4: selection change mid-drag on TransitionProps Durasi changes only original join index", () => {
    function Harness() {
      const initial = makeDoc({
        layout_segments: [
          { start: 0, end: 5, layout: "fit_blur", params: {}, piece_index: 0, user_override: false },
          { start: 5, end: 12, layout: "face_crop", params: {}, piece_index: 0, user_override: false, transition: { type: "dip_black", duration: 0.4 } },
          { start: 12, end: 20, layout: "fit_blur", params: {}, piece_index: 0, user_override: false, transition: { type: "dip_white", duration: 0.8 } },
        ],
      });
      const [doc, setDoc] = useState(initial);
      const [baseDoc, setBaseDoc] = useState(initial);
      const [hist, setHist] = useState(emptyHistory());
      const [sel, setSel] = useState<Selection>({ kind: "transition", index: 1 });
      return (
        <div>
          <span data-testid="hist">{hist.past.length}</span>
          <span data-testid="tr1-dur">{doc.layout_segments[1].transition?.duration}</span>
          <span data-testid="tr2-dur">{doc.layout_segments[2].transition?.duration}</span>
          <button type="button" onClick={() => setSel({ kind: "transition", index: 2 })}>
            Switch tr2
          </button>
          <PropertiesPanel keywords={keywordControls()}
            clip={makeClip()}
            doc={doc}
            ctx={defaultCtx}
            locked={false}
            trimPending={false}
            selection={sel}
            onSelect={setSel}
            dispatch={(a) => {
              const next = reduceDoc(doc, a, defaultCtx);
              setHist((h) => pushHistory(h, doc));
              setDoc(next);
              setBaseDoc(next);
            }}
            preview={(a) => setDoc((d) => reduceDoc(d, a, defaultCtx))}
            commit={() => {
              setHist((h) => pushHistory(h, baseDoc));
              setBaseDoc(doc);
            }}
            trim={vi.fn(async () => ({ status: "skipped" as const }))}
            sentences={[]}
            sourceDuration={20}
            onOpenStyle={vi.fn()}
          />
        </div>
      );
    }
    render(<Harness />);
    const dur = screen.getByLabelText<HTMLInputElement>("Durasi");
    fireEvent.pointerDown(dur, { pointerId: 1 });
    fireEvent.change(dur, { target: { value: "0.5" } });
    fireEvent.click(screen.getByRole("button", { name: "Switch tr2" }));
    fireEvent.change(dur, { target: { value: "0.65" } });
    fireEvent.pointerUp(window);
    expect(Number(screen.getByTestId("tr1-dur").textContent)).toBeCloseTo(0.5, 3);
    expect(Number(screen.getByTestId("tr2-dur").textContent)).toBeCloseTo(0.8, 3);
    expect(screen.getByLabelText("Durasi")).toHaveValue("0.8");
    expect(screen.getByTestId("hist").textContent).toBe("1");

    // Also verify TransitionProps internal pointerdown join-index lock when props change without unmounting
    const trDocs = {
      current: makeDoc({
        layout_segments: [
          { start: 0, end: 5, layout: "fit_blur", params: {}, piece_index: 0, user_override: false },
          { start: 5, end: 12, layout: "face_crop", params: {}, piece_index: 0, user_override: false, transition: { type: "dip_black", duration: 0.4 } },
          { start: 12, end: 20, layout: "fit_blur", params: {}, piece_index: 0, user_override: false, transition: { type: "dip_white", duration: 0.8 } },
        ],
      }),
    };
    let histCount = 0;
    const { rerender } = render(
      <TransitionProps
        index={1}
        segment={trDocs.current.layout_segments[1]}
        segments={trDocs.current.layout_segments}
        effects={trDocs.current.effects}
        locked={false}
        dispatch={(a) => {
          histCount += 1;
          trDocs.current = reduceDoc(trDocs.current, a, defaultCtx);
        }}
        preview={(a) => {
          trDocs.current = reduceDoc(trDocs.current, a, defaultCtx);
        }}
        commit={() => {
          histCount += 1;
        }}
        onSelect={vi.fn()}
      />,
    );
    const directDur = screen.getAllByLabelText("Durasi").at(-1);
    if (!directDur) throw new Error("Missing Durasi input");
    fireEvent.pointerDown(directDur, { pointerId: 2 });
    fireEvent.change(directDur, { target: { value: "0.5" } });
    rerender(
      <TransitionProps
        index={2}
        segment={trDocs.current.layout_segments[2]}
        segments={trDocs.current.layout_segments}
        effects={trDocs.current.effects}
        locked={false}
        dispatch={(a) => {
          histCount += 1;
          trDocs.current = reduceDoc(trDocs.current, a, defaultCtx);
        }}
        preview={(a) => {
          trDocs.current = reduceDoc(trDocs.current, a, defaultCtx);
        }}
        commit={() => {
          histCount += 1;
        }}
        onSelect={vi.fn()}
      />,
    );
    fireEvent.change(directDur, { target: { value: "0.65" } });
    fireEvent.pointerUp(window);
    expect(trDocs.current.layout_segments[1].transition?.duration).toBeCloseTo(0.65, 3);
    expect(trDocs.current.layout_segments[2].transition?.duration).toBeCloseTo(0.8, 3);
    expect(histCount).toBe(1);
  });

  it("Item 5: fake transition panel not shown when join has no transition or after undoing add", () => {
    const base = makeDoc({
      layout_segments: [
        { start: 0, end: 10, layout: "fit_blur", params: {}, piece_index: 0, user_override: false },
        { start: 10, end: 20, layout: "face_crop", params: {}, piece_index: 0, user_override: false },
      ],
    });
    function UndoHarness() {
      const [doc, setDoc] = useState(base);
      const [hist, setHist] = useState(emptyHistory());
      const [sel, setSel] = useState<Selection>(null);
      return (
        <div>
          <button
            type="button"
            onClick={() => {
              const next = reduceDoc(doc, { type: "setTransition", index: 1, transition: { type: "dip_black", duration: 0.4 } }, defaultCtx);
              setHist((h) => pushHistory(h, doc));
              setDoc(next);
              setSel({ kind: "transition", index: 1 });
            }}
          >
            Add tr
          </button>
          <button
            type="button"
            onClick={() => {
              const res = undoHistory(hist, doc);
              if (!res) return;
              setHist(res.history);
              setDoc(res.doc);
            }}
          >
            Undo tr
          </button>
          <PropertiesPanel keywords={keywordControls()}
            clip={makeClip()}
            doc={doc}
            ctx={defaultCtx}
            locked={false}
            trimPending={false}
            selection={sel}
            onSelect={setSel}
            dispatch={(a) => {
              setHist((h) => pushHistory(h, doc));
              setDoc((d) => reduceDoc(d, a, defaultCtx));
            }}
            preview={(a) => setDoc((d) => reduceDoc(d, a, defaultCtx))}
            commit={() => undefined}
            trim={vi.fn(async () => ({ status: "skipped" as const }))}
            sentences={[]}
            sourceDuration={20}
            onOpenStyle={vi.fn()}
          />
        </div>
      );
    }
    render(<UndoHarness />);
    fireEvent.click(screen.getByRole("button", { name: "Add tr" }));
    expect(screen.getByRole("heading", { name: "Transisi" })).toBeTruthy();
    expect(screen.getByLabelText("Durasi")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Undo tr" }));
    expect(screen.queryByRole("heading", { name: "Transisi" })).toBeNull();
    expect(screen.queryByLabelText("Durasi")).toBeNull();

    // Direct orphan selection guard
    renderProps(base, { kind: "transition", index: 1 });
    expect(screen.queryByRole("heading", { name: "Transisi" })).toBeNull();
    expect(screen.queryByLabelText("Durasi")).toBeNull();
  });

  it("Item 7: ZoomProps Pusat shows numeric x and y inputs (0..1 step 0.01 comma) rejecting out-of-range values", () => {
    const dispatch = vi.fn();
    const doc = makeDoc({
      effects: [{ id: "z1", type: "zoom", start: 2, end: 5, scale: 1.3, motion: "smooth", x: 0.72, y: 0.25 }],
    });
    renderProps(doc, { kind: "effect", id: "z1" }, { dispatch });
    const xInput = screen.getByLabelText<HTMLInputElement>("x");
    const yInput = screen.getByLabelText<HTMLInputElement>("y");
    expect(xInput.value).toBe("0,72");
    expect(yInput.value).toBe("0,25");
    fireEvent.change(xInput, { target: { value: "0,35" } });
    fireEvent.blur(xInput);
    expect(dispatch).toHaveBeenCalledWith({ type: "updateZoom", id: "z1", patch: { x: 0.35 } });
    dispatch.mockClear();
    fireEvent.change(yInput, { target: { value: "1,40" } });
    fireEvent.blur(yInput);
    expect(dispatch).not.toHaveBeenCalled();
    expect(yInput.value).toBe("0,25");
    fireEvent.change(yInput, { target: { value: "-0,10" } });
    fireEvent.blur(yInput);
    expect(dispatch).not.toHaveBeenCalled();
    expect(yInput.value).toBe("0,25");
  });

  it("Item 12: EffectLibrary renders inline SVG line icons on tiles without emoji", () => {
    renderLibrary(makeDoc());
    for (const label of ["Punch-in", "Halus", "Pelan", "Celup hitam", "Celup putih", "Kilat", "Zoom tembus"]) {
      const tile = screen.getByRole("button", { name: label });
      expect(tile.querySelector("svg")).not.toBeNull();
    }
  });
});

describe("Effect preview cards and wide library", () => {
  it("renders all 7 zoom and 10 transition buttons with exact accessible names and no brainstorm badges", () => {
    renderLibrary(makeDoc());
    const expectedZoomLabels = [
      "Punch-in",
      "Halus",
      "Pelan",
      "Tarik mundur",
      "Bernapas",
      "Hentak",
      "Denyut",
    ];
    const expectedTransitionLabels = [
      "Celup hitam",
      "Celup putih",
      "Kilat",
      "Zoom tembus",
      "Kilat zoom",
      "Strobo",
      "Kilat hangat",
      "Tutup cepat",
      "Blur tembus",
      "Glitch RGB",
    ];
    for (const label of [...expectedZoomLabels, ...expectedTransitionLabels]) {
      expect(screen.getByRole("button", { name: label })).toBeInTheDocument();
    }
    for (const forbidden of ["Ada", "Baru", "A", "B"]) {
      expect(screen.queryByText(forbidden)).toBeNull();
    }
  });

  it("hovering a disabled transition tile previews it while keeping click blocked", () => {
    const dispatch = vi.fn();
    const onPreviewEffect = vi.fn();
    const singleSegDoc = makeDoc({
      layout_segments: [
        { start: 0, end: 20, layout: "fit_blur", params: {}, piece_index: 0, user_override: false },
      ],
    });
    renderLibrary(singleSegDoc, { dispatch, onPreviewEffect });

    const btn = screen.getByRole("button", { name: "Kilat zoom" });
    expect(btn).toBeDisabled();
    const wrap = btn.closest(".editor-fx-tile-wrap");
    expect(wrap).not.toBeNull();
    if (!wrap) throw new Error("Missing .editor-fx-tile-wrap");

    fireEvent.mouseEnter(wrap);
    expect(onPreviewEffect).toHaveBeenCalledWith({ kind: "transition", type: "flash_zoom" });

    fireEvent.click(btn);
    expect(dispatch).not.toHaveBeenCalled();

    fireEvent.mouseLeave(wrap);
    expect(onPreviewEffect).toHaveBeenLastCalledWith(null);
  });

  it("unmounting EffectLibrary while previewing clears onPreviewEffect with null", () => {
    const onPreviewEffect = vi.fn();
    const view = renderLibrary(makeDoc(), { onPreviewEffect });
    const btn = screen.getByRole("button", { name: "Blur tembus" });
    const wrap = btn.closest(".editor-fx-tile-wrap");
    if (!wrap) throw new Error("Missing .editor-fx-tile-wrap");

    fireEvent.mouseEnter(wrap);
    expect(onPreviewEffect).toHaveBeenCalledWith({ kind: "transition", type: "blur_through" });

    view.unmount();
    expect(onPreviewEffect).toHaveBeenLastCalledWith(null);
  });

  it("renders cleanly when getFrameSource returns null or readyState === 0", () => {
    const r1 = renderLibrary(makeDoc(), { getFrameSource: () => null });
    expect(screen.getByRole("button", { name: "Glitch RGB" })).toBeInTheDocument();
    r1.unmount();

    const fakeVideo = document.createElement("video");
    Object.defineProperty(fakeVideo, "readyState", { value: 0, configurable: true });
    renderLibrary(makeDoc(), { getFrameSource: () => fakeVideo });
    expect(screen.getByRole("button", { name: "Tutup cepat" })).toBeInTheDocument();
  });

  it("respects prefers-reduced-motion: notifies onPreviewEffect without calling requestAnimationFrame", () => {
    const originalMatchMedia = window.matchMedia;
    const rafSpy = vi.spyOn(window, "requestAnimationFrame").mockImplementation(() => 1);
    const onPreviewEffect = vi.fn();

    const matchMediaMock = (query: string): MediaQueryList => ({
      matches: query === "(prefers-reduced-motion: reduce)",
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(() => false),
    });
    window.matchMedia = vi.fn(matchMediaMock);

    try {
      renderLibrary(makeDoc(), { onPreviewEffect });
      const btn = screen.getByRole("button", { name: "Hentak" });
      const wrap = btn.closest(".editor-fx-tile-wrap");
      if (!wrap) throw new Error("Missing .editor-fx-tile-wrap");

      fireEvent.mouseEnter(wrap);
      expect(onPreviewEffect).toHaveBeenCalledWith({ kind: "zoom", motion: "crash" });
      expect(rafSpy).not.toHaveBeenCalled();

      fireEvent.mouseLeave(wrap);
      expect(onPreviewEffect).toHaveBeenLastCalledWith(null);
    } finally {
      window.matchMedia = originalMatchMedia;
      rafSpy.mockRestore();
    }
  });

  it("switching EditorLibrary away from efek resets effectPreview", () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const onPreviewEffect = vi.fn();
    const doc = makeDoc();
    const commonProps = {
      onCategory: vi.fn(),
      projectId: "proj-1",
      source: null,
      clipId: "clip-1",
      doc,
      ctx: defaultCtx,
      locked: false,
      playerTime: 3.0,
      selection: null,
      onSelect: vi.fn(),
      seek: vi.fn(),
      dispatch: vi.fn(),
      preview: vi.fn(),
      commit: vi.fn(),
      projectStyle: {},
      onPreviewEffect,
    };

    const { rerender } = render(
      <QueryClientProvider client={qc}>
        <EditorLibrary keywords={keywordControls()} {...commonProps} category="efek" />
      </QueryClientProvider>,
    );

    const btn = screen.getByRole("button", { name: "Strobo" });
    const wrap = btn.closest(".editor-fx-tile-wrap");
    if (!wrap) throw new Error("Missing .editor-fx-tile-wrap");

    fireEvent.mouseEnter(wrap);
    expect(onPreviewEffect).toHaveBeenCalledWith({ kind: "transition", type: "double_flash" });

    rerender(
      <QueryClientProvider client={qc}>
        <EditorLibrary keywords={keywordControls()} {...commonProps} category="teks" />
      </QueryClientProvider>,
    );
    expect(onPreviewEffect).toHaveBeenLastCalledWith(null);
  });

  it("renders RGB ghost canvases only on glitch tiles", () => {
    const { container } = renderLibrary(makeDoc());
    const glitchBtn = screen.getByRole("button", { name: "Glitch RGB" });
    const flashBtn = screen.getByRole("button", { name: "Kilat" });
    expect(glitchBtn.querySelectorAll("canvas.editor-fx-thumb-ghost")).toHaveLength(2);
    expect(flashBtn.querySelectorAll("canvas.editor-fx-thumb-ghost")).toHaveLength(0);
    expect(container.querySelectorAll("canvas.editor-fx-thumb-ghost")).toHaveLength(2);
  });

  it("keeps RGB ghost canvases aligned with PREVIEW_SECOND_SHOT_TRANSFORM during second half of hovered glitch", () => {
    const rafCallbacks: FrameRequestCallback[] = [];
    const rafSpy = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    const cafSpy = vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => undefined);

    try {
      renderLibrary(makeDoc());
      const glitchBtn = screen.getByRole("button", { name: "Glitch RGB" });
      const wrap = glitchBtn.closest(".editor-fx-tile-wrap");
      if (!wrap) throw new Error("Missing .editor-fx-tile-wrap");

      fireEvent.mouseEnter(wrap);
      expect(rafCallbacks.length).toBeGreaterThan(0);

      // First tick sets originMs = 0; second tick at 860ms lands inside glitch's secondShot window [0.8, 0.95).
      act(() => {
        rafCallbacks[0]?.(0);
      });
      act(() => {
        rafCallbacks[1]?.(860);
      });

      const redGhost = glitchBtn.querySelector<HTMLCanvasElement>("canvas.editor-fx-thumb-ghost.is-red");
      const cyanGhost = glitchBtn.querySelector<HTMLCanvasElement>("canvas.editor-fx-thumb-ghost.is-cyan");
      const mainCanvas = glitchBtn.querySelector<HTMLCanvasElement>("canvas.editor-fx-thumb-canvas");
      if (!redGhost || !cyanGhost || !mainCanvas) throw new Error("Missing glitch canvases");

      expect(mainCanvas.style.transform).toContain(PREVIEW_SECOND_SHOT_TRANSFORM);
      expect(redGhost.style.transform).toContain(PREVIEW_SECOND_SHOT_TRANSFORM);
      expect(cyanGhost.style.transform).toContain(PREVIEW_SECOND_SHOT_TRANSFORM);
      expect(redGhost.style.transform).toMatch(/^translateX\(-?\d+px\) /);
      expect(cyanGhost.style.transform).toMatch(/^translateX\(-?\d+px\) /);
      expect(redGhost.style.transform).not.toBe(cyanGhost.style.transform);
    } finally {
      rafSpy.mockRestore();
      cafSpy.mockRestore();
    }
  });

  it("keeps stage preview active when moving hover backward from a lower tile to an upper tile in the same batch", () => {
    const onPreviewEffect = vi.fn();
    renderLibrary(makeDoc(), { onPreviewEffect });

    const glitchWrap = screen.getByRole("button", { name: "Glitch RGB" }).closest(".editor-fx-tile-wrap");
    const punchWrap = screen.getByRole("button", { name: "Punch-in" }).closest(".editor-fx-tile-wrap");
    if (!glitchWrap || !punchWrap) throw new Error("Missing .editor-fx-tile-wrap");

    fireEvent.mouseEnter(glitchWrap);
    expect(onPreviewEffect).toHaveBeenLastCalledWith({ kind: "transition", type: "glitch" });

    // Moving hover backward in DOM order batches both state updates; Punch-in's effect flushes before Glitch's.
    act(() => {
      fireEvent.mouseLeave(glitchWrap);
      fireEvent.mouseEnter(punchWrap);
    });
    expect(onPreviewEffect).toHaveBeenLastCalledWith({ kind: "zoom", motion: "instant" });
  });

  it("clears hover preview on dragEnd even if mouseLeave does not fire", () => {
    const onPreviewEffect = vi.fn();
    renderLibrary(makeDoc(), { onPreviewEffect });

    const btn = screen.getByRole("button", { name: "Punch-in" });
    const wrap = btn.closest(".editor-fx-tile-wrap");
    if (!wrap) throw new Error("Missing .editor-fx-tile-wrap");

    fireEvent.mouseEnter(wrap);
    expect(onPreviewEffect).toHaveBeenLastCalledWith({ kind: "zoom", motion: "instant" });

    fireEvent.dragEnd(btn);
    expect(onPreviewEffect).toHaveBeenLastCalledWith(null);
  });

  it("remounts EffectLibrary and resets preview when clipId changes on the efek tab", () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const onPreviewEffect = vi.fn();
    const doc = makeDoc();
    const commonProps = {
      category: "efek" as const,
      onCategory: vi.fn(),
      projectId: "proj-1",
      source: null,
      doc,
      ctx: defaultCtx,
      locked: false,
      playerTime: 3.0,
      selection: null,
      onSelect: vi.fn(),
      seek: vi.fn(),
      dispatch: vi.fn(),
      preview: vi.fn(),
      commit: vi.fn(),
      projectStyle: {},
      onPreviewEffect,
    };

    const { rerender } = render(
      <QueryClientProvider client={qc}>
        <EditorLibrary keywords={keywordControls()} {...commonProps} clipId="clip-1" />
      </QueryClientProvider>,
    );
    const wrap = screen.getByRole("button", { name: "Strobo" }).closest(".editor-fx-tile-wrap");
    if (!wrap) throw new Error("Missing .editor-fx-tile-wrap");

    fireEvent.mouseEnter(wrap);
    expect(onPreviewEffect).toHaveBeenLastCalledWith({ kind: "transition", type: "double_flash" });

    rerender(
      <QueryClientProvider client={qc}>
        <EditorLibrary keywords={keywordControls()} {...commonProps} clipId="clip-2" />
      </QueryClientProvider>,
    );
    expect(onPreviewEffect).toHaveBeenLastCalledWith(null);
  });
});
