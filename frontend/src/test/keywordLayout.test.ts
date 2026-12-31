import { describe, expect, it } from "vitest";
import casesFile from "../../../shared/keyword_layout_cases.json";
import { canvasFor } from "../editor/canvas";
import { keywordLayout, phraseRects } from "../editor/keyword/keywordLayout";
import { phrasesOf } from "../editor/keyword/textMarks";

describe("keywordLayout matches the video", () => {
  it.each(casesFile.cases.map((c) => [c.name, c] as const))("%s", (_name, c) => {
    const look = {
      family: c.look.family,
      size: c.look.size,
      scale: c.look.scale,
      highlightFamily: c.look.highlight_family,
      glue: c.look.glue,
      anchor: c.look.anchor,
      offsetY: c.look.offset_y,
    };
    const canvas = canvasFor(c.aspect);
    expect([canvas.width, canvas.height]).toEqual([c.canvas.width, c.canvas.height]);
    const rows = keywordLayout(c.tokens, c.marks, look, canvas);

    expect(rows.map((row) => [row.first, row.words.map((w) => w.text)])).toEqual(
      c.expected.rows.map((row) => [row.first, row.words.map((w) => w.text)]),
    );
    rows.forEach((row, r) => {
      const want = c.expected.rows[r];
      for (const key of ["top", "height", "baseline", "width"] as const) {
        expect(Math.abs(row[key] - want[key])).toBeLessThan(0.01);
      }
      row.words.forEach((word, i) => {
        for (const key of ["cx", "cy", "width", "scale"] as const) {
          expect(Math.abs(word[key] - want.words[i][key])).toBeLessThan(0.01);
        }
        expect(word.font).toEqual(want.words[i].font);
      });
    });

    expect(phrasesOf(c.marks)).toEqual(c.expected.phrase_rects.map((p) => p.phrase));
    for (const { phrase, rects: want } of c.expected.phrase_rects) {
      const rects = phraseRects(rows, [phrase[0], phrase[1]], look, c.padding);
      expect(rects).toHaveLength(want.length);
      rects.forEach((rect, i) => {
        for (const key of ["x", "y", "w", "h"] as const) {
          expect(Math.abs(rect[key] - want[i][key])).toBeLessThan(0.01);
        }
      });
    }
  });
});
