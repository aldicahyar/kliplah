import stickerKeyframeTable from "../../../shared/sticker_keyframes.json";
import { SHAPE_DEFAULTS, type ShapeKind } from "../editor/shapes";
import type { StickerKeyframe } from "../editor/stickerKeyframes";

export type OverlayType = "label" | "arrow" | "emoji" | "shape" | "sticker";

export const MAX_STICKERS = 20;
export const MAX_SHAPES = 30;

export interface NewInOutAnimation {
  in: string;
  out: string;
}

/** Stored in and out animation of a hook or label; anything missing or malformed means none. */
export function readInOutAnimation(value: unknown): NewInOutAnimation {
  const stored: { in?: unknown; out?: unknown } =
    typeof value === "object" && value !== null ? value : {};
  return {
    in: typeof stored.in === "string" ? stored.in : "none",
    out: typeof stored.out === "string" ? stored.out : "none",
  };
}

export interface ShapeStyle {
  shape: ShapeKind;
  w: number;
  h: number;
  fill: string | null;
  outline_color: string;
  outline_width: number;
  opacity: number;
  animation?: NewInOutAnimation | null;
}

export type StickerSource =
  | { kind: "emoji"; emoji: string; aspect?: number }
  | { kind: "asset"; asset_id: string; aspect: number };

export interface StickerStyle {
  size: number;
  opacity: number;
  animation?: NewInOutAnimation | null;
  keyframes?: StickerKeyframe[] | null;
}

export interface OverlayBoxStyle {
  enabled?: boolean;
  color?: string;
  opacity?: number;
  padding?: number;
  [key: string]: unknown;
}

export interface OverlayStyle {
  size?: number;
  color?: string;
  box?: OverlayBoxStyle;
  [key: string]: unknown;
}

export interface Overlay {
  id: string;
  type: OverlayType;
  start: number;
  end: number;
  x: number;
  y: number;
  rotation: number;
  text?: string | null;
  emoji?: string | null;
  source?: StickerSource | null;
  style: OverlayStyle;
  [key: string]: unknown;
}

export const MIN_OVERLAY_SEC = 0.2;
export const OVERLAY_NUDGE_SEC = 0.1;

const KNOWN_TYPES = new Set<string>(["label", "arrow", "emoji", "shape", "sticker"]);

function r3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function r4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function clamp01(value: number): number {
  return r4(clamp(value, 0, 1));
}

function makeId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `lbl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function roundKeyframeT(v: number): number {
  return r3(clamp(v, stickerKeyframeTable.t_min, stickerKeyframeTable.t_max));
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isOverlayType(value: unknown): value is OverlayType {
  return typeof value === "string" && KNOWN_TYPES.has(value);
}

function isStickerKeyframe(value: unknown): value is StickerKeyframe {
  return (
    isRecord(value) &&
    typeof value.t === "number" &&
    Number.isFinite(value.t) &&
    typeof value.x === "number" &&
    Number.isFinite(value.x) &&
    typeof value.y === "number" &&
    Number.isFinite(value.y) &&
    typeof value.scale === "number" &&
    Number.isFinite(value.scale) &&
    typeof value.opacity === "number" &&
    Number.isFinite(value.opacity) &&
    (value.ease === "linear" || value.ease === "easeInOutSine")
  );
}

function readAnimation(value: unknown): NewInOutAnimation | null | undefined {
  if (value === null) return null;
  if (!isRecord(value)) return undefined;
  if (typeof value.in === "string" || typeof value.out === "string") {
    return {
      in: typeof value.in === "string" ? value.in : "none",
      out: typeof value.out === "string" ? value.out : "none",
    };
  }
  return undefined;
}

export function readStickerStyle(style: unknown): Partial<StickerStyle> {
  if (!isRecord(style)) return {};
  const out: Partial<StickerStyle> = {};
  if (typeof style.size === "number" && Number.isFinite(style.size)) {
    out.size = style.size;
  }
  if (typeof style.opacity === "number" && Number.isFinite(style.opacity)) {
    out.opacity = style.opacity;
  }
  const anim = readAnimation(style.animation);
  if (anim !== undefined) {
    out.animation = anim;
  }
  if (style.keyframes === null) {
    out.keyframes = null;
  } else if (Array.isArray(style.keyframes) && style.keyframes.every(isStickerKeyframe)) {
    out.keyframes = style.keyframes;
  }
  return out;
}

function shiftStickerKeyframesStyle(
  style: OverlayStyle,
  deltaStart: number,
): OverlayStyle {
  const kfs = readStickerStyle(style).keyframes;
  if (!kfs || kfs.length === 0 || Math.abs(deltaStart) <= 1e-9) {
    return style;
  }
  return {
    ...style,
    keyframes: kfs.map((kf) => ({ ...kf, t: roundKeyframeT(kf.t - deltaStart) })),
  };
}

export function parseOverlays(raw: unknown[]): Overlay[] {
  const out: Overlay[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const obj = item;
    const typeStr: OverlayType = isOverlayType(obj.type) ? obj.type : "label";
    const id = typeof obj.id === "string" && obj.id ? obj.id : makeId();
    if (
      typeStr === "arrow" ||
      typeStr === "emoji" ||
      typeStr === "shape" ||
      typeStr === "sticker"
    ) {
      let style = obj.style;
      if (typeStr === "sticker" && isRecord(style)) {
        const stCopy: Record<string, unknown> = { ...style };
        if (Array.isArray(stCopy.keyframes)) {
          if (stCopy.keyframes.length === 0) {
            delete stCopy.keyframes;
          } else {
            stCopy.keyframes = stCopy.keyframes.map((kf) =>
              isRecord(kf) ? { ...kf } : kf,
            );
          }
        }
        style = stCopy;
      }
      out.push({
        ...obj,
        id,
        type: typeStr,
        ...(style !== undefined ? { style } : {}),
      } as Overlay);
      continue;
    }
    const style = isRecord(obj.style) ? { ...(obj.style as OverlayStyle) } : {};
    out.push({
      ...obj,
      id,
      type: typeStr,
      start: typeof obj.start === "number" ? obj.start : 0,
      end: typeof obj.end === "number" ? obj.end : 0,
      x: typeof obj.x === "number" ? clamp01(obj.x) : 0.5,
      y: typeof obj.y === "number" ? clamp01(obj.y) : 0.35,
      rotation: typeof obj.rotation === "number" ? obj.rotation : 0,
      text: typeof obj.text === "string" ? obj.text : (obj.text === null ? null : undefined),
      emoji: typeof obj.emoji === "string" ? obj.emoji : (obj.emoji === null ? null : undefined),
      style,
    });
  }
  return out;
}

export function newLabel(t: number, duration: number): Overlay {
  const maxDur = Math.max(MIN_OVERLAY_SEC, duration);
  const start = r3(clamp(t, 0, Math.max(0, maxDur - MIN_OVERLAY_SEC)));
  const end = r3(Math.min(start + 3, maxDur));
  return {
    id: makeId(),
    type: "label",
    start,
    end,
    x: 0.5,
    y: 0.35,
    rotation: 0,
    text: "Teks baru",
    style: {},
  };
}

export function isStickerGroupType(type: OverlayType): boolean {
  return type === "sticker" || type === "emoji";
}

export function isShapeGroupType(type: OverlayType): boolean {
  return type === "shape" || type === "arrow";
}

export function countStickers(overlays: Overlay[]): number {
  let n = 0;
  for (const ov of overlays) {
    if (isStickerGroupType(ov.type)) n += 1;
  }
  return n;
}

export function countShapes(overlays: Overlay[]): number {
  let n = 0;
  for (const ov of overlays) {
    if (isShapeGroupType(ov.type)) n += 1;
  }
  return n;
}

/** Convert a Twemoji character (ignoring U+FE0F) into its served PNG path under /api/system/emoji/. */
export function emojiFileUrl(emoji: string): string {
  const parts: string[] = [];
  for (const ch of Array.from(emoji.trim())) {
    const cp = ch.codePointAt(0);
    if (cp !== undefined && cp !== 0xfe0f) {
      parts.push(cp.toString(16));
    }
  }
  return parts.length > 0 ? `/api/system/emoji/${parts.join("-")}.png` : "";
}

export function newShape(
  kind: ShapeKind,
  t: number,
  duration: number,
  preset?: Partial<ShapeStyle>,
): Overlay {
  const maxDur = Math.max(MIN_OVERLAY_SEC, duration);
  const start = r3(clamp(t, 0, Math.max(0, maxDur - MIN_OVERLAY_SEC)));
  const end = r3(Math.min(start + 3, maxDur));
  const def = SHAPE_DEFAULTS[kind];
  const style: ShapeStyle = {
    shape: kind,
    w: preset?.w ?? def.w,
    h: preset?.h ?? def.h,
    fill: preset && "fill" in preset ? (preset.fill ?? null) : def.fill,
    outline_color: preset?.outline_color ?? def.outline_color,
    outline_width: preset?.outline_width ?? def.outline_width,
    opacity: preset?.opacity ?? 1,
    animation: preset?.animation ?? null,
  };
  return {
    id: makeId(),
    type: "shape",
    start,
    end,
    x: 0.5,
    y: 0.5,
    rotation: 0,
    style: { ...style },
  };
}

export function newEmojiSticker(emoji: string, t: number, duration: number): Overlay {
  const maxDur = Math.max(MIN_OVERLAY_SEC, duration);
  const start = r3(clamp(t, 0, Math.max(0, maxDur - MIN_OVERLAY_SEC)));
  const end = r3(Math.min(start + 3, maxDur));
  return {
    id: makeId(),
    type: "sticker",
    start,
    end,
    x: 0.5,
    y: 0.5,
    rotation: 0,
    source: { kind: "emoji", emoji },
    style: { size: 160, opacity: 1, animation: null },
  };
}

export function assetStickerSpec(asset: {
  id: string;
  width?: number | null;
  height?: number | null;
}): { source: Extract<StickerSource, { kind: "asset" }>; size: number } {
  const w = typeof asset.width === "number" && asset.width > 0 ? asset.width : 480;
  const h = typeof asset.height === "number" && asset.height > 0 ? asset.height : w;
  const aspect = Math.round((w / h) * 1000000) / 1000000;
  const size = Math.max(24, Math.min(480, Math.round(w)));
  return {
    source: { kind: "asset", asset_id: asset.id, aspect },
    size,
  };
}

export function newAssetSticker(
  asset: { id: string; width?: number | null; height?: number | null },
  t: number,
  duration: number,
): Overlay {
  const maxDur = Math.max(MIN_OVERLAY_SEC, duration);
  const start = r3(clamp(t, 0, Math.max(0, maxDur - MIN_OVERLAY_SEC)));
  const end = r3(Math.min(start + 3, maxDur));
  const { source, size } = assetStickerSpec(asset);
  return {
    id: makeId(),
    type: "sticker",
    start,
    end,
    x: 0.5,
    y: 0.5,
    rotation: 0,
    source,
    style: { size, opacity: 1, animation: null },
  };
}

export function updateOverlay(
  overlays: Overlay[],
  id: string,
  patch: Partial<Overlay>,
  duration: number,
): Overlay[] {
  const maxDur = Math.max(MIN_OVERLAY_SEC, duration);
  return overlays.map((item) => {
    if (item.id !== id) return item;
    let nextStart = item.start;
    let nextEnd = item.end;
    let nextStyle = patch.style;

    if (typeof patch.start === "number" && typeof patch.end === "number") {
      nextStart = r3(clamp(patch.start, 0, Math.max(0, maxDur - MIN_OVERLAY_SEC)));
      nextEnd = r3(clamp(patch.end, Math.min(maxDur, nextStart + MIN_OVERLAY_SEC), maxDur));
    } else if (typeof patch.start === "number") {
      const upper = Math.max(0, item.end - MIN_OVERLAY_SEC);
      nextStart = r3(clamp(patch.start, 0, upper));
      if (item.type === "sticker") {
        nextStyle = shiftStickerKeyframesStyle(patch.style ?? item.style, r3(nextStart - item.start));
      }
    } else if (typeof patch.end === "number") {
      const lower = Math.min(maxDur, item.start + MIN_OVERLAY_SEC);
      nextEnd = r3(clamp(patch.end, lower, maxDur));
    }

    const nextX = typeof patch.x === "number" ? clamp01(patch.x) : item.x;
    const nextY = typeof patch.y === "number" ? clamp01(patch.y) : item.y;

    return {
      ...item,
      ...patch,
      ...(nextStyle !== undefined ? { style: nextStyle } : {}),
      start: nextStart,
      end: nextEnd,
      x: nextX,
      y: nextY,
    };
  });
}

export function nudgePosition(overlay: Overlay, dx: number, dy: number): Overlay {
  return {
    ...overlay,
    x: clamp01(overlay.x + dx),
    y: clamp01(overlay.y + dy),
  };
}

export function removeOverlay(
  overlays: Overlay[],
  id: string,
): { overlays: Overlay[]; removed: Overlay | null; index: number } {
  const index = overlays.findIndex((o) => o.id === id);
  if (index === -1) return { overlays, removed: null, index: -1 };
  const target = overlays[index];
  return {
    overlays: overlays.filter((o) => o.id !== id),
    removed: target,
    index,
  };
}

export function restoreOverlay(overlays: Overlay[], removed: Overlay, index?: number): Overlay[] {
  if (overlays.some((o) => o.id === removed.id)) return overlays;
  if (typeof index === "number" && index >= 0) {
    const insertAt = Math.min(index, overlays.length);
    return [...overlays.slice(0, insertAt), removed, ...overlays.slice(insertAt)];
  }
  return [...overlays, removed];
}
