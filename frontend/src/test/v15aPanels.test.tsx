import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  reduceDoc,
  type DocContext,
  type EditDoc,
} from "../editor/doc";
import { emptyHistory, pushHistory } from "../editor/history";
import { StyleLibrary } from "../editor/library/StyleLibrary";
import { HookProps } from "../editor/properties/HookProps";
import { LabelProps } from "../editor/properties/LabelProps";
import { LineProps } from "../editor/properties/LineProps";
import { EditorTimeline } from "../editor/timeline/EditorTimeline";

function makeDoc(): EditDoc {
  return {
    pieces: [{ project_id: "p1", start: 0, end: 10 }],
    hook_text: "Hook Uji",
    subtitles: [
      {
        id: 0,
        start: 0.5,
        end: 2.5,
        text: "halo semua apa kabar",
        edited: true,
        words: [],
      },
      {
        id: 1,
        start: 3.0,
        end: 5.0,
        text: "baik sekali",
        edited: true,
        words: [],
        animation: { mode: "active", type: "zoom" },
      },
    ],
    overlays: [
      {
        id: "ov1",
        type: "label",
        start: 0.5,
        end: 3.5,
        x: 0.5,
        y: 0.3,
        rotation: 0,
        text: "Label 1",
        style: {},
      },
    ],
    effects: [],
    layout_segments: [{ piece_index: 0, start: 0, end: 10, layout: "fit_blur", user_override: false, params: {} }],
    style: {
      font_family: "Montserrat ExtraBold",
      subtitle: {
        enabled: true,
        mode: "line",
        size: 104,
        color: "#FFFFFF",
        animation: { mode: "word", type: "fade" },
      },
      hook: {
        enabled: true,
        duration: 3.0,
        size: 96,
        animation: { in: "none", out: "none" },
      },
    },
  };
}

function makeCtx(): DocContext {
  return {
    duration: 10,
    language: "id",
    boundaries: [0, 10],
    hasFacecam: false,
    autoLayout: null,
  };
}

describe("V15a doc actions", () => {
  it("setLineAnimation sets and clears with one history entry", () => {
    const doc = makeDoc();
    const ctx = makeCtx();
    const h0 = emptyHistory();
    const d1 = reduceDoc(
      doc,
      { type: "setLineAnimation", id: 0, animation: { mode: "word", type: "pop" } },
      ctx,
    );
    const h1 = pushHistory(h0, doc);
    expect(h1.past).toHaveLength(1);
    expect(d1.subtitles[0].animation).toEqual({ mode: "word", type: "pop" });

    const d2 = reduceDoc(d1, { type: "setLineAnimation", id: 0, animation: null }, ctx);
    const h2 = pushHistory(h1, d1);
    expect(h2.past).toHaveLength(2);
    expect("animation" in d2.subtitles[0]).toBe(false);
  });

  it("split carries animation to both halves and merge keeps first line animation", () => {
    const doc = makeDoc();
    const ctx = makeCtx();
    const afterSplit = reduceDoc(
      doc,
      { type: "splitLine", id: 1, cursor: 5 },
      ctx,
    );
    expect(afterSplit.subtitles[1].animation).toEqual({ mode: "active", type: "zoom" });
    expect(afterSplit.subtitles[2].animation).toEqual({ mode: "active", type: "zoom" });

    const afterMerge = reduceDoc(doc, { type: "mergeLine", id: 0 }, ctx);
    expect(afterMerge.subtitles[0].animation).toBeUndefined();

    const docFirstAnim = makeDoc();
    docFirstAnim.subtitles[0].animation = { mode: "word", type: "rise" };
    const mergedFirst = reduceDoc(docFirstAnim, { type: "mergeLine", id: 0 }, ctx);
    expect(mergedFirst.subtitles[0].animation).toEqual({ mode: "word", type: "rise" });
  });
});

describe("V15a panels and timeline", () => {
  it("style panel switching mode from word/fade to active coerces type to pop", () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const dispatch = vi.fn();
    render(
      <QueryClientProvider client={qc}>
        <StyleLibrary
          clipId="c1"
          doc={makeDoc()}
          locked={false}
          projectStyle={{}}
          dispatch={dispatch}
          preview={vi.fn()}
          commit={vi.fn()}
        />
      </QueryClientProvider>,
    );
    const modeSelect = screen.getByLabelText("Animasi subtitel") as HTMLSelectElement;
    expect(modeSelect.value).toBe("word");
    fireEvent.change(modeSelect, { target: { value: "active" } });
    expect(dispatch).toHaveBeenCalledWith({
      type: "setStyle",
      path: ["subtitle", "animation"],
      value: { mode: "active", type: "pop" },
    });
  });

  it("line panel offers Ikuti klip and dispatches setLineAnimation", () => {
    const dispatch = vi.fn();
    const doc = makeDoc();
    render(
      <LineProps
        line={doc.subtitles[0]}
        locked={false}
        dispatch={dispatch}
        onOpenStyle={vi.fn()}
      />,
    );
    const modeSelect = screen.getByLabelText("Animasi baris") as HTMLSelectElement;
    expect(modeSelect.value).toBe("inherit");
    expect(screen.getByRole("option", { name: "Ikuti klip" })).toBeInTheDocument();
    fireEvent.change(modeSelect, { target: { value: "word" } });
    expect(dispatch).toHaveBeenCalledWith({
      type: "setLineAnimation",
      id: 0,
      animation: { mode: "word", type: "pop" },
    });
  });

  it("hook panel in/out selects dispatch setStyle and respect locked", () => {
    const dispatch = vi.fn();
    const { rerender } = render(
      <HookProps
        doc={makeDoc()}
        hookOptions={[]}
        locked={false}
        dispatch={dispatch}
        preview={vi.fn()}
        commit={vi.fn()}
      />,
    );
    const inSel = screen.getByLabelText("Animasi masuk hook") as HTMLSelectElement;
    const outSel = screen.getByLabelText("Animasi keluar hook") as HTMLSelectElement;
    fireEvent.change(inSel, { target: { value: "rise" } });
    expect(dispatch).toHaveBeenCalledWith({
      type: "setStyle",
      path: ["hook", "animation"],
      value: { in: "rise", out: "none" },
    });
    fireEvent.change(outSel, { target: { value: "fade" } });
    expect(dispatch).toHaveBeenCalledWith({
      type: "setStyle",
      path: ["hook", "animation"],
      value: { in: "none", out: "fade" },
    });

    rerender(
      <HookProps
        doc={makeDoc()}
        hookOptions={[]}
        locked={true}
        dispatch={dispatch}
        preview={vi.fn()}
        commit={vi.fn()}
      />,
    );
    expect(screen.getByLabelText("Animasi masuk hook")).toBeDisabled();
    expect(screen.getByLabelText("Animasi keluar hook")).toBeDisabled();
  });

  it("label panel in/out selects dispatch updateOverlay and respect locked", () => {
    const dispatch = vi.fn();
    const doc = makeDoc();
    render(
      <LabelProps
        overlay={doc.overlays[0]}
        duration={10}
        locked={false}
        dispatch={dispatch}
        preview={vi.fn()}
        commit={vi.fn()}
        onSelect={vi.fn()}
      />,
    );
    const inSel = screen.getByLabelText("Animasi masuk label") as HTMLSelectElement;
    fireEvent.change(inSel, { target: { value: "pop" } });
    expect(dispatch).toHaveBeenCalledWith({
      type: "updateOverlay",
      id: "ov1",
      patch: { style: { animation: { in: "pop", out: "none" } } },
    });
  });

  it("timeline marks only overridden lines with Animasi sendiri", () => {
    const { container } = render(
      <EditorTimeline
        doc={makeDoc()}
        ctx={makeCtx()}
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
        mode="sederhana"
        onMode={vi.fn()}
        snapEnabled={false}
      />,
    );
    const markers = container.querySelectorAll('[aria-label="Animasi sendiri"]');
    expect(markers).toHaveLength(1);
  });
});
