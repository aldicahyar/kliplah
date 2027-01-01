import {
  DEFAULT_CANVAS,
  NARROW_FOCUS_Y,
  NARROW_TOLERANCE,
  type OutputCanvas,
} from "../editor/canvas";
import { roundHalfToEven } from "./roundHalfToEven";

export interface SourceSize {
  width: number;
  height: number;
}

export interface PixelBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface AreaCut {
  crop: PixelBox;
  box: PixelBox;
}

interface CropRect {
  w: number;
  h: number;
  cx: number;
  cy: number;
}

export const FIT_SOLID_DEFAULT_Y = -0.15;

/** Short side assumed for projects that never recorded their source size (created before V10). */
const ASSUMED_SHORT_SIDE_PX = 1080;
/** Proxy widths are rounded to even pixels, so its shape differs slightly from the source. */
const SOURCE_RATIO_TOLERANCE = 0.01;

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function r3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

export function r4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

export function even(value: number): number {
  return Math.max(2, roundHalfToEven(value / 2) * 2);
}

function maxEven(limit: number): number {
  return Math.max(2, Math.floor(limit / 2) * 2);
}

export function clampPos(value: number, maxOffset: number): number {
  return Math.max(0, Math.min(value, Math.max(0, maxOffset)));
}

export function readNum(params: Record<string, unknown>, key: string, fallback: number): number {
  const v = params[key];
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

function readOptionalFocusY(params: Record<string, unknown>): number | null {
  const v = params.focus_y;
  return typeof v === "number" && Number.isFinite(v) ? clamp(v, 0, 1) : null;
}

export function isCropLayout(layout: string): boolean {
  return layout === "face_crop" || layout === "gameplay_full";
}

export function isFitLayout(layout: string): boolean {
  return layout === "fit_blur" || layout === "fit_solid";
}

function defaultFitY(layout: string): number {
  return layout === "fit_solid" ? FIT_SOLID_DEFAULT_Y : 0;
}

/**
 * Source size the renderer crops from. The stage plays a 480p proxy, and the crop window is rounded to even source
 * pixels, so framing from the proxy size would miss the render by up to 23 canvas px.
 * A recorded size with another shape than the video (rotated phone footage) is ignored.
 */
export function renderSourceSize(video: SourceSize, recorded: SourceSize | null): SourceSize {
  const videoRatio = video.width / video.height;
  if (
    recorded !== null &&
    Math.abs(recorded.width / recorded.height / videoRatio - 1) <= SOURCE_RATIO_TOLERANCE
  ) {
    return recorded;
  }
  const scale = ASSUMED_SHORT_SIDE_PX / Math.min(video.width, video.height);
  return { width: even(video.width * scale), height: even(video.height * scale) };
}

function isNarrowSource(src: SourceSize, outputCanvas: OutputCanvas): boolean {
  const outRatio = outputCanvas.width / outputCanvas.height;
  return src.width / src.height < outRatio * (1 - NARROW_TOLERANCE);
}

/** Return the active vertical crop focus (0..1), using `narrow_focus_y` when unset on narrow sources. */
export function effectiveFocusY(
  params: Record<string, unknown>,
  src: SourceSize,
  outputCanvas: OutputCanvas = DEFAULT_CANVAS,
): number {
  const explicit = readOptionalFocusY(params);
  if (explicit !== null) return explicit;
  if (!outputCanvas.legacyFraming && isNarrowSource(src, outputCanvas)) {
    return NARROW_FOCUS_Y;
  }
  return 0.5;
}

function legacyFitBox(
  src: SourceSize,
  outputCanvas: OutputCanvas,
  y: number,
  scale: number,
): PixelBox {
  const fgW = even(outputCanvas.width * scale);
  // Matches ffmpeg `scale=fgW:-2` (nearest even height, ties rounded up).
  const fgH = Math.floor((fgW * src.height) / (2 * src.width) + 0.5) * 2;
  const yPx = roundHalfToEven(y * outputCanvas.height);
  return {
    x: (outputCanvas.width - fgW) / 2,
    y: (outputCanvas.height - fgH) / 2 + yPx,
    width: fgW,
    height: fgH,
  };
}

function fitBox(
  src: SourceSize,
  outputCanvas: OutputCanvas,
  y: number,
  scale: number,
): PixelBox {
  const ratio = Math.min(outputCanvas.width / src.width, outputCanvas.height / src.height) * scale;
  const w = even(src.width * ratio);
  const h = even(src.height * ratio);
  const limit = Math.floor(Math.abs(outputCanvas.height - h) / 2);
  const shift = Math.max(-limit, Math.min(limit, roundHalfToEven(y * outputCanvas.height)));
  return {
    x: Math.floor((outputCanvas.width - w) / 2),
    y: Math.floor((outputCanvas.height - h) / 2) + shift,
    width: w,
    height: h,
  };
}

/** Largest window of the shape of `out` that fits in the source, before rounding. */
export function windowBase(src: SourceSize, out: SourceSize): SourceSize {
  const outRatio = out.width / out.height;
  const wideEnough = src.width * out.height >= src.height * out.width;
  return wideEnough
    ? { width: src.height * outRatio, height: src.height }
    : { width: src.width, height: src.width / outRatio };
}

/** `windowBase` divided by `zoom`, in even pixels like the render cuts it. */
export function windowSize(src: SourceSize, out: SourceSize, zoom: number): SourceSize {
  const base = windowBase(src, out);
  return {
    width: Math.min(even(base.width / zoom), maxEven(src.width)),
    height: Math.min(even(base.height / zoom), maxEven(src.height)),
  };
}

function computeCropRect(
  params: Record<string, unknown>,
  src: SourceSize,
  outputCanvas: OutputCanvas,
): CropRect | null {
  const x = readNum(params, "x", 0.5);
  const zoom = Math.max(1, readNum(params, "zoom", 1));
  const focusY = readOptionalFocusY(params);

  if (outputCanvas.legacyFraming) {
    const maxW = maxEven(src.width);
    const maxH = maxEven(src.height);
    const cw = even(((src.height * 9) / 16) / zoom);
    const ch = zoom === 1 && src.height % 2 === 0 ? src.height : Math.min(even(src.height / zoom), maxH);
    if (cw > maxW || ch > maxH) return null;
    if (zoom === 1 && src.height % 2 === 0) {
      const cx = Math.min(Math.max(roundHalfToEven(x * src.width - cw / 2), 0), src.width - cw);
      return { w: cw, h: src.height, cx, cy: 0 };
    }
    const cx = clampPos(roundHalfToEven(x * src.width - cw / 2), src.width - cw);
    const cy = clampPos(roundHalfToEven((src.height - ch) * (focusY ?? 0.5)), src.height - ch);
    return { w: cw, h: ch, cx, cy };
  }

  const { width: w, height: h } = windowSize(src, outputCanvas, zoom);
  const focus = focusY ?? (isNarrowSource(src, outputCanvas) ? NARROW_FOCUS_Y : 0.5);
  return {
    w,
    h,
    cx: clampPos(roundHalfToEven(x * src.width - w / 2), src.width - w),
    cy: clampPos(roundHalfToEven(focus * (src.height - h)), src.height - h),
  };
}

/** Widen `window` inside `bounds` so its vertical span stays unchanged in a shorter `out` picture area. */
export function areaCut(window: PixelBox, bounds: PixelBox, out: SourceSize): AreaCut {
  const maxW = maxEven(bounds.width);
  const maxH = maxEven(bounds.height);
  const cropH = Math.min(window.height % 2 === 0 ? window.height : even(window.height), maxH);
  const wantedW = even((cropH * out.width) / out.height);
  const cropW = Math.min(wantedW, maxW);
  const centerX = window.x + window.width / 2;
  const cropX = bounds.x + clampPos(roundHalfToEven(centerX - bounds.x - cropW / 2), bounds.width - cropW);
  const cropY = bounds.y + clampPos(window.y - bounds.y, bounds.height - cropH);
  const crop: PixelBox = { x: cropX, y: cropY, width: cropW, height: cropH };
  if (wantedW <= maxW) {
    return { crop, box: { x: 0, y: 0, width: out.width, height: out.height } };
  }
  const boxW = Math.min(out.width, even((out.height * cropW) / cropH));
  return {
    crop,
    box: { x: Math.floor((out.width - boxW) / 2), y: 0, width: boxW, height: out.height },
  };
}

/** Resolve the crop and picture-area box for crop layouts under a title panel, or null when full-frame fallback applies. */
export function areaCropCut(
  layout: string,
  params: Record<string, unknown>,
  src: SourceSize,
  outputCanvas: OutputCanvas,
): AreaCut | null {
  if (!outputCanvas.full || !isCropLayout(layout) || src.width <= 0 || src.height <= 0) return null;
  const fullCrop = computeCropRect(params, src, outputCanvas.full);
  if (fullCrop === null) return null;
  return areaCut(
    { x: fullCrop.cx, y: fullCrop.cy, width: fullCrop.w, height: fullCrop.h },
    { x: 0, y: 0, width: src.width, height: src.height },
    outputCanvas,
  );
}

/**
 * Placement of the full source frame in canvas pixels, matching the renderer.
 * Facecam and stack layouts fall back to default `fit_blur` as an approximation.
 */
export function sourceBox(
  layout: string,
  params: Record<string, unknown>,
  src: SourceSize,
  outputCanvas: OutputCanvas = DEFAULT_CANVAS,
): PixelBox {
  if (src.width <= 0 || src.height <= 0) {
    return { x: 0, y: 0, width: outputCanvas.width, height: outputCanvas.height };
  }
  if (isCropLayout(layout)) {
    if (outputCanvas.full) {
      const cut = areaCropCut(layout, params, src, outputCanvas);
      if (cut === null) return fitBox(src, outputCanvas, 0, 1);
      const scaleX = cut.box.width / cut.crop.width;
      const scaleY = cut.box.height / cut.crop.height;
      return {
        x: cut.box.x - cut.crop.x * scaleX,
        y: cut.box.y - cut.crop.y * scaleY,
        width: src.width * scaleX,
        height: src.height * scaleY,
      };
    }
    const crop = computeCropRect(params, src, outputCanvas);
    if (crop === null) {
      return legacyFitBox(src, outputCanvas, 0, 1);
    }
    const scaleX = outputCanvas.width / crop.w;
    const scaleY = outputCanvas.height / crop.h;
    return {
      x: -crop.cx * scaleX,
      y: -crop.cy * scaleY,
      width: src.width * scaleX,
      height: src.height * scaleY,
    };
  }
  const y = isFitLayout(layout) ? readNum(params, "y", defaultFitY(layout)) : 0;
  const scale = isFitLayout(layout) ? readNum(params, "scale", 1) : 1;
  return outputCanvas.legacyFraming
    ? legacyFitBox(src, outputCanvas, y, scale)
    : fitBox(src, outputCanvas, y, scale);
}

/** Whether dragging the picture in `layout` has spare room along x and/or y. */
export function panRoom(
  layout: string,
  params: Record<string, unknown>,
  src: SourceSize,
  outputCanvas: OutputCanvas = DEFAULT_CANVAS,
): { x: boolean; y: boolean } {
  if (src.width <= 0 || src.height <= 0) return { x: false, y: false };
  if (isCropLayout(layout)) {
    if (outputCanvas.full) {
      const cut = areaCropCut(layout, params, src, outputCanvas);
      if (cut === null) return { x: false, y: false };
      return { x: src.width - cut.crop.width > 0, y: src.height - cut.crop.height > 0 };
    }
    const crop = computeCropRect(params, src, outputCanvas);
    if (crop === null) return { x: false, y: false };
    return { x: src.width - crop.w > 0, y: src.height - crop.h > 0 };
  }
  if (isFitLayout(layout)) {
    if (outputCanvas.legacyFraming) return { x: false, y: true };
    const scale = readNum(params, "scale", 1);
    const box = fitBox(src, outputCanvas, 0, scale);
    const limit = Math.floor(Math.abs(outputCanvas.height - box.height) / 2);
    return { x: false, y: limit > 0 };
  }
  return { x: false, y: false };
}

/** New `x` and `focus_y` after dragging a crop picture by `(dxPx, dyPx)` canvas pixels. */
export function panCrop(
  params: Record<string, unknown>,
  dxPx: number,
  dyPx: number,
  src: SourceSize,
  outputCanvas: OutputCanvas = DEFAULT_CANVAS,
): { x: number; focus_y: number } {
  const startX = clamp(readNum(params, "x", 0.5), 0, 1);
  const startFocusY = effectiveFocusY(params, src, outputCanvas.full ?? outputCanvas);
  if (src.width <= 0 || src.height <= 0) {
    return { x: startX, focus_y: startFocusY };
  }
  if (outputCanvas.full) {
    const cut = areaCropCut("face_crop", params, src, outputCanvas);
    if (cut === null) return { x: startX, focus_y: startFocusY };
    const spareX = src.width - cut.crop.width;
    const spareY = src.height - cut.crop.height;
    const nextX =
      spareX > 0 ? r4(clamp(startX - (dxPx * (cut.crop.width / cut.box.width)) / src.width, 0, 1)) : startX;
    const nextFocusY =
      spareY > 0
        ? r4(clamp(startFocusY - (dyPx * (cut.crop.height / cut.box.height)) / spareY, 0, 1))
        : startFocusY;
    return { x: nextX, focus_y: nextFocusY };
  }
  const crop = computeCropRect(params, src, outputCanvas);
  if (crop === null) {
    return { x: startX, focus_y: startFocusY };
  }
  const spareX = src.width - crop.w;
  const spareY = src.height - crop.h;
  const nextX =
    spareX > 0 ? r4(clamp(startX - (dxPx * (crop.w / outputCanvas.width)) / src.width, 0, 1)) : startX;
  const nextFocusY =
    spareY > 0
      ? r4(clamp(startFocusY - (dyPx * (crop.h / outputCanvas.height)) / spareY, 0, 1))
      : startFocusY;
  return { x: nextX, focus_y: nextFocusY };
}

/** New `y` after dragging a fit picture by `dyPx` canvas pixels, starting from its visible shift. */
export function panFit(
  layout: string,
  params: Record<string, unknown>,
  dyPx: number,
  src: SourceSize,
  outputCanvas: OutputCanvas = DEFAULT_CANVAS,
): number {
  const startY = readNum(params, "y", defaultFitY(layout));
  const scale = readNum(params, "scale", 1);
  if (outputCanvas.legacyFraming) {
    return r3(clamp(startY + dyPx / outputCanvas.height, -0.5, 0.5));
  }
  if (src.width <= 0 || src.height <= 0) return startY;
  const box = fitBox(src, outputCanvas, 0, scale);
  const limit = Math.floor(Math.abs(outputCanvas.height - box.height) / 2);
  if (limit <= 0) return startY;
  const visibleShift = clamp(startY * outputCanvas.height, -limit, limit);
  const nextShift = clamp(visibleShift + dyPx, -limit, limit);
  return r3(clamp(nextShift / outputCanvas.height, -0.5, 0.5));
}
