import { describe, expect, it } from "vitest";
import { DEFAULT_AUDIO } from "../editor/audio/clipAudio";
import type { DocContext, EditDoc } from "../editor/doc";
import {
  dragKindsFor,
  dragToAction,
  dragToPieces,
  hitZone,
  isFixedBlock,
  packRows,
  sentenceOutputTimes,
  snapPoints,
  snapTime,
  sourceContext,
  type DragTarget,
} from "../editor/timelineDrag";
import type { NormalizedPiece, TranscriptSentence } from "../lib/clipPreview";

function makeDoc(): EditDoc {
  return {
    aspect: "9:16",
    pieces: [
      { project_id: "p1", start: 20, end: 30 },
      { project_id: "p1", start: 40, end: 50 },
    ],
    hook_text: "Judul hook",
    hook_marks: [],
    subtitles: [
      { id: 1, start: 0.5, end: 3.0, text: "Satu" },
      { id: 2, start: 4.0, end: 7.0, text: "Dua" },
    ],
    overlays: [
      {
        id: "lbl-1",
        type: "label",
        start: 7.0,
        end: 10.0,
        x: 0.5,
        y: 0.35,
        rotation: 0,
        text: "Teks",
        style: {},
      },
    ],
    effects: [],
    audio: DEFAULT_AUDIO,
    source_label_on: false,
    source_credit_on: false,
    cover: null,
    bumpers: null,
    layout_segments: [
      { start: 0, end: 5, layout: "fit_blur", params: { y: 0, scale: 1 }, piece_index: 0, user_override: true },
      { start: 5, end: 10, layout: "face_crop", params: { x: 0.5, zoom: 1 }, piece_index: 0, user_override: true },
      { start: 10, end: 20, layout: "fit_blur", params: { y: 0, scale: 1 }, piece_index: 1, user_override: true },
    ],
    style: {
      hook: { enabled: true, duration: 3 },
    },
  };
}

const defaultCtx: DocContext = {
  duration: 20,
  language: "id",
  boundaries: [10],
  hasFacecam: false,
  autoLayout: null,
};

describe("editor/timelineDrag", () => {
  it("hitZone uses 6px edges on wide blocks and 1/3 width on blocks under 18px", () => {
    expect(hitZone(0, 100)).toBe("start");
    expect(hitZone(6, 100)).toBe("start");
    expect(hitZone(7, 100)).toBe("body");
    expect(hitZone(93, 100)).toBe("body");
    expect(hitZone(94, 100)).toBe("end");

    // 12px block -> 4px edges
    expect(hitZone(3, 12)).toBe("start");
    expect(hitZone(4, 12)).toBe("start");
    expect(hitZone(5, 12)).toBe("body");
    expect(hitZone(7, 12)).toBe("body");
    expect(hitZone(8, 12)).toBe("end");
  });

  it("snapTime snaps within 8px at two zoom levels and skips when disabled", () => {
    const pts = [0, 5, 10];
    // At 40 px/s, 8px = 0.2s
    expect(snapTime(5.18, pts, 40, true)).toEqual({ t: 5, snappedTo: 5 });
    expect(snapTime(5.25, pts, 40, true)).toEqual({ t: 5.25, snappedTo: null });

    // At 100 px/s, 8px = 0.08s
    expect(snapTime(5.07, pts, 100, true)).toEqual({ t: 5, snappedTo: 5 });
    expect(snapTime(5.12, pts, 100, true)).toEqual({ t: 5.12, snappedTo: null });

    // Disabled
    expect(snapTime(5.01, pts, 100, false)).toEqual({ t: 5.01, snappedTo: null });
  });

  it("snapPoints excludes dragged block endpoints and includes other lanes + playhead", () => {
    const doc = makeDoc();
    const target: DragTarget = {
      lane: "teks",
      kind: "move",
      blockKind: "overlay",
      id: "lbl-1",
    };
    // Test with an overlay at unique 8.5..9.5
    const doc2 = {
      ...doc,
      overlays: [{ ...doc.overlays[0], start: 8.5, end: 9.5 }],
    };
    const pts2 = snapPoints(doc2, defaultCtx, 12.5, target, [14.2], "");
    expect(pts2).not.toContain(8.5);
    expect(pts2).not.toContain(9.5);
    expect(pts2).toContain(12.5);
    expect(pts2).toContain(14.2);
    expect(pts2).toContain(0.5);
    expect(pts2).toContain(3);
    expect(pts2).toContain(5);
    expect(pts2).toContain(20);
  });

  it("sentenceOutputTimes maps sentences in second piece and drops outside sentences", () => {
    const pieces: NormalizedPiece[] = [
      { projectId: "p1", start: 20, end: 30 },
      { projectId: "p1", start: 40, end: 50 },
    ];
    const sentences: TranscriptSentence[] = [
      { i: 0, start: 10, end: 15, text: "Before" },
      { i: 1, start: 22, end: 25, text: "In first" },
      { i: 2, start: 35, end: 38, text: "Between" },
      { i: 3, start: 42, end: 46, text: "In second" },
    ];
    expect(sentenceOutputTimes(sentences, pieces)).toEqual([2, 5, 12, 16]);
  });

  it("dragToAction moves overlay clamped to [0, duration - len] and snaps closer end", () => {
    const doc = makeDoc();
    const target: DragTarget = { lane: "teks", kind: "move", blockKind: "overlay", id: "lbl-1" };
    // lbl-1 is [7, 10] (len 3). Drag -10 -> clamped to [0, 3]
    const left = dragToAction(target, -10, doc, defaultCtx, { points: [], pxPerSec: 40, enabled: false });
    expect(left?.action).toEqual({ type: "updateOverlay", id: "lbl-1", patch: { start: 0, end: 3 } });

    // Drag +15 -> clamped to [17, 20]
    const right = dragToAction(target, 15, doc, defaultCtx, { points: [], pxPerSec: 40, enabled: false });
    expect(right?.action).toEqual({ type: "updateOverlay", id: "lbl-1", patch: { start: 17, end: 20 } });

    // Snap: move +1.1 (raw 8.1..11.1), snap point at 11.0 -> end snaps to 11.0 -> start = 8.0
    const snapped = dragToAction(target, 1.1, doc, defaultCtx, {
      points: [11.0],
      pxPerSec: 40,
      enabled: true,
    });
    expect(snapped?.snappedTo).toBe(11.0);
    expect(snapped?.action).toEqual({ type: "updateOverlay", id: "lbl-1", patch: { start: 8, end: 11 } });
  });

  it("dragToAction marks noop when dragged back to start", () => {
    const doc = makeDoc();
    const target: DragTarget = { lane: "teks", kind: "move", blockKind: "overlay", id: "lbl-1" };
    const back = dragToAction(target, 0, doc, defaultCtx, { points: [], pxPerSec: 40, enabled: false });
    expect(back?.noop).toBe(true);
    expect(back?.action).toEqual({ type: "updateOverlay", id: "lbl-1", patch: { start: 7, end: 10 } });
  });

  it("Review Focus 3: move line stops at neighbor edge with fixed duration", () => {
    const doc = makeDoc();
    const target: DragTarget = { lane: "subtitel", kind: "move", blockKind: "line", id: "1" };
    // Line 1 is [0.5, 3.0], Line 2 starts at 4.0 -> max start is 1.5
    const res = dragToAction(target, 5, doc, defaultCtx, { points: [], pxPerSec: 40, enabled: false });
    expect(res?.action).toEqual({ type: "moveLine", id: 1, start: 1.5 });
  });

  it("hook end drag converts 'full' to numeric seconds and enforces 0.5s minimum", () => {
    const doc = makeDoc();
    doc.style = { hook: { enabled: true, duration: "full" } };
    const target: DragTarget = { lane: "teks", kind: "end", blockKind: "hook", id: "hook" };
    const shortened = dragToAction(target, -19.8, doc, defaultCtx, { points: [], pxPerSec: 40, enabled: false });
    expect(shortened?.action).toEqual({ type: "setStyle", path: ["hook", "duration"], value: 0.5 });
  });

  it("part boundaries cannot cross piece seams and seam edges are not draggable", () => {
    const doc = makeDoc();
    // seg 0: [0,5] p0, seg 1: [5,10] p0, seg 2: [10,20] p1
    expect(dragKindsFor("part", 0, doc, defaultCtx)).toEqual({ move: false, start: false, end: true });
    expect(dragKindsFor("part", 1, doc, defaultCtx)).toEqual({ move: false, start: true, end: false });
    expect(dragKindsFor("part", 2, doc, defaultCtx)).toEqual({ move: false, start: false, end: false });

    const target: DragTarget = { lane: "bingkai", kind: "end", blockKind: "part", id: "0" };
    const res = dragToAction(target, 10, doc, defaultCtx, { points: [], pxPerSec: 40, enabled: false });
    expect(res?.action).toEqual({ type: "moveBoundary", index: 0, t: 15 });
    // Reducing it clamps to 9.5 (10 - 0.5)
    expect(res?.noop).toBe(false);
  });

  it("sourceContext clamps to 15s, sourceDuration, download ranges, and handles null/undefined", () => {
    const pieces: NormalizedPiece[] = [{ projectId: "p1", start: 20, end: 30 }];
    expect(sourceContext(pieces, 100, null)).toEqual({
      leadSec: 15,
      trailSec: 15,
      minStart: 5,
      maxEnd: 45,
    });
    expect(sourceContext(pieces, 100, [[18, 32]])).toEqual({
      leadSec: 2,
      trailSec: 2,
      minStart: 18,
      maxEnd: 32,
    });
    expect(sourceContext(pieces, null, null)).toEqual({
      leadSec: 15,
      trailSec: 0,
      minStart: 5,
      maxEnd: 30,
    });
    expect(sourceContext(pieces, 100, undefined)).toEqual({
      leadSec: 0,
      trailSec: 0,
      minStart: 20,
      maxEnd: 30,
    });
    // Non-empty ranges where start or end is outside any downloaded range -> no source area on that side
    expect(sourceContext(pieces, 100, [[25, 35]])).toEqual({
      leadSec: 0,
      trailSec: 5,
      minStart: 20,
      maxEnd: 35,
    });
    expect(sourceContext(pieces, 100, [[15, 25]])).toEqual({
      leadSec: 5,
      trailSec: 0,
      minStart: 15,
      maxEnd: 30,
    });
  });

  it("Review Focus 2: dragToPieces clamps to minStart/maxEnd and MIN_PIECE_SEC and snaps to source sentences", () => {
    const pieces = [{ project_id: "p1", start: 20, end: 30 }];
    const ctx = sourceContext([{ projectId: "p1", start: 20, end: 30 }], 100, [[18, 32]]);
    const sentences: TranscriptSentence[] = [{ i: 0, start: 18.5, end: 31.2, text: "Kalimat" }];

    // Clamp past maxEnd (32)
    const over = dragToPieces("clipEnd", 10, pieces, ctx, sentences, { pxPerSec: 40, enabled: false });
    expect(over?.pieces).toEqual([{ project_id: "p1", start: 20, end: 32 }]);

    // Clamp below min piece len (20 + 1 = 21)
    const under = dragToPieces("clipEnd", -15, pieces, ctx, sentences, { pxPerSec: 40, enabled: false });
    expect(under?.pieces).toEqual([{ project_id: "p1", start: 20, end: 21 }]);

    // Snap to sentence.end 31.2 when delta is +1.1 (raw 31.1, within 0.2s = 8px at 40 px/s)
    const snapped = dragToPieces("clipEnd", 1.1, pieces, ctx, sentences, { pxPerSec: 40, enabled: true });
    expect(snapped?.snappedTo).toBe(31.2);
    expect(snapped?.pieces).toEqual([{ project_id: "p1", start: 20, end: 31.2 }]);
  });

  it("packRows stacks overlapping blocks and keeps touching blocks on the same row", () => {
    expect(
      packRows([
        { start: 0, end: 3 },
        { start: 1, end: 4 },
        { start: 3, end: 6 },
      ]),
    ).toEqual([0, 1, 0]);
    expect(
      packRows([
        { start: 0, end: 3 },
        { start: 3, end: 5 },
      ]),
    ).toEqual([0, 0]);
  });

  it("source block is draggable (not fixed) and supports move, start, and end handles", () => {
    const doc = makeDoc();
    expect(isFixedBlock("source")).toBe(false);
    expect(isFixedBlock("logo")).toBe(true);
    expect(dragKindsFor("source", 0, doc, defaultCtx)).toEqual({
      move: true,
      start: true,
      end: true,
    });
  });

  it("snapPoints includes source label window for other blocks, omits it for source, without a name and when hidden", () => {
    const doc: EditDoc = {
      ...makeDoc(),
      source_label_on: true,
      style: { ...makeDoc().style, source_label: { timing: "custom", start: 6.2, end: 9.4 } },
    };
    const overlayTarget: DragTarget = {
      lane: "teks",
      kind: "move",
      blockKind: "overlay",
      id: "lbl-1",
    };
    const sourceTarget: DragTarget = {
      lane: "sumber",
      kind: "move",
      blockKind: "source",
      id: "source",
    };

    const ptsForOverlay = snapPoints(doc, defaultCtx, 2, overlayTarget, [], "YT: Budi");
    expect(ptsForOverlay).toContain(6.2);
    expect(ptsForOverlay).toContain(9.4);

    const ptsForSource = snapPoints(doc, defaultCtx, 2, sourceTarget, [], "YT: Budi");
    expect(ptsForSource).not.toContain(6.2);
    expect(ptsForSource).not.toContain(9.4);

    const ptsWithoutName = snapPoints(doc, defaultCtx, 2, overlayTarget, [], "");
    expect(ptsWithoutName).not.toContain(6.2);
    expect(ptsWithoutName).not.toContain(9.4);

    const hiddenDoc: EditDoc = {
      ...doc,
      style: { ...doc.style, source_label: { timing: "custom", start: 25, end: 28 } },
    };
    const ptsWhenHidden = snapPoints(hiddenDoc, defaultCtx, 2, overlayTarget, [], "YT: Budi");
    expect(ptsWhenHidden).not.toContain(25);
    expect(ptsWhenHidden).not.toContain(28);
  });

  it("dragToAction handles source block start, end, and move on end/full modes and clamps bounds", () => {
    const ctx30: DocContext = { ...defaultCtx, duration: 30 };
    const endDoc: EditDoc = {
      ...makeDoc(),
      source_label_on: true,
      style: { ...makeDoc().style, source_label: { timing: "end" } },
    };
    const noSnap = { points: [], pxPerSec: 40, enabled: false };

    const dragStart = dragToAction(
      { lane: "sumber", kind: "start", blockKind: "source", id: "source" },
      -2,
      endDoc,
      ctx30,
      noSnap,
    );
    expect(dragStart?.action).toEqual({
      type: "setSourceLabel",
      patch: { timing: "custom", start: 25, end: 30 },
    });

    const dragEndMin = dragToAction(
      { lane: "sumber", kind: "end", blockKind: "source", id: "source" },
      -5,
      endDoc,
      ctx30,
      noSnap,
    );
    expect(dragEndMin?.action).toEqual({
      type: "setSourceLabel",
      patch: { timing: "custom", start: 27, end: 27.2 },
    });

    const moveLeft = dragToAction(
      { lane: "sumber", kind: "move", blockKind: "source", id: "source" },
      -10,
      endDoc,
      ctx30,
      noSnap,
    );
    expect(moveLeft?.action).toEqual({
      type: "setSourceLabel",
      patch: { timing: "custom", start: 17, end: 20 },
    });
    expect(moveLeft?.noop).toBe(false);

    const moveRightClamped = dragToAction(
      { lane: "sumber", kind: "move", blockKind: "source", id: "source" },
      10,
      endDoc,
      ctx30,
      noSnap,
    );
    expect(moveRightClamped?.action).toEqual({
      type: "setSourceLabel",
      patch: { timing: "custom", start: 27, end: 30 },
    });
    expect(moveRightClamped?.noop).toBe(true);

    const ctx15: DocContext = { ...defaultCtx, duration: 15 };
    const fullDoc: EditDoc = {
      ...makeDoc(),
      source_label_on: true,
      style: { ...makeDoc().style, source_label: { timing: "full" } },
    };
    const fullEnd = dragToAction(
      { lane: "sumber", kind: "end", blockKind: "source", id: "source" },
      -5,
      fullDoc,
      ctx15,
      noSnap,
    );
    expect(fullEnd?.action).toEqual({
      type: "setSourceLabel",
      patch: { timing: "custom", start: 0, end: 10 },
    });

    const hiddenDoc: EditDoc = {
      ...makeDoc(),
      source_label_on: true,
      style: { ...makeDoc().style, source_label: { timing: "custom", start: 25, end: 28 } },
    };
    expect(
      dragToAction(
        { lane: "sumber", kind: "move", blockKind: "source", id: "source" },
        -1,
        hiddenDoc,
        defaultCtx,
        noSnap,
      ),
    ).toBeNull();
  });
});
