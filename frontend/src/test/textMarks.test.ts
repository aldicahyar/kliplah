import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  carryMarks,
  markCharRanges,
  phrasesOf,
  remarkForLanguage,
  toggleMark,
  withMarks,
  type TextMark,
} from "../editor/keyword/textMarks";

interface MarkCases {
  carry: { name: string; old: string; new: string; language: string | null; marks: TextMark[]; expected: TextMark[] }[];
  ranges: { name: string; text: string; language: string | null; marks: number[]; expected: [number, number][] }[];
}

const CASES: MarkCases = JSON.parse(
  readFileSync(resolve(process.cwd(), "../shared/text_mark_cases.json"), "utf-8"),
);

describe("text marks", () => {
  it.each(CASES.carry)("carry: $name", (c) => {
    expect(carryMarks(c.old, c.new, c.marks, c.language)).toEqual(c.expected);
  });

  it.each(CASES.ranges)("ranges: $name", (c) => {
    expect(markCharRanges(c.text, c.marks, c.language)).toEqual(c.expected);
  });

  it("counts characters outside the basic plane as one letter", () => {
    expect(markCharRanges("🎉🎉 dua", [1], "id")).toEqual([[2, 5]]);
  });

  it("toggling a word makes every mark of the line the user's", () => {
    expect(toggleMark([{ i: 2, by: "auto" }], 0)).toEqual([
      { i: 0, by: "user" },
      { i: 2, by: "user" },
    ]);
    expect(toggleMark([{ i: 0, by: "auto" }, { i: 2, by: "auto" }], 2)).toEqual([{ i: 0, by: "user" }]);
  });

  it("neighbouring words form one phrase", () => {
    expect(phrasesOf([4, 1, 2, 2])).toEqual([[1, 3], [4, 5]]);
  });

  it("a line without marks has no marks key", () => {
    const line = { id: 1, marks: [{ i: 0, by: "user" } as const] };
    expect(withMarks(line, [])).toEqual({ id: 1 });
    expect("marks" in withMarks(line, [])).toBe(false);
  });

  it("the same letters stay marked in a language without spaces", () => {
    expect(remarkForLanguage("東京 都", [{ i: 1, by: "user" }], "ja", "id")).toEqual([{ i: 0, by: "user" }]);
    expect(remarkForLanguage("東京 都", [{ i: 0, by: "auto" }], "id", "ja")).toEqual([
      { i: 0, by: "auto" },
      { i: 1, by: "auto" },
    ]);
  });
});
