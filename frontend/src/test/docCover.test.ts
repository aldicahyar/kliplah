import { describe, expect, it } from "vitest";
import type { ClipWithStyleOut } from "../api/clips";
import { DEFAULT_AUDIO } from "../editor/audio/clipAudio";
import { withBase, type ClassicCoverSpec } from "../editor/cover/coverDoc";
import { diffDocToPatch, docFromClip, reduceDoc, type DocContext, type EditAction, type EditDoc } from "../editor/doc";
import { emptyHistory, pushHistory, redoHistory, undoHistory } from "../editor/history";

const CTX: DocContext = { duration: 12, language: "id", boundaries: [], hasFacecam: false, autoLayout: null };
const COVER: ClassicCoverSpec = withBase(null, { kind: "frame", project_id: "p", source_t: 5, zoom: 1 });

const EMPTY: EditDoc = {
  aspect: "9:16",
  pieces: [{ project_id: "p", start: 0, end: 12 }],
  hook_text: "",
  hook_marks: [],
  subtitles: [],
  overlays: [],
  layout_segments: [],
  effects: [],
  audio: DEFAULT_AUDIO,
  source_label_on: false,
  source_credit_on: false,
  cover: null,
  bumpers: null,
  style: {},
};
const DOC: EditDoc = { ...EMPTY, cover: COVER };

const reduce = (action: EditAction, doc = DOC) => reduceDoc(doc, action, CTX);

describe("cover in the edit document", () => {
  it("is read from the clip", () => {
    const clip = { cover: COVER } as ClipWithStyleOut;
    expect(docFromClip(clip).cover).toEqual(COVER);
  });

  it("is sent whole when one part changed, as null when removed, and not at all when equal", () => {
    const changed = reduce({ type: "patchCover", patch: { dim: 40 } });
    expect(diffDocToPatch(DOC, changed)).toEqual({ cover: { ...COVER, dim: 40 } });
    expect(diffDocToPatch(DOC, reduce({ type: "setCover", cover: null }))).toEqual({ cover: null });
    expect(diffDocToPatch(DOC, { ...DOC, cover: { ...COVER } })).toBeNull();
  });

  it("is sent next to changed pieces", () => {
    const trimmed: EditDoc = { ...DOC, pieces: [{ project_id: "p", start: 1, end: 12 }] };
    expect(diffDocToPatch(DOC, trimmed)).not.toHaveProperty("cover");
    expect(diffDocToPatch(DOC, { ...trimmed, cover: null })).toHaveProperty("cover", null);
  });

  it("changes text through the accent rule", () => {
    const accented = reduce({ type: "patchCover", patch: { text: "PIKIR TIGA", accent_word: 1 } });
    expect(reduce({ type: "patchCover", patch: { text: "AYO PIKIR TIGA" } }, accented).cover).toMatchObject({
      text: "AYO PIKIR TIGA",
      accent_word: 2,
    });
  });

  it("changes only the given part of the framing", () => {
    expect(reduce({ type: "patchCoverBase", patch: { x: 0.25 } }).cover).toEqual({
      ...COVER, base: { ...COVER.base, x: 0.25 },
    });
    expect(reduce({ type: "patchCoverBase", patch: { zoom: 2 } }).cover).toEqual({
      ...COVER, base: { ...COVER.base, zoom: 2 },
    });
  });

  it("puts another picture into the cover as it is now, or starts one", () => {
    const base = { kind: "asset", asset_id: "g1", zoom: 1 } as const;
    const written: EditDoc = { ...DOC, cover: { ...COVER, text: "PIKIR" } };
    expect(reduce({ type: "setCoverBase", base }, written).cover).toEqual({ ...COVER, text: "PIKIR", base });
    expect(reduce({ type: "setCoverBase", base }, EMPTY).cover).toEqual(withBase(null, base));
  });

  it("returns the same document when nothing changes or there is no cover to change", () => {
    expect(reduce({ type: "setCover", cover: { ...COVER } })).toBe(DOC);
    expect(reduce({ type: "patchCover", patch: { dim: 25 } })).toBe(DOC);
    expect(reduce({ type: "patchCoverBase", patch: { zoom: 1 } })).toBe(DOC);
    expect(reduce({ type: "patchCover", patch: { dim: 40 } }, EMPTY)).toBe(EMPTY);
    expect(reduce({ type: "patchCoverBase", patch: { zoom: 2 } }, EMPTY)).toBe(EMPTY);
  });

  it("comes back with undo and redo, also after removing it", () => {
    const removed = reduce({ type: "setCover", cover: null });
    const undone = undoHistory(pushHistory(emptyHistory(), DOC), removed);
    expect(undone?.doc.cover).toEqual(COVER);
    expect(undone && redoHistory(undone.history, undone.doc)?.doc.cover).toBeNull();
  });

  it("stays the same when the ratio changes or the clip is trimmed", () => {
    expect(reduce({ type: "setAspect", aspect: "16:9" }).cover).toBe(COVER);
    expect(diffDocToPatch(DOC, reduce({ type: "setAspect", aspect: "16:9" }))).toEqual({ aspect: "16:9" });
  });
});
