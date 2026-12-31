import { describe, expect, it } from "vitest";
import type { SubtitleLine } from "../api/clips";
import {
  reduceDoc, type DocContext, type EditAction, type EditDoc,
} from "../editor/doc";
import { aiKeywordChanges, hasLineMarks, type AiKeywords, type StyleAction } from "../editor/keyword/keywordDoc";
import type { TextMark } from "../editor/keyword/textMarks";
import { DEFAULT_AUDIO } from "../editor/audio/clipAudio";

const CTX: DocContext = {
  duration: 30, language: "id", boundaries: [], hasFacecam: false, autoLayout: null,
};
const auto = (i: number): TextMark => ({ i, by: "auto" });
const user = (i: number): TextMark => ({ i, by: "user" });

function line(id: number, text: string, more: Partial<SubtitleLine> = {}): SubtitleLine {
  return { id, start: id, end: id + 1, text, words: [], edited: false, ...more };
}

function makeDoc(more: Partial<EditDoc> = {}): EditDoc {
  return {
    aspect: "9:16",
    pieces: [],
    hook_text: "Harga naik lagi",
    hook_marks: [],
    subtitles: [line(1, "harga beras naik"), line(2, "ibu rumah marah"), line(3, "jadi begitu ya")],
    overlays: [],
    layout_segments: [],
    effects: [],
    audio: DEFAULT_AUDIO,
    source_label_on: false,
    source_credit_on: false,
    cover: null,
    bumpers: null,
    style: { subtitle: { mode: "line" } },
    ...more,
  };
}

const run = (doc: EditDoc, action: EditAction, ctx = CTX) => reduceDoc(doc, action, ctx);
const marksOf = (doc: EditDoc) => doc.subtitles.map((l) => l.marks);

describe("marking a word", () => {
  it("marks and unmarks, and never counts as editing the text", () => {
    const doc = makeDoc({ subtitles: [line(1, "harga beras naik", { split_group: 7 })] });
    const marked = run(doc, { type: "toggleLineWord", id: 1, index: 1, word: "beras" });
    expect(marked.subtitles[0]).toEqual({ ...doc.subtitles[0], marks: [user(1)] });
    const cleared = run(marked, { type: "toggleLineWord", id: 1, index: 1, word: "beras" });
    expect(cleared).toEqual(doc);
    expect("marks" in cleared.subtitles[0]).toBe(false);
  });

  it("makes every mark of the line the user's", () => {
    const doc = makeDoc({ subtitles: [line(1, "harga beras naik", { marks: [auto(0)] })] });
    expect(marksOf(run(doc, { type: "toggleLineWord", id: 1, index: 2, word: "naik" }))).toEqual([
      [user(0), user(2)],
    ]);
  });

  it("ignores a click on a word that is no longer there", () => {
    const doc = makeDoc();
    expect(run(doc, { type: "toggleLineWord", id: 1, index: 1, word: "gula" })).toBe(doc);
    expect(run(doc, { type: "toggleLineWord", id: 1, index: 9, word: "gula" })).toBe(doc);
    expect(run(doc, { type: "toggleLineWord", id: 99, index: 0, word: "harga" })).toBe(doc);
    expect(run(doc, { type: "toggleHookWord", index: 0, word: "Beras" })).toBe(doc);
  });

  it("marks a word of the title", () => {
    const doc = run(makeDoc(), { type: "toggleHookWord", index: 1, word: "naik" });
    expect(doc.hook_marks).toEqual([user(1)]);
    expect(run(doc, { type: "toggleHookWord", index: 1, word: "naik" }).hook_marks).toEqual([]);
  });

  it("splits a line into words by the language of that line", () => {
    const doc = makeDoc({ subtitles: [line(1, "你好 世界", { source: "translated" })] });
    const ctx = { ...CTX, captionLanguages: { source: "id", target: "zh" } };
    expect(marksOf(run(doc, { type: "toggleLineWord", id: 1, index: 3, word: "界" }, ctx))).toEqual([
      [user(3)],
    ]);
  });
});

describe("line colors", () => {
  it("sets, replaces and removes the color of a line", () => {
    const doc = makeDoc();
    const pink = run(doc, { type: "setLineColor", id: 2, color: "#FF8FC7" });
    expect(pink.subtitles.map((l) => l.color)).toEqual([undefined, "#FF8FC7", undefined]);
    expect(pink.subtitles[1].edited).toBe(false);
    expect(run(pink, { type: "setLineColor", id: 2, color: "#FF8FC7" })).toBe(pink);
    const plain = run(pink, { type: "setLineColor", id: 2, color: null });
    expect("color" in plain.subtitles[1]).toBe(false);
    expect(run(doc, { type: "setLineColor", id: 2, color: null })).toBe(doc);
    expect(run(doc, { type: "setLineColor", id: 99, color: "#FFFFFF" })).toBe(doc);
  });

  it("clears the colors of all lines at once", () => {
    const doc = makeDoc({ subtitles: [line(1, "a", { color: "#FFFFFF" }), line(2, "b")] });
    const cleared = run(doc, { type: "clearLineColors" });
    expect(cleared.subtitles.some((l) => "color" in l)).toBe(false);
    expect(cleared.subtitles[1]).toBe(doc.subtitles[1]);
    expect(run(cleared, { type: "clearLineColors" })).toBe(cleared);
  });
});

describe("suggestKeywords", () => {
  const KEYWORD_MODE: StyleAction = { type: "setStyle", path: ["subtitle", "mode"], value: "keyword" };
  const SUGGESTION = {
    lines: [
      { id: 1, text: "harga beras naik", marks: [1] },
      { id: 2, text: "teks lama", marks: [0] },
      { id: 3, text: "jadi begitu ya", marks: [] },
    ],
    hook_marks: [0],
    hook_text: "Harga naik lagi",
  };

  it("applies the style and the marks together", () => {
    const doc = run(makeDoc(), {
      type: "suggestKeywords", style: KEYWORD_MODE, suggestion: SUGGESTION, scope: "all",
    });
    expect(doc.style).toEqual({ subtitle: { mode: "keyword" } });
    expect(marksOf(doc)).toEqual([[auto(1)], undefined, undefined]);
    expect(doc.hook_marks).toEqual([auto(0)]);
  });

  it("still applies the style without a suggestion", () => {
    const doc = run(makeDoc(), {
      type: "suggestKeywords", style: KEYWORD_MODE, suggestion: null, scope: "all",
    });
    expect(doc.style).toEqual({ subtitle: { mode: "keyword" } });
    expect(hasLineMarks(doc)).toBe(false);
  });

  it("leaves marked lines and a marked title alone", () => {
    const doc = makeDoc({
      hook_marks: [auto(2)],
      subtitles: [line(1, "harga beras naik", { marks: [auto(0)] })],
    });
    expect(run(doc, { type: "suggestKeywords", style: null, suggestion: SUGGESTION, scope: "all" })).toBe(doc);
  });

  it("only marks the title in the title scope", () => {
    const doc = run(makeDoc(), {
      type: "suggestKeywords", style: null, suggestion: SUGGESTION, scope: "hook",
    });
    expect(doc.hook_marks).toEqual([auto(0)]);
    expect(hasLineMarks(doc)).toBe(false);
  });

  it("leaves a title alone that changed since the question", () => {
    const doc = makeDoc({ hook_text: "Sekarang harga naik" });
    const next = run(doc, { type: "suggestKeywords", style: null, suggestion: SUGGESTION, scope: "hook" });
    expect(next).toBe(doc);
  });

  it("drops positions the text does not have", () => {
    const doc = makeDoc();
    const suggestion = { lines: [{ id: 1, text: "harga beras naik", marks: [3] }], hook_marks: [8], hook_text: doc.hook_text };
    expect(run(doc, { type: "suggestKeywords", style: null, suggestion, scope: "all" })).toBe(doc);
  });
});

describe("useAiKeywords", () => {
  const result: AiKeywords = {
    lines: [
      { id: 1, text: "harga beras naik", marks: [1, 2] },
      { id: 2, text: "ibu rumah marah", marks: [] },
      { id: 3, text: "teks sebelum disunting", marks: [0] },
      { id: 4, text: "baris milik pengguna", marks: [0] },
    ],
    hook_marks: [0],
    hook_text: "Harga naik lagi",
  };
  const doc = makeDoc({
    hook_marks: [auto(1)],
    subtitles: [
      line(1, "harga beras naik", { marks: [auto(0)] }),
      line(2, "ibu rumah marah", { marks: [auto(2)] }),
      line(3, "jadi begitu ya", { marks: [auto(1)] }),
      line(4, "baris milik pengguna", { marks: [user(2)] }),
      line(5, "belum diperiksa", { marks: [auto(1)] }),
    ],
  });

  it("replaces automatic marks of the checked lines only", () => {
    const next = run(doc, { type: "useAiKeywords", result });
    expect(marksOf(next)).toEqual([[auto(1), auto(2)], undefined, [auto(1)], [user(2)], [auto(1)]]);
    expect(next.hook_marks).toEqual([auto(0)]);
    expect(next.subtitles[4]).toBe(doc.subtitles[4]);
  });

  it("counts a phrase as one keyword and names the lines it had to skip", () => {
    expect(aiKeywordChanges(doc, result, CTX)).toMatchObject({ words: 2, skipped: 1 });
  });

  it("changes nothing the second time", () => {
    const next = run(doc, { type: "useAiKeywords", result });
    expect(run(next, { type: "useAiKeywords", result })).toBe(next);
    expect(aiKeywordChanges(next, result, CTX).doc).toBe(next);
  });

  it("keeps a title the user marked, and one that was rewritten", () => {
    const own = { ...doc, hook_marks: [user(2)] };
    expect(run(own, { type: "useAiKeywords", result }).hook_marks).toEqual([user(2)]);
    const rewritten = { ...doc, hook_text: "Judul lain sekali" };
    expect(run(rewritten, { type: "useAiKeywords", result }).hook_marks).toEqual([auto(1)]);
  });

  it("finds lines again that only got another number", () => {
    const trimmed = makeDoc({ subtitles: [line(0, "ibu rumah marah"), line(1, "harga beras naik")] });
    const changes = aiKeywordChanges(trimmed, result, CTX);
    expect(marksOf(changes.doc)).toEqual([undefined, [auto(1), auto(2)]]);
    expect(changes.skipped).toBe(2);
  });

  it("does not guess between lines with the same text", () => {
    const twice = { ...result, lines: [{ id: 8, text: "ya", marks: [0] }, { id: 9, text: "ya", marks: [] }] };
    const changes = aiKeywordChanges(makeDoc({ subtitles: [line(1, "ya")] }), twice, CTX);
    expect(marksOf(changes.doc)).toEqual([undefined]);
    expect(changes.skipped).toBe(2);
  });

  it("counts automatic keywords that go without a new one, and choices on lines of the user", () => {
    expect(aiKeywordChanges(doc, result, CTX)).toMatchObject({ cleared: 1, kept: 1 });
  });

  it("does not empty the title when the AI never checked one", () => {
    const untitled = { ...result, hook_text: "", hook_marks: [] };
    expect(run(doc, { type: "useAiKeywords", result: untitled }).hook_marks).toEqual([auto(1)]);
  });
});

describe("marks while the text is edited", () => {
  it("follows the words of an edited line", () => {
    const doc = makeDoc({ subtitles: [line(1, "harga beras naik", { marks: [user(1)] })] });
    const longer = run(doc, { type: "updateLine", id: 1, text: "harga jual beras naik" });
    expect(longer.subtitles[0].marks).toEqual([user(2)]);
    const gone = run(doc, { type: "updateLine", id: 1, text: "harga naik" });
    expect("marks" in gone.subtitles[0]).toBe(false);
  });

  it("follows the words of an edited title", () => {
    const doc = makeDoc({ hook_marks: [user(1)] });
    expect(run(doc, { type: "setHookText", text: "Harga beras naik lagi" }).hook_marks).toEqual([user(2)]);
  });

  it("carries marks through replacing a word everywhere", () => {
    const doc = makeDoc({ subtitles: [line(1, "harga beras naik", { marks: [user(2)] })] });
    const next = run(doc, { type: "replaceAllText", find: "beras", replace: "gula pasir" });
    expect(next.subtitles[0].marks).toEqual([user(3)]);
  });

  it("merges lines of two languages by the words of each", () => {
    const ctx = { ...CTX, captionLanguages: { source: "id", target: "zh" } };
    const doc = makeDoc({
      subtitles: [line(1, "harga naik"), line(2, "你好", { source: "translated", marks: [user(1)] })],
    });
    expect(run(doc, { type: "mergeLine", id: 1 }, ctx).subtitles[0].marks).toEqual([user(2)]);
  });
});
