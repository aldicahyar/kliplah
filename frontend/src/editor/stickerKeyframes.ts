import table from "../../../shared/sticker_keyframes.json";
import { readStickerStyle, type Overlay } from "../lib/overlayEdit";
import { DEFAULT_CANVAS, type OutputCanvas } from "./canvas";
import { duration, fitInOut, stateAt } from "./textAnimation";
import { clampUnit, ease } from "./videoEffects";

export type KeyframeEase = "linear" | "easeInOutSine";

export interface StickerKeyframe {
  t: number;
  x: number;
  y: number;
  scale: number;
  opacity: number;
  ease: KeyframeEase;
}

export interface KeyframeState {
  x: number;
  y: number;
  scale: number;
  opacity: number;
}

export interface StickerState {
  cxPx: number;
  cyPx: number;
  sizePx: number;
  opacity: number;
}

export function isKeyframeEase(value: string): value is KeyframeEase {
  return value === "linear" || value === "easeInOutSine";
}

function readEases(): readonly KeyframeEase[] {
  const out: KeyframeEase[] = [];
  for (const name of table.eases) {
    if (!isKeyframeEase(name)) {
      throw new Error(`Kurva keyframe '${name}' pada tabel tidak dikenal.`);
    }
    out.push(name);
  }
  return out;
}

export const KF_TABLE = table;
export const MAX_KEYFRAMES: number = table.max_per_sticker;
export const MIN_GAP_S: number = table.min_gap_s;
export const PLAYHEAD_TOL_S: number = table.playhead_tol_s;
export const KEYFRAME_EASES: readonly KeyframeEase[] = readEases();
export const DEFAULT_EASE: KeyframeEase = isKeyframeEase(table.default_ease)
  ? table.default_ease
  : "easeInOutSine";
export const KEYFRAME_EASE_LABELS: Record<KeyframeEase, string> = {
  linear: table.ease_labels.linear,
  easeInOutSine: table.ease_labels.easeInOutSine,
};

const ANIM_EPS_S = 1e-4;

export function readStickerKeyframes(overlay: Overlay): StickerKeyframe[] {
  if (overlay.type !== "sticker") return [];
  const raw = readStickerStyle(overlay.style).keyframes;
  if (!raw || raw.length === 0) return [];
  return raw;
}

export function keyframeState(
  keyframes: ReadonlyArray<StickerKeyframe>,
  u: number,
): KeyframeState {
  if (keyframes.length === 0) {
    throw new Error("Daftar keyframe stiker kosong.");
  }
  const ordered = [...keyframes].sort((a, b) => a.t - b.t);
  const first = ordered[0];
  if (u <= first.t) {
    return {
      x: first.x,
      y: first.y,
      scale: first.scale,
      opacity: first.opacity,
    };
  }
  const last = ordered[ordered.length - 1];
  if (u >= last.t) {
    return {
      x: last.x,
      y: last.y,
      scale: last.scale,
      opacity: last.opacity,
    };
  }
  for (let i = 0; i < ordered.length - 1; i += 1) {
    const k0 = ordered[i];
    const k1 = ordered[i + 1];
    if (k0.t <= u && u < k1.t) {
      const span = k1.t - k0.t;
      const rawP = span > 0 ? (u - k0.t) / span : 1;
      if (!isKeyframeEase(String(k0.ease))) {
        throw new Error(`Kurva keyframe '${String(k0.ease)}' tidak dikenal.`);
      }
      const p = ease(k0.ease, rawP);
      return {
        x: k0.x + (k1.x - k0.x) * p,
        y: k0.y + (k1.y - k0.y) * p,
        scale: k0.scale + (k1.scale - k0.scale) * p,
        opacity: k0.opacity + (k1.opacity - k0.opacity) * p,
      };
    }
  }
  return {
    x: last.x,
    y: last.y,
    scale: last.scale,
    opacity: last.opacity,
  };
}

function animDeltas(
  start: number,
  end: number,
  anim: { in?: string; out?: string } | null | undefined,
  t: number,
): [number, number, number, number] {
  if (!anim) return [0, 0, 1, 1];
  const inType = anim.in || "none";
  const outType = anim.out || "none";
  const shown = Math.max(0, end - start);
  if (shown <= ANIM_EPS_S || (inType === "none" && outType === "none")) {
    return [0, 0, 1, 1];
  }
  const [dIn, dOut] = fitInOut(shown, inType, outType);
  if (inType !== "none" && dIn > ANIM_EPS_S && t < start + dIn) {
    const fullIn = duration("in", inType);
    const u = clampUnit((t - start) / dIn);
    const st = stateAt("in", inType, u * fullIn);
    return [st.dx, st.dy, st.scale, st.opacity];
  }
  if (outType !== "none" && dOut > ANIM_EPS_S && t >= end - dOut) {
    const fullOut = duration("out", outType);
    const u = clampUnit((t - (end - dOut)) / dOut);
    const st = stateAt("out", outType, u * fullOut);
    return [st.dx, st.dy, st.scale, st.opacity];
  }
  return [0, 0, 1, 1];
}

export function stickerState(
  overlay: Overlay,
  t: number,
  opts?: { skipAnimation?: boolean },
  outputCanvas: OutputCanvas = DEFAULT_CANVAS,
): StickerState {
  const style = readStickerStyle(overlay.style);
  const baseSize = typeof style.size === "number" ? style.size : 160;
  const baseOpacity = typeof style.opacity === "number" ? style.opacity : 1;
  const kfs = readStickerKeyframes(overlay);
  let x = overlay.x;
  let y = overlay.y;
  let kfScale = 1;
  let kfOp = 1;
  if (kfs.length > 0) {
    const kf = keyframeState(kfs, t - overlay.start);
    x = kf.x;
    y = kf.y;
    kfScale = kf.scale;
    kfOp = kf.opacity;
  }
  const [dx, dy, animScale, animOp] = opts?.skipAnimation
    ? [0, 0, 1, 1]
    : animDeltas(overlay.start, overlay.end, style.animation, t);
  return {
    cxPx: x * outputCanvas.width + dx,
    cyPx: y * outputCanvas.height + dy,
    sizePx: baseSize * kfScale * animScale,
    opacity: baseOpacity * kfOp * animOp,
  };
}

export function keyframeAtPlayhead(overlay: Overlay, playhead: number): number | null {
  const kfs = readStickerKeyframes(overlay);
  if (kfs.length === 0) return null;
  let bestIdx = -1;
  let bestDist = Infinity;
  for (let i = 0; i < kfs.length; i += 1) {
    const dist = Math.abs(overlay.start + kfs[i].t - playhead);
    if (dist < PLAYHEAD_TOL_S && dist < bestDist) {
      bestDist = dist;
      bestIdx = i;
    }
  }
  return bestIdx === -1 ? null : bestIdx;
}
