import emphasisTable from "../../../shared/emphasis.json";
import textBoxTable from "../../../shared/text_box.json";
import type { CaptionAnimation } from "../api/clips";
import type { EffectiveSubtitlePreviewStyle, PreviewBoxStyle, SubtitleMode } from "../lib/clipPreview";
import { DEFAULT_CANVAS, captionMaxWidth, type OutputCanvas } from "./canvas";
import { CAPTION_MAX_WIDTH, fontMetrics, lineHeight, textWidth, type TimedWord } from "./captionLayout";
import { rowCenterYs, textBoxRects, type BoxRect } from "./textBox";

export const HIGHLIGHT_SCALE_MIN = emphasisTable.scale_min;
export const HIGHLIGHT_SCALE_MAX = emphasisTable.scale_max;
export const KEYWORD_SCALE_MAX = emphasisTable.keyword_scale_max;
const SUPPORTED_ACTIVE_TYPES = new Set(emphasisTable.supported_active_types);

/** Same rule as `emphasis_supported` in backend/app/domain/emphasis.py. */
export function emphasisSupported(
  mode: SubtitleMode,
  animation: CaptionAnimation,
): boolean {
  if (mode !== "highlight_word") return false;
  return (
    animation.mode === "none" ||
    (animation.mode === "active" && SUPPORTED_ACTIVE_TYPES.has(animation.type))
  );
}

export interface Emphasis {
  scale: number;
  box: PreviewBoxStyle;
  font: string | null;
}

/** What the active word gets, or null when the style or the caption mode asks for nothing. */
export function resolveEmphasis(
  subtitle: Pick<EffectiveSubtitlePreviewStyle, "mode" | "highlightScale" | "highlightFont"> & {
    highlightBox: PreviewBoxStyle;
  },
  animation: CaptionAnimation,
): Emphasis | null {
  const wanted =
    subtitle.highlightScale > HIGHLIGHT_SCALE_MIN ||
    subtitle.highlightBox.enabled ||
    subtitle.highlightFont !== null;
  if (!wanted || !emphasisSupported(subtitle.mode, animation)) return null;
  return {
    // A larger scale can be left over from keyword mode.
    scale: Math.min(subtitle.highlightScale, HIGHLIGHT_SCALE_MAX),
    box: subtitle.highlightBox,
    font: subtitle.highlightFont,
  };
}

/** Highlight-box rect for `word`, keeping height and vertical center tied to the main font. */
export function highlightBoxRects(
  word: PlacedWord,
  family: string,
  size: number,
  rowY: number,
  padding: number,
  outputCanvas: OutputCanvas = DEFAULT_CANVAS,
): BoxRect[] {
  if (!word.font) {
    return textBoxRects(
      [{ text: word.text, size: size * word.scale, centerY: rowY }],
      family,
      padding,
      "text",
      word.cx,
      outputCanvas,
    );
  }
  const padV = Math.round(padding * textBoxTable.pad_v_ratio);
  const w = word.width + 2 * padding;
  const h = lineHeight(family, size * word.scale) + 2 * padV;
  return [{ x: word.cx - w / 2, y: rowY - h / 2, w, h }];
}

/** Font family and matched ASS size for a word rendered in the second font. */
export interface WordFont {
  family: string;
  size: number;
}

/** A word with its center on the canvas; `width` already includes `scale`. */
export interface PlacedWord {
  text: string;
  cx: number;
  cy: number;
  width: number;
  scale: number;
  font: WordFont | null;
}

function winSpan(family: string): number {
  const m = fontMetrics(family);
  return m.win_ascent + m.win_descent;
}

/** How far the baseline sits below the middle of a row, in font sizes. */
export function baselineOffset(family: string): number {
  const m = fontMetrics(family);
  return m.win_ascent / (m.win_ascent + m.win_descent) - 0.5;
}

/** Matched second font for `word`, or null when disabled or any glyph is missing. */
export function secondFont(
  word: string,
  family: string,
  size: number,
  highlightFamily: string | null | undefined,
): WordFont | null {
  if (!highlightFamily || highlightFamily === family) return null;
  const secondMetrics = fontMetrics(highlightFamily);
  for (const ch of word) {
    const cp = ch.codePointAt(0);
    if (cp === undefined || !Object.prototype.hasOwnProperty.call(secondMetrics.advances, String(cp))) {
      return null;
    }
  }
  const mainMetrics = fontMetrics(family);
  if (mainMetrics.cap_height <= 0 || secondMetrics.cap_height <= 0) return null;
  const capRatioMain = mainMetrics.cap_height / winSpan(family);
  const capRatioSecond = secondMetrics.cap_height / winSpan(highlightFamily);
  return {
    family: highlightFamily,
    size: Math.max(1, Math.round((size * capRatioMain) / capRatioSecond)),
  };
}

/** `scale`, lowered to the largest whole percent that keeps the row inside the caption width. */
function fittingScale(
  rowWidth: number,
  wordWidth: number,
  scale: number,
  minScale = 1,
  maxWidth = CAPTION_MAX_WIDTH,
): number {
  if (wordWidth <= 0 || rowWidth + wordWidth * (scale - 1) <= maxWidth) return scale;
  const fitting = Math.floor((1 + (maxWidth - rowWidth) / wordWidth) * 100) / 100;
  return Math.max(minScale, fitting);
}

function activeWordMetrics(
  rowWidth: number,
  word: string,
  family: string,
  size: number,
  scale: number,
  highlightFamily?: string | null,
  maxWidth = CAPTION_MAX_WIDTH,
): { width: number; scale: number; font: WordFont | null } {
  const mainWidth = textWidth(word, family, size);
  const font = secondFont(word, family, size, highlightFamily);
  if (!font) {
    const finalScale = fittingScale(rowWidth, mainWidth, scale, 1, maxWidth);
    return { width: mainWidth * finalScale, scale: finalScale, font: null };
  }
  const secondWidth = textWidth(word, font.family, font.size);
  const baseRowWidth = rowWidth - mainWidth + secondWidth;
  const finalScale = fittingScale(baseRowWidth, secondWidth, scale, 0.5, maxWidth);
  return { width: secondWidth * finalScale, scale: finalScale, font };
}

/** Places every word; the active word grows and its row is centered again. */
export function activeWordLayout(
  rows: string[][],
  family: string,
  size: number,
  anchor: string,
  offsetY: number,
  glue: string,
  active: { row: number; index: number } | null,
  scale: number,
  highlightFamily?: string | null,
  outputCanvas: OutputCanvas = DEFAULT_CANVAS,
): PlacedWord[][] {
  const rowYs = rowCenterYs(rows.length, family, size, anchor, offsetY, outputCanvas);
  const maxWidth = captionMaxWidth(outputCanvas);
  const glueWidth = textWidth(glue, family, size);
  const mainBase = baselineOffset(family);
  return rows.map((row, r) => {
    const scales = row.map(() => 1);
    const widths = row.map((word) => textWidth(word, family, size));
    const fonts: Array<WordFont | null> = row.map(() => null);
    const cys = row.map(() => rowYs[r]);
    if (active?.row === r) {
      const idx = active.index;
      const metrics = activeWordMetrics(
        textWidth(row.join(glue), family, size),
        row[idx],
        family,
        size,
        scale,
        highlightFamily,
        maxWidth,
      );
      widths[idx] = metrics.width;
      scales[idx] = metrics.scale;
      fonts[idx] = metrics.font;
      if (metrics.font) {
        cys[idx] = rowYs[r] + (mainBase * size - baselineOffset(metrics.font.family) * metrics.font.size) * metrics.scale;
      }
    }
    const rowWidth = widths.reduce((sum, w) => sum + w, 0) + glueWidth * (row.length - 1);
    let left = outputCanvas.width / 2 - rowWidth / 2;
    return row.map((text, i) => {
      const cx = left + widths[i] / 2;
      left += widths[i] + glueWidth;
      return { text, cx, cy: cys[i], width: widths[i], scale: scales[i], font: fonts[i] };
    });
  });
}

/** Width of the row at its widest, over every choice of active word. */
export function widestActiveRow(
  row: string[],
  family: string,
  size: number,
  glue: string,
  scale: number,
  highlightFamily?: string | null,
  outputCanvas: OutputCanvas = DEFAULT_CANVAS,
): number {
  const maxWidth = captionMaxWidth(outputCanvas);
  const rowWidth = textWidth(row.join(glue), family, size);
  return row.reduce((widest, word) => {
    const mainWidth = textWidth(word, family, size);
    const metrics = activeWordMetrics(rowWidth, word, family, size, scale, highlightFamily, maxWidth);
    return Math.max(widest, rowWidth - mainWidth + metrics.width);
  }, rowWidth);
}

/** Widens the text-width line box of each row so it holds the row whichever word is active. */
export function widenRowRects(
  rects: BoxRect[],
  rows: string[][],
  family: string,
  size: number,
  glue: string,
  scale: number,
  padding: number,
  highlightFamily?: string | null,
  outputCanvas: OutputCanvas = DEFAULT_CANVAS,
): BoxRect[] {
  return rects.map((rect, r) => {
    const w = widestActiveRow(rows[r], family, size, glue, scale, highlightFamily, outputCanvas) + 2 * padding;
    return { ...rect, x: rect.x + (rect.w - w) / 2, w };
  });
}

/** Equal x and y offset of a 45 degree shadow of length `distance`, rounded half up. */
export function shadowOffset(distance: number): number {
  return Math.round(distance / Math.SQRT2);
}

/**
 * When word `index` counts as spoken. Unlike the plain highlight, it ends with the word itself, so a
 * pause between words shows no active word.
 */
export function activeInterval(
  words: TimedWord[],
  index: number,
  lineStart: number,
  lineEnd: number,
): [number, number] {
  const nextStart = index + 1 < words.length ? words[index + 1].start : lineEnd;
  return [
    Math.max(lineStart, words[index].start),
    Math.min(words[index].end, nextStart, lineEnd),
  ];
}
