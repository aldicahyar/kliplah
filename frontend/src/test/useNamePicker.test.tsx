import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_AUDIO } from "../editor/audio/clipAudio";
import type { EditDoc } from "../editor/doc";
import { useNamePicker } from "../editor/names/useNamePicker";

function makeDoc(end = 6): EditDoc {
  return {
    aspect: "9:16",
    hook_text: "",
    hook_marks: [],
    pieces: [{ project_id: "p1", start: 0, end: 12 }],
    subtitles: [],
    layout_segments: [
      { start: 0, end, layout: "face_crop", params: {}, piece_index: 0, user_override: false },
      { start: end, end: 12, layout: "fit_blur", params: {}, piece_index: 0, user_override: false },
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
}

describe("editor/names/useNamePicker", () => {
  it("opens for a part, applies names in one action, and closes if the part changes", () => {
    const dispatch = vi.fn();
    const pause = vi.fn();
    const { result, rerender } = renderHook(
      ({ doc, blocked }) => useNamePicker({ clipId: "c1", doc, blocked, dispatch, pause }),
      { initialProps: { doc: makeDoc(6), blocked: false } },
    );

    act(() => result.current.open?.(0, 2));
    expect(pause).toHaveBeenCalledTimes(1);
    expect(result.current.picker?.segment.end).toBe(6);

    act(() =>
      result.current.picker?.onApply(
        [{ name: "Budi", role: "Host" }],
        [{ start: 0, end: 6 }],
      ),
    );
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledWith({
      type: "applyNames",
      ranges: [{ start: 0, end: 6 }],
      names: [{ name: "Budi", role: "Host" }],
    });
    expect(result.current.picker).toBeNull();

    // Reopen and mutate segment boundary while open -> auto-closes
    act(() => result.current.open?.(0, 2));
    expect(result.current.picker).not.toBeNull();
    rerender({ doc: makeDoc(4), blocked: false });
    expect(result.current.picker).toBeNull();
  });
});
