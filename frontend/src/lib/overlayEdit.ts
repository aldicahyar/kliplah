import { SHAPE_DEFAULTS, type ShapeKind } from "../editor/shapes";

export type OverlayType = "label" | "arrow" | "emoji" | "shape" | "sticker";

export const MAX_STICKERS = 20;
export const MAX_SHAPES = 30;

export interface NewInOutAnimation {
  in: string;
  out: string;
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

export function parseOverlays(raw: unknown[]): Overlay[] {
  const out: Overlay[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const typeStr = typeof obj.type === "string" && KNOWN_TYPES.has(obj.type) ? obj.type : "label";
    const id = typeof obj.id === "string" && obj.id ? obj.id : makeId();
    if (
      typeStr === "arrow" ||
      typeStr === "emoji" ||
      typeStr === "shape" ||
      typeStr === "sticker"
    ) {
      out.push({
        ...obj,
        id,
        type: typeStr as OverlayType,
      } as Overlay);
      continue;
    }
    const style =
      obj.style && typeof obj.style === "object" && !Array.isArray(obj.style)
        ? { ...(obj.style as OverlayStyle) }
        : {};
    out.push({
      ...obj,
      id,
      type: typeStr as OverlayType,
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
    style: style as unknown as OverlayStyle,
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
    style: { size: 160, opacity: 1, animation: null } as unknown as OverlayStyle,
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
    style: { size, opacity: 1, animation: null } as unknown as OverlayStyle,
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

    if (typeof patch.start === "number" && typeof patch.end === "number") {
      nextStart = r3(clamp(patch.start, 0, Math.max(0, maxDur - MIN_OVERLAY_SEC)));
      nextEnd = r3(clamp(patch.end, Math.min(maxDur, nextStart + MIN_OVERLAY_SEC), maxDur));
    } else if (typeof patch.start === "number") {
      const upper = Math.max(0, item.end - MIN_OVERLAY_SEC);
      nextStart = r3(clamp(patch.start, 0, upper));
    } else if (typeof patch.end === "number") {
      const lower = Math.min(maxDur, item.start + MIN_OVERLAY_SEC);
      nextEnd = r3(clamp(patch.end, lower, maxDur));
    }

    const nextX = typeof patch.x === "number" ? clamp01(patch.x) : item.x;
    const nextY = typeof patch.y === "number" ? clamp01(patch.y) : item.y;

    return {
      ...item,
      ...patch,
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
