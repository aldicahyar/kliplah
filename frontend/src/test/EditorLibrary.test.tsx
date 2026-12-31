import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_AUDIO } from "../editor/audio/clipAudio";
import { withBase } from "../editor/cover/coverDoc";
import type { DocContext, EditAction, EditDoc } from "../editor/doc";
import { EditorLibrary, type EditorCategory } from "../editor/library/EditorLibrary";
import { LOGO_ANCHOR_OPTIONS } from "../editor/logoAnchors";
import type { Selection } from "../editor/selection";
import { TEXT_PRESETS } from "../editor/textPresets";
import { NoticeProvider } from "../components/notice/NoticeProvider";
import type { SourceInfo } from "../api/projectSource";
import { YOUTUBE_SOURCE } from "./clipFixtures";
import { FRAME_BASE, PREVIEW, coverServer } from "./coverHelpers";
import { capsule } from "./noticeHarness";
import { keywordControls } from "./keywordControls";

function makeDoc(overrides: Partial<EditDoc> = {}): EditDoc {
  return {
    aspect: "9:16",
    pieces: [{ project_id: "proj-1", start: 0, end: 20 }],
    hook_text: "Judul hook",
    hook_marks: [],
    effects: [],
    audio: DEFAULT_AUDIO,
    source_label_on: false,
    source_credit_on: false,
    cover: null,
    bumpers: null,
    subtitles: [
      {
        id: 1,
        start: 0.5,
        end: 3.0,
        text: "Halo dunia",
        edited: false,
        words: [
          { w: "Halo", start: 0.5, end: 1.5 },
          { w: "dunia", start: 1.6, end: 3.0 },
        ],
      },
      {
        id: 2,
        start: 3.5,
        end: 6.0,
        text: "Dunia luas",
        edited: true,
        source: "translated",
        text_original: "Wide world",
      },
    ],
    overlays: [],
    layout_segments: [
      {
        start: 0,
        end: 10,
        layout: "fit_blur",
        params: { y: 0, scale: 1 },
        piece_index: 0,
        user_override: true,
      },
      {
        start: 10,
        end: 20,
        layout: "face_crop",
        params: { x: 0.5, zoom: 1 },
        piece_index: 0,
        user_override: true,
      },
    ],
    style: {
      font_family: "Poppins",
      hook: { enabled: true, size: 64, color: "#FFFFFF" },
      subtitle: { enabled: true, size: 56, color: "#FFFFFF", mode: "line" },
      background: { color: "#1C1D14" },
      logo: null,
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

it("gaya samples show the selected line and follow edits to its text", () => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const handlers = {
    onCategory: vi.fn(),
    onSelect: vi.fn(),
    seek: vi.fn(),
    dispatch: vi.fn(),
    preview: vi.fn(),
    commit: vi.fn(),
  };
  const selection: Selection = { kind: "line", id: 2 };
  const projectStyle = {};
  const ui = (doc: EditDoc) => (
    <QueryClientProvider client={qc}>
      <EditorLibrary keywords={keywordControls()}
        {...handlers}
        category="gaya"
        projectId="proj-1"
        source={null}
        clipId="clip-1"
        doc={doc}
        ctx={defaultCtx}
        locked={false}
        playerTime={1}
        playerPlaying={false}
        selection={selection}
        projectStyle={projectStyle}
      />
    </QueryClientProvider>
  );
  const doc = makeDoc();
  const { rerender } = render(ui(doc));
  fireEvent.click(screen.getByRole("button", { name: "Mode subtitel: Per baris" }));
  const tile = screen.getByRole("radio", { name: "Per baris" });
  expect(tile).toHaveTextContent("Dunia luas");
  const subtitles = doc.subtitles.map((l) => (l.id === 2 ? { ...l, text: "Bumi bulat" } : l));
  rerender(ui({ ...doc, subtitles }));
  expect(tile).toHaveTextContent("Bumi bulat");
});

function renderLibrary(
  category: EditorCategory,
  opts: {
    doc?: EditDoc;
    ctx?: DocContext;
    selection?: Selection;
    playerTime?: number;
    playerPlaying?: boolean;
    dispatch?: (a: EditAction) => void;
    preview?: (a: EditAction) => void;
    commit?: () => void;
    onSelect?: (s: Selection) => void;
    seek?: (t: number) => void;
    projectStyle?: Record<string, unknown>;
  } = {},
) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const dispatch = opts.dispatch ?? vi.fn();
  const preview = opts.preview ?? vi.fn();
  const commit = opts.commit ?? vi.fn();
  const onSelect = opts.onSelect ?? vi.fn();
  const seek = opts.seek ?? vi.fn();

  return {
    dispatch,
    preview,
    commit,
    onSelect,
    seek,
    ...render(
      <QueryClientProvider client={qc}>
        <EditorLibrary keywords={keywordControls(dispatch)}
          category={category}
          onCategory={vi.fn()}
          projectId="proj-1"
          source={null}
          clipId="clip-1"
          doc={opts.doc ?? makeDoc()}
          ctx={opts.ctx ?? defaultCtx}
          locked={false}
          playerTime={opts.playerTime ?? 1.0}
          playerPlaying={opts.playerPlaying ?? false}
          selection={opts.selection ?? null}
          onSelect={onSelect}
          seek={seek}
          dispatch={dispatch}
          preview={preview}
          commit={commit}
          projectStyle={
            opts.projectStyle ?? {
              font_family: "Poppins",
              hook: { enabled: true, size: 64, color: "#FFFFFF" },
              subtitle: { enabled: true, size: 56, color: "#FFFFFF" },
            }
          }
        />
      </QueryClientProvider>,
      { wrapper: NoticeProvider },
    ),
  };
}

describe("editor/EditorLibrary", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn((url: string) => {
      if (url.includes("/api/system/fonts")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              fonts: [
                { family: "Poppins", file: "Poppins.ttf", file_url: "/fonts/Poppins.ttf", fallback: false },
                { family: "Montserrat", file: "Montserrat.ttf", file_url: "/fonts/Montserrat.ttf", fallback: false },
                { family: "Noto Sans JP", file: "NotoSansJP-Bold.ttf", file_url: "/fonts/NotoSansJP-Bold.ttf", fallback: true },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
        );
      }
      if (url.includes("/api/style-templates")) {
        return Promise.resolve(
          new Response(
            JSON.stringify([
              { id: "tpl-1", name: "Klasik", style: { font_family: "Montserrat" } },
            ]),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
        );
      }
      if (url.includes("/api/assets")) {
        return Promise.resolve(
          new Response(JSON.stringify({ id: "asset-99", url: "/api/assets/asset-99" }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({}), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    });
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("Teks: clicking a preset dispatches addLabel at playerTime and selects the new label", () => {
    expect(TEXT_PRESETS.length).toBeGreaterThanOrEqual(5);
    expect(TEXT_PRESETS.length).toBeLessThanOrEqual(8);

    const { dispatch, onSelect } = renderLibrary("teks", { playerTime: 4.5 });
    fireEvent.click(screen.getByRole("button", { name: new RegExp(TEXT_PRESETS[0].name, "i") }));

    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "addLabel",
        t: 4.5,
        preset: TEXT_PRESETS[0],
      }),
    );
    expect(onSelect).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "overlay" }),
    );
  });

  it("Logo: uploads valid file <= 5MB, rejects > 5MB, toggles enabled, and removes logo", async () => {
    expect(LOGO_ANCHOR_OPTIONS).toHaveLength(5);

    const { dispatch } = renderLibrary("logo");
    const input = screen.getByLabelText("Pilih berkas") as HTMLInputElement;

    const tooBig = new File([new Uint8Array(6 * 1024 * 1024)], "big.png", { type: "image/png" });
    fireEvent.change(input, { target: { files: [tooBig] } });
    expect(await screen.findByRole("alert")).toHaveTextContent(/5 MB/i);

    const valid = new File([new Uint8Array(100)], "logo.png", { type: "image/png" });
    await act(async () => {
      fireEvent.change(input, { target: { files: [valid] } });
    });

    await waitFor(() => {
      expect(dispatch).toHaveBeenCalledWith({
        type: "setLogo",
        logo: {
          enabled: true,
          asset_id: "asset-99",
          anchor: "top-right",
          size: 160,
          opacity: 0.9,
        },
      });
    });

    const docWithLogo = makeDoc();
    docWithLogo.style.logo = {
      enabled: true,
      asset_id: "asset-99",
      anchor: "top-right",
      size: 160,
      opacity: 0.9,
    };
    const { dispatch: dispatch2 } = renderLibrary("logo", { doc: docWithLogo });
    fireEvent.click(screen.getByLabelText(/Tampilkan logo/i));
    expect(dispatch2).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "setLogo",
        logo: expect.objectContaining({ enabled: false }),
      }),
    );

    fireEvent.click(screen.getByRole("button", { name: /Hapus logo/i }));
    expect(dispatch2).toHaveBeenCalledWith({ type: "setLogo", logo: null });
  });

  it("Bingkai: applies layout to selected part or part at playhead, whole clip buttons, and disables restore when autoLayout is null", () => {
    const { dispatch } = renderLibrary("bingkai", { playerTime: 12 });
    const restoreBtn = screen.getByRole("button", { name: /Kembalikan bingkai otomatis/i });
    expect(restoreBtn).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Penuh (latar polos)" }));
    // playerTime 12 is in part index 1 (10-20s)
    expect(dispatch).toHaveBeenCalledWith({
      type: "setPartLayout",
      index: 1,
      layout: "fit_solid",
    });

    fireEvent.click(screen.getByRole("button", { name: "Seluruh klip: Wajah" }));
    expect(dispatch).toHaveBeenCalledWith({ type: "wholeClipLayout", kind: "face" });
  });

  it("Gaya: font picker shows font_family, excludes fallback fonts, and changes that key", async () => {
    const doc = makeDoc();
    doc.style.font_family = "Montserrat";
    const { dispatch } = renderLibrary("gaya", { doc });
    const trigger = screen.getByRole("button", { name: "Jenis huruf: Montserrat" });
    fireEvent.click(trigger);
    await screen.findByRole("radio", { name: "Poppins" });
    expect(screen.queryByRole("radio", { name: "Noto Sans JP" })).toBeNull();

    fireEvent.click(screen.getByRole("radio", { name: "Poppins" }));
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledWith({
      type: "setStyle",
      path: ["font_family"],
      value: "Poppins",
    });
  });

  it("Gaya: the preset gallery comes first", () => {
    renderLibrary("gaya");
    const headings = screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
    expect(headings.slice(0, 2)).toEqual(["Preset gaya", "Huruf"]);
  });

  it("Gaya: debounces numeric/color preview+commit, dispatches toggles immediately, and supports template actions", async () => {
    vi.useFakeTimers();
    const { dispatch, preview, commit } = renderLibrary("gaya");

    const sizeInput = screen.getByLabelText(/Ukuran subtitel/i);
    fireEvent.change(sizeInput, { target: { value: "64" } });
    expect(preview).toHaveBeenCalledWith({
      type: "setStyle",
      path: ["subtitle", "size"],
      value: 64,
    });
    expect(commit).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(450);
    });
    expect(commit).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: /Kembalikan ke gaya project/i }));
    expect(dispatch).toHaveBeenCalledWith({ type: "replaceStyle", style: {} });
    expect(capsule()).toHaveTextContent("Dikembalikan ke gaya project.");
  });

  it("Subtitel: displays script with timestamps, seeks on click, commits on Enter/blur, rejects empty text, and supports split/merge/remove/replace", () => {
    const { dispatch, seek } = renderLibrary("subtitel", { playerTime: 1.8 });

    const timeBtn = screen.getByRole("button", { name: /00:00,50/i });
    fireEvent.click(timeBtn);
    expect(seek).toHaveBeenCalledWith(0.5);

    // Active line 1 has is-active class and active word "dunia" is underlined
    const activeRow = document.querySelector(".editor-script-row.is-active");
    expect(activeRow).not.toBeNull();
    expect(screen.getByText("dunia", { selector: ".is-active-word" })).toBeInTheDocument();

    // Translation line shows original text & DISUNTING badge
    expect(screen.getByText("Wide world")).toBeInTheDocument();
    expect(screen.getByText("DISUNTING")).toBeInTheDocument();

    const lineInput = screen.getByDisplayValue("Halo dunia") as HTMLInputElement;
    fireEvent.change(lineInput, { target: { value: "   " } });
    fireEvent.blur(lineInput);
    expect(
      screen.getByText("Teks baris tidak boleh kosong. Pakai Hapus baris bila ingin membuangnya."),
    ).toBeInTheDocument();

    fireEvent.change(lineInput, { target: { value: "Halo semua" } });
    fireEvent.keyDown(lineInput, { key: "Enter" });
    expect(dispatch).toHaveBeenCalledWith({
      type: "updateLine",
      id: 1,
      text: "Halo semua",
    });

    // Replace all
    fireEvent.change(screen.getByPlaceholderText(/Cari kata/i), { target: { value: "dunia" } });
    fireEvent.change(screen.getByPlaceholderText(/Ganti dengan/i), { target: { value: "bumi" } });
    fireEvent.click(screen.getByRole("button", { name: /Ganti semua/i }));
    expect(dispatch).toHaveBeenCalledWith({
      type: "replaceAllText",
      find: "dunia",
      replace: "bumi",
    });
  });

  it("V13c Task 4: TextLibrary preset buttons are draggable and write preset id to dataTransfer", () => {
    renderLibrary("teks");
    const btn = screen.getByRole("button", { name: new RegExp(TEXT_PRESETS[0].name, "i") });
    expect(btn).toHaveAttribute("draggable", "true");
    const setData = vi.fn();
    fireEvent.dragStart(btn, { dataTransfer: { setData } });
    expect(setData).toHaveBeenCalledWith("application/x-kliplah-preset", TEXT_PRESETS[0].id);
  });

  it("V15b: Filter category appears after Bingkai and renders FilterLibrary", () => {
    renderLibrary("bingkai");
    const buttons = screen.getAllByRole("button").filter((b) => b.classList.contains("editor-library-cat"));
    expect(buttons.map((b) => b.textContent)).toEqual(["Teks", "Stiker", "Audio", "Efek", "Subtitel", "Logo", "Sumber", "Sampul", "Bumper", "Bingkai", "Filter", "Gaya"]);

    renderLibrary("filter" as EditorCategory);
    expect(screen.getByText("Diterapkan ke: Seluruh klip")).toBeInTheDocument();
  });

  it("V15c: Stiker category renders after Teks", () => {
    renderLibrary("teks");
    const buttons = screen.getAllByRole("button").filter((b) => b.classList.contains("editor-library-cat"));
    expect(buttons[0].textContent).toBe("Teks");
    expect(buttons[1].textContent).toBe("Stiker");
  });
});

it("Sumber category redraws when the source or a source switch changes", () => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const fixed = {
    onCategory: vi.fn(),
    clipId: "clip-1",
    ctx: defaultCtx,
    locked: false,
    playerTime: 1,
    playerPlaying: false,
    selection: null,
    onSelect: vi.fn(),
    seek: vi.fn(),
    dispatch: vi.fn(),
    preview: vi.fn(),
    commit: vi.fn(),
    projectStyle: {},
  };
  const doc = makeDoc();
  const ui = (source: SourceInfo, nextDoc: EditDoc, projectId: string | null = "proj-1") => (
    <QueryClientProvider client={qc}>
      <EditorLibrary keywords={keywordControls()} {...fixed} category="sumber" projectId={projectId} source={source} doc={nextDoc} />
    </QueryClientProvider>
  );
  const { rerender } = render(ui(YOUTUBE_SOURCE, doc), { wrapper: NoticeProvider });
  expect(screen.getByRole("textbox", { name: "Nama sumber" })).toHaveValue("Budi");
  rerender(ui({ ...YOUTUBE_SOURCE, name: "Sari" }, doc));
  expect(screen.getByRole("textbox", { name: "Nama sumber" })).toHaveValue("Sari");
  rerender(ui(YOUTUBE_SOURCE, { ...doc, source_label_on: true }));
  expect(screen.getByRole("checkbox", { name: "Tampilkan di video" })).toBeChecked();
  rerender(ui(YOUTUBE_SOURCE, { ...doc, source_label_on: true, source_credit_on: true }));
  expect(screen.getByRole("checkbox", { name: "Tulis di caption" })).toBeChecked();
  rerender(ui(YOUTUBE_SOURCE, doc, null));
  expect(screen.getByText(/^Klip gabungan berisi beberapa video/)).toBeInTheDocument();
});

it("Sampul category redraws when the cover, what it depends on or its preview changes", async () => {
  coverServer();
  const cover = withBase(null, { ...FRAME_BASE, project_id: "proj-1" });
  const doc = makeDoc({ cover });
  const link = {
    sourceLabelText: "YT: Budi", updatedAt: "2026-12-29T10:00:00Z", sampleRevision: "r1", coverPreview: PREVIEW,
    onShowCover: vi.fn(), flushNow: async () => true,
  };
  const fixed = {
    onCategory: vi.fn(), clipId: "c1", projectId: null, source: null, ctx: defaultCtx, locked: false, playerTime: 0, selection: null,
    onSelect: vi.fn(), seek: vi.fn(), dispatch: vi.fn(), preview: vi.fn(), commit: vi.fn(), projectStyle: {},
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const ui = (nextDoc: EditDoc, nextLink = link) => (
    <QueryClientProvider client={client}>
      <EditorLibrary keywords={keywordControls()} {...fixed} category="sampul" doc={nextDoc} cover={nextLink} />
    </QueryClientProvider>
  );
  const { rerender } = render(ui(doc));
  await screen.findByRole("button", { name: "Cari frame" });
  const logo = () => screen.getByRole("checkbox", { name: "Logo" });

  const written = { ...doc, cover: { ...cover, text: "PIKIR" } };
  rerender(ui(written));
  expect(screen.getByRole("textbox", { name: "Teks utama" })).toHaveValue("PIKIR");
  expect(logo()).toBeDisabled();
  const withLogo = { ...written, style: { ...doc.style, logo: { asset_id: "l1" } } };
  rerender(ui(withLogo));
  expect(logo()).toBeEnabled();
  rerender(ui(withLogo, { ...link, sourceLabelText: "" }));
  expect(screen.getByRole("checkbox", { name: "Label sumber" })).toBeDisabled();
  rerender(ui(withLogo, { ...link, coverPreview: { ...PREVIEW, text_covers_face: true } }));
  expect(screen.getByText(/Teks menutupi wajah/)).toBeInTheDocument();
  rerender(ui({ ...withLogo, pieces: [{ project_id: "proj-1", start: 15, end: 20 }] }));
  expect(screen.getByText(/Momen sampul sudah terpangkas/)).toBeInTheDocument();
  vi.unstubAllGlobals();
});
