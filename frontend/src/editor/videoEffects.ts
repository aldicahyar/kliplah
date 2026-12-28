import table from "../../../shared/video_effects.json";
import { DEFAULT_CANVAS, type OutputCanvas } from "./canvas";
import { ease as easeV15a } from "./textAnimation";

export type ZoomMotion = "instant" | "smooth" | "slow";
export type TransitionType = "dip_black" | "dip_white" | "flash" | "zoom_through";

export function isZoomMotion(value: string): value is ZoomMotion {
  return value === "instant" || value === "smooth" || value === "slow";
}

export function isTransitionType(value: string): value is TransitionType {
  return (
    value === "dip_black" ||
    value === "dip_white" ||
    value === "flash" ||
    value === "zoom_through"
  );
}

const ALLOWED_EASE_CURVES: ReadonlySet<string> = new Set<string>(table.eases);
const OVERLAP_EPS_S = 1e-6;
const ALPHA_EPS = 1e-9;

function readMotions(): readonly ZoomMotion[] {
  const out: ZoomMotion[] = [];
  for (const m of table.zoom.motions) {
    if (!isZoomMotion(m)) {
      throw new Error(`Gerak zoom '${m}' pada tabel tidak dikenal.`);
    }
    out.push(m);
  }
  return out;
}

function readTransitionTypes(): readonly TransitionType[] {
  const out: TransitionType[] = [];
  for (const t of table.transition.types) {
    if (!isTransitionType(t)) {
      throw new Error(`Jenis transisi '${t}' pada tabel tidak dikenal.`);
    }
    out.push(t);
  }
  return out;
}

export const ZOOM_MOTIONS: readonly ZoomMotion[] = readMotions();
export const TRANSITION_TYPES: readonly TransitionType[] = readTransitionTypes();

export interface ZoomEffect {
  id: string;
  type: "zoom";
  start: number;
  end: number;
  scale: number;
  x: number;
  y: number;
  motion: ZoomMotion;
  end_x?: number;
  end_y?: number;
}

export interface SegmentTransition {
  type: TransitionType;
  duration: number;
}

export interface JoinTransition {
  index: number;
  j: number;
  h: number;
  type: TransitionType;
  center: [number, number];
}

export interface VideoEffectState {
  scale: number;
  x0: number;
  y0: number;
  color: string | null;
  alpha: number;
}

export interface SegmentWithTransitionLike {
  start: number;
  end: number;
  transition?: SegmentTransition | null;
}

export const TABLE = table;
export const FPS: number = table.fps;
export const PAN_CURVE: string = table.zoom.pan_curve;
if (!ALLOWED_EASE_CURVES.has(PAN_CURVE)) {
  throw new Error(`Kurva pan zoom '${PAN_CURVE}' tidak dikenal.`);
}
export const CANVAS: readonly [number, number] = [DEFAULT_CANVAS.width, DEFAULT_CANVAS.height];

export function clampUnit(v: number): number {
  return Math.max(0, Math.min(1, v));
}
export const FRAME_ROUNDING: string = table.frame_rounding;
export const FRAME_ROUNDING_TOL: number = table.frame_rounding_tol;
if (FRAME_ROUNDING !== "half_up_floor") {
  throw new Error(`Aturan pembulatan bingkai '${FRAME_ROUNDING}' tidak didukung.`);
}

export const ZOOM_MOTION_LABELS: Record<ZoomMotion, string> = {
  instant: "Punch-in",
  smooth: "Halus",
  slow: "Pelan",
};

export const TRANSITION_LABELS: Record<TransitionType, string> = {
  dip_black: "Celup hitam",
  dip_white: "Celup putih",
  flash: "Kilat",
  zoom_through: "Zoom tembus",
};

export const TRANSITION_DEFAULT_DURATION: Record<TransitionType, number> = {
  dip_black: table.transition.defaults.dip_black,
  dip_white: table.transition.defaults.dip_white,
  flash: table.transition.defaults.flash,
  zoom_through: table.transition.defaults.zoom_through,
};

function transitionColor(type: TransitionType): string | null {
  if (type === "dip_black") return table.transition.colors.dip_black;
  if (type === "dip_white") return table.transition.colors.dip_white;
  if (type === "flash") return table.transition.colors.flash;
  return null;
}

export function ease(name: string, u: number): number {
  if (!ALLOWED_EASE_CURVES.has(name)) {
    throw new Error(`Kurva easing '${name}' tidak dikenal.`);
  }
  return easeV15a(name, u);
}

export function frameIndex(t: number): number {
  return Math.floor(t * FPS + 0.5 + FRAME_ROUNDING_TOL);
}

export function joinTime(segStart: number): number {
  return frameIndex(segStart) / FPS;
}

export function hasZoomPan(effect: ZoomEffect): boolean {
  return typeof effect.end_x === "number" && typeof effect.end_y === "number";
}

export function zoomCenter(effect: ZoomEffect, t: number): [number, number] {
  if (typeof effect.end_x !== "number" || typeof effect.end_y !== "number") {
    return [effect.x, effect.y];
  }
  const length = effect.end - effect.start;
  if (length <= 0) {
    return [effect.x, effect.y];
  }
  const u = clampUnit((t - effect.start) / length);
  const p = ease(PAN_CURVE, u);
  return [
    effect.x + (effect.end_x - effect.x) * p,
    effect.y + (effect.end_y - effect.y) * p,
  ];
}

function pickZoomThroughCenter(
  j: number,
  h: number,
  effects: ReadonlyArray<ZoomEffect>,
): [number, number] {
  const lo = j - h;
  const hi = j + h;
  const overlapping: Array<{ ov: number; eff: ZoomEffect }> = [];
  for (const eff of effects) {
    if (eff.type !== "zoom") continue;
    const ov = Math.min(eff.end, hi) - Math.max(eff.start, lo);
    if (ov > OVERLAP_EPS_S) {
      overlapping.push({ ov, eff });
    }
  }
  if (overlapping.length === 0) return [0.5, 0.5];
  for (const { eff } of overlapping) {
    if (eff.start <= j && j < eff.end) {
      return zoomCenter(eff, j);
    }
  }
  let best = overlapping[0];
  for (let i = 1; i < overlapping.length; i += 1) {
    const cur = overlapping[i];
    if (cur.ov > best.ov || (cur.ov === best.ov && cur.eff.start < best.eff.start)) {
      best = cur;
    }
  }
  return zoomCenter(best.eff, j);
}

export function effectiveTransitions(
  segments: ReadonlyArray<SegmentWithTransitionLike>,
  effects: ReadonlyArray<ZoomEffect>,
): JoinTransition[] {
  if (segments.length < 2) return [];
  const gridFrames: number[] = [];
  for (const seg of segments) {
    gridFrames.push(frameIndex(seg.start));
  }
  gridFrames.push(frameIndex(segments[segments.length - 1].end));

  const out: JoinTransition[] = [];
  for (let i = 1; i < segments.length; i += 1) {
    const seg = segments[i];
    const tr = seg.transition;
    if (!tr) continue;
    if (!isTransitionType(tr.type)) {
      throw new Error(`Jenis transisi '${String(tr.type)}' tidak dikenal.`);
    }
    const leftLen = Math.max(0, (gridFrames[i] - gridFrames[i - 1]) / FPS);
    const rightLen = Math.max(0, (gridFrames[i + 1] - gridFrames[i]) / FPS);
    const h = Math.min(tr.duration / 2, leftLen / 2, rightLen / 2);
    if (h <= ALPHA_EPS) continue;
    const j = gridFrames[i] / FPS;
    const center: [number, number] =
      tr.type === "zoom_through" ? pickZoomThroughCenter(j, h, effects) : [0.5, 0.5];
    out.push({ index: i, j, h, type: tr.type, center });
  }
  return out;
}

export function zoomWindow(
  scale: number,
  cx: number,
  cy: number,
  outputCanvas: OutputCanvas = DEFAULT_CANVAS,
): [number, number] {
  if (scale <= 1) return [0, 0];
  const w = outputCanvas.width;
  const h = outputCanvas.height;
  const winW = w / scale;
  const winH = h / scale;
  const x0 = Math.max(0, Math.min(cx * w - winW / 2, w - winW));
  const y0 = Math.max(0, Math.min(cy * h - winH / 2, h - winH));
  return [x0, y0];
}

export function zoomBlockScale(effect: ZoomEffect, t: number): number {
  const t0 = effect.start;
  const t1 = effect.end;
  const length = t1 - t0;
  if (length <= 0 || t < t0 || t >= t1) return 1;
  const s = effect.scale;
  if (effect.motion === "instant") return s;
  const curves = table.zoom.curves;
  if (effect.motion === "smooth") {
    const r = Math.min(table.zoom.smooth_ramp, length / 2);
    const dt = t - t0;
    if (r > 0 && dt < r) {
      return 1 + (s - 1) * ease(curves.smooth_in, dt / r);
    }
    if (r > 0 && dt > length - r) {
      const u = (dt - (length - r)) / r;
      return s + (1 - s) * ease(curves.smooth_out, u);
    }
    return s;
  }
  if (effect.motion === "slow") {
    const u = (t - t0) / length;
    return 1 + (s - 1) * ease(curves.slow, u);
  }
  throw new Error(`Gerak zoom '${String(effect.motion)}' tidak dikenal.`);
}

export function videoEffectState(
  t: number,
  effects: ReadonlyArray<ZoomEffect>,
  segments: ReadonlyArray<SegmentWithTransitionLike>,
  outputCanvas: OutputCanvas = DEFAULT_CANVAS,
): VideoEffectState {
  let activeBlock: ZoomEffect | null = null;
  for (const eff of effects) {
    if (eff.type !== "zoom") continue;
    if (eff.start <= t && t < eff.end) {
      activeBlock = eff;
      break;
    }
  }

  const blockScale = activeBlock ? zoomBlockScale(activeBlock, t) : 1;
  let [cx, cy] = activeBlock ? zoomCenter(activeBlock, t) : [0.5, 0.5];

  let ztScale = 1;
  const ztMax = table.transition.zoom_through_scale;
  const ztCurves = table.transition.zoom_through_curves;
  let color: string | null = null;
  let alpha = 0;

  for (const tr of effectiveTransitions(segments, effects)) {
    if (t < tr.j - tr.h || t >= tr.j + tr.h) continue;
    if (tr.type === "zoom_through") {
      if (t < tr.j) {
        const u = (t - (tr.j - tr.h)) / tr.h;
        ztScale = 1 + (ztMax - 1) * ease(ztCurves.in, u);
      } else {
        const u = (t - tr.j) / tr.h;
        ztScale = ztMax + (1 - ztMax) * ease(ztCurves.out, u);
      }
      [cx, cy] = tr.center;
    } else {
      const rawAlpha =
        t < tr.j ? (t - (tr.j - tr.h)) / tr.h : 1 - (t - tr.j) / tr.h;
      const curAlpha = clampUnit(rawAlpha);
      if (curAlpha > ALPHA_EPS && curAlpha >= alpha) {
        alpha = curAlpha;
        color = transitionColor(tr.type);
      }
    }
  }

  const totalScale = blockScale * ztScale;
  const [x0, y0] = zoomWindow(totalScale, cx, cy, outputCanvas);
  return { scale: totalScale, x0, y0, color, alpha };
}
