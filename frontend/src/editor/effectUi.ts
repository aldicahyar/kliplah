import type { DragEvent } from "react";
import {
  clampUnit,
  isTransitionType,
  isZoomMotion,
  type TransitionType,
  type ZoomMotion,
} from "./videoEffects";

export const COORD_STEP = 0.01;
export const COORD_SHIFT_STEP = 0.05;
export const COORD_PRECISION = 100;

export function roundCoord(val: number): number {
  return Math.round(clampUnit(val) * COORD_PRECISION) / COORD_PRECISION;
}

export const EFFECT_MIME = "application/x-kliplah-effect";
export const EFFECT_ZOOM_MIME = "application/x-kliplah-effect-zoom";
export const EFFECT_TRANSITION_MIME = "application/x-kliplah-effect-transition";

export type EffectDragPayload =
  | { kind: "zoom"; motion: ZoomMotion }
  | { kind: "transition"; type: TransitionType };

export function parseEffectDragPayload(raw: string): EffectDragPayload | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  if ("kind" in parsed && parsed.kind === "zoom") {
    if ("motion" in parsed && typeof parsed.motion === "string" && isZoomMotion(parsed.motion)) {
      return { kind: "zoom", motion: parsed.motion };
    }
    return null;
  }
  if ("kind" in parsed && parsed.kind === "transition") {
    if ("type" in parsed && typeof parsed.type === "string" && isTransitionType(parsed.type)) {
      return { kind: "transition", type: parsed.type };
    }
    return null;
  }
  return null;
}

export function setEffectDragData(
  e: DragEvent<HTMLElement>,
  payload: EffectDragPayload,
): void {
  if (!e.dataTransfer) return;
  const raw = JSON.stringify(payload);
  e.dataTransfer.setData(EFFECT_MIME, raw);
  e.dataTransfer.setData(
    payload.kind === "zoom" ? EFFECT_ZOOM_MIME : EFFECT_TRANSITION_MIME,
    "1",
  );
  e.dataTransfer.effectAllowed = "copy";
}

export function formatZoomScale(scale: number): string {
  const oneDec = Math.round(scale * 10);
  if (Math.abs(scale * 10 - oneDec) < 1e-4) {
    return scale.toFixed(1).replace(".", ",");
  }
  return scale.toFixed(2).replace(".", ",");
}

export function formatSecComma(sec: number): string {
  return (Math.round(sec * COORD_PRECISION) / COORD_PRECISION).toFixed(2).replace(".", ",");
}
