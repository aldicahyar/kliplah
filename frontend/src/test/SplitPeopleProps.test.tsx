import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { canvasFor } from "../editor/canvas";
import { docFromClip, type DocContext } from "../editor/doc";
import { LayoutLibrary } from "../editor/library/LayoutLibrary";
import { PartProps, type PartPropsView } from "../editor/properties/PartProps";
import type { LayoutSegment } from "../lib/layoutEdit";
import { editorClip } from "./splitHelpers";

const TWO = [{ x: 0.3, y: 0.45, zoom: 2 }, { x: 0.7, y: 0.45, zoom: 2 }];
const SPLIT: LayoutSegment = {
  start: 0, end: 10, layout: "people_split", params: { people: TWO }, piece_index: 0, user_override: true,
};

function renderProps(changes: Partial<PartPropsView> = {}) {
  const dispatch = vi.fn();
  const preview = vi.fn();
  const commit = vi.fn();
  const onEditPeople = vi.fn();
  render(
    <PartProps
      index={3} segment={SPLIT} hasFacecam={false} locked={false} sourceSize={{ width: 1920, height: 1080 }}
      outputCanvas={canvasFor("9:16")} dispatch={dispatch} preview={preview} commit={commit}
      onEditPeople={onEditPeople} {...changes}
    />,
  );
  return { dispatch, preview, commit, onEditPeople };
}

describe("editor/properties split people", () => {
  afterEach(() => vi.useRealTimers());

  it("shows each person, and saves an enlargement once after a pause", () => {
    vi.useFakeTimers();
    const { preview, commit } = renderProps();
    expect(screen.getByRole("option", { name: "Bagi layar" })).toBeInTheDocument();
    const slider = screen.getByRole("slider", { name: "Perbesar orang 2" });
    fireEvent.change(slider, { target: { value: "2.5" } });
    fireEvent.change(slider, { target: { value: "3" } });
    expect(preview).toHaveBeenLastCalledWith({
      type: "setSplitPerson", index: 3, person: 1, value: { x: 0.7, y: 0.45, zoom: 3 },
    });
    expect(commit).not.toHaveBeenCalled();
    vi.advanceTimersByTime(400);
    expect(commit).toHaveBeenCalledTimes(1);
  });

  it("saves at once when the slider is let go", () => {
    const { commit } = renderProps();
    const slider = screen.getByRole("slider", { name: "Perbesar orang 1" });
    fireEvent.change(slider, { target: { value: "2.5" } });
    fireEvent.pointerUp(slider);
    expect(commit).toHaveBeenCalledTimes(1);
  });

  it("enlarges a part of another video without knowing its size", () => {
    const { preview } = renderProps({ sourceSize: null });
    fireEvent.change(screen.getByRole("slider", { name: "Perbesar orang 1" }), { target: { value: "4" } });
    expect(preview).toHaveBeenCalledWith({
      type: "setSplitPerson", index: 3, person: 0, value: { x: 0.3, y: 0.45, zoom: 4 },
    });
  });

  it("reorders people and opens the window again", () => {
    const { dispatch, onEditPeople } = renderProps();
    fireEvent.click(screen.getByRole("button", { name: "Naik, orang 2" }));
    expect(dispatch).toHaveBeenCalledWith({ type: "moveSplitPerson", index: 3, from: 1, to: 0 });
    expect(screen.queryByRole("button", { name: /Hapus/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Ubah orang" }));
    expect(onEditPeople).toHaveBeenCalledTimes(1);
  });

  it("is off while the clip is locked", () => {
    renderProps({ locked: true, onEditPeople: undefined });
    expect(screen.getByRole("slider", { name: "Perbesar orang 1" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Turun, orang 1" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Ubah orang" })).toBeDisabled();
  });
});

describe("editor/library/LayoutLibrary split button", () => {
  const ctx: DocContext = { duration: 20, language: "id", boundaries: [], hasFacecam: false, autoLayout: null };
  function renderLibrary(segments: LayoutSegment[], locked = false) {
    const onOpenSplit = vi.fn();
    render(
      <LayoutLibrary
        doc={{ ...docFromClip(editorClip()), layout_segments: segments }} ctx={ctx} locked={locked} playerTime={12}
        selection={null} dispatch={vi.fn()} onOpenSplit={locked ? undefined : onOpenSplit}
      />,
    );
    return { button: screen.getByRole("button", { name: "Bagi layar" }), onOpenSplit };
  }
  const whole: LayoutSegment = { ...SPLIT, start: 10, end: 20, layout: "fit_blur", params: {} };

  it("opens the window for the part under the playhead", () => {
    const { button, onOpenSplit } = renderLibrary([SPLIT, whole]);
    expect(button).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(button);
    expect(onOpenSplit).toHaveBeenCalledWith(1, 12);
  });

  it("is on for a split part", () => {
    expect(renderLibrary([{ ...SPLIT, end: 20 }]).button).toHaveAttribute("aria-pressed", "true");
  });

  it("is off for a part with a second video", () => {
    expect(renderLibrary([{ ...whole, start: 0, layout: "stack" }]).button).toBeDisabled();
  });

  it("is off for a locked clip", () => {
    expect(renderLibrary([whole], true).button).toBeDisabled();
  });
});
