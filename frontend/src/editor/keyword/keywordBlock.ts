import textBoxTable from "../../../../shared/text_box.json";
import type { SubtitleLine } from "../../api/clips";
import { sanitizeAssText } from "../../lib/assText";
import type { PreviewBoxStyle } from "../../lib/clipPreview";
import type { CaptionLanguageMode } from "../captionLanguage";
import type { OutputCanvas } from "../canvas";
import { glueForLanguage, normalizeLine, tokenizeText, type NormalizedLine } from "../captionLayout";
import { originalRows, textBoxRects, unionBounds, type BoxRect, type OriginalRows } from "../textBox";
import type { Keyword } from "./captionLook";
import { keywordLayout, phraseRects, type KeywordLook, type KeywordRow } from "./keywordLayout";
import { phrasesOf } from "./textMarks";

export interface KeywordTextStyle {
  fontFamily: string;
  size: number;
  uppercase: boolean;
  languageMode: CaptionLanguageMode;
}

/** A line with its words placed; every number is in canvas px. Mirrors `_Caption` in ass_keyword.py. */
export interface KeywordBlock {
  line: NormalizedLine;
  look: KeywordLook;
  rows: KeywordRow[];
  marks: number[];
  /** Rows of the original text, directly above the first screen row. */
  original: OriginalRows;
  /** Top of the whole text, the original included. */
  top: number;
}

export function keywordBlock(
  line: SubtitleLine,
  style: KeywordTextStyle,
  keyword: Keyword,
  language: string | null,
  position: { anchor: string; offsetY: number },
  canvas: OutputCanvas,
): KeywordBlock {
  const { fontFamily, size, uppercase, languageMode } = style;
  const normalized = normalizeLine(line, { uppercase, languageMode, language });
  const tokens = tokenizeText(normalized.text, language).map(sanitizeAssText);
  const marks = keyword.marks.filter((i) => i < tokens.length);
  const look: KeywordLook = {
    family: fontFamily,
    size,
    scale: keyword.scale,
    highlightFamily: keyword.font,
    glue: glueForLanguage(language),
    anchor: position.anchor,
    offsetY: position.offsetY,
  };
  // A word whose letters were all removed must not make its row taller.
  const rows = keywordLayout(tokens, marks.filter((i) => tokens[i]), look, canvas);
  const original = originalRows(normalized.original, fontFamily, size, canvas);
  const top = (rows[0]?.top ?? 0) - original.rows.length * original.lineHeightPx;
  return { line: normalized, look, rows, marks, original, top };
}

/** Background of the whole line, as wide and tall as its screen rows; empty when it is off. */
export function keywordLineBoxRects(block: KeywordBlock, box: PreviewBoxStyle, canvas: OutputCanvas): BoxRect[] {
  if (!box.enabled) return [];
  const { look, original, rows } = block;
  const padV = Math.round(box.padding * textBoxTable.pad_v_ratio);
  const originals = original.rows.map((text, i) => ({
    text,
    size: original.size,
    centerY: block.top + (i + 0.5) * original.lineHeightPx,
  }));
  const rects = [
    ...textBoxRects(originals, look.family, box.padding, "text", undefined, canvas),
    ...rows.map((row) => ({
      x: canvas.width / 2 - row.width / 2 - box.padding,
      y: row.top - padV,
      w: row.width + 2 * box.padding,
      h: row.height + 2 * padV,
    })),
  ];
  if (rects.length === 0 || box.width !== "full") return rects;
  const { y, h } = unionBounds(rects);
  return [{ x: 0, y, w: canvas.width, h }];
}

export interface KeywordPhrase {
  /** Position of its first word; the box appears together with that word. */
  first: number;
  color: string;
  rects: BoxRect[];
}

/** Boxes behind the keywords. A phrase without letters gets none, but still takes its turn in the colors. */
export function keywordPhraseBoxes(block: KeywordBlock, keyword: Keyword): KeywordPhrase[] {
  const { box, before } = keyword;
  if (!box.enabled) return [];
  const words = block.rows.flatMap((row) => row.words);
  const colors = box.colors.length > 0 ? box.colors : [box.color];
  return phrasesOf(block.marks).flatMap((phrase, n) => {
    if (!words.slice(...phrase).some((word) => word.text)) return [];
    const rects = phraseRects(block.rows, phrase, block.look, box.padding);
    return [{ first: phrase[0], color: colors[(before + n) % colors.length], rects }];
  });
}

/** A word timed at the very end of its line still shows for about three frames. */
const MIN_SHOWN_S = 0.1;

/**
 * When each of the `count` words appears. Times of another text, or outside the line altogether, are
 * replaced by an even spread. Mirrors `_word_starts` in ass_keyword.py.
 */
export function keywordWordStarts(line: NormalizedLine, count: number): number[] {
  const { start, end, words } = line;
  const usable =
    words.length === count && !words.every((word) => word.start >= end || word.end <= start);
  const starts = usable
    ? words.map((word) => word.start)
    : Array.from({ length: count }, (_, i) => start + (i * (end - start)) / count);
  const latest = Math.max(start, end - MIN_SHOWN_S);
  return starts.map((at) => Math.min(latest, Math.max(start, at)));
}
