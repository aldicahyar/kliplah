import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ClipWithStyleOut } from "../api/clips";
import { canvasFor } from "../editor/canvas";
import type { DocContext, EditDoc } from "../editor/doc";
import { DEFAULT_AUDIO } from "../editor/audio/clipAudio";
import { createPlayheadStore } from "../editor/playheadStore";
import { PartProps } from "../editor/properties/PartProps";
import { PropertiesPanel } from "../editor/properties/PropertiesPanel";
import { keywordControls } from "./keywordControls";

const HD = { width: 1920, height: 1080 };

function renderPart(
  layout: "face_crop" | "gameplay_full" | "fit_solid",
  params: Record<string, unknown>,
  aspect: string,
  sourceSize: { width: number; height: number } | null = HD,
) {
  return render(
    <PartProps
      index={0}
      segment={{
        start: 0,
        end: 10,
        layout,
        params,
        piece_index: 0,
        user_override: true,
      }}
      hasFacecam={true}
      locked={false}
      sourceSize={sourceSize}
      outputCanvas={canvasFor(aspect)}
      dispatch={vi.fn()}
      preview={vi.fn()}
      commit={vi.fn()}
    />,
  );
}

describe("editor/properties/PartProps", () => {
  it("shows Posisi atas-bawah for face_crop and gameplay_full, disabled at 16:9 zoom 1 and enabled at zoom 2", () => {
    const { rerender } = renderPart("face_crop", { x: 0.5, zoom: 1 }, "16:9");
    const focusInput = screen.getByLabelText("Posisi atas-bawah") as HTMLInputElement;
    expect(focusInput).toBeDisabled();

    rerender(
      <PartProps
        index={0}
        segment={{
          start: 0,
          end: 10,
          layout: "gameplay_full",
          params: { x: 0.5, zoom: 2 },
          piece_index: 0,
          user_override: true,
        }}
        hasFacecam={true}
        locked={false}
        sourceSize={HD}
        outputCanvas={canvasFor("16:9")}
        dispatch={vi.fn()}
        preview={vi.fn()}
        commit={vi.fn()}
      />,
    );
    expect(screen.getByLabelText("Posisi atas-bawah")).toBeEnabled();
  });

  it("displays 0.333 in 21:9 when focus_y is unset", () => {
    renderPart("face_crop", { x: 0.5, zoom: 1 }, "21:9");
    const focusInput = screen.getByLabelText("Posisi atas-bawah") as HTMLInputElement;
    expect(focusInput).toBeEnabled();
    expect(Number(focusInput.value)).toBeCloseTo(0.333, 3);
  });

  it("disables Y knob on fit_solid 16:9 scale 1 and enables all knobs when sourceSize is null", () => {
    const { rerender } = renderPart("fit_solid", { y: -0.15, scale: 1 }, "16:9", HD);
    expect(screen.getByLabelText("Posisi vertikal (Y)")).toBeDisabled();

    rerender(
      <PartProps
        index={0}
        segment={{
          start: 0,
          end: 10,
          layout: "face_crop",
          params: { x: 0.5, zoom: 1 },
          piece_index: 0,
          user_override: true,
        }}
        hasFacecam={true}
        locked={false}
        sourceSize={null}
        outputCanvas={canvasFor("16:9")}
        dispatch={vi.fn()}
        preview={vi.fn()}
        commit={vi.fn()}
      />,
    );
    expect(screen.getByLabelText("Posisi horizontal (X)")).toBeEnabled();
    expect(screen.getByLabelText("Posisi atas-bawah")).toBeEnabled();
  });

  it("PropertiesPanel updates partSourceSize when playhead crosses compilation piece boundaries", () => {
    const store = createPlayheadStore(2);
    const doc: EditDoc = {
      aspect: "16:9",
      hook_text: "",
      hook_marks: [],
      pieces: [
        { project_id: "p1", start: 0, end: 5 },
        { project_id: "p2", start: 0, end: 5 },
      ],
      subtitles: [],
      layout_segments: [
        { start: 0, end: 5, layout: "face_crop", params: { x: 0.5, zoom: 1 }, piece_index: 0, user_override: true },
        { start: 5, end: 10, layout: "face_crop", params: { x: 0.5, zoom: 1 }, piece_index: 1, user_override: true },
      ],
      overlays: [],
      effects: [],
      audio: DEFAULT_AUDIO,
      source_label_on: false,
      source_credit_on: false,
      cover: null,
      bumpers: null,
      style: {},
    };
    const ctx: DocContext = {
      duration: 10,
      language: "id",
      captionLanguages: { source: "id", target: "id" },
      projectStyle: {},
      boundaries: [5],
      hasFacecam: true,
      autoLayout: null,
    };
    render(
      <PropertiesPanel keywords={keywordControls()}
        clip={{ id: "c1", project_id: "p1" } as ClipWithStyleOut}
        doc={doc}
        ctx={ctx}
        locked={false}
        trimPending={false}
        selection={{ kind: "part", index: 0 }}
        onSelect={vi.fn()}
        dispatch={vi.fn()}
        preview={vi.fn()}
        commit={vi.fn()}
        trim={vi.fn()}
        sentences={[]}
        sourceDuration={10}
        sourceSize={HD}
        outputCanvas={canvasFor("16:9")}
        playheadStore={store}
        onOpenStyle={vi.fn()}
      />,
    );
    expect(screen.getByLabelText("Posisi atas-bawah")).toBeDisabled();
    act(() => {
      store.set(7);
    });
    expect(screen.getByLabelText("Posisi atas-bawah")).toBeEnabled();
  });

  it("ignores empty input while typing instead of immediately sending 0", () => {
    const preview = vi.fn();
    render(
      <PartProps
        index={0}
        segment={{
          start: 0,
          end: 10,
          layout: "face_crop",
          params: { x: 0.5, zoom: 2, focus_y: 0.4 },
          piece_index: 0,
          user_override: true,
        }}
        hasFacecam={true}
        locked={false}
        sourceSize={HD}
        outputCanvas={canvasFor("16:9")}
        dispatch={vi.fn()}
        preview={preview}
        commit={vi.fn()}
      />,
    );
    const focusInput = screen.getByLabelText("Posisi atas-bawah") as HTMLInputElement;
    focusInput.focus();
    fireEvent.change(focusInput, { target: { value: "" } });
    expect(preview).not.toHaveBeenCalled();
    expect(focusInput.value).toBe("");
    fireEvent.blur(focusInput);
    expect(focusInput.value).toBe("0.4");
  });
});
