import table from "../../../shared/title_panel.json";
import { REFERENCE_HEIGHT, type OutputCanvas } from "../editor/canvas";
import { glueForLanguage, textWidth, tokenizeText } from "../editor/captionLayout";
import { sanitizeAssText } from "./assText";
import { even } from "./framing";
import { isRecord } from "./overlayEdit";

export type PanelEdge =
  | "straight"
  | "torn"
  | "slanted"
  | "accent_line"
  | "double_line"
  | "band"
  | "tags"
  | "highlight";

export interface TitlePanelLook {
  id: string;
  name: string;
  description: string;
  edge: PanelEdge;
  panel: {
    font_family: string;
    size: number;
    row_step: number;
    background: string;
    color: string;
    accent: string;
  };
  mark: string | null;
  name_label: {
    background: string | null;
    color: string;
    accent: string;
    line: boolean;
    tilt: number;
    radius: number;
  };
}

export interface TitlePanelStyle {
  enabled: boolean;
  look: string;
  fontFamily: string;
  size: number;
  background: string;
  color: string;
  accent: string;
}

export interface PanelRow {
  text: string;
  firstChar: number;
  centerY: number;
  accent: boolean;
}

export interface PanelLayout {
  size: number;
  rowStep: number;
  rows: PanelRow[];
  height: number;
}

export const TITLE_PANEL_LAYOUT = table.layout;
export const TORN_POINTS: ReadonlyArray<readonly [number, number]> = table.torn_points.map(
  (pt) => [pt[0], pt[1]] as const,
);
export const NAME_TABLE = table.name;

function isPanelEdge(value: string): value is PanelEdge {
  return (
    value === "straight" ||
    value === "torn" ||
    value === "slanted" ||
    value === "accent_line" ||
    value === "double_line" ||
    value === "band" ||
    value === "tags" ||
    value === "highlight"
  );
}

export const TITLE_PANEL_LOOK_LIST: readonly TitlePanelLook[] = table.looks.map((look) => ({
  id: look.id,
  name: look.name,
  description: look.description,
  edge: isPanelEdge(look.edge) ? look.edge : "straight",
  panel: { ...look.panel },
  mark: look.mark,
  name_label: { ...look.name_label },
}));

export const TITLE_PANEL_LOOKS: ReadonlyMap<string, TitlePanelLook> = new Map(
  TITLE_PANEL_LOOK_LIST.map((look) => [look.id, look]),
);

const DEFAULT_LOOK = TITLE_PANEL_LOOK_LIST[0];
const BAND_OR_TAGS = new Set<PanelEdge>(["band", "tags"]);

function strOr(value: unknown, fallback: string): string {
  return typeof value === "string" && value ? value : fallback;
}

function numOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/** Read and normalize `style.title_panel` with Krem Merah defaults. */
export function readTitlePanel(style: Record<string, unknown> | null | undefined): TitlePanelStyle {
  const raw = isRecord(style) && isRecord(style.title_panel) ? style.title_panel : {};
  const rawLook = strOr(raw.look, DEFAULT_LOOK.id);
  const look = TITLE_PANEL_LOOKS.get(rawLook) ?? DEFAULT_LOOK;
  return {
    enabled: raw.enabled === true,
    look: look.id,
    fontFamily: strOr(raw.font_family, look.panel.font_family),
    size: numOr(raw.size, look.panel.size),
    background: strOr(raw.background, look.panel.background),
    color: strOr(raw.color, look.panel.color),
    accent: strOr(raw.accent, look.panel.accent),
  };
}

/** Extra pixels a torn or slanted bottom edge dips over the top of the picture area. */
export function edgeDepthPx(edge: PanelEdge, canvas: OutputCanvas): number {
  const base =
    edge === "torn"
      ? TITLE_PANEL_LAYOUT.torn_depth_px
      : edge === "slanted"
        ? TITLE_PANEL_LAYOUT.slant_depth_px
        : 0;
  return base === 0 ? 0 : Math.round((base * canvas.height) / REFERENCE_HEIGHT);
}

function prefixWidths(tokens: string[], family: string, size: number, glueW: number): number[] {
  const prefix = [0];
  for (const tok of tokens) {
    prefix.push(prefix[prefix.length - 1] + textWidth(tok, family, size) + glueW);
  }
  return prefix;
}

function spanWidth(prefix: number[], start: number, end: number, glueW: number): number {
  return prefix[end] - prefix[start] - glueW;
}

function isBetterKey(a: readonly [number, number, number], b: readonly [number, number, number]): boolean {
  if (a[0] !== b[0]) return a[0] < b[0];
  if (a[1] !== b[1]) return a[1] < b[1];
  return a[2] < b[2];
}

function bestPartition(
  prefix: number[],
  count: number,
  nRows: number,
  glueW: number,
): { widest: number; cuts: number[] } {
  if (nRows === 1) {
    return { widest: spanWidth(prefix, 0, count, glueW), cuts: [0, count] };
  }
  let bestKey: readonly [number, number, number] | null = null;
  let bestCuts = [0, count];
  if (nRows === 2) {
    for (let i = 1; i < count; i += 1) {
      const w0 = spanWidth(prefix, 0, i, glueW);
      const w1 = spanWidth(prefix, i, count, glueW);
      const key = [Math.max(w0, w1), w0, w1] as const;
      if (bestKey === null || isBetterKey(key, bestKey)) {
        bestKey = key;
        bestCuts = [0, i, count];
      }
    }
    return { widest: bestKey ? bestKey[0] : 0, cuts: bestCuts };
  }
  for (let i = 1; i < count - 1; i += 1) {
    const w0 = spanWidth(prefix, 0, i, glueW);
    for (let j = i + 1; j < count; j += 1) {
      const w1 = spanWidth(prefix, i, j, glueW);
      const w2 = spanWidth(prefix, j, count, glueW);
      const key = [Math.max(w0, w1, w2), w0, w1] as const;
      if (bestKey === null || isBetterKey(key, bestKey)) {
        bestKey = key;
        bestCuts = [0, i, j, count];
      }
    }
  }
  return { widest: bestKey ? bestKey[0] : 0, cuts: bestCuts };
}

function pickRowsAndSize(
  tokens: string[],
  family: string,
  baseSize: number,
  maxWidth: number,
  glue: string,
): { groups: string[][]; size: number } {
  const maxRows = Math.min(TITLE_PANEL_LAYOUT.max_rows, tokens.length);
  const glueW = glue ? textWidth(glue, family, baseSize) : 0;
  const prefix = prefixWidths(tokens, family, baseSize, glueW);
  let bestCuts = [0, tokens.length];
  let widest = 0;
  for (let nRows = 1; nRows <= maxRows; nRows += 1) {
    const candidate = bestPartition(prefix, tokens.length, nRows, glueW);
    widest = candidate.widest;
    bestCuts = candidate.cuts;
    if (widest <= maxWidth + 1e-9) break;
  }
  const size =
    widest > maxWidth && widest > 0 ? Math.max(1, Math.floor((baseSize * maxWidth) / widest)) : baseSize;
  const groups: string[][] = [];
  for (let i = 0; i < bestCuts.length - 1; i += 1) {
    groups.push(tokens.slice(bestCuts[i], bestCuts[i + 1]));
  }
  return { groups, size };
}

function maxEven(limit: number): number {
  return Math.max(2, Math.floor(limit / 2) * 2);
}

/** Mirrors `title_panel_layout` in backend/app/domain/title_panel.py; shared cases keep both equal. */
export function titlePanelLayout(
  title: string,
  panel: TitlePanelStyle,
  canvas: OutputCanvas,
  language: string | null,
  hasMarks: boolean,
): PanelLayout | null {
  if (!panel.enabled) return null;
  const clean = sanitizeAssText(title).trim();
  if (!clean) return null;
  const tokens = tokenizeText(clean, language);
  if (tokens.length === 0) return null;
  const look = TITLE_PANEL_LOOKS.get(panel.look) ?? DEFAULT_LOOK;
  const glue = glueForLanguage(language);
  const availWidth = Math.max(1, canvas.width - 2 * TITLE_PANEL_LAYOUT.side_margin_px);
  let { groups, size } = pickRowsAndSize(tokens, panel.fontFamily, panel.size, availWidth, glue);
  let rowStep = (look.panel.row_step * size) / look.panel.size;

  const safeTop = (canvas.height * canvas.safeAreaPct.top) / 100;
  const padTop = TITLE_PANEL_LAYOUT.pad_top_px;
  const padBottom = look.edge === "band" ? 0 : TITLE_PANEL_LAYOUT.pad_bottom_px;
  const maxHeight = (canvas.height * TITLE_PANEL_LAYOUT.max_height_pct) / 100;
  let rawHeight = safeTop + padTop + groups.length * rowStep + padBottom;
  if (rawHeight > maxHeight) {
    const availTextH = Math.max(1, maxHeight - safeTop - padTop - padBottom);
    const factor = availTextH / Math.max(1, groups.length * rowStep);
    size = Math.max(1, Math.floor(size * factor));
    rowStep = (look.panel.row_step * size) / look.panel.size;
    rawHeight = safeTop + padTop + groups.length * rowStep + padBottom;
  }
  const height = Math.min(maxEven(Math.floor(maxHeight)), even(rawHeight));

  let charCursor = 0;
  const lastIdx = groups.length - 1;
  const startY = safeTop + padTop;
  const rows: PanelRow[] = groups.map((group, idx) => {
    const accent = idx === lastIdx && (BAND_OR_TAGS.has(look.edge) || (!hasMarks && groups.length > 1));
    const row: PanelRow = {
      text: group.join(glue),
      firstChar: charCursor,
      centerY: startY + (idx + 0.5) * rowStep,
      accent,
    };
    charCursor += group.reduce((sum, tok) => sum + Array.from(tok).length, 0);
    return row;
  });
  return { size, rowStep, rows, height };
}
