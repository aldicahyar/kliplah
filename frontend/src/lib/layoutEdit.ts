import type { SegmentColor } from "../editor/colorFilter";
import {
  isTransitionType,
  TABLE as VIDEO_FX_TABLE,
  type SegmentTransition,
} from "../editor/videoEffects";
import type { PersonName } from "./nameLabel";

export type Layout =
  | "face_crop"
  | "fit_blur"
  | "fit_solid"
  | "facecam_gameplay"
  | "gameplay_full"
  | "facecam_full"
  | "stack"
  | "people_split";

export type EditableLayout = Exclude<Layout, "stack" | "people_split">;

export interface LayoutSegment {
  start: number;
  end: number;
  layout: Layout;
  params: Record<string, unknown>;
  piece_index: number;
  user_override: boolean;
  color?: SegmentColor;
  transition?: SegmentTransition | null;
  person?: PersonName;
  [key: string]: unknown;
}

export interface ParamRange {
  min: number;
  max: number;
  default: number;
  optional?: boolean;
}

export const MIN_PART_SEC = 0.5;
export const BOUNDARY_NUDGE_SEC = 0.5;
export const ZOOM_RANGE: readonly [number, number] = [1, 3];

export const LAYOUT_PARAM_RANGES: Record<Layout, Record<string, ParamRange>> = {
  face_crop: {
    x: { min: 0, max: 1, default: 0.5 },
    zoom: { min: ZOOM_RANGE[0], max: ZOOM_RANGE[1], default: 1 },
    focus_y: { min: 0, max: 1, default: 0.5, optional: true },
  },
  fit_blur: {
    y: { min: -0.5, max: 0.5, default: 0 },
    scale: { min: 0.5, max: 1.5, default: 1 },
  },
  fit_solid: {
    y: { min: -0.5, max: 0.5, default: -0.15 },
    scale: { min: 0.5, max: 1.5, default: 1 },
  },
  facecam_gameplay: {
    split: { min: 0.15, max: 0.7, default: 0.34 },
    game_x: { min: 0, max: 1, default: 0.5 },
  },
  gameplay_full: {
    x: { min: 0, max: 1, default: 0.5 },
    zoom: { min: ZOOM_RANGE[0], max: ZOOM_RANGE[1], default: 1 },
    focus_y: { min: 0, max: 1, default: 0.5, optional: true },
  },
  facecam_full: {},
  stack: {},
  people_split: {},
};

export const LAYOUT_LABELS: Record<Layout, string> = {
  face_crop: "Wajah",
  fit_blur: "Penuh (latar blur)",
  fit_solid: "Penuh (latar polos)",
  facecam_gameplay: "Facecam + permainan",
  gameplay_full: "Permainan penuh",
  facecam_full: "Facecam penuh",
  stack: "Tumpuk dua sumber (tidak bisa disunting di sini)",
  people_split: "Bagi layar",
};

const BASE_LAYOUTS: readonly EditableLayout[] = ["face_crop", "fit_blur", "fit_solid"];
const FACECAM_LAYOUTS: readonly EditableLayout[] = [
  "facecam_gameplay",
  "gameplay_full",
  "facecam_full",
];

const KNOWN_LAYOUTS = new Set<string>([
  "face_crop",
  "fit_blur",
  "fit_solid",
  "facecam_gameplay",
  "gameplay_full",
  "facecam_full",
  "stack",
  "people_split",
]);

function r3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function defaultParamsForLayout(layout: Layout): Record<string, unknown> {
  const ranges = LAYOUT_PARAM_RANGES[layout];
  const out: Record<string, unknown> = {};
  for (const [key, spec] of Object.entries(ranges)) {
    if (spec.optional) continue;
    out[key] = spec.default;
  }
  if (layout === "fit_solid") {
    out.color = null;
  }
  return out;
}

export function normalizeSegmentTransition(raw: unknown): SegmentTransition | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const trType = obj.type;
  if (typeof trType !== "string" || !isTransitionType(trType)) {
    return null;
  }
  const durRaw =
    typeof obj.duration === "number" && Number.isFinite(obj.duration)
      ? obj.duration
      : VIDEO_FX_TABLE.transition.defaults[trType];
  const minDur = VIDEO_FX_TABLE.transition.duration_min;
  const maxDur = VIDEO_FX_TABLE.transition.duration_max;
  return {
    type: trType,
    duration: r3(clamp(durRaw, minDur, maxDur)),
  };
}

export function parseLayoutSegments(raw: unknown[]): LayoutSegment[] {
  const out: LayoutSegment[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const start = typeof obj.start === "number" ? obj.start : 0;
    const end = typeof obj.end === "number" ? obj.end : 0;
    const layoutStr = typeof obj.layout === "string" && KNOWN_LAYOUTS.has(obj.layout) ? obj.layout : "fit_blur";
    const params =
      obj.params && typeof obj.params === "object" && !Array.isArray(obj.params)
        ? { ...(obj.params as Record<string, unknown>) }
        : {};
    const seg: LayoutSegment = {
      ...obj,
      start,
      end,
      layout: layoutStr as Layout,
      params,
      piece_index: typeof obj.piece_index === "number" ? obj.piece_index : 0,
      user_override: Boolean(obj.user_override),
    };
    const normTr = out.length > 0 ? normalizeSegmentTransition(obj.transition) : null;
    if (normTr) {
      seg.transition = normTr;
    } else {
      delete seg.transition;
    }
    out.push(seg);
  }
  return out;
}

export function pieceBoundaries(
  pieces: Array<{ start: number; end: number; project_id?: string; projectId?: string }>,
): number[] {
  if (pieces.length <= 1) return [];
  const boundaries: number[] = [];
  let acc = 0;
  for (let i = 0; i < pieces.length - 1; i += 1) {
    acc = r3(acc + Math.max(0, pieces[i].end - pieces[i].start));
    boundaries.push(acc);
  }
  return boundaries;
}

/** A boundary belongs to the part that starts there, as on the stage; the end of the clip to the last part. */
function findSegmentIndexAt(segments: LayoutSegment[], t: number): number {
  const index = segments.findIndex((seg) => t >= seg.start && t < seg.end);
  if (index !== -1) return index;
  return segments.findIndex((seg) => Math.abs(t - seg.end) <= 1e-6);
}

export function canSplitAt(segments: LayoutSegment[], t: number, boundaries: number[]): boolean {
  if (boundaries.some((b) => Math.abs(b - t) < 1e-6)) return false;
  const idx = segments.findIndex((seg) => t > seg.start && t < seg.end);
  if (idx === -1) return false;
  const seg = segments[idx];
  if (seg.layout === "stack") return false;
  return t - seg.start >= MIN_PART_SEC && seg.end - t >= MIN_PART_SEC;
}

export function splitSegmentAt(segments: LayoutSegment[], t: number): LayoutSegment[] {
  const idx = segments.findIndex((seg) => t > seg.start && t < seg.end);
  if (idx === -1) return segments;
  const seg = segments[idx];
  const splitTime = r3(t);
  if (splitTime - seg.start < MIN_PART_SEC || seg.end - splitTime < MIN_PART_SEC) {
    return segments;
  }
  const left: LayoutSegment = {
    ...seg,
    end: splitTime,
    params: { ...seg.params },
    user_override: true,
  };
  const right: LayoutSegment = {
    ...seg,
    start: splitTime,
    params: { ...seg.params },
    user_override: true,
  };
  delete right.transition;
  return [...segments.slice(0, idx), left, right, ...segments.slice(idx + 1)];
}

export function carryTransitionsByTime(
  prevSegments: LayoutSegment[],
  nextSegments: LayoutSegment[],
): LayoutSegment[] {
  const byStart: Array<{ t: number; tr: SegmentTransition }> = [];
  for (let i = 1; i < prevSegments.length; i += 1) {
    const tr = normalizeSegmentTransition(prevSegments[i].transition);
    if (tr) {
      byStart.push({ t: prevSegments[i].start, tr });
    }
  }
  return nextSegments.map((seg, i) => {
    const copy = { ...seg };
    delete copy.transition;
    if (i === 0) return copy;
    const hit = byStart.find((item) => Math.abs(item.t - seg.start) <= 1e-3);
    if (hit) {
      copy.transition = { ...hit.tr };
    }
    return copy;
  });
}

export function splitSegmentsAtBoundaries(
  segments: LayoutSegment[],
  boundaries: number[],
): LayoutSegment[] {
  if (segments.length === 0 || boundaries.length === 0) return segments;
  let out = segments;
  for (let bIdx = 0; bIdx < boundaries.length; bIdx += 1) {
    const b = r3(boundaries[bIdx]);
    const next: LayoutSegment[] = [];
    for (const seg of out) {
      if (b > seg.start + 1e-6 && b < seg.end - 1e-6) {
        const left: LayoutSegment = {
          ...seg,
          end: b,
          params: { ...seg.params },
        };
        const right: LayoutSegment = {
          ...seg,
          start: b,
          params: { ...seg.params },
          piece_index: bIdx + 1,
        };
        delete right.transition;
        next.push(left, right);
      } else {
        const copy = { ...seg };
        if (seg.start >= b - 1e-6) {
          copy.piece_index = bIdx + 1;
        }
        next.push(copy);
      }
    }
    out = next;
  }
  return out;
}

export function canMergeWithNext(segments: LayoutSegment[], index: number): boolean {
  if (index < 0 || index >= segments.length - 1) return false;
  if (segments[index].layout === "stack" || segments[index + 1].layout === "stack") return false;
  return segments[index].piece_index === segments[index + 1].piece_index;
}

export function mergeSegmentWithNext(segments: LayoutSegment[], index: number): LayoutSegment[] {
  if (!canMergeWithNext(segments, index)) return segments;
  const current = segments[index];
  const next = segments[index + 1];
  const merged: LayoutSegment = {
    ...current,
    end: next.end,
    params: { ...current.params },
    user_override: true,
  };
  return [...segments.slice(0, index), merged, ...segments.slice(index + 2)];
}

export function moveBoundary(
  segments: LayoutSegment[],
  index: number,
  newEnd: number,
  boundaries: number[],
): LayoutSegment[] {
  if (!canMergeWithNext(segments, index)) return segments;
  const left = segments[index];
  const right = segments[index + 1];
  let minEnd = left.start + MIN_PART_SEC;
  let maxEnd = right.end - MIN_PART_SEC;
  for (const b of boundaries) {
    if (b >= left.start && b <= left.end && Math.abs(b - left.end) > 1e-6) {
      minEnd = Math.max(minEnd, b);
    }
    if (b >= right.start && b <= right.end && Math.abs(b - right.start) > 1e-6) {
      maxEnd = Math.min(maxEnd, b);
    }
  }
  if (minEnd > maxEnd) return segments;
  const clamped = r3(clamp(newEnd, minEnd, maxEnd));
  if (Math.abs(clamped - left.end) < 1e-6) return segments;

  return segments.map((seg, i) => {
    if (i === index) return { ...seg, end: clamped, user_override: true };
    if (i === index + 1) return { ...seg, start: clamped, user_override: true };
    return seg;
  });
}

export function setSegmentLayout(
  segment: LayoutSegment,
  layout: EditableLayout,
  defaults?: Record<string, unknown>,
): LayoutSegment {
  return {
    ...segment,
    layout,
    params: defaults ? { ...defaults } : defaultParamsForLayout(layout),
    user_override: true,
  };
}

export function setSegmentParam(
  segment: LayoutSegment,
  key: string,
  value: unknown,
): LayoutSegment {
  if (value === undefined) {
    const nextParams = { ...segment.params };
    delete nextParams[key];
    return {
      ...segment,
      params: nextParams,
      user_override: true,
    };
  }
  const ranges = LAYOUT_PARAM_RANGES[segment.layout];
  const spec = ranges?.[key];
  let nextValue = value;
  if (spec && typeof value === "number" && Number.isFinite(value)) {
    nextValue = r3(clamp(value, spec.min, spec.max));
  }
  return {
    ...segment,
    params: {
      ...segment.params,
      [key]: nextValue,
    },
    user_override: true,
  };
}

export function availableLayouts(hasFacecam: boolean): EditableLayout[] {
  return hasFacecam ? [...BASE_LAYOUTS, ...FACECAM_LAYOUTS] : [...BASE_LAYOUTS];
}

export { findSegmentIndexAt };
