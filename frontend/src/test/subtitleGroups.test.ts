import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { SubtitleLine } from "../api/clips";
import { groupLines, joinGroup, resplitLines } from "../editor/subtitleGroups";

const CASES: Array<{ name: string; lines: SubtitleLine[]; joined: unknown[] }> = JSON.parse(
  readFileSync(resolve(process.cwd(), "../shared/subtitle_group_cases.json"), "utf-8"),
);

function timedLine(id: number, start: number, text: string, extra: Partial<SubtitleLine> = {}): SubtitleLine {
  const words = text.split(" ").map((w, i) => ({ w, start: start + i, end: start + i + 0.9 }));
  return { id, start, end: start + words.length, text, words, ...extra };
}

const ID_TARGET = { languageOf: () => "id", languageMode: "target" };

describe("resplitLines", () => {
  it("cuts from the left at the spoken word times and gives new lines unique ids", () => {
    const result = resplitLines(
      [timedLine(4, 0, "a b c d e"), timedLine(7, 10, "f g")],
      3,
      ID_TARGET,
    );
    expect(result.map((l) => [l.id, l.text, l.start, l.end])).toEqual([
      [4, "a b c", 0, 3],
      [8, "d e", 3, 5],
      [7, "f g", 10, 12],
    ]);
    expect(result[1].words?.map((w) => w.w)).toEqual(["d", "e"]);
  });

  it("one word per line keeps the line's own animation on every part", () => {
    const animation = { mode: "active", type: "wiggle" } as const;
    const result = resplitLines([timedLine(1, 0, "a b c", { animation })], 1, ID_TARGET);
    expect(result.map((l) => l.id)).toEqual([1, 2, 3]);
    expect(result.every((l) => l.animation === animation)).toBe(true);
  });

  it("returns the same array when no line is too long", () => {
    const lines = [timedLine(1, 0, "a b c")];
    expect(resplitLines(lines, 3, ID_TARGET)).toBe(lines);
  });

  it("leaves languages without spaces alone", () => {
    const lines = [timedLine(1, 0, "你好世界")];
    expect(resplitLines(lines, 1, { languageOf: () => "zh", languageMode: "target" })).toBe(lines);
  });

  it.each(["bilingual", "original"])("keeps a line with its original text whole in %s mode", (languageMode) => {
    const lines = [timedLine(1, 0, "a b c", { text_original: "x y z" })];
    expect(resplitLines(lines, 1, { languageOf: () => "id", languageMode })).toBe(lines);
    expect(resplitLines(lines, 1, ID_TARGET)).toHaveLength(3);
  });

  it.each([
    ["trimmed at the end", 0, 1, [0, 1, 2, 3]],
    ["trimmed at the start", 2.5, 4, [0, 1, 2, 3]],
    ["with words starting together", 0, 4, [0, 1, 1, 3]],
  ])("a line %s is split inside its own bounds", (_name, start, end, starts) => {
    const texts = ["a", "b", "c", "d"];
    const words = texts.map((w, i) => ({ w, start: starts[i], end: starts[i] + 0.9 }));
    const line: SubtitleLine = { id: 1, start, end, text: "a b c d", words };
    const result = resplitLines([line], 1, ID_TARGET);
    expect(result.map((l) => l.text)).toEqual(texts);
    expect(result[0].start).toBe(start);
    expect(result[3].end).toBe(end);
    result.forEach((l, i) => {
      expect(l.end - l.start).toBeGreaterThan(0.099);
      if (i > 0) expect(l.start).toBe(result[i - 1].end);
    });
  });

  it("splits a line without word times in order, every part with a duration", () => {
    const line: SubtitleLine = { id: 1, start: 2, end: 5, text: "satu dua tiga empat" };
    const result = resplitLines([line], 1, ID_TARGET);
    expect(result.map((l) => l.text)).toEqual(["satu", "dua", "tiga", "empat"]);
    expect(result[0].start).toBe(2);
    expect(result[3].end).toBe(5);
    result.forEach((l, i) => {
      expect(l.end).toBeGreaterThan(l.start);
      if (i > 0) expect(l.start).toBe(result[i - 1].end);
    });
  });

  it("gives a word spoken for 20 ms a visible line and keeps the other times", () => {
    const words = [
      { w: "a", start: 0, end: 1 },
      { w: "dua", start: 1, end: 1.02 },
      { w: "c", start: 1.02, end: 2 },
    ];
    const result = resplitLines([{ id: 1, start: 0, end: 2, text: "a dua c", words }], 1, ID_TARGET);
    expect(result.map((l) => [l.start, l.end])).toEqual([
      [0, 1],
      [1, 1.1],
      [1.1, 2],
    ]);
    expect(result[1].words).toEqual([{ w: "dua", start: 1, end: 1.1 }]);
  });

  it("joins the parts of an earlier preset before cutting again", () => {
    const line = timedLine(1, 0, "a b c d", { edited: false });
    const single = resplitLines([line, timedLine(2, 5, "e")], 1, ID_TARGET);
    expect(single).toHaveLength(5);
    const triple = resplitLines(single, 3, ID_TARGET);
    expect(triple.map((l) => [l.id, l.text, l.start, l.end, l.edited ?? false])).toEqual([
      [1, "a b c", 0, 3, false],
      [single[1].id, "d", 3, 4, false],
      [2, "e", 5, 6, false],
    ]);
    const whole = resplitLines(triple, 4, ID_TARGET);
    expect(whole).toHaveLength(2);
    expect(whole[0]).toMatchObject({ id: 1, text: "a b c d", split_group: null });
    expect(resplitLines(triple, 3, ID_TARGET)).toBe(triple);
  });

  it("keeps the marks on their words when a preset cuts the lines and another joins them", () => {
    const marks = [{ i: 1, by: "auto" } as const, { i: 3, by: "user" } as const];
    const line = timedLine(1, 0, "a b c d", { marks });
    const three = resplitLines([line], 3, ID_TARGET);
    expect(three.map((l) => l.marks)).toEqual([[{ i: 1, by: "auto" }], [{ i: 0, by: "user" }]]);
    expect(resplitLines(three, 4, ID_TARGET)[0].marks).toEqual(marks);
    const two = resplitLines([timedLine(1, 0, "a b c d", { marks: [marks[0]] })], 2, ID_TARGET);
    expect(two.map((l) => "marks" in l)).toEqual([true, false]);
  });

  it("parts with their own color stay parts of one line, however they are cut", () => {
    const parts = resplitLines([timedLine(1, 0, "a b c d")], 2, ID_TARGET);
    const colored = [parts[0], { ...parts[1], color: "#FF8FC7" }];
    const group = parts[0].split_group;
    const single = resplitLines(colored, 1, ID_TARGET);
    expect(single.map((l) => [l.text, l.color, l.split_group])).toEqual([
      ["a", undefined, group],
      ["b", undefined, group],
      ["c", "#FF8FC7", group],
      ["d", "#FF8FC7", group],
    ]);
    const wide = resplitLines(single, 4, ID_TARGET);
    expect(wide.map((l) => [l.text, l.split_group])).toEqual([["a b", group], ["c d", group]]);
    const cleared = wide.map((l) => ({ ...l, color: undefined }));
    expect(resplitLines(cleared, 4, ID_TARGET)).toMatchObject([{ text: "a b c d", split_group: null }]);
  });

  it("puts bilingual parts back into one line", () => {
    const single = resplitLines([timedLine(1, 0, "a b", { text_original: "x y" })], 1, ID_TARGET);
    const whole = resplitLines(single, 1, { languageOf: () => "id", languageMode: "bilingual" });
    expect(whole).toMatchObject([{ text: "a b", text_original: "x y" }]);
  });
});

describe("groupLines and joinGroup", () => {
  it.each(CASES)("$name", ({ lines, joined }) => {
    const result = groupLines(lines).map((group) => {
      const { start, end, text, text_original, edited } = joinGroup(group);
      return { ids: group.map((l) => l.id), start, end, text, text_original, edited };
    });
    expect(result).toEqual(joined);
  });
});
