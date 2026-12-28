import shapesTable from "../../../shared/shapes.json";
import textBoxTable from "../../../shared/text_box.json";
import type { PreviewBoxStyle } from "../lib/clipPreview";
import {
  CAPTION_MAX_WIDTH,
  balanceBreakLines,
  glueForLanguage,
  lineHeight,
  textWidth,
  tokenizeText,
} from "./captionLayout";
import { DEFAULT_CANVAS, captionMaxWidth, type OutputCanvas } from "./canvas";
import { svgPath, type ShapeContour } from "./shapes";

export const CANVAS_WIDTH_PX = DEFAULT_CANVAS.width;
export const CANVAS_HEIGHT_PX = DEFAULT_CANVAS.height;
export const ORIGINAL_FONT_SCALE = 0.72;
/** How far an unboxed, animated original ends above the center of the first main row, in main rows. */
export const ANIMATED_ORIGINAL_OFFSET_ROWS = textBoxTable.animated_original_offset_rows;
export const CANVAS_CENTER_X_PX = CANVAS_WIDTH_PX / 2;
export const CANVAS_CENTER_Y_PX = CANVAS_HEIGHT_PX / 2;
const ELLIPSE_KAPPA = shapesTable.ellipse_kappa;
const PAD_V_RATIO = textBoxTable.pad_v_ratio;

export interface TextRow {
  text: string;
  size: number;
  centerY: number;
}

export interface BoxRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function unionBounds(rects: BoxRect[]): BoxRect {
  if (rects.length === 0) {
    throw new Error("rects tidak boleh kosong.");
  }
  let x0 = rects[0].x;
  let y0 = rects[0].y;
  let x1 = rects[0].x + rects[0].w;
  let y1 = rects[0].y + rects[0].h;
  for (let i = 1; i < rects.length; i += 1) {
    const r = rects[i];
    if (r.x < x0) x0 = r.x;
    if (r.y < y0) y0 = r.y;
    if (r.x + r.w > x1) x1 = r.x + r.w;
    if (r.y + r.h > y1) y1 = r.y + r.h;
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

export function textBoxRects(
  rows: TextRow[],
  family: string,
  padding: number,
  widthMode: "text" | "full",
  centerX?: number,
  outputCanvas: OutputCanvas = DEFAULT_CANVAS,
): BoxRect[] {
  if (rows.length === 0) return [];
  const padV = Math.round(padding * PAD_V_RATIO);
  if (widthMode === "full") {
    let top = Infinity;
    let bottom = -Infinity;
    for (const row of rows) {
      const halfH = (lineHeight(family, row.size) + 2 * padV) / 2;
      if (row.centerY - halfH < top) top = row.centerY - halfH;
      if (row.centerY + halfH > bottom) bottom = row.centerY + halfH;
    }
    return [{ x: 0, y: top, w: outputCanvas.width, h: bottom - top }];
  }
  const resolvedCenterX = centerX ?? outputCanvas.width / 2;
  return rows.map((row) => {
    const w = textWidth(row.text, family, row.size) + 2 * padding;
    const h = lineHeight(family, row.size) + 2 * padV;
    return {
      x: resolvedCenterX - w / 2,
      y: row.centerY - h / 2,
      w,
      h,
    };
  });
}

function roundedRectCw(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  radius: number,
): ShapeContour {
  const rad = Math.min(Math.max(0, radius), Math.min(x1 - x0, y1 - y0) / 2);
  if (rad === 0) {
    return [
      ["m", x0, y0],
      ["l", x1, y0],
      ["l", x1, y1],
      ["l", x0, y1],
    ];
  }
  const r = Math.round;
  const ctrl = rad * (1 - ELLIPSE_KAPPA);
  return [
    ["m", r(x0 + rad), y0],
    ["l", r(x1 - rad), y0],
    ["b", r(x1 - ctrl), y0, x1, r(y0 + ctrl), x1, r(y0 + rad)],
    ["l", x1, r(y1 - rad)],
    ["b", x1, r(y1 - ctrl), r(x1 - ctrl), y1, r(x1 - rad), y1],
    ["l", r(x0 + rad), y1],
    ["b", r(x0 + ctrl), y1, x0, r(y1 - ctrl), x0, r(y1 - rad)],
    ["l", x0, r(y0 + rad)],
    ["b", x0, r(y0 + ctrl), r(x0 + ctrl), y0, r(x0 + rad), y0],
  ];
}

function roundedRectCcw(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  radius: number,
): ShapeContour {
  const rad = Math.min(Math.max(0, radius), Math.min(x1 - x0, y1 - y0) / 2);
  if (rad === 0) {
    return [
      ["m", x0, y0],
      ["l", x0, y1],
      ["l", x1, y1],
      ["l", x1, y0],
    ];
  }
  const r = Math.round;
  const ctrl = rad * (1 - ELLIPSE_KAPPA);
  return [
    ["m", r(x0 + rad), y0],
    ["b", r(x0 + ctrl), y0, x0, r(y0 + ctrl), x0, r(y0 + rad)],
    ["l", x0, r(y1 - rad)],
    ["b", x0, r(y1 - ctrl), r(x0 + ctrl), y1, r(x0 + rad), y1],
    ["l", r(x1 - rad), y1],
    ["b", r(x1 - ctrl), y1, x1, r(y1 - ctrl), x1, r(y1 - rad)],
    ["l", x1, r(y0 + rad)],
    ["b", x1, r(y0 + ctrl), r(x1 - ctrl), y0, r(x1 - rad), y0],
  ];
}

/** Integer contours relative to ``unionBounds(rects)``; clamps ``radius`` per rect to ``min(w, h) / 2``. */
export function boxContours(
  rects: BoxRect[],
  radius: number,
  filled: boolean,
  outlineWidth: number,
): ShapeContour[] {
  if (rects.length === 0) return [];
  const r = Math.round;
  const bounds = unionBounds(rects);
  if (filled) {
    return rects.map((rect) =>
      roundedRectCw(
        r(rect.x - bounds.x),
        r(rect.y - bounds.y),
        r(rect.x + rect.w - bounds.x),
        r(rect.y + rect.h - bounds.y),
        radius,
      ),
    );
  }
  const uw = r(bounds.w);
  const uh = r(bounds.h);
  const outerR = Math.min(Math.max(0, radius), Math.min(uw, uh) / 2);
  const contours: ShapeContour[] = [roundedRectCw(0, 0, uw, uh, outerR)];
  const thickness = Math.max(0, Math.trunc(outlineWidth));
  // Reverse-wound inner contour punches out the ring under the nonzero fill rule.
  if (thickness > 0 && uw - 2 * thickness > 0 && uh - 2 * thickness > 0) {
    const innerR = Math.max(0, outerR - thickness);
    contours.push(roundedRectCcw(thickness, thickness, uw - thickness, uh - thickness, innerR));
  }
  return contours;
}

export function boxSvgPath(
  rects: BoxRect[],
  radius: number,
  filled: boolean,
  outlineWidth: number,
): string {
  if (rects.length === 0) return "";
  return svgPath(boxContours(rects, radius, filled, outlineWidth));
}

export function rowCenterYs(
  nRows: number,
  family: string,
  size: number,
  anchor: string,
  offsetY: number,
  outputCanvas: OutputCanvas = DEFAULT_CANVAS,
): number[] {
  if (nRows <= 0) return [];
  const lh = lineHeight(family, size);
  const out: number[] = [];
  for (let r = 0; r < nRows; r += 1) {
    if (anchor === "bottom") {
      out.push(outputCanvas.height - offsetY - (nRows - 1 - r + 0.5) * lh);
    } else if (anchor === "top") {
      out.push(offsetY + (r + 0.5) * lh);
    } else {
      out.push(outputCanvas.height / 2 + offsetY + (r - (nRows - 1) / 2) * lh);
    }
  }
  return out;
}

export function boxedWrappedRows(
  text: string,
  family: string,
  size: number,
  language: string | null,
  maxWidth = CAPTION_MAX_WIDTH,
): string[][] {
  const glue = glueForLanguage(language);
  const tokens = tokenizeText(text, language);
  return balanceBreakLines(tokens, family, size, maxWidth, glue);
}

export function centeredBoxRects(
  rowTexts: string[],
  family: string,
  size: number,
  centerX: number,
  centerY: number,
  box: PreviewBoxStyle,
  widthMode: "text" | "full" = box.width,
  outputCanvas: OutputCanvas = DEFAULT_CANVAS,
): BoxRect[] {
  if (rowTexts.length === 0 || !box.enabled) return [];
  const lh = lineHeight(family, size);
  const rows: TextRow[] = rowTexts.map((text, r) => ({
    text,
    size,
    centerY: centerY + (r - (rowTexts.length - 1) / 2) * lh,
  }));
  return textBoxRects(rows, family, box.padding, widthMode, centerX, outputCanvas);
}

export interface OriginalRows {
  rows: string[];
  size: number;
  lineHeightPx: number;
}

/** Rows of the original text; they wrap only at spaces because its language is not known here. */
export function originalRows(
  original: string | null,
  family: string,
  captionSize: number,
  outputCanvas: OutputCanvas = DEFAULT_CANVAS,
): OriginalRows {
  const size = Math.max(1, Math.round(captionSize * ORIGINAL_FONT_SCALE));
  const words = original?.trim() ? original.trim().split(/\s+/) : [];
  return {
    rows: balanceBreakLines(words, family, size, captionMaxWidth(outputCanvas), " ").map((row) => row.join(" ")),
    size,
    lineHeightPx: lineHeight(family, size),
  };
}

export interface SubtitleBoxLayout {
  rects: BoxRect[];
  /** Top edge of the first row: the original text when there is one, else the main text. */
  topPx: number;
}

export function subtitleBoxLayout(
  rowTexts: string[],
  origText: string | null,
  family: string,
  size: number,
  anchor: string,
  offsetY: number,
  box: PreviewBoxStyle,
  outputCanvas: OutputCanvas = DEFAULT_CANVAS,
): SubtitleBoxLayout {
  const rowYs = rowCenterYs(rowTexts.length, family, size, anchor, offsetY, outputCanvas);
  const original = originalRows(origText, family, size, outputCanvas);
  const lowestOriginalY =
    rowYs.length > 0
      ? rowYs[0] - lineHeight(family, size) / 2 - original.lineHeightPx / 2
      : rowCenterYs(1, family, original.size, anchor, offsetY, outputCanvas)[0];
  // A long original grows upwards, away from the main rows.
  const boxRows: TextRow[] = original.rows.map((text, i) => ({
    text,
    size: original.size,
    centerY: lowestOriginalY - (original.rows.length - 1 - i) * original.lineHeightPx,
  }));
  rowTexts.forEach((text, r) => {
    boxRows.push({ text, size, centerY: rowYs[r] });
  });
  const first = boxRows[0];
  return {
    rects: box.enabled ? textBoxRects(boxRows, family, box.padding, box.width, undefined, outputCanvas) : [],
    topPx: first ? first.centerY - lineHeight(family, first.size) / 2 : outputCanvas.height / 2,
  };
}
