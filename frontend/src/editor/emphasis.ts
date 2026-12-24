import emphasisTable from "../../../shared/emphasis.json";
import type { CaptionAnimation } from "../api/clips";
import type { EffectiveSubtitlePreviewStyle, PreviewBoxStyle } from "../lib/clipPreview";
import { CAPTION_MAX_WIDTH, balanceBreakLines, lineHeight, textWidth, type TimedWord } from "./captionLayout";
import { CANVAS_CENTER_X_PX, ORIGINAL_FONT_SCALE, rowCenterYs, type BoxRect } from "./textBox";

export const HIGHLIGHT_SCALE_MIN = emphasisTable.scale_min;
export const HIGHLIGHT_SCALE_MAX = emphasisTable.scale_max;
const SUPPORTED_ACTIVE_TYPES = new Set(emphasisTable.supported_active_types);

/** Same rule as `emphasis_supported` in backend/app/domain/emphasis.py. */
export function emphasisSupported(
  mode: "line" | "highlight_word",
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
}

/** What the active word gets, or null when the style or the caption mode asks for nothing. */
export function resolveEmphasis(
  subtitle: Pick<EffectiveSubtitlePreviewStyle, "mode" | "highlightScale" | "highlightBox">,
  animation: CaptionAnimation,
): Emphasis | null {
  const wanted = subtitle.highlightScale > HIGHLIGHT_SCALE_MIN || subtitle.highlightBox.enabled;
  if (!wanted || !emphasisSupported(subtitle.mode, animation)) return null;
  return { scale: subtitle.highlightScale, box: subtitle.highlightBox };
}

/** A word with its center on the canvas; `width` already includes `scale`. */
export interface PlacedWord {
  text: string;
  cx: number;
  cy: number;
  width: number;
  scale: number;
}

/** `scale`, lowered to the largest whole percent that keeps the row inside the caption width. */
function fittingScale(rowWidth: number, wordWidth: number, scale: number): number {
  if (wordWidth <= 0 || rowWidth + wordWidth * (scale - 1) <= CAPTION_MAX_WIDTH) return scale;
  const fitting = Math.floor((1 + (CAPTION_MAX_WIDTH - rowWidth) / wordWidth) * 100) / 100;
  return Math.max(1, fitting);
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
): PlacedWord[][] {
  const rowYs = rowCenterYs(rows.length, family, size, anchor, offsetY);
  const glueWidth = textWidth(glue, family, size);
  return rows.map((row, r) => {
    const scales = row.map((word, i) =>
      active?.row === r && active.index === i
        ? fittingScale(textWidth(row.join(glue), family, size), textWidth(word, family, size), scale)
        : 1,
    );
    const widths = row.map((word, i) => textWidth(word, family, size) * scales[i]);
    const rowWidth = widths.reduce((sum, w) => sum + w, 0) + glueWidth * (row.length - 1);
    let left = CANVAS_CENTER_X_PX - rowWidth / 2;
    return row.map((text, i) => {
      const cx = left + widths[i] / 2;
      left += widths[i] + glueWidth;
      return { text, cx, cy: rowYs[r], width: widths[i], scale: scales[i] };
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
): number {
  const rowWidth = textWidth(row.join(glue), family, size);
  return row.reduce((widest, word) => {
    const wordWidth = textWidth(word, family, size);
    return Math.max(widest, rowWidth + wordWidth * (fittingScale(rowWidth, wordWidth, scale) - 1));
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
): BoxRect[] {
  return rects.map((rect, r) => {
    const w = widestActiveRow(rows[r], family, size, glue, scale) + 2 * padding;
    return { ...rect, x: rect.x + (rect.w - w) / 2, w };
  });
}

export interface OriginalRows {
  rows: string[];
  size: number;
  lineHeightPx: number;
}

/** Rows of the original text; they wrap only at spaces because its language is not known here. */
export function originalRows(original: string | null, family: string, captionSize: number): OriginalRows {
  const size = Math.max(1, Math.round(captionSize * ORIGINAL_FONT_SCALE));
  const words = original?.trim() ? original.trim().split(/\s+/) : [];
  return {
    rows: balanceBreakLines(words, family, size, CAPTION_MAX_WIDTH, " ").map((row) => row.join(" ")),
    size,
    lineHeightPx: lineHeight(family, size),
  };
}

/** Line box of a wrapped original, which grows upwards; `rect` is the box of its lowest row. */
export function originalRowRects(rect: BoxRect, original: OriginalRows, family: string, padding: number): BoxRect[] {
  return original.rows.map((text, i) => {
    const w = textWidth(text, family, original.size) + 2 * padding;
    const lift = (original.rows.length - 1 - i) * original.lineHeightPx;
    return { x: CANVAS_CENTER_X_PX - w / 2, y: rect.y - lift, w, h: rect.h };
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
