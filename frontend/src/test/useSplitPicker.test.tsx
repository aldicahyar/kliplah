import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { docFromClip, reduceDoc, type DocContext, type EditAction, type EditDoc } from "../editor/doc";
import { emptyHistory, pushHistory, undoHistory } from "../editor/history";
import { useSplitPicker } from "../editor/split/useSplitPicker";
import { editorClip } from "./splitHelpers";

const TWO = [{ x: 0.25, y: 0.4, zoom: 1.5 }, { x: 0.75, y: 0.4, zoom: 2 }];
const CTX: DocContext = { duration: 20, language: "id", boundaries: [], hasFacecam: false, autoLayout: null };
const RANGES = [{ start: 6, end: 10 }, { start: 12, end: 15 }];

function setup(blocked = false) {
  const before: EditDoc = docFromClip(editorClip());
  const state = { doc: before };
  const dispatch = vi.fn((action: EditAction) => { state.doc = reduceDoc(state.doc, action, CTX); });
  const onSelect = vi.fn();
  const pause = vi.fn();
  const hook = renderHook(
    (props: { doc: EditDoc; blocked: boolean; clipId: string }) =>
      useSplitPicker({ ...props, dispatch, onSelect, pause }),
    { initialProps: { doc: before, blocked, clipId: "clip-1" } },
  );
  const change = (props: Partial<{ blocked: boolean; clipId: string }> = {}) =>
    hook.rerender({ doc: state.doc, blocked, clipId: "clip-1", ...props });
  return { ...hook, state, before, dispatch, onSelect, pause, change };
}

describe("editor/split/useSplitPicker", () => {
  it("opens on the picture under the playhead and stops the player", () => {
    const { result, pause } = setup();
    expect(result.current.picker).toBeNull();
    act(() => result.current.open?.(0, 7));
    expect(pause).toHaveBeenCalledTimes(1);
    expect(result.current.picker).toMatchObject({ at: 7, segment: { start: 0, end: 20 } });
  });

  it("takes the middle of a part the playhead is not in", () => {
    const { result, state, change } = setup();
    state.doc = reduceDoc(state.doc, { type: "splitPartAt", t: 8 }, CTX);
    change();
    act(() => result.current.open?.(1, 3));
    expect(result.current.picker?.at).toBe(14);
  });

  it("applies everything as one action, selects the part on screen, and one undo takes it back", () => {
    const { result, state, before, dispatch, onSelect } = setup();
    act(() => result.current.open?.(0, 7));
    act(() => result.current.picker?.onApply(TWO, RANGES));
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(state.doc.layout_segments.map((s) => [s.start, s.end, s.layout])).toEqual([
      [0, 6, "fit_blur"], [6, 10, "people_split"], [10, 12, "fit_blur"], [12, 15, "people_split"], [15, 20, "fit_blur"],
    ]);
    expect(onSelect).toHaveBeenCalledWith({ kind: "part", index: 1 });
    expect(result.current.picker).toBeNull();
    expect(undoHistory(pushHistory(emptyHistory(), before), state.doc)?.doc.layout_segments).toEqual(before.layout_segments);
  });

  it("selects the part on screen when the playhead is exactly at its start", () => {
    const { result, onSelect } = setup();
    act(() => result.current.open?.(0, 6));
    act(() => result.current.picker?.onApply(TWO, RANGES));
    expect(onSelect).toHaveBeenCalledWith({ kind: "part", index: 1 });
  });

  it("closes without applying when the part has changed meanwhile", () => {
    const { result, state, dispatch, change } = setup();
    act(() => result.current.open?.(0, 7));
    state.doc = reduceDoc(state.doc, { type: "splitPartAt", t: 8 }, CTX);
    change();
    expect(result.current.picker).toBeNull();
    state.doc = reduceDoc(state.doc, { type: "mergePart", index: 0 }, CTX);
    change();
    expect(result.current.picker).toBeNull();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("closes when the clip is locked or another one is opened", () => {
    const first = setup();
    act(() => first.result.current.open?.(0, 7));
    first.change({ blocked: true });
    expect(first.result.current.picker).toBeNull();
    expect(first.result.current.open).toBeUndefined();
    const second = setup();
    act(() => second.result.current.open?.(0, 7));
    second.change({ clipId: "clip-2" });
    expect(second.result.current.picker).toBeNull();
  });

  it("is a new window each time, so that nothing of the last one comes back", () => {
    const { result } = setup();
    act(() => result.current.open?.(0, 7));
    const first = result.current.picker?.key;
    act(() => result.current.picker?.onClose());
    act(() => result.current.open?.(0, 7));
    expect(result.current.picker?.key).not.toBe(first);
  });
});
