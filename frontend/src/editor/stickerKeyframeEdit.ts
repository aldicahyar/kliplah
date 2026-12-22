import { readStickerStyle, roundKeyframeT, type Overlay } from "../lib/overlayEdit";
import {
  DEFAULT_EASE,
  KF_TABLE,
  MAX_KEYFRAMES,
  MIN_GAP_S,
  isKeyframeEase,
  keyframeAtPlayhead,
  keyframeState,
  readStickerKeyframes,
  type KeyframeEase,
  type StickerKeyframe,
} from "./stickerKeyframes";
import { clampUnit, hasZoomPan, zoomCenter, type ZoomEffect } from "./videoEffects";

const MIN_STICKER_SIZE = 24;
const MAX_STICKER_SIZE = 1080;
const PAN_DEFAULT_OFFSET_X = 0.2;
const PAN_RIGHT_EDGE_X = 0.8;
const GAP_EPS = 1e-9;

function r3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function r4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function clampCoord(v: number): number {
  return r4(clampUnit(v));
}

function withKeyframes(overlay: Overlay, nextKfs: StickerKeyframe[]): Overlay {
  return {
    ...overlay,
    style: {
      ...overlay.style,
      keyframes: nextKfs,
    },
  };
}

function withoutKeyframes(overlay: Overlay, x: number, y: number, size: number, opacity: number): Overlay {
  const nextStyle: Record<string, unknown> = { ...overlay.style, size, opacity };
  delete nextStyle.keyframes;
  return {
    ...overlay,
    x: clampCoord(x),
    y: clampCoord(y),
    style: nextStyle,
  };
}

function hasGapConflict(kfs: ReadonlyArray<StickerKeyframe>, t: number, skipIndex = -1): boolean {
  for (let i = 0; i < kfs.length; i += 1) {
    if (i === skipIndex) continue;
    if (Math.abs(kfs[i].t - t) < MIN_GAP_S - GAP_EPS) {
      return true;
    }
  }
  return false;
}

export function foldKeyframesToBase(overlay: Overlay, at: number): Overlay {
  const kfs = readStickerKeyframes(overlay);
  if (kfs.length === 0) return overlay;
  const style = readStickerStyle(overlay.style);
  const baseSize = typeof style.size === "number" ? style.size : 160;
  const baseOpacity = typeof style.opacity === "number" ? style.opacity : 1;
  const inside = at >= overlay.start - GAP_EPS && at <= overlay.end + GAP_EPS;
  const st = inside
    ? keyframeState(kfs, at - overlay.start)
    : { x: kfs[0].x, y: kfs[0].y, scale: kfs[0].scale, opacity: kfs[0].opacity };
  const nextSize = Math.round(clamp(baseSize * st.scale, MIN_STICKER_SIZE, MAX_STICKER_SIZE));
  const nextOpacity = r3(clampUnit(baseOpacity * st.opacity));
  return withoutKeyframes(overlay, st.x, st.y, nextSize, nextOpacity);
}

export function addKeyframeAt(overlay: Overlay, at: number): Overlay {
  if (overlay.type !== "sticker") return overlay;
  const kfs = readStickerKeyframes(overlay);
  if (keyframeAtPlayhead(overlay, at) !== null) return overlay;
  if (kfs.length >= MAX_KEYFRAMES) return overlay;
  const u = roundKeyframeT(at - overlay.start);
  if (hasGapConflict(kfs, u)) return overlay;

  let kf: StickerKeyframe;
  if (kfs.length === 0) {
    kf = {
      t: u,
      x: clampCoord(overlay.x),
      y: clampCoord(overlay.y),
      scale: 1,
      opacity: 1,
      ease: DEFAULT_EASE,
    };
  } else {
    const st = keyframeState(kfs, u);
    kf = {
      t: u,
      x: clampCoord(st.x),
      y: clampCoord(st.y),
      scale: r3(clamp(st.scale, KF_TABLE.scale_min, KF_TABLE.scale_max)),
      opacity: r3(clamp(st.opacity, KF_TABLE.opacity_min, KF_TABLE.opacity_max)),
      ease: DEFAULT_EASE,
    };
  }
  const next = [...kfs, kf].sort((a, b) => a.t - b.t);
  return withKeyframes(overlay, next);
}

export function setKeyframeAt(
  overlay: Overlay,
  at: number,
  patch: Partial<Pick<StickerKeyframe, "x" | "y" | "scale" | "opacity">>,
): Overlay {
  if (overlay.type !== "sticker") return overlay;
  const kfs = readStickerKeyframes(overlay);
  const idx = keyframeAtPlayhead(overlay, at);
  if (idx !== null) {
    const cur = kfs[idx];
    const updated: StickerKeyframe = {
      ...cur,
      ...(typeof patch.x === "number" && Number.isFinite(patch.x) ? { x: clampCoord(patch.x) } : {}),
      ...(typeof patch.y === "number" && Number.isFinite(patch.y) ? { y: clampCoord(patch.y) } : {}),
      ...(typeof patch.scale === "number" && Number.isFinite(patch.scale)
        ? { scale: r3(clamp(patch.scale, KF_TABLE.scale_min, KF_TABLE.scale_max)) }
        : {}),
      ...(typeof patch.opacity === "number" && Number.isFinite(patch.opacity)
        ? { opacity: r3(clamp(patch.opacity, KF_TABLE.opacity_min, KF_TABLE.opacity_max)) }
        : {}),
    };
    if (
      updated.x === cur.x &&
      updated.y === cur.y &&
      updated.scale === cur.scale &&
      updated.opacity === cur.opacity
    ) {
      return overlay;
    }
    const next = kfs.slice();
    next[idx] = updated;
    return withKeyframes(overlay, next);
  }

  if (kfs.length >= MAX_KEYFRAMES) return overlay;
  const u = roundKeyframeT(at - overlay.start);
  if (hasGapConflict(kfs, u)) return overlay;

  const base =
    kfs.length === 0
      ? { x: overlay.x, y: overlay.y, scale: 1, opacity: 1 }
      : keyframeState(kfs, u);
  const newKf: StickerKeyframe = {
    t: u,
    x: clampCoord(typeof patch.x === "number" && Number.isFinite(patch.x) ? patch.x : base.x),
    y: clampCoord(typeof patch.y === "number" && Number.isFinite(patch.y) ? patch.y : base.y),
    scale: r3(
      clamp(
        typeof patch.scale === "number" && Number.isFinite(patch.scale) ? patch.scale : base.scale,
        KF_TABLE.scale_min,
        KF_TABLE.scale_max,
      ),
    ),
    opacity: r3(
      clamp(
        typeof patch.opacity === "number" && Number.isFinite(patch.opacity)
          ? patch.opacity
          : base.opacity,
        KF_TABLE.opacity_min,
        KF_TABLE.opacity_max,
      ),
    ),
    ease: DEFAULT_EASE,
  };
  const next = [...kfs, newKf].sort((a, b) => a.t - b.t);
  return withKeyframes(overlay, next);
}

export function removeKeyframeAt(overlay: Overlay, index: number, at: number): Overlay {
  const kfs = readStickerKeyframes(overlay);
  if (index < 0 || index >= kfs.length) return overlay;
  if (kfs.length === 1) {
    return foldKeyframesToBase(overlay, at);
  }
  return withKeyframes(
    overlay,
    kfs.filter((_, i) => i !== index),
  );
}

export function clearAllKeyframes(overlay: Overlay, at: number): Overlay {
  if (readStickerKeyframes(overlay).length === 0) return overlay;
  return foldKeyframesToBase(overlay, at);
}

export function moveKeyframeTime(overlay: Overlay, index: number, rawT: number): Overlay {
  const kfs = readStickerKeyframes(overlay);
  if (index < 0 || index >= kfs.length || !Number.isFinite(rawT)) return overlay;
  const cur = kfs[index];
  const blockLen = Math.max(0, r3(overlay.end - overlay.start));
  let lo = 0;
  let hi = blockLen;
  if (index > 0) {
    lo = Math.max(lo, Math.ceil((kfs[index - 1].t + MIN_GAP_S) * 1000) / 1000);
  }
  if (index < kfs.length - 1) {
    hi = Math.min(hi, Math.floor((kfs[index + 1].t - MIN_GAP_S) * 1000) / 1000);
  }
  if (hi < lo) return overlay;
  const nextT = r3(clamp(rawT, lo, hi));
  if (nextT === cur.t) return overlay;
  const next = kfs.slice();
  next[index] = { ...cur, t: nextT };
  return withKeyframes(overlay, next);
}

export function setKeyframeEase(
  overlay: Overlay,
  index: number,
  ease: KeyframeEase,
): Overlay {
  const kfs = readStickerKeyframes(overlay);
  if (index < 0 || index >= kfs.length || !isKeyframeEase(ease)) return overlay;
  if (kfs[index].ease === ease) return overlay;
  const next = kfs.slice();
  next[index] = { ...kfs[index], ease };
  return withKeyframes(overlay, next);
}

export function shiftRightSplitKeyframes(
  item: Overlay,
  origStart: number,
  splitT: number,
): Overlay {
  const kfs = readStickerKeyframes(item);
  if (kfs.length === 0) return item;
  const delta = r3(splitT - origStart);
  const shifted = kfs.map((kf) => ({ ...kf, t: roundKeyframeT(kf.t - delta) }));
  return withKeyframes(item, shifted);
}

export function setZoomPan(zoom: ZoomEffect, on: boolean): ZoomEffect {
  const alreadyOn = hasZoomPan(zoom);
  if (on) {
    if (alreadyOn) return zoom;
    const offset = zoom.x > PAN_RIGHT_EDGE_X ? -PAN_DEFAULT_OFFSET_X : PAN_DEFAULT_OFFSET_X;
    return {
      ...zoom,
      end_x: clampCoord(zoom.x + offset),
      end_y: clampCoord(zoom.y),
    };
  }
  if (!alreadyOn) return zoom;
  const copy: ZoomEffect = { ...zoom };
  delete copy.end_x;
  delete copy.end_y;
  return copy;
}

export function splitZoomPair(
  orig: ZoomEffect,
  splitT: number,
  newId: string,
): [ZoomEffect, ZoomEffect] {
  if (!hasZoomPan(orig)) {
    return [
      { ...orig, end: splitT },
      { ...orig, id: newId, start: splitT },
    ];
  }
  const [rawCx, rawCy] = zoomCenter(orig, splitT);
  const cx = clampCoord(rawCx);
  const cy = clampCoord(rawCy);
  return [
    { ...orig, end: splitT, end_x: cx, end_y: cy },
    { ...orig, id: newId, start: splitT, x: cx, y: cy, end_x: orig.end_x, end_y: orig.end_y },
  ];
}

export function parseZoomPanFields(obj: Record<string, unknown>): {
  end_x?: number;
  end_y?: number;
} {
  if (
    typeof obj.end_x === "number" &&
    Number.isFinite(obj.end_x) &&
    typeof obj.end_y === "number" &&
    Number.isFinite(obj.end_y)
  ) {
    return { end_x: clampCoord(obj.end_x), end_y: clampCoord(obj.end_y) };
  }
  return {};
}

export type StickerKeyframeAction =
  | { type: "setStickerKeyframe"; id: string; at: number; patch: Partial<Pick<StickerKeyframe, "x" | "y" | "scale" | "opacity">> }
  | { type: "addStickerKeyframe"; id: string; at: number }
  | { type: "removeStickerKeyframe"; id: string; index: number; at: number }
  | { type: "moveStickerKeyframe"; id: string; index: number; t: number }
  | { type: "setStickerKeyframeEase"; id: string; index: number; ease: KeyframeEase }
  | { type: "clearStickerKeyframes"; id: string; at: number };

export function applyStickerKeyframeAction(
  overlays: Overlay[],
  action: StickerKeyframeAction,
): Overlay[] {
  const idx = overlays.findIndex((o) => o.id === action.id);
  if (idx === -1) return overlays;
  const cur = overlays[idx];
  const next =
    action.type === "setStickerKeyframe"
      ? setKeyframeAt(cur, action.at, action.patch)
      : action.type === "addStickerKeyframe"
        ? addKeyframeAt(cur, action.at)
        : action.type === "removeStickerKeyframe"
          ? removeKeyframeAt(cur, action.index, action.at)
          : action.type === "moveStickerKeyframe"
            ? moveKeyframeTime(cur, action.index, action.t)
            : action.type === "setStickerKeyframeEase"
              ? setKeyframeEase(cur, action.index, action.ease)
              : clearAllKeyframes(cur, action.at);
  if (next === cur) return overlays;
  return overlays.map((o, i) => (i === idx ? next : o));
}

export function applyZoomPanPatch(
  cur: ZoomEffect,
  patch: Partial<Pick<ZoomEffect, "end_x" | "end_y">>,
): Partial<Pick<ZoomEffect, "end_x" | "end_y">> {
  const next: Partial<Pick<ZoomEffect, "end_x" | "end_y">> = {};
  if (typeof patch.end_x === "number" && Number.isFinite(patch.end_x)) {
    next.end_x = clampCoord(patch.end_x);
  }
  if (typeof patch.end_y === "number" && Number.isFinite(patch.end_y)) {
    next.end_y = clampCoord(patch.end_y);
  }
  if (next.end_x === undefined && next.end_y === undefined) {
    return {};
  }
  if (!hasZoomPan(cur)) {
    if (next.end_x === undefined) {
      next.end_x = clampCoord(cur.x);
    }
    if (next.end_y === undefined) {
      next.end_y = clampCoord(cur.y);
    }
  }
  return next;
}
