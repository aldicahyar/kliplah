import type { components } from "../../api/schema";
import { tokenizeSubtitle } from "../../lib/subtitleTokens";

/**
 * Which words of a line or a title stand out. A mark is a position in `tokenizeSubtitle(text, language)`.
 * Same rules as backend/app/domain/text_marks.py (shared/text_mark_cases.json).
 */
export type TextMark = components["schemas"]["TextMark"];

const NOT_IN_WORDS = /[^\p{L}\p{M}\p{N}]/gu;

/** A word without case and punctuation; a word of punctuation only stays as it is. */
function wordKey(word: string): string {
  return word.toLowerCase().replace(NOT_IN_WORDS, "") || word;
}

/** Old position -> new position of the words in the longest common subsequence. */
function pairedWords(oldWords: string[], newWords: string[]): Map<number, number> {
  const lengths = Array.from({ length: oldWords.length + 1 }, () =>
    new Array<number>(newWords.length + 1).fill(0),
  );
  for (let i = oldWords.length - 1; i >= 0; i -= 1) {
    for (let j = newWords.length - 1; j >= 0; j -= 1) {
      lengths[i][j] =
        oldWords[i] === newWords[j]
          ? 1 + lengths[i + 1][j + 1]
          : Math.max(lengths[i + 1][j], lengths[i][j + 1]);
    }
  }
  const pairs = new Map<number, number>();
  let i = 0;
  let j = 0;
  while (i < oldWords.length && j < newWords.length) {
    if (oldWords[i] === newWords[j]) {
      pairs.set(i, j);
      i += 1;
      j += 1;
    } else if (lengths[i + 1][j] >= lengths[i][j + 1]) {
      i += 1;
    } else {
      j += 1;
    }
  }
  return pairs;
}

/** Marks for `newText`: same positions while the word count stays, otherwise they follow the kept words. */
export function carryMarks(
  oldText: string,
  newText: string,
  marks: TextMark[],
  language: string | null,
): TextMark[] {
  if (marks.length === 0 || oldText === newText) return marks;
  const oldWords = tokenizeSubtitle(oldText, language);
  const newWords = tokenizeSubtitle(newText, language);
  if (oldWords.length === newWords.length) return marks.filter((mark) => mark.i < newWords.length);
  const pairs = pairedWords(oldWords.map(wordKey), newWords.map(wordKey));
  return marks.flatMap((mark) => {
    const at = pairs.get(mark.i);
    return at === undefined ? [] : [{ ...mark, i: at }];
  });
}

/** Mark or unmark one word. Whoever touches a line owns all its marks, so no suggestion replaces them. */
export function toggleMark(marks: TextMark[], index: number): TextMark[] {
  const others = marks.filter((mark) => mark.i !== index).map((mark) => mark.i);
  const positions = others.length === marks.length ? [...others, index] : others;
  return positions.sort((a, b) => a - b).map((i) => ({ i, by: "user" }));
}

/** Range of every word in `text`, counted in letters without its spaces. */
function wordSpans(text: string, language: string | null): [number, number][] {
  let at = 0;
  return tokenizeSubtitle(text, language).map((word) => {
    const start = at;
    at += Array.from(word).length;
    return [start, at];
  });
}

/** Join ranges that touch; they have to be in order. */
function joinTouching(ranges: [number, number][]): [number, number][] {
  const joined: [number, number][] = [];
  for (const [start, end] of ranges) {
    const last = joined[joined.length - 1];
    if (last && last[1] === start) last[1] = end;
    else joined.push([start, end]);
  }
  return joined;
}

/** Ranges of the marked words in the letters of `text` without its spaces; neighbours form one range. */
export function markCharRanges(
  text: string,
  marks: number[],
  language: string | null,
): [number, number][] {
  const spans = wordSpans(text, language);
  const marked = [...marks].sort((a, b) => a - b).filter((i) => i < spans.length);
  return joinTouching(marked.map((i) => spans[i]));
}

/** Neighbouring marked positions as `[start, end)` phrases. */
export function phrasesOf(marks: number[]): [number, number][] {
  return joinTouching([...new Set(marks)].sort((a, b) => a - b).map((i) => [i, i + 1]));
}

/** The same letters marked when `text` is split into words by another language. */
export function remarkForLanguage(
  text: string,
  marks: TextMark[],
  oldLanguage: string | null,
  newLanguage: string | null,
): TextMark[] {
  const oldSpans = wordSpans(text, oldLanguage);
  return wordSpans(text, newLanguage).flatMap(([start, end], i): TextMark[] => {
    const makers = marks.filter((mark) => {
      const span = oldSpans[mark.i];
      return span !== undefined && span[0] < end && span[1] > start;
    });
    if (makers.length === 0) return [];
    return [{ i, by: makers.some((mark) => mark.by === "user") ? "user" : "auto" }];
  });
}

/** `line` with these marks; without any, the key is removed so that an untouched line stays as it was. */
export function withMarks<T extends { marks?: TextMark[] }>(line: T, marks: TextMark[]): T {
  const next = { ...line };
  if (marks.length > 0) next.marks = marks;
  else delete next.marks;
  return next;
}
