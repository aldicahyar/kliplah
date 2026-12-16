import type { LogoAnchor } from "./logoAnchors";

export const CANVAS_W = 1080;
export const CANVAS_H = 1920;
export const GUIDE_SNAP_PX = 8;

export const SAFE_AREA_PCT = {
  topPct: 8,
  bottomPct: 20,
  rightPct: 12,
} as const;

export interface StageBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface DOMRectLike {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export type Guide = "vcenter" | "hcenter" | "safe-top" | "safe-bottom" | "safe-right";

export type StageElementKind =
  | "label"
  | "hook"
  | "subtitle"
  | "logo"
  | "arrow"
  | "emoji"
  | "shape"
  | "sticker";

export type ResizeEdge = "n" | "s" | "e" | "w" | "nw" | "ne" | "sw" | "se";

const SIZE_LIMITS: Record<StageElementKind, readonly [number, number]> = {
  label: [16, 200],
  logo: [24, 600],
  hook: [20, 160],
  subtitle: [20, 140],
  arrow: [16, 400],
  emoji: [16, 400],
  shape: [8, 1920],
  sticker: [24, 1080],
};

const LOGO_ANCHOR_POSITIONS: ReadonlyArray<{ anchor: LogoAnchor; nx: number; ny: number }> = [
  { anchor: "top-left", nx: 48 / CANVAS_W, ny: 48 / CANVAS_H },
  { anchor: "top-center", nx: 0.5, ny: 48 / CANVAS_H },
  { anchor: "top-right", nx: 1 - 48 / CANVAS_W, ny: 48 / CANVAS_H },
  { anchor: "bottom-left", nx: 48 / CANVAS_W, ny: 1 - 48 / CANVAS_H },
  { anchor: "bottom-right", nx: 1 - 48 / CANVAS_W, ny: 1 - 48 / CANVAS_H },
];

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function r4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

/** Convert screen pointer coordinates into clamped normalized canvas coordinates (0..1). */
export function screenToCanvas(x: number, y: number, box: StageBox): { nx: number; ny: number } {
  if (box.width <= 0 || box.height <= 0) return { nx: 0, ny: 0 };
  const nx = clamp((x - box.left) / box.width, 0, 1);
  const ny = clamp((y - box.top) / box.height, 0, 1);
  return { nx: r4(nx), ny: r4(ny) };
}

/** Convert normalized canvas coordinates (0..1) into screen coordinates. */
export function canvasToScreen(nx: number, ny: number, box: StageBox): { x: number; y: number } {
  return {
    x: box.left + nx * box.width,
    y: box.top + ny * box.height,
  };
}

/** Snap normalized coordinates to the nearest of the 5 supported logo anchors. */
export function nearestLogoAnchor(nx: number, ny: number): LogoAnchor {
  let best: LogoAnchor = "top-right";
  let bestDist = Infinity;
  for (const cand of LOGO_ANCHOR_POSITIONS) {
    const dx = nx - cand.nx;
    const dy = ny - cand.ny;
    const dist = dx * dx + dy * dy;
    if (dist < bestDist) {
      bestDist = dist;
      best = cand.anchor;
    }
  }
  return best;
}

/**
 * Compute anchor and integer offset_y from an element's canvas-pixel top and height (1920px height).
 * Anchor is chosen by which vertical third contains the element center, keeping the box in-frame.
 */
export function verticalPosition(
  topPx: number,
  heightPx: number,
): { anchor: "top" | "middle" | "bottom"; offset_y: number } {
  const h = Math.max(0, Math.min(CANVAS_H, heightPx));
  const clampedTop = clamp(topPx, 0, Math.max(0, CANVAS_H - h));
  const center = clampedTop + h / 2;

  if (center < CANVAS_H / 3) {
    return {
      anchor: "top",
      offset_y: Math.round(clamp(clampedTop, 0, 800)),
    };
  }
  if (center > (2 * CANVAS_H) / 3) {
    const bottomPx = clampedTop + h;
    return {
      anchor: "bottom",
      offset_y: Math.round(clamp(CANVAS_H - bottomPx, 0, 800)),
    };
  }
  const maxMiddleOffset = Math.max(0, Math.min(900, Math.floor(CANVAS_H / 2 - h / 2)));
  return {
    anchor: "middle",
    offset_y: Math.round(clamp(center - CANVAS_H / 2, -maxMiddleOffset, maxMiddleOffset)),
  };
}

/**
 * Snap an element's screen rect to canvas centerlines and (when enabled) safe-area edges within 8 screen px.
 */
export function guideSnap(
  rect: DOMRectLike,
  box: StageBox,
  safeArea: boolean,
): { dx: number; dy: number; guides: Guide[] } {
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  const boxCx = box.left + box.width / 2;
  const boxCy = box.top + box.height / 2;

  const xCandidates: Array<{ guide: Guide; delta: number }> = [
    { guide: "vcenter", delta: boxCx - cx },
  ];
  const yCandidates: Array<{ guide: Guide; delta: number }> = [
    { guide: "hcenter", delta: boxCy - cy },
  ];

  if (safeArea) {
    const safeTop = box.top + (SAFE_AREA_PCT.topPct / 100) * box.height;
    const safeBottom = box.top + ((100 - SAFE_AREA_PCT.bottomPct) / 100) * box.height;
    const safeRight = box.left + ((100 - SAFE_AREA_PCT.rightPct) / 100) * box.width;
    yCandidates.push({ guide: "safe-top", delta: safeTop - rect.top });
    yCandidates.push({ guide: "safe-bottom", delta: safeBottom - rect.bottom });
    xCandidates.push({ guide: "safe-right", delta: safeRight - rect.right });
  }

  let dx = 0;
  let bestX = GUIDE_SNAP_PX + 1e-6;
  const guides: Guide[] = [];
  for (const c of xCandidates) {
    const abs = Math.abs(c.delta);
    if (abs <= GUIDE_SNAP_PX && abs < bestX) {
      bestX = abs;
      dx = c.delta;
    }
  }
  for (const c of xCandidates) {
    if (Math.abs(c.delta) <= GUIDE_SNAP_PX && Math.abs(c.delta - dx) < 0.01) {
      guides.push(c.guide);
    }
  }

  let dy = 0;
  let bestY = GUIDE_SNAP_PX + 1e-6;
  for (const c of yCandidates) {
    const abs = Math.abs(c.delta);
    if (abs <= GUIDE_SNAP_PX && abs < bestY) {
      bestY = abs;
      dy = c.delta;
    }
  }
  for (const c of yCandidates) {
    if (Math.abs(c.delta) <= GUIDE_SNAP_PX && Math.abs(c.delta - dy) < 0.01) {
      guides.push(c.guide);
    }
  }

  return { dx, dy, guides };
}

/** Scale an element's size from pointer distance to its center, clamped to its kind bounds. */
export function resizeSize(
  kind: StageElementKind,
  startSize: number,
  startDist: number,
  dist: number,
): number {
  const [min, max] = SIZE_LIMITS[kind];
  if (startDist <= 0 || !Number.isFinite(dist)) {
    return clamp(Math.round(startSize), min, max);
  }
  const scaled = Math.round(startSize * (Math.max(0, dist) / startDist));
  return clamp(scaled, min, max);
}

/**
 * Resize a 2D shape box symmetrically around its center from an edge or corner handle,
 * projecting canvas-unit pointer delta onto the shape's rotated local axes.
 */
export function resizeBox(
  edge: ResizeEdge,
  startW: number,
  startH: number,
  dxCanvas: number,
  dyCanvas: number,
  rotationDeg: number,
  opts: {
    minW?: number;
    maxW?: number;
    minH?: number;
    maxH?: number;
    keepAspect?: boolean;
    lineOnly?: boolean;
  } = {},
): { w: number; h: number } {
  const minW = opts.minW ?? 8;
  const maxW = opts.maxW ?? 1920;
  const minH = opts.minH ?? 8;
  const maxH = opts.maxH ?? 1920;
  const rad = (rotationDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  // Screen CSS rotation is rotate(-rotationDeg deg); project screen delta onto local +x / +y.
  const localDx = dxCanvas * cos - dyCanvas * sin;
  const localDy = dxCanvas * sin + dyCanvas * cos;

  const sx = edge.includes("e") ? 1 : edge.includes("w") ? -1 : 0;
  const sy = edge.includes("s") ? 1 : edge.includes("n") ? -1 : 0;

  if (opts.lineOnly) {
    const nextW = sx !== 0 ? Math.round(startW + 2 * sx * localDx) : Math.round(startW);
    return { w: clamp(nextW, minW, maxW), h: Math.round(startH) };
  }

  const rawW = sx !== 0 ? startW + 2 * sx * localDx : startW;
  const rawH = sy !== 0 ? startH + 2 * sy * localDy : startH;

  if (opts.keepAspect && startW > 0 && startH > 0) {
    const factorW = sx !== 0 ? rawW / startW : 1;
    const factorH = sy !== 0 ? rawH / startH : 1;
    let factor = 1;
    if (sx !== 0 && sy !== 0) {
      factor = Math.abs(factorW - 1) >= Math.abs(factorH - 1) ? factorW : factorH;
    } else if (sx !== 0) {
      factor = factorW;
    } else if (sy !== 0) {
      factor = factorH;
    }
    const minFactor = Math.max(minW / startW, minH / startH);
    const maxFactor = Math.min(maxW / startW, maxH / startH);
    const clampedFactor = clamp(factor, minFactor, Math.max(minFactor, maxFactor));
    return {
      w: clamp(Math.round(startW * clampedFactor), minW, maxW),
      h: clamp(Math.round(startH * clampedFactor), minH, maxH),
    };
  }

  return {
    w: clamp(Math.round(rawW), minW, maxW),
    h: clamp(Math.round(rawH), minH, maxH),
  };
}

function wrapDeg180(deg: number): number {
  let d = ((deg + 180) % 360 + 360) % 360 - 180;
  if (Object.is(d, -0)) d = 0;
  return d;
}

/**
 * Compute render-convention rotation (-180..180, positive = counter-clockwise on screen)
 * from pointer coordinates around element center (cx, cy).
 */
export function rotationFromPointer(
  cx: number,
  cy: number,
  px: number,
  py: number,
  startRotation: number,
  startAngleRad: number,
  snap15: boolean,
): number {
  const curAngleRad = Math.atan2(py - cy, px - cx);
  // Screen atan2 increases clockwise; render \frz increases counter-clockwise.
  const deltaDeg = (-(curAngleRad - startAngleRad) * 180) / Math.PI;
  let next = wrapDeg180(startRotation + wrapDeg180(deltaDeg));
  if (snap15) {
    next = wrapDeg180(Math.round(next / 15) * 15);
  }
  return Math.round(next * 10) / 10;
}

/** Return keys of rects (in caller-supplied top-to-bottom order) containing point (x, y). */
export function hitStack(
  x: number,
  y: number,
  rects: ReadonlyArray<{ key: string; rect: DOMRectLike }>,
): string[] {
  const hits: string[] = [];
  for (const item of rects) {
    const r = item.rect;
    if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) {
      hits.push(item.key);
    }
  }
  return hits;
}

/** Cycle to the next element key in a hit stack, wrapping around to the top. */
export function nextInStack(stack: ReadonlyArray<string>, currentKey: string | null): string | null {
  if (stack.length === 0) return null;
  if (currentKey === null) return stack[0];
  const idx = stack.indexOf(currentKey);
  if (idx === -1) return stack[0];
  return stack[(idx + 1) % stack.length];
}

/**
 * Compute new normalized `x` (0..1) for `face_crop` pan so the video content moves 1:1 with the pointer.
 */
export function faceCropPanX(
  startX: number,
  dxScreen: number,
  canvasWidth: number,
  videoAspect: number,
  zoom: number,
): number {
  const clampedStart = clamp(startX, 0, 1);
  if (canvasWidth <= 0) return clampedStart;
  const aspect = Number.isFinite(videoAspect) && videoAspect > 0 ? videoAspect : 16 / 9;
  const cropW = 9 / 16 / aspect;
  if (cropW >= 1) return clampedStart;
  const safeZoom = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  const next = clampedStart - ((dxScreen / canvasWidth) * cropW) / safeZoom;
  return r4(clamp(next, 0, 1));
}
