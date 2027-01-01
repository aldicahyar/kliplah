import type { components } from "../../api/schema";
import type { PresetId } from "../bumper/bumperDoc";
import { CANVASES } from "../canvas";

export type CropRect = components["schemas"]["CropRect"];
export type CropHandle = "n" | "s" | "e" | "w" | "nw" | "ne" | "sw" | "se";

export interface ContainLayout {
  drawW: number;
  drawH: number;
  fullW: number;
  fullH: number;
  offsetX: number;
  offsetY: number;
}

export interface CanvasSize {
  width: number;
  height: number;
}

type CanvasShape = "tall" | "square" | "wide";
type Shares = readonly [number, number, number, number];

export const MIN_CROP_SHARE = 0.08;

// Mirror backend/app/domain/bumper_layout.py:12 and common.py:32.
const SQUARE_FROM = 0.9;
const WIDE_FROM = 1.2;
const MIN_MARGIN_PCT = 5;

// Mirror backend/app/pipeline/bumper_scenes/collage.py constants.
const GAP_DIVISOR = 60;
const BELAH_DUA_SLANT_TALL = 1 / 14;
const BELAH_DUA_SLANT_WIDE = 1 / 16;
const THREE_ROWS_TEXT_RESERVE = 0.19;
const KUMPULAN_END: Record<CanvasShape, readonly [number, number]> = {
  tall: [1.0, 0.56],
  square: [1.0, 0.62],
  wide: [0.5, 1.0],
};
const POLAROID_PAPER_RATIO = 1.12;
const POLAROID_PAPER_SIDE = 0.062;
const POLAROID_PAPER_BOTTOM = 0.24;
const POLAROID_HEIGHT_TALL_SHARE = 0.5;
const POLAROID_WIDTH_TALL_SHARE = 0.78;
const POLAROID_HEIGHT_SQUARE_SHARE = 0.57;
const POLAROID_HEIGHT_WIDE_SHARE = 0.82;
const POLAROID_CENTER: Record<CanvasShape, readonly [number, number]> = {
  tall: [0.5, 0.37],
  square: [0.5, 0.37],
  wide: [0.29, 0.5],
};
const KUTIPAN_SHARES: Record<CanvasShape, Shares> = {
  tall: [0, 0, 1, 0.52],
  square: [0, 0, 1, 0.47],
  wide: [0.5, 0, 1, 1],
};
const TONTON_BOX: Record<CanvasShape, readonly [number, number, number]> = {
  tall: [0.5, 0.33, 0.8],
  square: [0.5, 0.29, 0.74],
  wide: [0.29, 0.5, 0.46],
};
const FULL_SHARES: Shares = [0, 0, 1, 1];
const ZERO_LAYOUT: ContainLayout = {
  drawW: 0,
  drawH: 0,
  fullW: 0,
  fullH: 0,
  offsetX: 0,
  offsetY: 0,
};

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function isPositiveSize(width: number, height: number): boolean {
  return Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0;
}

function shapeOf(canvas: CanvasSize): CanvasShape {
  const ratio = canvas.width / canvas.height;
  if (ratio < SQUARE_FROM) return "tall";
  return ratio <= WIDE_FROM ? "square" : "wide";
}

function bottomMarginShare(canvas: CanvasSize): number {
  const known = CANVASES.find((item) => item.width === canvas.width && item.height === canvas.height);
  return Math.max(MIN_MARGIN_PCT, known?.safeAreaPct.bottom ?? MIN_MARGIN_PCT) / 100;
}

function slotAspectFromShares(canvas: CanvasSize, shares: Shares): number {
  const left = Math.round(shares[0] * canvas.width);
  const top = Math.round(shares[1] * canvas.height);
  const right = Math.round(shares[2] * canvas.width);
  const bottom = Math.round(shares[3] * canvas.height);
  const width = right - left;
  const height = bottom - top;
  return isPositiveSize(width, height) ? width / height : canvas.width / canvas.height;
}

function polaroidShares(canvas: CanvasSize, shape: CanvasShape): Shares {
  let paperH: number;
  if (shape === "tall") {
    paperH = Math.min(
      POLAROID_HEIGHT_TALL_SHARE * canvas.height,
      POLAROID_WIDTH_TALL_SHARE * canvas.width * POLAROID_PAPER_RATIO,
    );
  } else if (shape === "square") {
    paperH = POLAROID_HEIGHT_SQUARE_SHARE * canvas.height;
  } else {
    paperH = POLAROID_HEIGHT_WIDE_SHARE * canvas.height;
  }
  const paperW = paperH / POLAROID_PAPER_RATIO;
  const pictureW = paperW / (1 + 2 * POLAROID_PAPER_SIDE);
  const pictureH = (paperH - POLAROID_PAPER_SIDE * pictureW) / (1 + POLAROID_PAPER_BOTTOM);
  const [centerX, centerY] = POLAROID_CENTER[shape];
  const left = centerX * canvas.width - pictureW / 2;
  const top = centerY * canvas.height - paperH / 2 + POLAROID_PAPER_SIDE * pictureW;
  return [
    left / canvas.width,
    top / canvas.height,
    (left + pictureW) / canvas.width,
    (top + pictureH) / canvas.height,
  ];
}

function tigaMomenShares(canvas: CanvasSize, shape: CanvasShape): Shares {
  const gap = Math.min(canvas.width, canvas.height) / GAP_DIVISOR;
  if (shape === "tall") {
    const lowerEdge = 1 - bottomMarginShare(canvas);
    const end = lowerEdge - THREE_ROWS_TEXT_RESERVE;
    const gapH = gap / canvas.height;
    return [0, 0, 1, (end - 2 * gapH) / 3];
  }
  const gapW = gap / canvas.width;
  return [0, 0, (1 - 2 * gapW) / 3, 1];
}

function kumpulanMomenShares(canvas: CanvasSize, shape: CanvasShape): Shares {
  const gap = Math.min(canvas.width, canvas.height) / GAP_DIVISOR;
  const [endX, endY] = KUMPULAN_END[shape];
  const cellW = (endX * canvas.width - 3 * gap) / 2;
  const cellH = (endY * canvas.height - 3 * gap) / 2;
  return [
    gap / canvas.width,
    gap / canvas.height,
    (gap + cellW) / canvas.width,
    (gap + cellH) / canvas.height,
  ];
}

function tontonLengkapShares(canvas: CanvasSize, shape: CanvasShape): Shares {
  const [centerX, centerY, widthShare] = TONTON_BOX[shape];
  const heightShare = (widthShare * canvas.width * 9) / 16 / canvas.height;
  return [
    centerX - widthShare / 2,
    centerY - heightShare / 2,
    centerX + widthShare / 2,
    centerY + heightShare / 2,
  ];
}

/** Shifts a normalized crop box by (dx, dy) within [0, 1] without changing its size. */
export function dragCropRect(rect: CropRect, dx: number, dy: number): CropRect {
  const width = clamp(rect.x1 - rect.x0, 0, 1);
  const height = clamp(rect.y1 - rect.y0, 0, 1);
  const x0 = clamp(rect.x0 + dx, 0, 1 - width);
  const y0 = clamp(rect.y0 + dy, 0, 1 - height);
  return { x0, y0, x1: x0 + width, y1: y0 + height };
}

/** Resizes only the edges belonging to `handle`, honoring MIN_CROP_SHARE and [0, 1] bounds. */
export function resizeCropRect(rect: CropRect, handle: CropHandle, dx: number, dy: number): CropRect {
  let { x0, y0, x1, y1 } = rect;
  if (handle.includes("w")) {
    x0 = clamp(rect.x0 + dx, 0, Math.max(0, rect.x1 - MIN_CROP_SHARE));
  }
  if (handle.includes("e")) {
    x1 = clamp(rect.x1 + dx, Math.min(1, rect.x0 + MIN_CROP_SHARE), 1);
  }
  if (handle.includes("n")) {
    y0 = clamp(rect.y0 + dy, 0, Math.max(0, rect.y1 - MIN_CROP_SHARE));
  }
  if (handle.includes("s")) {
    y1 = clamp(rect.y1 + dy, Math.min(1, rect.y0 + MIN_CROP_SHARE), 1);
  }
  return { x0, y0, x1, y1 };
}

/**
 * Computes centered contain foreground bounds and cover-scaled backdrop bounds for a crop inside a slot.
 * Mirrors `contain_with_blur` in backend/app/pipeline/bumper_art.py.
 */
export function computeContainLayout(
  cropW: number,
  cropH: number,
  slotW: number,
  slotH: number,
): ContainLayout {
  if (!isPositiveSize(cropW, cropH) || !isPositiveSize(slotW, slotH)) {
    return { ...ZERO_LAYOUT };
  }
  const fitScale = Math.min(slotW / cropW, slotH / cropH);
  const coverScale = Math.max(slotW / cropW, slotH / cropH);
  const drawW = cropW * fitScale;
  const drawH = cropH * fitScale;
  return {
    drawW,
    drawH,
    fullW: cropW * coverScale,
    fullH: cropH * coverScale,
    offsetX: (slotW - drawW) / 2,
    offsetY: (slotH - drawH) / 2,
  };
}

/**
 * Returns the slot aspect ratio (width / height) matching backend bumper scenes for the default text layout:
 * collage.py (belah_dua, tiga_momen, kumpulan_momen, polaroid, kutipan, tonton_lengkap, polos_*),
 * photos.py (full-frame presets), and people.py (cutout presets over full canvas).
 */
export function slotAspectForPreset(preset: PresetId | "klasik", canvas: CanvasSize): number {
  if (!isPositiveSize(canvas.width, canvas.height)) {
    return 1;
  }
  const shape = shapeOf(canvas);
  switch (preset) {
    case "belah_dua":
      return slotAspectFromShares(
        canvas,
        shape === "tall" ? [0, 0, 1, 0.5 + BELAH_DUA_SLANT_TALL] : [0, 0, 0.5 + BELAH_DUA_SLANT_WIDE, 1],
      );
    case "tiga_momen":
      return slotAspectFromShares(canvas, tigaMomenShares(canvas, shape));
    case "kumpulan_momen":
      return slotAspectFromShares(canvas, kumpulanMomenShares(canvas, shape));
    case "polaroid":
      return slotAspectFromShares(canvas, polaroidShares(canvas, shape));
    case "kutipan":
      return slotAspectFromShares(canvas, KUTIPAN_SHARES[shape]);
    case "tonton_lengkap":
      return slotAspectFromShares(canvas, tontonLengkapShares(canvas, shape));
    default:
      return slotAspectFromShares(canvas, FULL_SHARES);
  }
}
