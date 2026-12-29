import table from "../../../shared/source_label.json";
import defaultStyle from "../../../shared/style_default.json";
import type { components } from "../api/schema";
import { readBox, readShadow, type PreviewBoxStyle, type PreviewShadowStyle } from "../lib/clipPreview";
import { isRecord } from "../lib/overlayEdit";
import { roundHalfUp, type OutputCanvas } from "./canvas";
import { lineHeight, textWidth } from "./captionLayout";
import { applyPresetToStyle } from "./stylePresets";
import type { BoxRect } from "./textBox";

export type SourcePlatform = NonNullable<components["schemas"]["SourceInfoOut"]["platform"]>;
export type SourceLabelTiming = "full" | "end";

export interface SourceLabelStyle {
  fontFamily: string;
  size: number;
  color: string;
  opacity: number;
  box: PreviewBoxStyle;
  shadow: PreviewShadowStyle | null;
  /** Top left corner as a fraction of the canvas; null = the automatic place inside the safe area. */
  x: number | null;
  y: number | null;
  timing: SourceLabelTiming;
}

export interface SourceLabelLayout {
  /** Font size after shrinking a label that would not fit on one line. */
  size: number;
  rect: BoxRect;
  padH: number;
}

export const MAX_SOURCE_NAME_CHARS = table.max_name_chars;
export const SOURCE_LABEL_SIZE_LIMITS = [16, 200] as const;

const PLATFORM_IDS: readonly SourcePlatform[] = ["youtube", "tiktok", "instagram", "lainnya"];

export const SOURCE_PLATFORMS: ReadonlyArray<{ id: SourcePlatform; name: string }> = PLATFORM_IDS.map((id) => ({
  id,
  name: table.platforms.find((row) => row.id === id)?.name ?? id,
}));

function labelRecord(style: Record<string, unknown>): Record<string, unknown> {
  return isRecord(style.source_label) ? style.source_label : {};
}

function numberOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function textOr(value: unknown, fallback: string): string {
  return typeof value === "string" && value ? value : fallback;
}

/** Label settings of `style`; what it lacks comes from `fallback` (the project style), then the built-in look. */
export function readSourceLabel(
  style: Record<string, unknown>,
  fallback: Record<string, unknown> = {},
): SourceLabelStyle {
  const builtIn = defaultStyle.source_label;
  const raw = applyPresetToStyle(applyPresetToStyle(builtIn, labelRecord(fallback)), labelRecord(style));
  const shadow = readShadow(raw.shadow);
  return {
    fontFamily: textOr(raw.font_family, builtIn.font_family),
    size: numberOr(raw.size, builtIn.size),
    color: textOr(raw.color, builtIn.color),
    opacity: numberOr(raw.opacity, builtIn.opacity),
    box: readBox(raw.box),
    // The renderer draws this label without the layer that blurs a shadow.
    shadow: shadow && { ...shadow, softness: 0 },
    x: typeof raw.x === "number" ? raw.x : null,
    y: typeof raw.y === "number" ? raw.y : null,
    timing: raw.timing === "end" ? "end" : "full",
  };
}

/** Same cleaning as `sanitize_ass_text` in backend/app/pipeline/subtitles.py, so the width matches the video. */
export function sourceLabelDisplayText(text: string): string {
  return text.replace(/[{}]/g, "").replace(/\\/g, "/").replace(/[\r\n]/g, " ").trim();
}

function fittedSize(text: string, family: string, size: number, maxTextWidth: number): number {
  const width = textWidth(text, family, size);
  if (width <= maxTextWidth) return size;
  return Math.max(1, Math.floor((size * Math.max(0, maxTextWidth)) / width));
}

/** Mirrors `source_label_layout` in backend/app/pipeline/ass_source_label.py; the shared cases keep both equal. */
export function sourceLabelLayout(text: string, style: SourceLabelStyle, canvas: OutputCanvas): SourceLabelLayout {
  const { box, fontFamily } = style;
  const safe = canvas.safeAreaPct;
  const left = (canvas.width * Math.max(safe.left, table.min_margin_pct)) / 100;
  const right = (canvas.width * Math.max(safe.right, table.min_margin_pct)) / 100;
  const padH = box.enabled ? box.padding : 0;
  const padV = roundHalfUp(padH * table.pad_v_ratio);
  const size = fittedSize(text, fontFamily, style.size, canvas.width - left - right - 2 * padH);
  const w = textWidth(text, fontFamily, size) + 2 * padH;
  const h = lineHeight(fontFamily, size) + 2 * padV;
  const x = style.x === null ? left : style.x * canvas.width;
  const y = style.y === null ? (canvas.height * safe.top) / 100 : style.y * canvas.height;
  return {
    size,
    rect: {
      x: Math.min(Math.max(0, x), Math.max(0, canvas.width - w)),
      y: Math.min(Math.max(0, y), Math.max(0, canvas.height - h)),
      w,
      h,
    },
    padH,
  };
}

export function sourceLabelWindow(timing: SourceLabelTiming, durationS: number): { start: number; end: number } {
  return { start: timing === "end" ? Math.max(0, durationS - table.end_window_s) : 0, end: durationS };
}

/** True while the label looks like the preset; size, place and time are not part of a look. */
export function isLookActive(style: SourceLabelStyle, look: Record<string, unknown>): boolean {
  const preset = readSourceLabel({ source_label: look });
  const lookOf = ({ fontFamily, color, opacity, box, shadow }: SourceLabelStyle) =>
    JSON.stringify([fontFamily, color, opacity, box, shadow]).toUpperCase(); // #ffd21f is #FFD21F
  return lookOf(style) === lookOf(preset);
}

/** Templates saved before V21 say nothing about the label, so the clip keeps the look it has. */
export function keepSourceLabel(
  templateStyle: Record<string, unknown>,
  currentStyle: Record<string, unknown>,
): Record<string, unknown> {
  if (isRecord(templateStyle.source_label) || !isRecord(currentStyle.source_label)) return templateStyle;
  return { ...templateStyle, source_label: currentStyle.source_label };
}
