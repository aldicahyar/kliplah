import { describe, expect, it } from "vitest";
import balanceCasesData from "../../../shared/balance_wrap_cases.json";
import casesData from "../../../shared/caption_layout_cases.json";
import type { SubtitleLine } from "../api/clips";
import {
  balanceBreakLines,
  breakLines,
  effectiveWords,
  lineHeight,
  normalizeLine,
  textWidth,
} from "../editor/captionLayout";

describe("editor/captionLayout (shared/caption_layout_cases.json)", () => {
  for (const c of casesData.layout_cases) {
    it(`layout: ${c.name}`, () => {
      const breaks = breakLines(c.words, c.family, c.size, c.max_width, c.glue);
      expect(breaks).toEqual(c.expected_breaks);
      const widths = breaks.map((row) =>
        Number(
          textWidth(
            row.map((i) => c.words[i]).join(c.glue),
            c.family,
            c.size,
          ).toFixed(2),
        ),
      );
      widths.forEach((w, idx) => {
        expect(w).toBeCloseTo(c.expected_widths[idx], 2);
      });
    });
  }

  for (const c of casesData.effective_words_cases) {
    it(`effectiveWords: ${c.name}`, () => {
      const norm = normalizeLine(c.line as SubtitleLine, {
        uppercase: false,
        languageMode: "target",
        language: c.language,
      });
      const got = effectiveWords(norm, c.language);
        expect(
        got.map((w) => ({
          text: w.text,
          start: Number(w.start.toFixed(4)),
          end: Number(w.end.toFixed(4)),
        })),
      ).toEqual(c.expected);
    });
  }

  for (const c of casesData.line_height_cases) {
    it(`lineHeight: ${c.name}`, () => {
      expect(Number(lineHeight(c.family, c.size).toFixed(3))).toBe(c.expected);
    });
  }

  for (const c of balanceCasesData.cases) {
    it(`balanceBreakLines: ${c.name}`, () => {
      expect(
        balanceBreakLines(c.tokens, c.family, c.size, c.max_width, c.glue),
      ).toEqual(c.expected_rows);
    });
  }
});

describe("normalizeLine matches _m1_line rules", () => {
  const baseLine: SubtitleLine = {
    id: 1,
    start: 0.2,
    end: 1.4,
    text: "halo dunia",
    text_original: "hello world",
    source: "whisper",
    edited: false,
    words: [
      { w: "halo", start: 0.2, end: 0.8, approx: false },
      { w: "dunia", start: 0.8, end: 1.4, approx: false },
    ],
  };

  it("drops words for translated source", () => {
    const norm = normalizeLine(
      { ...baseLine, source: "translated" },
      { uppercase: false, languageMode: "target", language: "id" },
    );
    expect(norm.words).toEqual([]);
  });

  it("drops words when any word is approx", () => {
    const norm = normalizeLine(
      {
        ...baseLine,
        words: [
          { w: "halo", start: 0.2, end: 0.8, approx: false },
          { w: "dunia", start: 0.8, end: 1.4, approx: true },
        ],
      },
      { uppercase: false, languageMode: "target", language: "id" },
    );
    expect(norm.words).toEqual([]);
  });

  it("drops words and sets original for bilingual mode, swaps text for original mode", () => {
    const bi = normalizeLine(baseLine, {
      uppercase: true,
      languageMode: "bilingual",
      language: "id",
    });
    expect(bi.text).toBe("HALO DUNIA");
    expect(bi.original).toBe("HELLO WORLD");
    expect(bi.words).toEqual([]);

    const orig = normalizeLine(baseLine, {
      uppercase: false,
      languageMode: "original",
      language: "id",
    });
    expect(orig.text).toBe("hello world");
    expect(orig.original).toBeNull();
    expect(orig.words).toEqual([]);
  });

  it("clears edited flag when words match text, keeps edited when stale", () => {
    const synced = normalizeLine(
      { ...baseLine, edited: true },
      { uppercase: false, languageMode: "target", language: "id" },
    );
    expect(synced.edited).toBe(false);

    const stale = normalizeLine(
      { ...baseLine, text: "halo dunia baru", edited: true },
      { uppercase: false, languageMode: "target", language: "id" },
    );
    expect(stale.edited).toBe(true);
  });
});
