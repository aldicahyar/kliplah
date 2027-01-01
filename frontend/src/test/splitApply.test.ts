import { describe, expect, it } from "vitest";
import type { ClipWithStyleOut } from "../api/clips";
import { docFromClip, reduceDoc, type DocContext, type EditDoc } from "../editor/doc";
import { emptyHistory, pushHistory, undoHistory } from "../editor/history";
import { type Layout, type LayoutSegment } from "../lib/layoutEdit";
import { applyPeopleSplit } from "../lib/splitApply";
import { editorClip } from "./splitHelpers";

const TWO = [{ x: 0.25, y: 0.4, zoom: 1.5 }, { x: 0.75, y: 0.4, zoom: 2 }];
const OTHER = [{ x: 0.1, y: 0.4, zoom: 1.5 }, { x: 0.9, y: 0.4, zoom: 2 }];

function seg(start: number, end: number, layout: Layout, more: Partial<LayoutSegment> = {}): LayoutSegment {
  return { start, end, layout, params: {}, piece_index: 0, user_override: false, ...more };
}

const shape = (segments: LayoutSegment[]) => segments.map((s) => [s.start, s.end, s.layout]);

describe("lib/splitApply", () => {
  it("splits only the chosen camera picture", () => {
    const next = applyPeopleSplit([seg(0, 10, "fit_blur")], [{ start: 3, end: 6 }], TWO);
    expect(shape(next)).toEqual([[0, 3, "fit_blur"], [3, 6, "people_split"], [6, 10, "fit_blur"]]);
    expect(next[1]).toMatchObject({ params: { people: TWO }, user_override: true });
    expect(next[0].user_override).toBe(false);
  });

  it("snaps pieces shorter than 0.2 s to the part's edge", () => {
    const next = applyPeopleSplit(
      [seg(0, 5, "fit_blur"), seg(5, 9, "face_crop")],
      [{ start: 0.1, end: 5.1 }],
      TWO,
    );
    expect(shape(next)).toEqual([[0, 5, "people_split"], [5, 9, "face_crop"]]);
  });

  it("keeps the colour, transition and piece of every part it crosses", () => {
    const warm = { mode: "custom" as const, brightness: 0, contrast: 0, saturation: 0, temperature: 20 };
    const fade = { type: "dip_black" as const, duration: 0.4 };
    const parts = [
      seg(0, 4, "fit_blur", { color: warm }),
      seg(4, 6, "face_crop", { transition: fade, color: { mode: "none" } }),
      seg(6, 10, "fit_solid", { transition: fade, piece_index: 1 }),
    ];
    const next = applyPeopleSplit(parts, [{ start: 2, end: 8 }], TWO);
    expect(shape(next)).toEqual([
      [0, 2, "fit_blur"], [2, 4, "people_split"], [4, 6, "people_split"], [6, 8, "people_split"], [8, 10, "fit_solid"],
    ]);
    expect(next.map((s) => s.color)).toEqual([warm, warm, { mode: "none" }, undefined, undefined]);
    expect(next.map((s) => s.transition)).toEqual([undefined, undefined, fade, fade, undefined]);
    expect(next.map((s) => s.piece_index)).toEqual([0, 0, 0, 1, 1]);
  });

  it("changes nothing when a range is used up by snapping", () => {
    const parts = [seg(0, 5, "fit_blur"), seg(5, 9, "face_crop")];
    expect(applyPeopleSplit(parts, [{ start: 4.9, end: 5.1 }], TWO)).toBe(parts);
    expect(applyPeopleSplit(parts, [{ start: 2, end: 2.1 }], TWO)).toBe(parts);
    expect(applyPeopleSplit(parts, [], TWO)).toBe(parts);
  });

  it("joins up neighbouring ranges without a sliver between them", () => {
    const next = applyPeopleSplit([seg(0, 9, "fit_blur")], [{ start: 1, end: 3 }, { start: 3.1, end: 5 }], TWO);
    expect(shape(next)).toEqual([
      [0, 1, "fit_blur"], [1, 3, "people_split"], [3, 5, "people_split"], [5, 9, "fit_blur"],
    ]);
  });

  it("gives back the same parts when they already show these people", () => {
    const parts = [seg(0, 9, "people_split", { params: { people: TWO } })];
    expect(applyPeopleSplit(parts, [{ start: 2, end: 6 }], TWO)).toBe(parts);
  });

  it("replaces other people inside the range only", () => {
    const parts = [seg(0, 9, "people_split", { params: { people: OTHER } })];
    const next = applyPeopleSplit(parts, [{ start: 2, end: 6 }], TWO);
    expect(next.map((s) => s.params.people)).toEqual([OTHER, TWO, OTHER]);
  });

  it("leaves parts with a second video alone", () => {
    const parts = [seg(0, 4, "stack", { params: { secondary: {} } }), seg(4, 9, "fit_blur")];
    const next = applyPeopleSplit(parts, [{ start: 1, end: 6 }], TWO);
    expect(shape(next)).toEqual([[0, 4, "stack"], [4, 6, "people_split"], [6, 9, "fit_blur"]]);
  });
});

const CTX: DocContext = { duration: 20, language: "id", boundaries: [], hasFacecam: false, autoLayout: null };

function docOf(clip: ClipWithStyleOut = editorClip()): EditDoc {
  return docFromClip(clip);
}

describe("split screen in the document", () => {
  const ranges = [{ start: 3, end: 6 }, { start: 10, end: 14 }];
  const splitDoc = () => reduceDoc(docOf(), { type: "applyPeopleSplit", ranges, people: TWO }, CTX);

  it("applies every range in one step that one undo takes back", () => {
    const before = docOf();
    const after = reduceDoc(before, { type: "applyPeopleSplit", ranges, people: TWO }, CTX);
    expect(after.layout_segments.filter((s) => s.layout === "people_split")).toHaveLength(2);
    expect(after.layout_segments).toHaveLength(5);
    const undone = undoHistory(pushHistory(emptyHistory(), before), after);
    expect(undone?.doc.layout_segments).toEqual(before.layout_segments);
  });

  it("is the same document when nothing changes", () => {
    const doc = splitDoc();
    expect(reduceDoc(doc, { type: "applyPeopleSplit", ranges, people: TWO }, CTX)).toBe(doc);
    expect(reduceDoc(doc, { type: "setSplitPerson", index: 1, person: 0, value: TWO[0] }, CTX)).toBe(doc);
    expect(reduceDoc(doc, { type: "setSplitPerson", index: 1, person: 5, value: OTHER[0] }, CTX)).toBe(doc);
    expect(reduceDoc(doc, { type: "setSplitPerson", index: 0, person: 0, value: OTHER[0] }, CTX)).toBe(doc);
    expect(reduceDoc(doc, { type: "moveSplitPerson", index: 1, from: 0, to: 0 }, CTX)).toBe(doc);
    expect(reduceDoc(doc, { type: "moveSplitPerson", index: 1, from: 0, to: 2 }, CTX)).toBe(doc);
  });

  it("changes one person of one part", () => {
    const next = reduceDoc(splitDoc(), { type: "setSplitPerson", index: 1, person: 1, value: OTHER[1] }, CTX);
    expect(next.layout_segments[1].params.people).toEqual([TWO[0], OTHER[1]]);
    expect(next.layout_segments[3].params.people).toEqual(TWO);
  });

  it("keeps a person within the limits the server accepts", () => {
    const value = { x: 1.4, y: -1, zoom: 9 };
    const next = reduceDoc(splitDoc(), { type: "setSplitPerson", index: 1, person: 0, value }, CTX);
    expect(next.layout_segments[1].params.people).toEqual([{ x: 1, y: 0, zoom: 6 }, TWO[1]]);
  });

  it("moves a person up or down", () => {
    const next = reduceDoc(splitDoc(), { type: "moveSplitPerson", index: 1, from: 1, to: 0 }, CTX);
    expect(next.layout_segments[1].params.people).toEqual([TWO[1], TWO[0]]);
  });

  it("refuses the split as a plain layout, and ends with another layout", () => {
    const doc = docOf();
    expect(reduceDoc(doc, { type: "setPartLayout", index: 0, layout: "people_split" }, CTX)).toBe(doc);
    const ended = reduceDoc(splitDoc(), { type: "setPartLayout", index: 1, layout: "face_crop" }, CTX);
    expect(ended.layout_segments[1]).toMatchObject({ layout: "face_crop", params: { x: 0.5, zoom: 1 } });
    expect(ended.layout_segments[1].params).not.toHaveProperty("people");
  });

  it("can be cut, joined and resized like any part", () => {
    const cut = reduceDoc(splitDoc(), { type: "splitPartAt", t: 12 }, CTX);
    expect(cut.layout_segments.slice(3, 5).map((s) => [s.start, s.end, s.params.people])).toEqual([
      [10, 12, TWO], [12, 14, TWO],
    ]);
    const joined = reduceDoc(cut, { type: "mergePart", index: 3 }, CTX);
    expect(joined.layout_segments[3]).toMatchObject({ start: 10, end: 14, layout: "people_split", params: { people: TWO } });
    const moved = reduceDoc(splitDoc(), { type: "moveBoundary", index: 1, t: 8 }, CTX);
    expect(moved.layout_segments[1]).toMatchObject({ start: 3, end: 8, params: { people: TWO } });
  });
});
