import { clamp01, type EditAction } from "../doc";
import {
  KF_TABLE,
  MAX_KEYFRAMES,
  keyframeAtPlayhead,
  keyframeState,
  readStickerKeyframes,
} from "../stickerKeyframes";
import { readStickerStyle, type Overlay } from "../../lib/overlayEdit";

function clampScale(v: number): number {
  return Math.round(Math.max(KF_TABLE.scale_min, Math.min(KF_TABLE.scale_max, v)) * 1000) / 1000;
}

export interface StickerKeyframeTarget {
  id: string;
  at: number;
  startNx: number;
  startNy: number;
  startKfScale: number;
  baseSize: number;
  isAtCap: boolean;
}

export function captureStickerKeyframeTarget(
  ov: Overlay,
  at: number,
): StickerKeyframeTarget | null {
  if (ov.type !== "sticker") return null;
  const kfs = readStickerKeyframes(ov);
  if (kfs.length === 0) return null;
  const style = readStickerStyle(ov.style);
  const baseSize = typeof style.size === "number" && style.size > 0 ? style.size : 160;
  const state = keyframeState(kfs, at - ov.start);
  const existingIdx = keyframeAtPlayhead(ov, at);
  return {
    id: ov.id,
    at,
    startNx: state.x,
    startNy: state.y,
    startKfScale: state.scale,
    baseSize,
    isAtCap: kfs.length >= MAX_KEYFRAMES && existingIdx === null,
  };
}

export function buildStickerKfDragAction(
  target: StickerKeyframeTarget,
  dxPx: number,
  dyPx: number,
  canvasWidth: number,
  canvasHeight: number,
): { action: EditAction | null; isNoop: boolean; capped: boolean } {
  if (target.isAtCap) {
    return { action: null, isNoop: true, capped: true };
  }
  const nx = clamp01(target.startNx + dxPx / canvasWidth);
  const ny = clamp01(target.startNy + dyPx / canvasHeight);
  return {
    action: {
      type: "setStickerKeyframe",
      id: target.id,
      at: target.at,
      patch: { x: nx, y: ny },
    },
    isNoop: nx === target.startNx && ny === target.startNy,
    capped: false,
  };
}

export function buildStickerKfResizeAction(
  target: StickerKeyframeTarget,
  startDist: number,
  curDist: number,
): { action: EditAction | null; isNoop: boolean; capped: boolean } {
  if (target.isAtCap) {
    return { action: null, isNoop: true, capped: true };
  }
  const safeStart = Math.max(1, startDist);
  const ratio = Math.max(0.05, curDist / safeStart);
  const nextSize = target.baseSize * target.startKfScale * ratio;
  const nextScale = clampScale(nextSize / target.baseSize);
  return {
    action: {
      type: "setStickerKeyframe",
      id: target.id,
      at: target.at,
      patch: { scale: nextScale },
    },
    isNoop: Math.abs(nextScale - target.startKfScale) < 1e-4,
    capped: false,
  };
}

export function buildStickerKfArrowAction(
  ov: Overlay,
  at: number,
  key: string,
  shiftKey: boolean,
  cache: Record<string, { x: number; y: number }>,
): { action: EditAction | null; capped: boolean } {
  const target = captureStickerKeyframeTarget(ov, at);
  if (!target) return { action: null, capped: false };
  if (target.isAtCap) return { action: null, capped: true };

  const step = shiftKey ? 0.05 : 0.01;
  const dx = key === "ArrowLeft" ? -step : key === "ArrowRight" ? step : 0;
  const dy = key === "ArrowUp" ? -step : key === "ArrowDown" ? step : 0;
  const cacheKey = `${target.id}@${target.at.toFixed(3)}`;
  const base = cache[cacheKey] ?? { x: target.startNx, y: target.startNy };
  const next = { x: clamp01(base.x + dx), y: clamp01(base.y + dy) };
  if (next.x === base.x && next.y === base.y) {
    return { action: null, capped: false };
  }
  cache[cacheKey] = next;
  return {
    action: {
      type: "setStickerKeyframe",
      id: target.id,
      at: target.at,
      patch: next,
    },
    capped: false,
  };
}
