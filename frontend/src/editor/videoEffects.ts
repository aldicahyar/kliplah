import table from "../../../shared/video_effects.json";
import { DEFAULT_CANVAS, type OutputCanvas } from "./canvas";
import { ease as easeV15a } from "./textAnimation";

export type ZoomMotion =
  | "instant"
  | "smooth"
  | "slow"
  | "zoom_out"
  | "breathe"
  | "crash"
  | "pulse";

export type TransitionType =
  | "dip_black"
  | "dip_white"
  | "flash"
  | "zoom_through"
  | "flash_zoom"
  | "double_flash"
  | "warm_flash"
  | "dip_snap"
  | "blur_through"
  | "glitch";

export const ZOOM_MOTION_LABELS: Record<ZoomMotion, string> = {
  instant: "Punch-in",
  smooth: "Halus",
  slow: "Pelan",
  zoom_out: "Tarik mundur",
  breathe: "Bernapas",
  crash: "Hentak",
  pulse: "Denyut",
};

export const TRANSITION_LABELS: Record<TransitionType, string> = {
  dip_black: "Celup hitam",
  dip_white: "Celup putih",
  flash: "Kilat",
  zoom_through: "Zoom tembus",
  flash_zoom: "Kilat zoom",
  double_flash: "Strobo",
  warm_flash: "Kilat hangat",
  dip_snap: "Tutup cepat",
  blur_through: "Blur tembus",
  glitch: "Glitch RGB",
};

const ZOOM_MOTION_SET: ReadonlySet<string> = new Set<string>(Object.keys(ZOOM_MOTION_LABELS));
const TRANSITION_TYPE_SET: ReadonlySet<string> = new Set<string>(Object.keys(TRANSITION_LABELS));
const ZOOM_THROUGH_TYPES: ReadonlySet<TransitionType> = new Set<TransitionType>([
  "zoom_through",
  "flash_zoom",
]);

export function isZoomMotion(value: string): value is ZoomMotion {
  return ZOOM_MOTION_SET.has(value);
}

export function isTransitionType(value: string): value is TransitionType {
  return TRANSITION_TYPE_SET.has(value);
}

const ALLOWED_EASE_CURVES: ReadonlySet<string> = new Set<string>(table.eases);
const OVERLAP_EPS_S = 1e-6;
const ALPHA_EPS = 1e-9;
const CRASH_RAMP_MAX_FRAC = 0.25;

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
  blur: number;
  glitch: number;
}

interface TransitionSample {
  scale: number;
  center: [number, number] | null;
  color: string | null;
  alpha: number;
  blur: number;
  glitch: number;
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

export const TRANSITION_DEFAULT_DURATION: Record<TransitionType, number> = {
  dip_black: table.transition.defaults.dip_black,
  dip_white: table.transition.defaults.dip_white,
  flash: table.transition.defaults.flash,
  zoom_through: table.transition.defaults.zoom_through,
  flash_zoom: table.transition.defaults.flash_zoom,
  double_flash: table.transition.defaults.double_flash,
  warm_flash: table.transition.defaults.warm_flash,
  dip_snap: table.transition.defaults.dip_snap,
  blur_through: table.transition.defaults.blur_through,
  glitch: table.transition.defaults.glitch,
};

const TRANSITION_COLORS: Readonly<Record<TransitionType, string | null>> = {
  dip_black: table.transition.colors.dip_black,
  dip_white: table.transition.colors.dip_white,
  flash: table.transition.colors.flash,
  zoom_through: null,
  flash_zoom: table.transition.colors.flash_zoom,
  double_flash: table.transition.colors.double_flash,
  warm_flash: table.transition.colors.warm_flash,
  dip_snap: table.transition.colors.dip_snap,
  blur_through: null,
  glitch: table.transition.colors.glitch,
};

function transitionColor(type: TransitionType): string | null {
  return TRANSITION_COLORS[type];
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
    const center: [number, number] = ZOOM_THROUGH_TYPES.has(tr.type)
      ? pickZoomThroughCenter(j, h, effects)
      : [0.5, 0.5];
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

function smoothScale(length: number, dt: number, s: number): number {
  const curves = table.zoom.curves;
  const r = Math.min(table.zoom.smooth_ramp, length / 2);
  if (r > 0 && dt < r) {
    return 1 + (s - 1) * ease(curves.smooth_in, dt / r);
  }
  if (r > 0 && dt > length - r) {
    return s + (1 - s) * ease(curves.smooth_out, (dt - (length - r)) / r);
  }
  return s;
}

function breatheScale(u: number, s: number): number {
  const curve = table.zoom.curves.breathe;
  if (u < 0.5) {
    return 1 + (s - 1) * ease(curve, u * 2);
  }
  return s + (1 - s) * ease(curve, (u - 0.5) * 2);
}

function crashScale(length: number, dt: number, s: number): number {
  const crash = table.zoom.crash;
  const rIn = Math.min(crash.ramp_in, length * CRASH_RAMP_MAX_FRAC);
  const rOut = Math.min(crash.ramp_out, length * CRASH_RAMP_MAX_FRAC);
  const rSettle = Math.min(crash.settle, Math.max(0, length - rIn - rOut));
  const sPeak = Math.min(table.zoom.scale_max, 1 + (s - 1) * crash.overshoot);
  if (rIn > 0 && dt < rIn) {
    return 1 + (sPeak - 1) * ease(crash.curve_in, dt / rIn);
  }
  if (rSettle > 0 && dt < rIn + rSettle) {
    return sPeak + (s - sPeak) * ease(crash.curve_settle, (dt - rIn) / rSettle);
  }
  if (rOut > 0 && dt > length - rOut) {
    return s + (1 - s) * ease(crash.curve_out, (dt - (length - rOut)) / rOut);
  }
  return s;
}

function pulseScale(u: number, s: number): number {
  const curves = table.zoom.curves;
  const peakAt = table.zoom.pulse.peak_at;
  if (u < peakAt) {
    return 1 + (s - 1) * ease(curves.pulse_in, u / peakAt);
  }
  return s + (1 - s) * ease(curves.pulse_out, (u - peakAt) / (1 - peakAt));
}

export function zoomBlockScale(effect: ZoomEffect, t: number): number {
  const t0 = effect.start;
  const length = effect.end - t0;
  if (length <= 0 || t < t0 || t >= effect.end) return 1;
  const s = effect.scale;
  const dt = t - t0;
  const u = dt / length;
  const curves = table.zoom.curves;
  switch (effect.motion) {
    case "instant":
      return s;
    case "smooth":
      return smoothScale(length, dt, s);
    case "slow":
      return 1 + (s - 1) * ease(curves.slow, u);
    case "zoom_out":
      return s + (1 - s) * ease(curves.zoom_out, u);
    case "breathe":
      return breatheScale(u, s);
    case "crash":
      return crashScale(length, dt, s);
    case "pulse":
      return pulseScale(u, s);
    default: {
      const unknown: never = effect.motion;
      throw new Error(`Gerak zoom '${String(unknown)}' tidak dikenal.`);
    }
  }
}

function triangleAlpha(t: number, j: number, h: number): number {
  const cur = t < j ? (t - (j - h)) / h : 1 - (t - j) / h;
  return clampUnit(cur);
}

function doubleFlashAlpha(t: number, j: number, h: number): number {
  let best = 0;
  for (const peak of table.transition.double_flash_peaks) {
    const pkCenter = j + peak.offset_frac * h;
    const pkHalf = peak.half_frac * h;
    if (pkHalf <= 0) continue;
    const val = Math.max(0, 1 - Math.abs(t - pkCenter) / pkHalf) * peak.amp;
    best = Math.max(best, val);
  }
  return clampUnit(best);
}

function dipSnapAlpha(t: number, j: number, h: number): number {
  const trCfg = table.transition;
  const cutStart = j - h * trCfg.dip_snap_cut_frac;
  if (t < cutStart) return 0;
  if (t < j) return 1;
  return clampUnit(1 - ease(trCfg.dip_snap_curve, (t - j) / h));
}

function blurThroughValues(t: number, j: number, h: number): { scale: number; blur: number } {
  const bt = table.transition.blur_through;
  const rawP = t < j ? ease(bt.curve_in, (t - (j - h)) / h) : 1 - ease(bt.curve_out, (t - j) / h);
  const p = clampUnit(rawP);
  return { scale: 1 + p * (bt.scale_max - 1), blur: p * bt.blur_max_px };
}

function glitchValues(t: number, j: number, h: number): { glitch: number; alpha: number } {
  const gCfg = table.transition.glitch;
  const p = triangleAlpha(t, j, h);
  return { glitch: p, alpha: p > gCfg.flash_threshold ? gCfg.flash_alpha : 0 };
}

function zoomThroughScale(tr: JoinTransition, t: number): number {
  const ztMax = table.transition.zoom_through_scale;
  const ztCurves = table.transition.zoom_through_curves;
  if (t < tr.j) {
    return 1 + (ztMax - 1) * ease(ztCurves.in, (t - (tr.j - tr.h)) / tr.h);
  }
  return ztMax + (1 - ztMax) * ease(ztCurves.out, (t - tr.j) / tr.h);
}

function evalOneTransition(tr: JoinTransition, t: number): TransitionSample {
  const trCfg = table.transition;
  const color = transitionColor(tr.type);
  switch (tr.type) {
    case "zoom_through":
      return { scale: zoomThroughScale(tr, t), center: tr.center, color: null, alpha: 0, blur: 0, glitch: 0 };
    case "flash_zoom":
      return {
        scale: zoomThroughScale(tr, t),
        center: tr.center,
        color,
        alpha: triangleAlpha(t, tr.j, tr.h) * trCfg.flash_zoom_alpha_peak,
        blur: 0,
        glitch: 0,
      };
    case "double_flash":
      return { scale: 1, center: null, color, alpha: doubleFlashAlpha(t, tr.j, tr.h), blur: 0, glitch: 0 };
    case "warm_flash":
      return {
        scale: 1,
        center: null,
        color,
        alpha: triangleAlpha(t, tr.j, tr.h) * trCfg.warm_flash_alpha_peak,
        blur: 0,
        glitch: 0,
      };
    case "dip_snap":
      return { scale: 1, center: null, color, alpha: dipSnapAlpha(t, tr.j, tr.h), blur: 0, glitch: 0 };
    case "blur_through": {
      const bt = blurThroughValues(t, tr.j, tr.h);
      return { scale: bt.scale, center: null, color: null, alpha: 0, blur: bt.blur, glitch: 0 };
    }
    case "glitch": {
      const g = glitchValues(t, tr.j, tr.h);
      return { scale: 1, center: null, color, alpha: g.alpha, blur: 0, glitch: g.glitch };
    }
    case "dip_black":
    case "dip_white":
    case "flash":
      return { scale: 1, center: null, color, alpha: triangleAlpha(t, tr.j, tr.h), blur: 0, glitch: 0 };
    default: {
      const unknown: never = tr.type;
      throw new Error(`Jenis transisi '${String(unknown)}' tidak dikenal.`);
    }
  }
}

export function videoEffectState(
  t: number,
  effects: ReadonlyArray<ZoomEffect>,
  segments: ReadonlyArray<SegmentWithTransitionLike>,
  outputCanvas: OutputCanvas = DEFAULT_CANVAS,
): VideoEffectState {
  const activeBlock = effects.find((eff) => eff.type === "zoom" && eff.start <= t && t < eff.end) ?? null;
  const blockScale = activeBlock ? zoomBlockScale(activeBlock, t) : 1;
  let [cx, cy] = activeBlock ? zoomCenter(activeBlock, t) : [0.5, 0.5];

  let trScale = 1;
  let color: string | null = null;
  let alpha = 0;
  let blur = 0;
  let glitch = 0;

  for (const tr of effectiveTransitions(segments, effects)) {
    if (t < tr.j - tr.h || t >= tr.j + tr.h) continue;
    const sample = evalOneTransition(tr, t);
    trScale *= sample.scale;
    if (sample.center !== null) {
      [cx, cy] = sample.center;
    }
    if (sample.alpha > ALPHA_EPS && sample.alpha >= alpha) {
      alpha = sample.alpha;
      color = sample.color;
    }
    blur = Math.max(blur, sample.blur);
    glitch = Math.max(glitch, sample.glitch);
  }

  const totalScale = blockScale * trScale;
  const [x0, y0] = zoomWindow(totalScale, cx, cy, outputCanvas);
  return { scale: totalScale, x0, y0, color, alpha, blur, glitch };
}
