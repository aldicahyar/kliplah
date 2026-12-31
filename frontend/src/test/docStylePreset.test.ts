import { expect, it } from "vitest";
import type { SubtitleLine } from "../api/clips";
import { DEFAULT_AUDIO } from "../editor/audio/clipAudio";
import { diffDocToPatch, reduceDoc, type DocContext, type EditDoc } from "../editor/doc";

const ONE_WORD = { font_family: "Bebas Neue", subtitle: { size: 150, words_per_line: 1 } };

const CTX: DocContext = {
  duration: 20,
  language: "id",
  boundaries: [],
  hasFacecam: false,
  autoLayout: null,
};

function makeDoc(line: Partial<SubtitleLine> = {}, subtitle: Record<string, unknown> = {}): EditDoc {
  return {
    aspect: "9:16",
    pieces: [{ project_id: "p", start: 0, end: 20 }],
    hook_text: "Hook",
    hook_marks: [],
    effects: [],
    audio: DEFAULT_AUDIO,
    source_label_on: false,
    source_credit_on: false,
    cover: null,
    bumpers: null,
    subtitles: [{ id: 1, start: 0, end: 2, text: "Halo dunia", ...line }],
    overlays: [],
    layout_segments: [],
    style: { font_family: "Anton", subtitle: { size: 104, words_per_line: 4, ...subtitle } },
  };
}

const apply = (doc: EditDoc, ctx = CTX) =>
  reduceDoc(doc, { type: "applyStylePreset", presetStyle: ONE_WORD }, ctx);

it("changes the look and splits long lines in one action", () => {
  const doc = makeDoc();
  const next = apply(doc);
  expect(next.style).toEqual({
    font_family: "Bebas Neue",
    subtitle: { size: 150, words_per_line: 1 },
  });
  expect(next.subtitles.map((l) => l.text)).toEqual(["Halo", "dunia"]);
  const patch = diffDocToPatch(doc, next);
  expect(patch?.style_override).toEqual(next.style);
  expect(patch?.subtitles).toHaveLength(2);
});

it("returns the same doc when the preset is already in place", () => {
  const applied = apply(makeDoc());
  expect(apply(applied)).toBe(applied);
});

it("keeps bilingual lines whole but still changes the look", () => {
  const doc = makeDoc({ text_original: "Hello world" }, { language_mode: "bilingual" });
  const next = apply(doc);
  expect(next.subtitles).toBe(doc.subtitles);
  expect(next.style.font_family).toBe("Bebas Neue");
});

it("reads the language of each line, not of the clip", () => {
  const doc = makeDoc({ source: "whisper", text: "你好 世界" });
  const ctx = { ...CTX, captionLanguages: { source: "zh", target: "id" } };
  expect(apply(doc, ctx).subtitles).toBe(doc.subtitles);
});

it("keeps bilingual lines whole right after a reset to the project style", () => {
  const doc = { ...makeDoc({ text_original: "Hello world" }), style: {} };
  const projectStyle = { subtitle: { language_mode: "bilingual" } };
  expect(apply(doc, { ...CTX, projectStyle }).subtitles).toBe(doc.subtitles);
});

it("a part the user changed is never joined again", () => {
  const split = apply(makeDoc());
  const edited = reduceDoc(split, { type: "updateLine", id: 1, text: "Hai" }, CTX);
  const fourWords = { subtitle: { words_per_line: 4 } };
  const joined = reduceDoc(split, { type: "applyStylePreset", presetStyle: fourWords }, CTX);
  const kept = reduceDoc(edited, { type: "applyStylePreset", presetStyle: fourWords }, CTX);
  expect(joined.subtitles.map((l) => l.text)).toEqual(["Halo dunia"]);
  expect(kept.subtitles.map((l) => l.text)).toEqual(["Hai", "dunia"]);
});
