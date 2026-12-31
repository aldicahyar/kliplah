import { markCharRanges, type TextMark } from "./textMarks";

/** The part of a title in the second color, as ranges in its letters without the spaces. */
export interface MarkedRanges {
  color: string;
  ranges: [number, number][];
}

/** Null when the whole title keeps one color. Wrapping only moves spaces, so the ranges also fit the wrapped title. */
export function titleMarks(
  title: string,
  marks: TextMark[],
  color: string | null,
  language: string | null,
): MarkedRanges | null {
  if (color === null || marks.length === 0) return null;
  const ranges = markCharRanges(title, marks.map((mark) => mark.i), language);
  return ranges.length > 0 ? { color, ranges } : null;
}
