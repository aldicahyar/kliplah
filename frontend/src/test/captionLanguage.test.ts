import { describe, expect, it } from "vitest";
import casesData from "../../../shared/caption_language_cases.json";
import type { SubtitleLine } from "../api/clips";
import { DEFAULT_AUDIO } from "../editor/audio/clipAudio";
import { type CaptionLanguages, shownLanguage, textLanguage } from "../editor/captionLanguage";
import { effectiveWords, normalizeLine } from "../editor/captionLayout";
import { type DocContext, type EditDoc, reduceDoc } from "../editor/doc";

describe("editor/captionLanguage (shared/caption_language_cases.json)", () => {
  for (const c of casesData.line_cases) {
    it(c.name, () => {
      const languages: CaptionLanguages = { source: c.source, target: c.target };
      const line = { id: 1, start: 0, end: 1, ...c.line } as SubtitleLine;
      const languageMode = c.mode;

      expect(textLanguage(line, languages)).toBe(c.text_language);
      const language = shownLanguage(line, languageMode, languages);
      expect(language).toBe(c.shown_language);

      const norm = normalizeLine(line, { uppercase: false, languageMode, language });
      expect(effectiveWords(norm, language).map((w) => w.text)).toEqual(c.shown_tokens);
    });
  }
});

describe("splitting and merging lines of a project spoken in Japanese", () => {
  const TRANSLATED: SubtitleLine[] = [
    { id: 1, start: 0, end: 1.5, text: "Rahasia sukses besar", source: "translated", words: [] },
    { id: 2, start: 1.5, end: 3, text: "untuk semua", source: "translated", words: [] },
  ];
  const UNTRANSLATED: SubtitleLine[] = [
    { id: 1, start: 0, end: 1.5, text: "成功の", source: "whisper", words: [] },
    { id: 2, start: 1.5, end: 3, text: "秘密", source: "whisper", words: [] },
  ];
  const ctx: DocContext = {
    duration: 3,
    language: "id",
    captionLanguages: { source: "ja", target: "id" },
    boundaries: [],
    hasFacecam: false,
    autoLayout: null,
  };

  function docWith(subtitles: SubtitleLine[]): EditDoc {
    return {
      aspect: "9:16",
      hook_text: "",
      hook_marks: [],
      pieces: [],
      subtitles,
      overlays: [],
      layout_segments: [],
      effects: [],
      audio: DEFAULT_AUDIO,
      source_label_on: false,
      source_credit_on: false,
      cover: null,
      bumpers: null,
      style: { subtitle: { language_mode: "original" } },
    };
  }
  const texts = (doc: EditDoc) => doc.subtitles.map((l) => l.text);

  it("splits a translated line between words, not inside one", () => {
    const next = reduceDoc(docWith(TRANSLATED), { type: "splitLineAt", id: 1, t: 0.4 }, ctx);
    expect(texts(next)).toEqual(["Rahasia", "sukses besar", "untuk semua"]);
  });

  it("merges translated lines with a space", () => {
    const next = reduceDoc(docWith(TRANSLATED), { type: "mergeLine", id: 1 }, ctx);
    expect(texts(next)).toEqual(["Rahasia sukses besar untuk semua"]);
  });

  it("keeps untranslated Japanese lines without spaces", () => {
    const split = reduceDoc(docWith(UNTRANSLATED), { type: "splitLineAt", id: 1, t: 0.5 }, ctx);
    expect(texts(split)).toEqual(["成", "功の", "秘密"]);
    const merged = reduceDoc(docWith(UNTRANSLATED), { type: "mergeLine", id: 1 }, ctx);
    expect(texts(merged)).toEqual(["成功の秘密"]);
  });
});
