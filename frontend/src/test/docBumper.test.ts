import { describe, expect, it } from "vitest";
import type { ClipWithStyleOut } from "../api/clips";
import { diffDocToPatch, docFromClip, reduceDoc, type DocContext, type EditAction, type EditDoc } from "../editor/doc";
import { emptyHistory, pushHistory, redoHistory, undoHistory } from "../editor/history";
import { bumperDocument, CARD, VIDEO } from "./bumperHelpers";

const CTX: DocContext = { duration: 30, language: "id", boundaries: [], hasFacecam: false, autoLayout: null };
const EMPTY = bumperDocument();
const DOC: EditDoc = { ...EMPTY, bumpers: { intro: CARD, outro: null } };
const reduce = (action: EditAction, doc = DOC) => reduceDoc(doc, action, CTX);

describe("bumpers in the edit document", () => {
  it("are read from the clip", () => {
    expect(docFromClip({ bumpers: DOC.bumpers } as ClipWithStyleOut).bumpers).toEqual(DOC.bumpers);
  });

  it("are sent whole when one part changed, as null when removed, and not at all when equal", () => {
    const changed = reduce({ type: "patchBumper", position: "intro", patch: { kind: "kartu", text: "Lain" } });
    expect(diffDocToPatch(DOC, changed)).toEqual({ bumpers: { intro: { ...CARD, text: "Lain" }, outro: null } });
    expect(diffDocToPatch(DOC, reduce({ type: "setBumper", position: "intro", bumper: null }))).toEqual({ bumpers: null });
    expect(diffDocToPatch(DOC, { ...DOC, bumpers: { intro: { ...CARD }, outro: null } })).toBeNull();
  });

  it("give the same document when nothing changes", () => {
    expect(reduce({ type: "setBumper", position: "intro", bumper: { ...CARD } })).toBe(DOC);
    expect(reduce({ type: "setBumper", position: "outro", bumper: null }, EMPTY)).toBe(EMPTY);
    expect(reduce({ type: "patchBumper", position: "intro", patch: { kind: "video", volume: 1 } })).toBe(DOC);
  });

  it("come back with undo and redo", () => {
    const added = reduce({ type: "setBumper", position: "outro", bumper: VIDEO });
    const undone = undoHistory(pushHistory(emptyHistory(), DOC), added);
    expect(undone?.doc.bumpers).toEqual(DOC.bumpers);
    expect(undone && redoHistory(undone.history, undone.doc)?.doc.bumpers).toEqual({ intro: CARD, outro: VIDEO });
  });

  it("stay the same when the ratio changes", () => {
    expect(diffDocToPatch(DOC, reduce({ type: "setAspect", aspect: "16:9" }))).toEqual({ aspect: "16:9" });
  });
});
