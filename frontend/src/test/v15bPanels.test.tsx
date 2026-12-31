import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { NEUTRAL, PRESETS } from "../editor/colorFilter";
import { DEFAULT_AUDIO } from "../editor/audio/clipAudio";
import { reduceDoc, type DocContext, type EditAction, type EditDoc } from "../editor/doc";
import { emptyHistory, pushHistory, undoHistory } from "../editor/history";
import {
  EDITOR_CATEGORIES,
  EditorLibrary,
  parseEditorCategory,
  type EditorCategory,
} from "../editor/library/EditorLibrary";
import { FilterLibrary } from "../editor/library/FilterLibrary";
import { ColorSliders } from "../editor/properties/ColorSliders";
import { PartProps } from "../editor/properties/PartProps";
import type { Selection } from "../editor/selection";
import { EditorTimeline } from "../editor/timeline/EditorTimeline";
import { keywordControls } from "./keywordControls";

function makeDoc(overrides: Partial<EditDoc> = {}): EditDoc {
  return {
    aspect: "9:16",
    pieces: [{ project_id: "p1", start: 0, end: 20 }],
    hook_text: "Hook",
    hook_marks: [],
    subtitles: [
      { id: 0, start: 0.5, end: 2.5, text: "baris satu", edited: false, words: [] },
    ],
    overlays: [],
    effects: [],
    audio: DEFAULT_AUDIO,
    source_label_on: false,
    source_credit_on: false,
    cover: null,
    bumpers: null,
    layout_segments: [
      {
        piece_index: 0,
        start: 0,
        end: 10,
        layout: "fit_blur",
        user_override: true,
        params: { y: 0, scale: 1 },
      },
      {
        piece_index: 0,
        start: 10,
        end: 20,
        layout: "face_crop",
        user_override: true,
        params: { x: 0.5, zoom: 1 },
      },
    ],
    style: {
      font: { family: "Poppins" },
      subtitle: { enabled: true, size: 56 },
      hook: { enabled: true, size: 64 },
    },
    ...overrides,
  };
}

const ctx: DocContext = {
  duration: 20,
  language: "id",
  boundaries: [0, 20],
  hasFacecam: false,
  autoLayout: null,
};

describe("V15b FilterLibrary, ColorSliders, PartProps, EditorTimeline", () => {
  it("lists Filter category after Bingkai and parses ?bagian=filter", () => {
    const ids = EDITOR_CATEGORIES.map((c) => c.id);
    expect(ids).toEqual(["teks", "stiker", "audio", "efek", "subtitel", "logo", "sumber", "sampul", "bumper", "bingkai", "filter", "gaya"]);
    expect(EDITOR_CATEGORIES.find((c) => c.id === "filter")?.label).toBe("Filter");
    expect(parseEditorCategory("filter")).toBe("filter");
  });

  it("shows clip vs part target banner and switches preset, Asli on part stores none, non-matching shows Kustom", () => {
    const dispatch = vi.fn();
    const onShowOriginal = vi.fn();
    const { rerender } = render(
      <FilterLibrary
        doc={makeDoc()}
        selection={null}
        locked={false}
        playerTime={2}
        playerPlaying={false}
        onShowOriginal={onShowOriginal}
        dispatch={dispatch}
        preview={vi.fn()}
        commit={vi.fn()}
      />,
    );

    expect(screen.getByText("Diterapkan ke: Seluruh klip")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Asli" })).toHaveAttribute("aria-pressed", "true");

    const hangatBtn = screen.getByRole("button", { name: "Hangat" });
    fireEvent.click(hangatBtn);
    const hangatPreset = PRESETS.find((p) => p.id === "hangat")!;
    expect(dispatch).toHaveBeenCalledWith({
      type: "setClipColor",
      values: hangatPreset.values,
    });

    // When doc style has non-preset values -> Kustom indicator
    rerender(
      <FilterLibrary
        doc={makeDoc({
          style: {
            color_filter: { brightness: 13, contrast: 7, saturation: 0, temperature: -4 },
          },
        })}
        selection={null}
        locked={false}
        playerTime={2}
        playerPlaying={false}
        onShowOriginal={onShowOriginal}
        dispatch={dispatch}
        preview={vi.fn()}
        commit={vi.fn()}
      />,
    );
    expect(screen.getByText("Kustom")).toBeInTheDocument();
    for (const preset of PRESETS) {
      expect(screen.getByRole("button", { name: preset.label })).toHaveAttribute(
        "aria-pressed",
        "false",
      );
    }

    // Switching selection to part 1 -> target banner & clicking Asli stores mode: none
    rerender(
      <FilterLibrary
        doc={makeDoc({
          layout_segments: [
            { piece_index: 0, start: 0, end: 10, layout: "fit_blur", user_override: true, params: {} },
            {
              piece_index: 0,
              start: 10,
              end: 20,
              layout: "face_crop",
              user_override: true,
              params: {},
              color: { mode: "custom", brightness: 15, contrast: 0, saturation: 0, temperature: 0 },
            },
          ],
        })}
        selection={{ kind: "part", index: 1 }}
        locked={false}
        playerTime={12}
        playerPlaying={false}
        onShowOriginal={onShowOriginal}
        dispatch={dispatch}
        preview={vi.fn()}
        commit={vi.fn()}
      />,
    );
    expect(screen.getByText("Diterapkan ke: Bagian bingkai #2")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Asli" }));
    expect(dispatch).toHaveBeenCalledWith({
      type: "setPartColor",
      index: 1,
      color: { mode: "none" },
    });
  });

  it("ColorSliders uses SVG IconMinus/IconPlus (not -/+ text), steps by 5, disables at bounds, and dblclick resets channel to 0", () => {
    const onStep = vi.fn();
    render(
      <ColorSliders
        values={{ brightness: -100, contrast: 100, saturation: 17, temperature: 0 }}
        disabled={false}
        onPreview={vi.fn()}
        onCommit={vi.fn()}
        onStep={onStep}
      />,
    );

    const decBright = screen.getByRole("button", { name: "Kurangi kecerahan" });
    const incBright = screen.getByRole("button", { name: "Tambah kecerahan" });
    expect(decBright).toBeDisabled();
    expect(decBright.querySelector("svg")).not.toBeNull();
    expect(decBright.textContent).toBe("");
    expect(incBright).not.toBeDisabled();
    expect(incBright.querySelector("svg")).not.toBeNull();
    expect(incBright.textContent).toBe("");

    const incContrast = screen.getByRole("button", { name: "Tambah kontras" });
    expect(incContrast).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Kurangi saturasi" }));
    expect(onStep).toHaveBeenCalledWith({
      brightness: -100,
      contrast: 100,
      saturation: 12,
      temperature: 0,
    });

    const satSlider = screen.getByRole("slider", { name: "Saturasi" });
    fireEvent.doubleClick(satSlider);
    expect(onStep).toHaveBeenLastCalledWith({
      brightness: -100,
      contrast: 100,
      saturation: 0,
      temperature: 0,
    });
  });

  it("one slider drag produces preview updates during drag and exactly one history entry on pointerup", () => {
    function Harness() {
      const [doc, setDoc] = useState(() => makeDoc());
      const [hist, setHist] = useState(() => emptyHistory());
      const [dragBase, setDragBase] = useState<EditDoc | null>(null);

      const preview = (action: EditAction) => {
        setDragBase((b) => b ?? doc);
        setDoc((d) => reduceDoc(d, action, ctx));
      };
      const commit = () => {
        if (dragBase && dragBase !== doc) {
          setHist((h) => pushHistory(h, dragBase));
        }
        setDragBase(null);
      };
      const dispatch = (action: EditAction) => {
        setHist((h) => pushHistory(h, doc));
        setDoc((d) => reduceDoc(d, action, ctx));
      };
      const undo = () => {
        const res = undoHistory(hist, doc);
        if (res) {
          setDoc(res.doc);
          setHist(res.history);
        }
      };

      return (
        <div>
          <span data-testid="past-count">{hist.past.length}</span>
          <span data-testid="brightness-val">
            {((doc.style as Record<string, Record<string, number>>).color_filter?.brightness ?? 0)}
          </span>
          <button type="button" onClick={undo}>
            Undo
          </button>
          <FilterLibrary
            doc={doc}
            selection={null}
            locked={false}
            playerTime={1}
            onShowOriginal={vi.fn()}
            dispatch={dispatch}
            preview={preview}
            commit={commit}
          />
        </div>
      );
    }

    render(<Harness />);
    const slider = screen.getByRole("slider", { name: "Kecerahan" });
    fireEvent.pointerDown(slider);
    fireEvent.change(slider, { target: { value: "10" } });
    fireEvent.change(slider, { target: { value: "25" } });
    fireEvent.change(slider, { target: { value: "40" } });
    expect(screen.getByTestId("past-count").textContent).toBe("0");
    expect(screen.getByTestId("brightness-val").textContent).toBe("40");

    fireEvent.pointerUp(slider);
    expect(screen.getByTestId("past-count").textContent).toBe("1");

    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(screen.getByTestId("brightness-val").textContent).toBe("0");
  });

  it("Review Focus 1: FilterLibrary slider captures target at pointerdown so selection change mid-drag still updates original part", () => {
    function Harness() {
      const [doc, setDoc] = useState(() => makeDoc());
      const [selection, setSelection] = useState<Selection>({ kind: "part", index: 0 });

      const preview = (action: EditAction) => {
        setDoc((d) => reduceDoc(d, action, ctx));
      };
      const commit = () => {};
      const dispatch = (action: EditAction) => {
        setDoc((d) => reduceDoc(d, action, ctx));
      };

      return (
        <div>
          <span data-testid="part0-color">{JSON.stringify(doc.layout_segments[0].color ?? null)}</span>
          <span data-testid="part1-color">{JSON.stringify(doc.layout_segments[1].color ?? null)}</span>
          <span data-testid="clip-color">{JSON.stringify(doc.style.color_filter ?? null)}</span>
          <button type="button" onClick={() => setSelection({ kind: "part", index: 1 })}>
            Pilih part 2
          </button>
          <button type="button" onClick={() => setSelection(null)}>
            Pilih klip
          </button>
          <FilterLibrary
            doc={doc}
            selection={selection}
            locked={false}
            playerTime={2}
            onShowOriginal={vi.fn()}
            dispatch={dispatch}
            preview={preview}
            commit={commit}
          />
        </div>
      );
    }

    render(<Harness />);
    const slider = screen.getByRole("slider", { name: "Kecerahan" });
    fireEvent.pointerDown(slider);
    fireEvent.change(slider, { target: { value: "20" } });

    // Selection changes mid-drag before pointerUp!
    fireEvent.click(screen.getByRole("button", { name: "Pilih part 2" }));
    fireEvent.change(slider, { target: { value: "35" } });
    fireEvent.pointerUp(slider);

    expect(JSON.parse(screen.getByTestId("part0-color").textContent!)).toEqual({
      mode: "custom",
      brightness: 35,
      contrast: 0,
      saturation: 0,
      temperature: 0,
    });
    expect(JSON.parse(screen.getByTestId("part1-color").textContent!)).toBeNull();
    expect(JSON.parse(screen.getByTestId("clip-color").textContent!)).toBeNull();
  });

  it("Tahan: lihat asli toggles on pointer hold and Space/Enter keyboard hold, and Hapus filter / Ikuti klip buttons dispatch", () => {
    const onShowOriginal = vi.fn();
    const dispatch = vi.fn();
    const { rerender } = render(
      <FilterLibrary
        doc={makeDoc({ style: { color_filter: { brightness: 10, contrast: 0, saturation: 0, temperature: 0 } } })}
        selection={null}
        locked={false}
        playerTime={1}
        onShowOriginal={onShowOriginal}
        dispatch={dispatch}
        preview={vi.fn()}
        commit={vi.fn()}
      />,
    );

    const holdBtn = screen.getByRole("button", { name: "Tahan: lihat asli" });
    fireEvent.pointerDown(holdBtn);
    expect(onShowOriginal).toHaveBeenLastCalledWith(true);
    fireEvent.pointerUp(holdBtn);
    expect(onShowOriginal).toHaveBeenLastCalledWith(false);

    fireEvent.keyDown(holdBtn, { key: " " });
    expect(onShowOriginal).toHaveBeenLastCalledWith(true);
    fireEvent.keyUp(holdBtn, { key: " " });
    expect(onShowOriginal).toHaveBeenLastCalledWith(false);

    fireEvent.click(screen.getByRole("button", { name: "Hapus filter" }));
    expect(dispatch).toHaveBeenCalledWith({ type: "setClipColor", values: NEUTRAL });

    rerender(
      <FilterLibrary
        doc={makeDoc({
          layout_segments: [
            {
              piece_index: 0,
              start: 0,
              end: 10,
              layout: "fit_blur",
              user_override: true,
              params: {},
              color: { mode: "none" },
            },
            { piece_index: 0, start: 10, end: 20, layout: "face_crop", user_override: true, params: {} },
          ],
        })}
        selection={{ kind: "part", index: 0 }}
        locked={false}
        playerTime={1}
        onShowOriginal={onShowOriginal}
        dispatch={dispatch}
        preview={vi.fn()}
        commit={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Ikuti klip" }));
    expect(dispatch).toHaveBeenCalledWith({ type: "setPartColor", index: 0, color: null });
  });

  it("PartProps shows Warna section with Ikuti klip / Tanpa filter / Sendiri, sliders when Sendiri, and Pakai untuk seluruh klip", () => {
    const dispatch = vi.fn();
    const baseSeg = makeDoc().layout_segments[0];
    const { rerender } = render(
      <PartProps
        index={0}
        segment={baseSeg}
        clipColorFilter={NEUTRAL}
        hasFacecam={false}
        locked={false}
        dispatch={dispatch}
        preview={vi.fn()}
        commit={vi.fn()}
      />,
    );

    const modeSelect = screen.getByLabelText("Warna") as HTMLSelectElement;
    expect(modeSelect.value).toBe("inherit");
    expect(screen.queryByRole("slider", { name: "Kecerahan" })).toBeNull();
    expect(screen.getByRole("button", { name: "Pakai untuk seluruh klip" })).toBeDisabled();

    fireEvent.change(modeSelect, { target: { value: "none" } });
    expect(dispatch).toHaveBeenCalledWith({
      type: "setPartColor",
      index: 0,
      color: { mode: "none" },
    });

    fireEvent.change(modeSelect, { target: { value: "custom" } });
    expect(dispatch).toHaveBeenCalledWith({
      type: "setPartColor",
      index: 0,
      color: { mode: "custom", ...NEUTRAL },
    });

    rerender(
      <PartProps
        index={0}
        segment={{
          ...baseSeg,
          color: { mode: "custom", brightness: 10, contrast: 5, saturation: 0, temperature: -5 },
        }}
        clipColorFilter={NEUTRAL}
        hasFacecam={false}
        locked={false}
        dispatch={dispatch}
        preview={vi.fn()}
        commit={vi.fn()}
      />,
    );
    expect((screen.getByLabelText("Warna") as HTMLSelectElement).value).toBe("custom");
    expect(screen.getByRole("slider", { name: "Kecerahan" })).toHaveValue("10");

    const applyAllBtn = screen.getByRole("button", { name: "Pakai untuk seluruh klip" });
    expect(applyAllBtn).not.toBeDisabled();
    fireEvent.click(applyAllBtn);
    expect(dispatch).toHaveBeenCalledWith({ type: "applyPartColorToClip", index: 0 });
  });

  it("locked = true disables all FilterLibrary and PartProps.Warna controls", () => {
    const doc = makeDoc({
      layout_segments: [
        {
          piece_index: 0,
          start: 0,
          end: 10,
          layout: "fit_blur",
          user_override: true,
          params: {},
          color: { mode: "custom", brightness: 10, contrast: 0, saturation: 0, temperature: 0 },
        },
        { piece_index: 0, start: 10, end: 20, layout: "face_crop", user_override: true, params: {} },
      ],
    });
    render(
      <>
        <FilterLibrary
          doc={doc}
          selection={{ kind: "part", index: 0 }}
          locked={true}
          playerTime={1}
          onShowOriginal={vi.fn()}
          dispatch={vi.fn()}
          preview={vi.fn()}
          commit={vi.fn()}
        />
        <PartProps
          index={0}
          segment={doc.layout_segments[0]}
          clipColorFilter={NEUTRAL}
          hasFacecam={false}
          locked={true}
          dispatch={vi.fn()}
          preview={vi.fn()}
          commit={vi.fn()}
        />
      </>,
    );

    for (const preset of PRESETS) {
      expect(screen.getByRole("button", { name: preset.label })).toBeDisabled();
    }
    expect(screen.getByRole("button", { name: "Tahan: lihat asli" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Ikuti klip" })).toBeDisabled();
    expect(screen.getByLabelText("Warna")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Pakai untuk seluruh klip" })).toBeDisabled();
    for (const slider of screen.getAllByRole("slider", { name: "Kecerahan" })) {
      expect(slider).toBeDisabled();
    }
  });

  it("EditorTimeline marks custom and none part colors on bingkai lane", () => {
    const doc = makeDoc({
      layout_segments: [
        {
          piece_index: 0,
          start: 0,
          end: 7,
          layout: "fit_blur",
          user_override: true,
          params: {},
          color: { mode: "custom", brightness: 10, contrast: 0, saturation: 0, temperature: 0 },
        },
        {
          piece_index: 0,
          start: 7,
          end: 14,
          layout: "fit_blur",
          user_override: true,
          params: {},
          color: { mode: "none" },
        },
        {
          piece_index: 0,
          start: 14,
          end: 20,
          layout: "fit_blur",
          user_override: true,
          params: {},
        },
      ],
    });

    const { container } = render(
      <EditorTimeline
        doc={doc}
        ctx={ctx}
        view={{ width: 800, pxPerSec: 40, scrollLeft: 0 }}
        onView={vi.fn()}
        playerTime={1}
        seek={vi.fn()}
        selection={null}
        onSelect={vi.fn()}
        dispatch={vi.fn()}
        preview={vi.fn()}
        commit={vi.fn()}
        cancel={vi.fn()}
        locked={false}
        mode="lengkap"
        onMode={vi.fn()}
        snapEnabled={false}
      />,
    );

    expect(container.querySelectorAll('[aria-label="Filter sendiri"]')).toHaveLength(1);
    expect(container.querySelectorAll('[aria-label="Tanpa filter"]')).toHaveLength(1);
  });

  it("renders Filter category panel inside EditorLibrary without errors", () => {
    const dispatch = vi.fn();
    const doc = makeDoc();
    render(
      <EditorLibrary keywords={keywordControls(dispatch)}
        category={"filter" as EditorCategory}
        onCategory={vi.fn()}
        projectId="proj-1"
        source={null}
        clipId="c1"
        doc={doc}
        ctx={ctx}
        locked={false}
        playerTime={1}
        playerPlaying={false}
        selection={null}
        onSelect={vi.fn()}
        seek={vi.fn()}
        dispatch={dispatch}
        preview={vi.fn()}
        commit={vi.fn()}
        projectStyle={{}}
      />,
    );
    expect(screen.getByText("Diterapkan ke: Seluruh klip")).toBeInTheDocument();
  });

  it("Review Important: ColorSliders commits once even when pointerup fires on window outside input, and locked resets showOriginal", () => {
    const onCommit = vi.fn();
    const onPreview = vi.fn();
    const onShowOriginal = vi.fn();
    const doc = makeDoc();

    const { rerender } = render(
      <>
        <ColorSliders
          values={NEUTRAL}
          disabled={false}
          onPreview={onPreview}
          onCommit={onCommit}
          onStep={vi.fn()}
        />
        <FilterLibrary
          doc={doc}
          selection={null}
          locked={false}
          playerTime={1}
          onShowOriginal={onShowOriginal}
          dispatch={vi.fn()}
          preview={vi.fn()}
          commit={vi.fn()}
        />
      </>,
    );

    const slider = screen.getAllByRole("slider", { name: "Kecerahan" })[0];
    fireEvent.pointerDown(slider);
    fireEvent.change(slider, { target: { value: "30" } });
    expect(onPreview).toHaveBeenCalledTimes(1);
    expect(onCommit).not.toHaveBeenCalled();

    // Release pointer on window outside slider input
    fireEvent(window, new MouseEvent("pointerup", { bubbles: true }));
    expect(onCommit).toHaveBeenCalledTimes(1);

    // Hold Tahan: lihat asli then locked becomes true -> resets showOriginal(false)
    const holdBtn = screen.getByRole("button", { name: "Tahan: lihat asli" });
    fireEvent.pointerDown(holdBtn);
    expect(onShowOriginal).toHaveBeenLastCalledWith(true);

    rerender(
      <>
        <ColorSliders
          values={NEUTRAL}
          disabled={false}
          onPreview={onPreview}
          onCommit={onCommit}
          onStep={vi.fn()}
        />
        <FilterLibrary
          doc={doc}
          selection={null}
          locked={true}
          playerTime={1}
          onShowOriginal={onShowOriginal}
          dispatch={vi.fn()}
          preview={vi.fn()}
          commit={vi.fn()}
        />
      </>,
    );
    expect(onShowOriginal).toHaveBeenLastCalledWith(false);
  });

  it("click without move does not pin library target", () => {
    const preview = vi.fn();
    const doc = makeDoc({
      layout_segments: [
        { piece_index: 0, start: 0, end: 6, layout: "fit_blur", user_override: true, params: {} },
        { piece_index: 0, start: 6, end: 12, layout: "fit_blur", user_override: true, params: {} },
        {
          piece_index: 0,
          start: 12,
          end: 20,
          layout: "fit_blur",
          user_override: true,
          params: {},
          color: { mode: "custom", brightness: 50, contrast: 0, saturation: 0, temperature: 0 },
        },
      ],
    });
    const { rerender } = render(
      <FilterLibrary
        doc={doc}
        selection={null}
        locked={false}
        playerTime={1}
        onShowOriginal={vi.fn()}
        dispatch={vi.fn()}
        preview={preview}
        commit={vi.fn()}
      />,
    );

    const slider = screen.getByRole("slider", { name: "Kecerahan" });
    fireEvent.pointerDown(slider);
    fireEvent.pointerUp(slider);

    rerender(
      <FilterLibrary
        doc={doc}
        selection={{ kind: "part", index: 2 }}
        locked={false}
        playerTime={14}
        onShowOriginal={vi.fn()}
        dispatch={vi.fn()}
        preview={preview}
        commit={vi.fn()}
      />,
    );

    expect(screen.getByRole("slider", { name: "Kecerahan" })).toHaveValue("50");
    fireEvent.change(screen.getByRole("slider", { name: "Kecerahan" }), { target: { value: "55" } });
    expect(preview).toHaveBeenLastCalledWith({
      type: "setPartColor",
      index: 2,
      color: { mode: "custom", brightness: 55, contrast: 0, saturation: 0, temperature: 0 },
    });
  });

  it("click without move does not pin part index", () => {
    const preview = vi.fn();
    const seg1 = {
      piece_index: 0,
      start: 0,
      end: 6,
      layout: "fit_blur" as const,
      user_override: true,
      params: {},
      color: { mode: "custom" as const, brightness: 10, contrast: 5, saturation: 0, temperature: 0 },
    };
    const seg3 = {
      piece_index: 0,
      start: 12,
      end: 20,
      layout: "fit_blur" as const,
      user_override: true,
      params: {},
      color: { mode: "custom" as const, brightness: 40, contrast: -10, saturation: 20, temperature: -15 },
    };

    const { rerender } = render(
      <PartProps
        index={0}
        segment={seg1}
        clipColorFilter={NEUTRAL}
        hasFacecam={false}
        locked={false}
        dispatch={vi.fn()}
        preview={preview}
        commit={vi.fn()}
      />,
    );

    const slider = screen.getByRole("slider", { name: "Kecerahan" });
    fireEvent.pointerDown(slider);
    fireEvent.pointerUp(slider);

    rerender(
      <PartProps
        index={2}
        segment={seg3}
        clipColorFilter={NEUTRAL}
        hasFacecam={false}
        locked={false}
        dispatch={vi.fn()}
        preview={preview}
        commit={vi.fn()}
      />,
    );

    fireEvent.change(screen.getByRole("slider", { name: "Kecerahan" }), { target: { value: "45" } });
    expect(preview).toHaveBeenLastCalledWith({
      type: "setPartColor",
      index: 2,
      color: { mode: "custom", brightness: 45, contrast: -10, saturation: 20, temperature: -15 },
    });
  });

  it("selection change mid-drag keeps old part values", () => {
    const preview = vi.fn();
    const seg1 = {
      piece_index: 0,
      start: 0,
      end: 6,
      layout: "fit_blur" as const,
      user_override: true,
      params: {},
      color: { mode: "custom" as const, brightness: 10, contrast: 20, saturation: -5, temperature: 15 },
    };
    const seg3 = {
      piece_index: 0,
      start: 12,
      end: 20,
      layout: "fit_blur" as const,
      user_override: true,
      params: {},
      color: { mode: "custom" as const, brightness: 70, contrast: -30, saturation: 50, temperature: -40 },
    };

    const { rerender } = render(
      <PartProps
        index={0}
        segment={seg1}
        clipColorFilter={NEUTRAL}
        hasFacecam={false}
        locked={false}
        dispatch={vi.fn()}
        preview={preview}
        commit={vi.fn()}
      />,
    );

    const slider = screen.getByRole("slider", { name: "Kecerahan" });
    fireEvent.pointerDown(slider);
    fireEvent.change(slider, { target: { value: "15" } });

    rerender(
      <PartProps
        index={2}
        segment={seg3}
        clipColorFilter={NEUTRAL}
        hasFacecam={false}
        locked={false}
        dispatch={vi.fn()}
        preview={preview}
        commit={vi.fn()}
      />,
    );

    fireEvent.change(screen.getByRole("slider", { name: "Kecerahan" }), { target: { value: "25" } });
    expect(preview).toHaveBeenLastCalledWith({
      type: "setPartColor",
      index: 0,
      color: { mode: "custom", brightness: 25, contrast: 20, saturation: -5, temperature: 15 },
    });
  });

  it("none to custom seeds from clip filter", () => {
    const dispatch = vi.fn();
    const hangat = { brightness: 5, contrast: 0, saturation: 10, temperature: 40 };
    const noneSeg = {
      piece_index: 0,
      start: 0,
      end: 10,
      layout: "fit_blur" as const,
      user_override: true,
      params: {},
      color: { mode: "none" as const },
    };
    render(
      <PartProps
        index={0}
        segment={noneSeg}
        clipColorFilter={hangat}
        hasFacecam={false}
        locked={false}
        dispatch={dispatch}
        preview={vi.fn()}
        commit={vi.fn()}
      />,
    );

    fireEvent.change(screen.getByLabelText("Warna"), { target: { value: "custom" } });
    expect(dispatch).toHaveBeenCalledWith({
      type: "setPartColor",
      index: 0,
      color: { mode: "custom", ...hangat },
    });
  });

  it("FilterLibrary highlights projectStyle preset when doc.style has no color_filter (reset to project style)", () => {
    const projectStyle = {
      color_filter: { brightness: 5, contrast: 0, saturation: 10, temperature: 40 },
    };
    render(
      <FilterLibrary
        doc={makeDoc({ style: {} })}
        selection={null}
        locked={false}
        playerTime={1}
        projectStyle={projectStyle}
        onShowOriginal={vi.fn()}
        dispatch={vi.fn()}
        preview={vi.fn()}
        commit={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: "Hangat" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("slider", { name: "Suhu" })).toHaveValue("40");
  });
});
