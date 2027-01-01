import { isWideCanvas, roundHalfUp, type OutputCanvas } from "../editor/canvas";
import { lineHeight, textWidth } from "../editor/captionLayout";
import type { BoxRect } from "../editor/textBox";
import { sanitizeAssText } from "./assText";
import { isRecord } from "./overlayEdit";
import { splitParts } from "./peopleSplit";
import { NAME_TABLE, TITLE_PANEL_LOOKS, TITLE_PANEL_LOOK_LIST } from "./titlePanel";

export interface PersonName {
  name: string;
  role: string;
}

export interface NameLabelStyle {
  look: string;
  fontFamily: string;
  size: number;
  background: string | null;
  color: string;
  accent: string;
  x: number | null;
  y: number | null;
}

export interface NameLabelMetrics {
  size: number;
  roleSize: number;
  rowStep: number;
  padH: number;
  padV: number;
  lineW: number;
  nameCyRel: number;
  roleCyRel: number;
  width: number;
  height: number;
}

export interface NameLabelLayout {
  size: number;
  roleSize: number;
  rect: BoxRect;
  padH: number;
  padV: number;
}

export interface NameSpan {
  start: number;
  end: number;
  person: PersonName;
  region: BoxRect;
  isFirst: boolean;
}

const DEFAULT_LOOK = TITLE_PANEL_LOOK_LIST[0];
const LINE_WIDTH_RATIO = 0.16;
const PAD_H_RATIO = 0.34;
const PILL_PAD_H_RATIO = 0.5;
const PAD_V_RATIO = 0.16;
const JOIN_EPS_S = 1e-3;

function strOr(value: unknown, fallback: string): string {
  return typeof value === "string" && value ? value : fallback;
}

function numOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function nullableNum(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** Read and normalize `style.name_label` with Krem Merah defaults. */
export function readNameLabel(style: Record<string, unknown> | null | undefined): NameLabelStyle {
  const raw = isRecord(style) && isRecord(style.name_label) ? style.name_label : {};
  const rawLook = strOr(raw.look, DEFAULT_LOOK.id);
  const look = TITLE_PANEL_LOOKS.get(rawLook) ?? DEFAULT_LOOK;
  const bg = "background" in raw ? (typeof raw.background === "string" ? raw.background : null) : look.name_label.background;
  return {
    look: look.id,
    fontFamily: strOr(raw.font_family, "Rubik Bold"),
    size: numOr(raw.size, 76),
    background: bg,
    color: strOr(raw.color, look.name_label.color),
    accent: strOr(raw.accent, look.name_label.accent),
    x: nullableNum(raw.x),
    y: nullableNum(raw.y),
  };
}

/** Measure one label at font `size`, matching `measure_name_label` in backend/app/domain/name_label.py. */
export function measureNameLabel(
  name: string,
  role: string,
  style: NameLabelStyle,
  size: number,
): NameLabelMetrics {
  const look = TITLE_PANEL_LOOKS.get(style.look) ?? DEFAULT_LOOK;
  const lookCfg = look.name_label;
  const hasBg = style.background !== null;
  const lineW = lookCfg.line ? roundHalfUp(size * LINE_WIDTH_RATIO) : 0;
  const padH = roundHalfUp(size * (lookCfg.radius > 0 ? PILL_PAD_H_RATIO : PAD_H_RATIO));
  const padV = hasBg ? roundHalfUp(size * PAD_V_RATIO) : 0;
  const roleSize = Math.max(1, roundHalfUp(size * NAME_TABLE.role_size_ratio));
  const rowStep = size * NAME_TABLE.row_step_ratio;

  const nameLh = lineHeight(style.fontFamily, size);
  const roleLh = role ? lineHeight(style.fontFamily, roleSize) : 0;
  const nameW = textWidth(name, style.fontFamily, size);
  const roleW = role ? textWidth(role, style.fontFamily, roleSize) : 0;
  const nameCyRel = padV + nameLh / 2;
  const roleCyRel = nameCyRel + rowStep;
  const height = role ? roleCyRel + roleLh / 2 + padV : nameLh + 2 * padV;
  const width = lineW + 2 * padH + Math.max(nameW, roleW);
  return { size, roleSize, rowStep, padH, padV, lineW, nameCyRel, roleCyRel, width, height };
}

/** Mirrors `name_label_layout` in backend/app/domain/name_label.py; shared cases keep both equal. */
export function nameLabelLayout(
  person: PersonName,
  style: NameLabelStyle,
  region: BoxRect,
  minY: number,
): NameLabelLayout {
  const cleanName = sanitizeAssText(person.name).trim();
  const cleanRole = sanitizeAssText(person.role).trim();
  const marginX = (region.w * NAME_TABLE.margin_pct) / 100;
  const marginY = (region.h * NAME_TABLE.margin_pct) / 100;
  const availW = Math.max(1, region.w - 2 * marginX);
  let metrics = measureNameLabel(cleanName, cleanRole, style, style.size);
  if (metrics.width > availW && metrics.width > 0) {
    const fitted = Math.max(1, Math.floor((style.size * availW) / metrics.width));
    metrics = measureNameLabel(cleanName, cleanRole, style, fitted);
  }
  const rawX = style.x === null ? region.x + marginX : region.x + style.x * region.w;
  const rawY = style.y === null ? Math.max(region.y + marginY, minY) : region.y + style.y * region.h;
  const x = Math.min(Math.max(region.x, rawX), Math.max(region.x, region.x + region.w - metrics.width));
  const y = Math.min(Math.max(region.y, rawY), Math.max(region.y, region.y + region.h - metrics.height));
  return {
    size: metrics.size,
    roleSize: metrics.roleSize,
    rect: { x, y, w: metrics.width, h: metrics.height },
    padH: metrics.padH,
    padV: metrics.padV,
  };
}

function readPersonName(raw: unknown): PersonName | null {
  if (!isRecord(raw) || typeof raw.name !== "string") return null;
  const name = raw.name.trim().replace(/\s+/g, " ");
  if (!name) return null;
  const role = typeof raw.role === "string" ? raw.role.trim().replace(/\s+/g, " ") : "";
  return { name, role };
}

function splitRects(count: number, area: OutputCanvas, top: number): BoxRect[] {
  const isWide = isWideCanvas(area);
  return splitParts(count, area).map((part) => ({
    x: isWide ? part.x : 0,
    y: top + (isWide ? 0 : part.y),
    w: part.width,
    h: part.height,
  }));
}

function appendMerged(list: NameSpan[], span: NameSpan): void {
  const prev = list[list.length - 1];
  if (
    prev &&
    prev.person.name === span.person.name &&
    prev.person.role === span.person.role &&
    prev.region.x === span.region.x &&
    prev.region.y === span.region.y &&
    prev.region.w === span.region.w &&
    prev.region.h === span.region.h &&
    prev.isFirst === span.isFirst &&
    Math.abs(prev.end - span.start) <= JOIN_EPS_S
  ) {
    list[list.length - 1] = { ...prev, end: span.end };
    return;
  }
  list.push(span);
}

/** Collect active person-name spans in full-canvas coordinates, merging consecutive identical ones. */
export function namedSpans(
  segments: ReadonlyArray<Record<string, unknown>>,
  canvas: OutputCanvas,
  area: OutputCanvas,
): NameSpan[] {
  const top = canvas.height - area.height;
  const fullRegion: BoxRect = { x: 0, y: top, w: area.width, h: area.height };
  const sorted = [...segments]
    .filter((seg) => typeof seg.start === "number" && typeof seg.end === "number")
    .sort((a, b) => Number(a.start) - Number(b.start) || Number(a.end) - Number(b.end));

  const raw: NameSpan[] = [];
  for (const seg of sorted) {
    const start = Number(seg.start);
    const end = Number(seg.end);
    if (end <= start) continue;
    if (seg.layout === "people_split") {
      const people = isRecord(seg.params) && Array.isArray(seg.params.people) ? seg.params.people : [];
      const rects = splitRects(people.length, area, top);
      people.forEach((p, idx) => {
        const person = readPersonName(p);
        const region = rects[idx];
        if (person && region) {
          raw.push({ start, end, person, region, isFirst: region.y === top });
        }
      });
    } else {
      const person = readPersonName(seg.person);
      if (person) {
        raw.push({ start, end, person, region: fullRegion, isFirst: true });
      }
    }
  }

  const byKey = new Map<string, NameSpan[]>();
  const order: string[] = [];
  for (const span of raw) {
    const key = JSON.stringify([span.region.x, span.region.y, span.region.w, span.region.h, span.isFirst, span.person.name, span.person.role]);
    let bucket = byKey.get(key);
    if (!bucket) {
      bucket = [];
      byKey.set(key, bucket);
      order.push(key);
    }
    appendMerged(bucket, span);
  }
  return order
    .flatMap((key) => byKey.get(key) ?? [])
    .sort((a, b) => a.start - b.start || a.region.y - b.region.y || a.region.x - b.region.x);
}
