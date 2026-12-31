import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useRef, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import * as systemApi from "../api/system";
import { DEFAULT_AUDIO } from "../editor/audio/clipAudio";
import { reduceDoc, type EditAction, type EditDoc } from "../editor/doc";
import { emptyHistory, pushHistory, undoHistory, type History } from "../editor/history";
import { EditorLibrary, parseEditorCategory } from "../editor/library/EditorLibrary";
import { OtherOverlayProps } from "../editor/properties/OtherOverlayProps";
import { ShapeProps } from "../editor/properties/ShapeProps";
import { StickerProps } from "../editor/properties/StickerProps";
import { SHAPE_LABELS } from "../editor/shapes";
import { EditorTimeline } from "../editor/timeline/EditorTimeline";
import type { Overlay } from "../lib/overlayEdit";
import { openPicker } from "./animationPickerHelpers";
import { keywordControls } from "./keywordControls";

function makeDoc(overlays: Overlay[] = []): EditDoc {
  return {
    aspect: "9:16",
    pieces: [{ project_id: "p1", start: 0, end: 20 }],
    hook_text: "Judul",
    hook_marks: [],
    subtitles: [],
    overlays,
    effects: [],
    audio: DEFAULT_AUDIO,
    source_label_on: false,
    source_credit_on: false,
    cover: null,
    bumpers: null,
    layout_segments: [
      { start: 0, end: 20, layout: "fit_blur", params: { y: 0, scale: 1 }, piece_index: 0, user_override: true },
    ],
    style: { font: { family: "Poppins" }, hook: { enabled: true }, subtitle: { enabled: true } },
  };
}

const defaultCtx = { duration: 20, language: "id", boundaries: [], hasFacecam: false, autoLayout: null };

describe("V15c panels (StickerLibrary, ShapeProps, StickerProps, OtherOverlayProps)", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("StickerLibrary renders Emoji grouped, Bentuk 7 tiles, Unggahan saya upload/confirm/add, and enforces caps", async () => {
    vi.spyOn(systemApi, "useEmoji").mockReturnValue({
      data: [
        { emoji: "😂", codepoints: "1f602", file: "1f602.png", file_url: "/api/system/emoji/1f602.png", group: "Reaksi" },
        { emoji: "👍", codepoints: "1f44d", file: "1f44d.png", file_url: "/api/system/emoji/1f44d.png", group: "Tangan" },
      ],
      isLoading: false,
    } as never);
    vi.spyOn(systemApi, "listImageAssets").mockResolvedValue([
      { id: "ast-1", type: "image", url: "/api/assets/ast-1/file", width: 800, height: 400, name: "foto.png", hidden: false },
    ]);
    const uploadSpy = vi.spyOn(systemApi, "uploadAsset").mockResolvedValue({
      id: "ast-2",
      type: "image",
      url: "/api/assets/ast-2/file",
      width: 600,
      height: 600,
      name: "baru.png",
      hidden: false,
    });
    const hideSpy = vi.spyOn(systemApi, "hideAsset").mockResolvedValue(undefined);

    expect(parseEditorCategory("stiker")).toBe("stiker");

    const dispatch = vi.fn();
    const onSelect = vi.fn();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    const { rerender } = render(
      <QueryClientProvider client={qc}>
        <EditorLibrary keywords={keywordControls(dispatch)}
          category={"stiker" as never}
          onCategory={vi.fn()}
          projectId="proj-1"
          source={null}
          clipId="c1"
          doc={makeDoc()}
          ctx={defaultCtx}
          locked={false}
          playerTime={3.5}
          selection={null}
          onSelect={onSelect}
          seek={vi.fn()}
          dispatch={dispatch}
          preview={vi.fn()}
          commit={vi.fn()}
          projectStyle={{}}
        />
      </QueryClientProvider>,
    );

    // 1. Emoji tab active by default, grouped by Reaksi & Tangan
    await waitFor(() => expect(screen.getByText("Reaksi")).toBeInTheDocument());
    expect(screen.getByText("Tangan")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Stiker 😂/i }));
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "addSticker",
        source: { kind: "emoji", emoji: "😂" },
        t: 3.5,
      }),
    );
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ kind: "overlay" }));

    // 2. Bentuk tab shows all 7 shape labels and adds shape at playhead
    fireEvent.click(screen.getByRole("tab", { name: "Bentuk" }));
    for (const lbl of Object.values(SHAPE_LABELS)) {
      expect(screen.getByRole("button", { name: lbl })).toBeInTheDocument();
    }
    fireEvent.click(screen.getByRole("button", { name: "Centang" }));
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ type: "addShape", shape: "check", t: 3.5 }),
    );

    // 3. Unggahan saya tab lists image assets, rejects >5MB, uploads, inserts, and confirms Hapus
    fireEvent.click(screen.getByRole("tab", { name: "Unggahan saya" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "foto.png" })).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "foto.png" }));
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "addSticker",
        source: { kind: "asset", asset_id: "ast-1", aspect: 2 },
        size: 480,
        t: 3.5,
      }),
    );

    const fileInput = screen.getByLabelText("Unggah gambar");
    const bigFile = new File([new Uint8Array(6 * 1024 * 1024)], "besar.png", { type: "image/png" });
    fireEvent.change(fileInput, { target: { files: [bigFile] } });
    expect(screen.getByRole("alert")).toHaveTextContent("Ukuran berkas maksimal 5 MB.");

    const okFile = new File([new Uint8Array(100)], "ok.png", { type: "image/png" });
    fireEvent.change(fileInput, { target: { files: [okFile] } });
    await waitFor(() => expect(uploadSpy).toHaveBeenCalledWith(okFile, "image"));

    // Confirm Hapus from library
    fireEvent.click(screen.getByRole("button", { name: /Hapus foto\.png/i }));
    expect(
      screen.getByText("Hapus dari pustaka? Klip yang sudah memakainya tidak berubah."),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Ya, hapus" }));
    await waitFor(() => expect(hideSpy).toHaveBeenCalledWith("ast-1"));

    // 4. Cap messages enforced
    const maxStickers = Array.from({ length: 20 }, (_, i) => ({
      id: `s${i}`,
      type: "sticker" as const,
      start: 0,
      end: 2,
      x: 0.5,
      y: 0.5,
      rotation: 0,
      source: { kind: "emoji" as const, emoji: "😂" },
      style: { size: 160, opacity: 1 },
    }));
    const maxShapes = Array.from({ length: 30 }, (_, i) => ({
      id: `sh${i}`,
      type: "shape" as const,
      start: 0,
      end: 2,
      x: 0.5,
      y: 0.5,
      rotation: 0,
      style: { shape: "rect", w: 200, h: 120, fill: "#FFD400", outline_color: "#FFFFFF", outline_width: 0, opacity: 1 },
    }));
    rerender(
      <QueryClientProvider client={qc}>
        <EditorLibrary keywords={keywordControls()}
          category={"stiker" as never}
          onCategory={vi.fn()}
          projectId="proj-1"
          source={null}
          clipId="c1"
          doc={makeDoc([...maxStickers, ...maxShapes])}
          ctx={defaultCtx}
          locked={false}
          playerTime={1}
          selection={null}
          onSelect={vi.fn()}
          seek={vi.fn()}
          dispatch={vi.fn()}
          preview={vi.fn()}
          commit={vi.fn()}
          projectStyle={{}}
        />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole("tab", { name: "Emoji" }));
    expect(screen.getByText("Batas 20 stiker per klip")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "Bentuk" }));
    expect(screen.getByText("Batas 30 bentuk per klip")).toBeInTheDocument();
  });

  it("ShapeProps shows Tanpa isi only on rect/ellipse, enforces tebal min 2 when hollow, line has Tebal garis, and locks when locked", () => {
    const dispatch = vi.fn();
    const preview = vi.fn();
    const commit = vi.fn();

    const rectOv: Overlay = {
      id: "sh-r",
      type: "shape",
      start: 1,
      end: 4,
      x: 0.5,
      y: 0.4,
      rotation: 0,
      style: {
        shape: "rect",
        w: 300,
        h: 200,
        fill: "#FFD400",
        outline_color: "#FFFFFF",
        outline_width: 0,
        opacity: 1,
        animation: null,
      },
    };
    const { rerender } = render(
      <ShapeProps
        overlay={rectOv}
        locked={false}
        dispatch={dispatch}
        preview={preview}
        commit={commit}
        onSelect={vi.fn()}
      />,
    );
    expect(screen.getByRole("heading", { name: "Kotak" })).toBeInTheDocument();
    const hollowCheck = screen.getByLabelText("Tanpa isi");
    fireEvent.click(hollowCheck);
    expect(dispatch).toHaveBeenCalledWith({
      type: "updateOverlay",
      id: "sh-r",
      patch: { style: expect.objectContaining({ fill: null, outline_width: 2 }) },
    });

    // Masuk animation picker must exclude typewriter ("Ngetik")
    openPicker("Masuk: Tanpa");
    expect(screen.queryByRole("radio", { name: "Ngetik" })).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "Pop" }));
    expect(dispatch).toHaveBeenCalledWith({
      type: "updateOverlay",
      id: "sh-r",
      patch: { style: expect.objectContaining({ animation: { in: "pop", out: "none" } }) },
    });

    // Star does NOT show Tanpa isi
    const starOv: Overlay = {
      ...rectOv,
      id: "sh-s",
      style: { ...rectOv.style, shape: "star" },
    };
    rerender(
      <ShapeProps
        overlay={starOv}
        locked={false}
        dispatch={dispatch}
        preview={preview}
        commit={commit}
        onSelect={vi.fn()}
      />,
    );
    expect(screen.getByRole("heading", { name: "Bintang" })).toBeInTheDocument();
    expect(screen.queryByLabelText("Tanpa isi")).toBeNull();

    // Line shows Tebal garis and locked disables controls
    const lineOv: Overlay = {
      ...rectOv,
      id: "sh-l",
      style: { ...rectOv.style, shape: "line", w: 320, h: 8 },
    };
    rerender(
      <ShapeProps
        overlay={lineOv}
        locked={true}
        dispatch={dispatch}
        preview={preview}
        commit={commit}
        onSelect={vi.fn()}
      />,
    );
    expect(screen.getByRole("heading", { name: "Garis" })).toBeInTheDocument();
    const thickness = screen.getByLabelText("Tebal garis") as HTMLInputElement;
    expect(thickness).toBeDisabled();
    expect(screen.getByRole("button", { name: "Hapus" })).toBeDisabled();
  });

  it("StickerProps titles Stiker vs Gambar and OtherOverlayProps titles Panah lama vs Emoji lama", () => {
    const emojiStk: Overlay = {
      id: "stk-e",
      type: "sticker",
      start: 0,
      end: 3,
      x: 0.5,
      y: 0.4,
      rotation: 0,
      source: { kind: "emoji", emoji: "😂" },
      style: { size: 160, opacity: 1, animation: null },
    };
    const { rerender } = render(
      <StickerProps
        overlay={emojiStk}
        locked={false}
        dispatch={vi.fn()}
        preview={vi.fn()}
        commit={vi.fn()}
        onSelect={vi.fn()}
      />,
    );
    expect(screen.getByRole("heading", { name: "Stiker" })).toBeInTheDocument();
    expect(screen.getByLabelText("Ukuran")).toBeInTheDocument();
    expect(screen.getByLabelText("Transparansi")).toBeInTheDocument();
    expect(screen.getByLabelText("Putaran")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Masuk: / })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Keluar: / })).toBeInTheDocument();

    const assetStk: Overlay = {
      ...emojiStk,
      id: "stk-a",
      source: { kind: "asset", asset_id: "a1", aspect: 1.5 },
    };
    rerender(
      <StickerProps
        overlay={assetStk}
        locked={true}
        dispatch={vi.fn()}
        preview={vi.fn()}
        commit={vi.fn()}
        onSelect={vi.fn()}
      />,
    );
    expect(screen.getByRole("heading", { name: "Gambar" })).toBeInTheDocument();
    expect(screen.getByLabelText("Ukuran")).toBeDisabled();

    const oldEmoji: Overlay = {
      id: "old-e",
      type: "emoji",
      start: 0,
      end: 2,
      x: 0.5,
      y: 0.5,
      rotation: 0,
      emoji: "🔥",
      style: {},
    };
    render(
      <OtherOverlayProps overlay={oldEmoji} locked={false} dispatch={vi.fn()} onSelect={vi.fn()} />,
    );
    expect(screen.getByRole("heading", { name: "Emoji lama" })).toBeInTheDocument();
  });

  it("tiles draggable with sticker mime", async () => {
    vi.spyOn(systemApi, "useEmoji").mockReturnValue({
      data: [{ emoji: "😂", codepoints: "1f602", file: "1f602.png", file_url: "/api/system/emoji/1f602.png", group: "Reaksi" }],
      isLoading: false,
    } as never);
    vi.spyOn(systemApi, "listImageAssets").mockResolvedValue([
      { id: "ast-1", type: "image", url: "/api/assets/ast-1/file", width: 800, height: 400, name: "foto.png", hidden: false },
    ]);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { rerender } = render(
      <QueryClientProvider client={qc}>
        <EditorLibrary keywords={keywordControls()}
          category={"stiker" as never}
          onCategory={vi.fn()}
          projectId="proj-1"
          source={null}
          clipId="c1"
          doc={makeDoc()}
          ctx={defaultCtx}
          locked={false}
          playerTime={1}
          selection={null}
          onSelect={vi.fn()}
          seek={vi.fn()}
          dispatch={vi.fn()}
          preview={vi.fn()}
          commit={vi.fn()}
          projectStyle={{}}
        />
      </QueryClientProvider>,
    );
    const emojiTile = screen.getByRole("button", { name: /Stiker 😂/i });
    expect(emojiTile).toHaveAttribute("draggable", "true");
    const setDataEmoji = vi.fn();
    fireEvent.dragStart(emojiTile, { dataTransfer: { setData: setDataEmoji, effectAllowed: "" } });
    expect(setDataEmoji).toHaveBeenCalledWith(
      "application/x-kliplah-sticker",
      JSON.stringify({ kind: "sticker", source: { kind: "emoji", emoji: "😂" }, size: 160 }),
    );

    fireEvent.click(screen.getByRole("tab", { name: "Bentuk" }));
    const shapeTile = screen.getByRole("button", { name: "Kotak" });
    expect(shapeTile).toHaveAttribute("draggable", "true");
    const setDataShape = vi.fn();
    fireEvent.dragStart(shapeTile, { dataTransfer: { setData: setDataShape, effectAllowed: "" } });
    expect(setDataShape).toHaveBeenCalledWith(
      "application/x-kliplah-sticker",
      JSON.stringify({ kind: "shape", shape: "rect" }),
    );

    fireEvent.click(screen.getByRole("tab", { name: "Unggahan saya" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "foto.png" })).toBeInTheDocument());
    const uploadTile = screen.getByRole("button", { name: "foto.png" });
    expect(uploadTile).toHaveAttribute("draggable", "true");
    const setDataUpload = vi.fn();
    fireEvent.dragStart(uploadTile, { dataTransfer: { setData: setDataUpload, effectAllowed: "" } });
    expect(setDataUpload).toHaveBeenCalledWith(
      "application/x-kliplah-sticker",
      JSON.stringify({ kind: "sticker", source: { kind: "asset", asset_id: "ast-1", aspect: 2 }, size: 480 }),
    );

    // Locked disables dragging
    rerender(
      <QueryClientProvider client={qc}>
        <EditorLibrary keywords={keywordControls()}
          category={"stiker" as never}
          onCategory={vi.fn()}
          projectId="proj-1"
          source={null}
          clipId="c1"
          doc={makeDoc()}
          ctx={defaultCtx}
          locked={true}
          playerTime={1}
          selection={null}
          onSelect={vi.fn()}
          seek={vi.fn()}
          dispatch={vi.fn()}
          preview={vi.fn()}
          commit={vi.fn()}
          projectStyle={{}}
        />
      </QueryClientProvider>,
    );
    expect(screen.getByRole("button", { name: "foto.png" })).toHaveAttribute("draggable", "false");
    fireEvent.click(screen.getByRole("tab", { name: "Emoji" }));
    expect(screen.getByRole("button", { name: /Stiker 😂/i })).toHaveAttribute("draggable", "false");
    fireEvent.click(screen.getByRole("tab", { name: "Bentuk" }));
    expect(screen.getByRole("button", { name: "Kotak" })).toHaveAttribute("draggable", "false");

    // At 20 stickers cap (0 shapes): sticker & upload tiles draggable=false, shape tiles STAY draggable=true
    const stickers20 = Array.from({ length: 20 }, (_, i) => ({
      id: `s${i}`,
      type: "sticker" as const,
      start: 0,
      end: 2,
      x: 0.5,
      y: 0.5,
      rotation: 0,
      source: { kind: "emoji" as const, emoji: "😂" },
      style: { size: 160, opacity: 1 },
    }));
    rerender(
      <QueryClientProvider client={qc}>
        <EditorLibrary keywords={keywordControls()}
          category={"stiker" as never}
          onCategory={vi.fn()}
          projectId="proj-1"
          source={null}
          clipId="c1"
          doc={makeDoc(stickers20)}
          ctx={defaultCtx}
          locked={false}
          playerTime={1}
          selection={null}
          onSelect={vi.fn()}
          seek={vi.fn()}
          dispatch={vi.fn()}
          preview={vi.fn()}
          commit={vi.fn()}
          projectStyle={{}}
        />
      </QueryClientProvider>,
    );
    expect(screen.getByRole("button", { name: "Kotak" })).toHaveAttribute("draggable", "true");
    fireEvent.click(screen.getByRole("tab", { name: "Emoji" }));
    expect(screen.getByRole("button", { name: /Stiker 😂/i })).toHaveAttribute("draggable", "false");
    fireEvent.click(screen.getByRole("tab", { name: "Unggahan saya" }));
    expect(screen.getByRole("button", { name: "foto.png" })).toHaveAttribute("draggable", "false");

    // At 30 shapes cap (0 stickers): shape tiles draggable=false, emoji & upload tiles STAY draggable=true
    const shapes30 = Array.from({ length: 30 }, (_, i) => ({
      id: `sh${i}`,
      type: "shape" as const,
      start: 0,
      end: 2,
      x: 0.5,
      y: 0.5,
      rotation: 0,
      style: { shape: "rect", w: 200, h: 120, fill: "#FFD400", outline_color: "#FFFFFF", outline_width: 0, opacity: 1 },
    }));
    rerender(
      <QueryClientProvider client={qc}>
        <EditorLibrary keywords={keywordControls()}
          category={"stiker" as never}
          onCategory={vi.fn()}
          projectId="proj-1"
          source={null}
          clipId="c1"
          doc={makeDoc(shapes30)}
          ctx={defaultCtx}
          locked={false}
          playerTime={1}
          selection={null}
          onSelect={vi.fn()}
          seek={vi.fn()}
          dispatch={vi.fn()}
          preview={vi.fn()}
          commit={vi.fn()}
          projectStyle={{}}
        />
      </QueryClientProvider>,
    );
    expect(screen.getByRole("button", { name: "foto.png" })).toHaveAttribute("draggable", "true");
    fireEvent.click(screen.getByRole("tab", { name: "Emoji" }));
    expect(screen.getByRole("button", { name: /Stiker 😂/i })).toHaveAttribute("draggable", "true");
    fireEvent.click(screen.getByRole("tab", { name: "Bentuk" }));
    expect(screen.getByRole("button", { name: "Kotak" })).toHaveAttribute("draggable", "false");
  });

  it("missing image shows Gambar tidak ditemukan in StickerProps panel", () => {
    const assetStk: Overlay = {
      id: "stk-lost",
      type: "sticker",
      start: 0,
      end: 3,
      x: 0.5,
      y: 0.5,
      rotation: 0,
      source: { kind: "asset", asset_id: "lost-99", aspect: 1.5 },
      style: { size: 200, opacity: 1, animation: null },
    };
    const { container } = render(
      <StickerProps
        overlay={assetStk}
        locked={false}
        dispatch={vi.fn()}
        preview={vi.fn()}
        commit={vi.fn()}
        onSelect={vi.fn()}
      />,
    );
    const probeImg = container.querySelector('img[src="/api/assets/lost-99/file"]') as HTMLImageElement;
    expect(probeImg).not.toBeNull();
    fireEvent.error(probeImg);
    expect(screen.getByText("Gambar tidak ditemukan")).toBeInTheDocument();
  });

  it("opacity drag with pause is one history entry on ShapeProps and StickerProps (and single undo reverts)", () => {
    vi.useFakeTimers();
    const shapeOv: Overlay = {
      id: "sh-1",
      type: "shape",
      start: 0,
      end: 4,
      x: 0.5,
      y: 0.5,
      rotation: 0,
      style: { shape: "rect", w: 200, h: 120, fill: "#FFD400", outline_color: "#FFFFFF", outline_width: 4, opacity: 1, animation: null },
    };
    const stickerOv: Overlay = {
      id: "st-1",
      type: "sticker",
      start: 0,
      end: 4,
      x: 0.5,
      y: 0.5,
      rotation: 0,
      source: { kind: "emoji", emoji: "😂" },
      style: { size: 160, opacity: 1, animation: null },
    };

    function TestHistoryHarness({
      initialDoc,
      mode,
    }: {
      initialDoc: EditDoc;
      mode: "shape" | "sticker";
    }) {
      const [history, setHistory] = useState<History>(() => emptyHistory());
      const committedRef = useRef<EditDoc>(initialDoc);
      const docRef = useRef<EditDoc>(initialDoc);
      const [doc, setDoc] = useState<EditDoc>(initialDoc);
      const preview = (a: EditAction) => {
        const next = reduceDoc(docRef.current, a, defaultCtx);
        docRef.current = next;
        setDoc(next);
      };
      const commit = () => {
        if (docRef.current === committedRef.current) return;
        const nextHist = pushHistory(history, committedRef.current);
        committedRef.current = docRef.current;
        setHistory(nextHist);
      };
      const dispatch = (a: EditAction) => {
        const before = committedRef.current;
        preview(a);
        const nextHist = pushHistory(history, before);
        committedRef.current = docRef.current;
        setHistory(nextHist);
      };
      const undo = () => {
        const prev = undoHistory(history, docRef.current);
        if (!prev) return;
        committedRef.current = prev.doc;
        docRef.current = prev.doc;
        setDoc(prev.doc);
        setHistory(prev.history);
      };
      return (
        <div>
          <span data-testid="past-count">{history.past.length}</span>
          <button type="button" onClick={undo}>
            UndoTest
          </button>
          {mode === "shape" ? (
            <ShapeProps
              overlay={doc.overlays[0]}
              locked={false}
              dispatch={dispatch}
              preview={preview}
              commit={commit}
              onSelect={vi.fn()}
            />
          ) : (
            <StickerProps
              overlay={doc.overlays[1]}
              locked={false}
              dispatch={dispatch}
              preview={preview}
              commit={commit}
              onSelect={vi.fn()}
            />
          )}
        </div>
      );
    }

    const { rerender } = render(<TestHistoryHarness key="shape" initialDoc={makeDoc([shapeOv, stickerOv])} mode="shape" />);
    const shSlider = screen.getByLabelText("Transparansi");
    fireEvent.pointerDown(shSlider);
    fireEvent.change(shSlider, { target: { value: "60" } });
    act(() => {
      vi.advanceTimersByTime(450);
    });
    // Still dragging -> debounce must NOT commit yet
    expect(screen.getByTestId("past-count").textContent).toBe("0");
    fireEvent.change(shSlider, { target: { value: "35" } });
    fireEvent.pointerUp(shSlider);
    expect(screen.getByTestId("past-count").textContent).toBe("1");
    expect(screen.getByText("Transparansi (35%)")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "UndoTest" }));
    expect(screen.getByTestId("past-count").textContent).toBe("0");
    expect(screen.getByText("Transparansi (100%)")).toBeInTheDocument();

    rerender(<TestHistoryHarness key="sticker" initialDoc={makeDoc([shapeOv, stickerOv])} mode="sticker" />);
    const stSlider = screen.getByLabelText("Transparansi");
    fireEvent.pointerDown(stSlider);
    fireEvent.change(stSlider, { target: { value: "70" } });
    act(() => {
      vi.advanceTimersByTime(450);
    });
    expect(screen.getByTestId("past-count").textContent).toBe("0");
    fireEvent.change(stSlider, { target: { value: "40" } });
    fireEvent.pointerUp(stSlider);
    expect(screen.getByTestId("past-count").textContent).toBe("1");
    expect(screen.getByText("Transparansi (40%)")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "UndoTest" }));
    expect(screen.getByTestId("past-count").textContent).toBe("0");
    expect(screen.getByText("Transparansi (100%)")).toBeInTheDocument();
  });

  it("sticker size bounds 24..1080 and size slider drag with pause is one history entry", () => {
    vi.useFakeTimers();
    const stickerOv: Overlay = {
      id: "st-sz",
      type: "sticker",
      start: 0,
      end: 4,
      x: 0.5,
      y: 0.5,
      rotation: 0,
      source: { kind: "emoji", emoji: "😂" },
      style: { size: 160, opacity: 1, animation: null },
    };
    const commitSpy = vi.fn();
    function SizeHarness() {
      const initial = makeDoc([stickerOv]);
      const [history, setHistory] = useState<History>(() => emptyHistory());
      const committedRef = useRef<EditDoc>(initial);
      const curRef = useRef<EditDoc>(initial);
      const [doc, setDoc] = useState<EditDoc>(initial);
      const preview = (a: EditAction) => {
        curRef.current = reduceDoc(curRef.current, a, defaultCtx);
        setDoc(curRef.current);
      };
      const commit = () => {
        commitSpy();
        if (curRef.current === committedRef.current) return;
        const before = committedRef.current;
        committedRef.current = curRef.current;
        setHistory((h) => pushHistory(h, before));
      };
      const undo = () => {
        const prev = undoHistory(history, curRef.current);
        if (!prev) return;
        committedRef.current = prev.doc;
        curRef.current = prev.doc;
        setDoc(prev.doc);
        setHistory(prev.history);
      };
      return (
        <div>
          <span data-testid="cur-size">{String(doc.overlays[0].style?.size)}</span>
          <button type="button" onClick={undo}>
            UndoSize
          </button>
          <StickerProps
            overlay={doc.overlays[0]}
            locked={false}
            dispatch={preview}
            preview={preview}
            commit={commit}
            onSelect={vi.fn()}
          />
        </div>
      );
    }
    render(<SizeHarness />);
    const sizeSlider = screen.getByLabelText("Ukuran") as HTMLInputElement;
    expect(sizeSlider.type).toBe("range");
    expect(sizeSlider.min).toBe("24");
    expect(sizeSlider.max).toBe("1080");

    fireEvent.pointerDown(sizeSlider);
    fireEvent.change(sizeSlider, { target: { value: "300" } });
    act(() => {
      vi.advanceTimersByTime(450);
    });
    expect(commitSpy).toHaveBeenCalledTimes(0);
    fireEvent.change(sizeSlider, { target: { value: "520" } });
    fireEvent.pointerUp(sizeSlider);
    expect(commitSpy).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("cur-size").textContent).toBe("520");
    fireEvent.click(screen.getByRole("button", { name: "UndoSize" }));
    expect(screen.getByTestId("cur-size").textContent).toBe("160");
  });

  it("upload shows Mengunggah then adds tile, shows server error, hide removes tile, and tiles disabled at cap", async () => {
    vi.spyOn(systemApi, "useEmoji").mockReturnValue({
      data: [{ emoji: "😂", codepoints: "1f602", file: "1f602.png", file_url: "/api/system/emoji/1f602.png", group: "Reaksi" }],
      isLoading: false,
    } as never);
    let serverAssets: systemApi.AssetOut[] = [
      { id: "ast-1", type: "image", url: "/api/assets/ast-1/file", width: 400, height: 400, name: "awal.png", hidden: false },
    ];
    vi.spyOn(systemApi, "listImageAssets").mockImplementation(async () => [...serverAssets]);
    let resolveUpload!: (v: systemApi.AssetOut) => void;
    const uploadSpy = vi.spyOn(systemApi, "uploadAsset").mockImplementation(
      () =>
        new Promise((res) => {
          resolveUpload = res;
        }),
    );
    vi.spyOn(systemApi, "hideAsset").mockImplementation(async (id: string) => {
      serverAssets = serverAssets.filter((a) => a.id !== id);
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { rerender } = render(
      <QueryClientProvider client={qc}>
        <EditorLibrary keywords={keywordControls()}
          category={"stiker" as never}
          onCategory={vi.fn()}
          projectId="proj-1"
          source={null}
          clipId="c1"
          doc={makeDoc()}
          ctx={defaultCtx}
          locked={false}
          playerTime={1}
          selection={null}
          onSelect={vi.fn()}
          seek={vi.fn()}
          dispatch={vi.fn()}
          preview={vi.fn()}
          commit={vi.fn()}
          projectStyle={{}}
        />
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByRole("tab", { name: "Unggahan saya" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "awal.png" })).toBeInTheDocument());

    const input = screen.getByLabelText("Unggah gambar") as HTMLInputElement;
    const newFile = new File([new Uint8Array(64)], "baru.png", { type: "image/png" });
    fireEvent.change(input, { target: { files: [newFile] } });

    await waitFor(() => expect(screen.getByText("Mengunggah...")).toBeInTheDocument());
    expect(input).toBeDisabled();
    expect(input.closest("label")).toHaveClass("is-disabled");

    const addedAsset: systemApi.AssetOut = {
      id: "ast-new",
      type: "image",
      url: "/api/assets/ast-new/file",
      width: 500,
      height: 500,
      name: "baru.png",
      hidden: false,
    };
    serverAssets = [addedAsset, ...serverAssets];
    await act(async () => {
      resolveUpload(addedAsset);
    });
    await waitFor(() => expect(screen.getByRole("button", { name: "baru.png" })).toBeInTheDocument());
    expect(screen.getByText("Unggah gambar")).toBeInTheDocument();

    // Server upload error displayed under button
    uploadSpy.mockRejectedValueOnce(new ApiError("Berkas gambar tidak dapat dibaca atau rusak.", 422, "VALIDATION"));
    fireEvent.change(input, { target: { files: [new File([new Uint8Array(10)], "bad.png", { type: "image/png" })] } });
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent("Berkas gambar tidak dapat dibaca atau rusak."),
    );

    // Hide asset actually removes tile from grid
    fireEvent.click(screen.getByRole("button", { name: /Hapus awal\.png/i }));
    fireEvent.click(screen.getByRole("button", { name: "Ya, hapus" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "awal.png" })).toBeNull());

    // Tiles disabled at cap (not just banner message)
    const maxStickers = Array.from({ length: 20 }, (_, i) => ({
      id: `s${i}`,
      type: "sticker" as const,
      start: 0,
      end: 2,
      x: 0.5,
      y: 0.5,
      rotation: 0,
      source: { kind: "emoji" as const, emoji: "😂" },
      style: { size: 160, opacity: 1 },
    }));
    const maxShapes = Array.from({ length: 30 }, (_, i) => ({
      id: `sh${i}`,
      type: "shape" as const,
      start: 0,
      end: 2,
      x: 0.5,
      y: 0.5,
      rotation: 0,
      style: { shape: "rect", w: 200, h: 120, fill: "#FFD400", outline_color: "#FFFFFF", outline_width: 0, opacity: 1 },
    }));
    rerender(
      <QueryClientProvider client={qc}>
        <EditorLibrary keywords={keywordControls()}
          category={"stiker" as never}
          onCategory={vi.fn()}
          projectId="proj-1"
          source={null}
          clipId="c1"
          doc={makeDoc([...maxStickers, ...maxShapes])}
          ctx={defaultCtx}
          locked={false}
          playerTime={1}
          selection={null}
          onSelect={vi.fn()}
          seek={vi.fn()}
          dispatch={vi.fn()}
          preview={vi.fn()}
          commit={vi.fn()}
          projectStyle={{}}
        />
      </QueryClientProvider>,
    );
    expect(screen.getByRole("button", { name: "baru.png" })).toBeDisabled();
    fireEvent.click(screen.getByRole("tab", { name: "Emoji" }));
    expect(screen.getByRole("button", { name: /Stiker 😂/i })).toBeDisabled();
    fireEvent.click(screen.getByRole("tab", { name: "Bentuk" }));
    expect(screen.getByRole("button", { name: "Kotak" })).toBeDisabled();
  });

  it("editor-btn disabled keeps cursor not-allowed without pointer-events none while is-disabled blocks pointer events", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const css = fs.readFileSync(path.resolve(__dirname, "../styles/global.css"), "utf-8");
    const disabledMatch = css.match(/\.editor-btn:disabled\s*\{([^}]*)\}/);
    expect(disabledMatch).not.toBeNull();
    expect(disabledMatch![1]).toContain("opacity: 0.45");
    expect(disabledMatch![1]).toContain("cursor: not-allowed");
    expect(disabledMatch![1]).not.toContain("pointer-events");

    const isDisabledMatch = css.match(/\.editor-btn\.is-disabled\s*\{([^}]*)\}/);
    expect(isDisabledMatch).not.toBeNull();
    expect(isDisabledMatch![1]).toContain("opacity: 0.45");
    expect(isDisabledMatch![1]).toContain("cursor: not-allowed");
    expect(isDisabledMatch![1]).toContain("pointer-events: none");
  });

  it("listImageAssets queries include_hidden=1 only when requested and EditorTimeline shows hidden asset name", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        assets: [
          { id: "hid-1", type: "image", url: "/api/assets/hid-1/file", width: 200, height: 200, name: "rahasia.png", hidden: false },
        ],
      }),
    } as Response);

    const hiddenList = await (systemApi.listImageAssets as (s?: AbortSignal, inc?: boolean) => Promise<systemApi.AssetOut[]>)(
      undefined,
      true,
    );
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/assets?type=image&include_hidden=1",
      expect.any(Object),
    );
    expect(hiddenList[0].name).toBe("rahasia.png");

    // Visible list for StickerLibrary does not pass include_hidden=1
    await systemApi.listImageAssets();
    expect(fetchMock).toHaveBeenCalledWith("/api/assets?type=image", expect.any(Object));

    // EditorTimeline renders shortened filename for hidden asset when falling back to listImageAssets(..., true)
    const docHidden = makeDoc([
      {
        id: "st-hid",
        type: "sticker",
        start: 0,
        end: 3,
        x: 0.5,
        y: 0.5,
        rotation: 0,
        source: { kind: "asset", asset_id: "hid-1", aspect: 1 },
        style: { size: 160, opacity: 1, animation: null },
      },
    ]);
    const { container } = render(
      <EditorTimeline
        doc={docHidden}
        ctx={defaultCtx}
        view={{ pxPerSec: 40, scrollLeft: 0, width: 800 }}
        onView={vi.fn()}
        playerTime={1}
        playing={false}
        seek={vi.fn()}
        selection={null}
        onSelect={vi.fn()}
        mode="sederhana"
        onMode={vi.fn()}
      />,
    );
    await waitFor(() => {
      const blk = container.querySelector('[data-lane="stiker"][data-id="st-hid"]');
      expect(blk?.textContent).toContain("rahasia.png");
    });
  });
});
