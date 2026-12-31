import { describe, expect, it } from "vitest";
import { DEFAULT_AUDIO } from "../editor/audio/clipAudio";
import type { EditDoc } from "../editor/doc";
import {
  emptyHistory,
  HISTORY_LIMIT,
  pushHistory,
  redoHistory,
  undoHistory,
} from "../editor/history";

function makeDoc(label: string): EditDoc {
  return {
    aspect: "9:16",
    pieces: [{ project_id: "p1", start: 0, end: 10 }],
    hook_text: label,
    hook_marks: [],
    subtitles: [],
    overlays: [],
    effects: [],
    audio: DEFAULT_AUDIO,
    source_label_on: false,
    source_credit_on: false,
    cover: null,
    bumpers: null,
    layout_segments: [],
    style: {},
  };
}

describe("editor/history", () => {
  it("undoHistory and redoHistory return null when stacks are empty", () => {
    const h = emptyHistory();
    const cur = makeDoc("cur");
    expect(undoHistory(h, cur)).toBeNull();
    expect(redoHistory(h, cur)).toBeNull();
  });

  it("undo then redo restores the same doc", () => {
    const d0 = makeDoc("d0");
    const d1 = makeDoc("d1");
    const d2 = makeDoc("d2");

    let h = emptyHistory();
    h = pushHistory(h, d0);
    h = pushHistory(h, d1);

    const u1 = undoHistory(h, d2);
    expect(u1).not.toBeNull();
    expect(u1!.doc).toBe(d1);

    const u2 = undoHistory(u1!.history, u1!.doc);
    expect(u2).not.toBeNull();
    expect(u2!.doc).toBe(d0);
    expect(undoHistory(u2!.history, u2!.doc)).toBeNull();

    const r1 = redoHistory(u2!.history, u2!.doc);
    expect(r1).not.toBeNull();
    expect(r1!.doc).toBe(d1);

    const r2 = redoHistory(r1!.history, r1!.doc);
    expect(r2).not.toBeNull();
    expect(r2!.doc).toBe(d2);
    expect(redoHistory(r2!.history, r2!.doc)).toBeNull();
  });

  it("pushHistory after undo clears future", () => {
    const d0 = makeDoc("d0");
    const d1 = makeDoc("d1");
    const d2 = makeDoc("d2");

    let h = pushHistory(emptyHistory(), d0);
    const undone = undoHistory(h, d1)!;
    expect(undone.history.future).toHaveLength(1);

    const pushed = pushHistory(undone.history, d0);
    expect(pushed.future).toHaveLength(0);
    expect(redoHistory(pushed, d2)).toBeNull();
  });

  it("drops oldest entry when exceeding HISTORY_LIMIT (200)", () => {
    expect(HISTORY_LIMIT).toBe(200);
    let h = emptyHistory();
    for (let i = 0; i < 201; i += 1) {
      h = pushHistory(h, makeDoc(`d${i}`));
    }
    expect(h.past).toHaveLength(200);
    expect(h.past[0].hook_text).toBe("d1");
    expect(h.past[199].hook_text).toBe("d200");
  });
});
