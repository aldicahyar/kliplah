export type OverlayType = "label" | "arrow" | "emoji";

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
  style: OverlayStyle;
  [key: string]: unknown;
}

export const MIN_OVERLAY_SEC = 0.2;
export const OVERLAY_NUDGE_SEC = 0.1;

const KNOWN_TYPES = new Set<string>(["label", "arrow", "emoji"]);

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
    if (typeStr === "arrow" || typeStr === "emoji") {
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
