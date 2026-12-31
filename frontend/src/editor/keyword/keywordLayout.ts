import textBoxTable from "../../../../shared/text_box.json";
import { captionMaxWidth, type OutputCanvas } from "../canvas";
import { balanceRows, lineHeight, textWidth } from "../captionLayout";
import { baselineOffset, secondFont, type PlacedWord, type WordFont } from "../emphasis";
import type { BoxRect } from "../textBox";

/**
 * Where the words of a line with marked words go. Same numbers as backend/app/pipeline/keyword_layout.py
 * (shared/keyword_layout_cases.json).
 */

const MIN_WORD_SCALE = 0.1;
/** Two equally wide rows may differ in the last bits; the backend uses the same tolerance in the same places. */
const WIDTH_TOLERANCE_PX = 1e-6;

/** Text settings of the line; `scale` and `highlightFamily` apply to marked words only. */
export interface KeywordLook {
  family: string;
  size: number;
  scale: number;
  highlightFamily: string | null;
  glue: string;
  anchor: string;
  offsetY: number;
}

/** One screen row; `first` is the position of its first word in the whole line. */
export interface KeywordRow {
  words: PlacedWord[];
  first: number;
  top: number;
  height: number;
  baseline: number;
  width: number;
}

/** A word measured at its final scale, before it has a place. */
interface MeasuredWord {
  text: string;
  width: number;
  scale: number;
  font: WordFont | null;
}

function sum(numbers: number[]): number {
  return numbers.reduce((total, n) => total + n, 0);
}

function measureWord(text: string, marked: boolean, look: KeywordLook, maxWidth: number): MeasuredWord {
  if (!marked) return { text, width: textWidth(text, look.family, look.size), scale: 1, font: null };
  const font = secondFont(text, look.family, look.size, look.highlightFamily);
  const baseWidth = textWidth(text, font?.family ?? look.family, font?.size ?? look.size);
  let { scale } = look;
  if (baseWidth > 0) {
    // Whole percents, because the renderer writes the scale as an integer percentage.
    const fitting = Math.floor((100 * maxWidth) / baseWidth) / 100;
    scale = Math.max(MIN_WORD_SCALE, Math.min(scale, fitting));
  }
  return { text, width: baseWidth * scale, scale, font };
}

function gapBefore(row: MeasuredWord[], i: number, glueWidth: number): number {
  return i === 0 ? 0 : glueWidth * Math.min(row[i - 1].scale, row[i].scale);
}

function rowWidth(row: MeasuredWord[], glueWidth: number): number {
  return sum(row.map((word) => word.width)) + sum(row.map((_, i) => gapBefore(row, i, glueWidth)));
}

function greedyRows(words: MeasuredWord[], glueWidth: number, maxWidth: number): MeasuredWord[][] {
  const rows: MeasuredWord[][] = [];
  for (const word of words) {
    const last = rows[rows.length - 1];
    if (last && rowWidth([...last, word], glueWidth) <= maxWidth + WIDTH_TOLERANCE_PX) last.push(word);
    else rows.push([word]);
  }
  return rows;
}

function canMoveDown(
  upper: MeasuredWord[],
  lower: MeasuredWord[],
  glueWidth: number,
  maxWidth: number,
): boolean {
  const lowerWidth = rowWidth([upper[upper.length - 1], ...lower], glueWidth);
  const upperWidth = rowWidth(upper.slice(0, -1), glueWidth);
  return lowerWidth <= upperWidth + WIDTH_TOLERANCE_PX && lowerWidth <= maxWidth + WIDTH_TOLERANCE_PX;
}

/** Family and size a word is drawn at, scale included. */
function finalFont(word: MeasuredWord, look: KeywordLook): WordFont {
  return word.font
    ? { family: word.font.family, size: word.font.size * word.scale }
    : { family: look.family, size: look.size * word.scale };
}

/** How far `row` reaches above and below its baseline; the main font always counts. */
function rowExtent(row: MeasuredWord[], look: KeywordLook): { ascent: number; descent: number } {
  const fonts = [{ family: look.family, size: look.size }, ...row.map((word) => finalFont(word, look))];
  const extents = fonts.map(({ family, size }) => {
    const half = lineHeight(family, size) / 2;
    const offset = baselineOffset(family) * size;
    return { above: half + offset, below: half - offset };
  });
  return {
    ascent: Math.max(...extents.map((e) => e.above)),
    descent: Math.max(...extents.map((e) => e.below)),
  };
}

function stackTop(totalHeight: number, look: KeywordLook, canvas: OutputCanvas): number {
  if (look.anchor === "top") return look.offsetY;
  if (look.anchor === "bottom") return canvas.height - look.offsetY - totalHeight;
  return canvas.height / 2 + look.offsetY - totalHeight / 2;
}

function placeWords(
  row: MeasuredWord[],
  rowLeft: number,
  baseline: number,
  glueWidth: number,
  look: KeywordLook,
): PlacedWord[] {
  let left = rowLeft;
  return row.map((word, i) => {
    left += gapBefore(row, i, glueWidth);
    const { family, size } = finalFont(word, look);
    const placed = { ...word, cx: left + word.width / 2, cy: baseline - baselineOffset(family) * size };
    left += word.width;
    return placed;
  });
}

/** Break `tokens` into screen rows and place every word; `marks` are the positions of the marked words. */
export function keywordLayout(
  tokens: string[],
  marks: number[],
  look: KeywordLook,
  canvas: OutputCanvas,
): KeywordRow[] {
  const marked = new Set(marks);
  const maxWidth = captionMaxWidth(canvas);
  const glueWidth = textWidth(look.glue, look.family, look.size);
  const words = tokens.map((token, i) => measureWord(token, marked.has(i), look, maxWidth));
  const rows = balanceRows(greedyRows(words, glueWidth, maxWidth), (upper, lower) =>
    canMoveDown(upper, lower, glueWidth, maxWidth),
  );
  const extents = rows.map((row) => rowExtent(row, look));
  let top = stackTop(sum(extents.map((e) => e.ascent + e.descent)), look, canvas);
  let first = 0;
  return rows.map((row, r) => {
    const { ascent, descent } = extents[r];
    const width = rowWidth(row, glueWidth);
    const height = ascent + descent;
    const baseline = top + ascent;
    const placed = placeWords(row, canvas.width / 2 - width / 2, baseline, glueWidth, look);
    const out = { words: placed, first, top, height, baseline, width };
    first += row.length;
    top += height;
    return out;
  });
}

/** One box per screen row that holds a part of `phrase`, as tall as the largest word of that part. */
export function phraseRects(
  rows: KeywordRow[],
  [start, end]: [number, number],
  look: KeywordLook,
  padding: number,
): BoxRect[] {
  const padV = Math.round(padding * textBoxTable.pad_v_ratio);
  return rows.flatMap((row) => {
    const words = row.words.slice(Math.max(0, start - row.first), Math.max(0, end - row.first));
    if (words.length === 0) return [];
    // Only this row's words count, and the main font sets height and middle, so boxes do not jump between fonts.
    const size = look.size * Math.max(...words.map((word) => word.scale));
    const h = lineHeight(look.family, size) + 2 * padV;
    const last = words[words.length - 1];
    const x = words[0].cx - words[0].width / 2 - padding;
    const right = last.cx + last.width / 2 + padding;
    return [{ x, y: row.baseline - baselineOffset(look.family) * size - h / 2, w: right - x, h }];
  });
}
